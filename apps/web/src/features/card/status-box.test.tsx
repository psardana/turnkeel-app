import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Me } from '@turnkeel/protocol';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  SessionContext,
  WorkspaceContext,
  type Session,
  type WorkspaceSession,
} from '@/features/session/session';
import { draftOwner, loadStatusDraft, storeStatusDraft } from '@/lib/save-rule';
import { ME, tileOf, viewOf } from '@/testing/cards';
import { testId } from '@/testing/events';
import { messages } from '@/messages';
import { StatusBox } from './status-box';

const A = testId(211);
const B = testId(212);
const session = { me: { user: { id: ME.id } } as Me, server: {} } as Session;

function wrap(children: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <QueryClientProvider client={client}>
      <SessionContext value={session}>
        <WorkspaceContext value={{ slug: 'acme' } as WorkspaceSession}>{children}</WorkspaceContext>
      </SessionContext>
    </QueryClientProvider>
  );
}

const box = () => screen.getByRole('textbox', { name: messages.card.addStatus });

afterEach(() => vi.restoreAllMocks());

describe('the status-line box', () => {
  it('keeps a draft to its own card when another card is shown in its place', async () => {
    const user = userEvent.setup();
    const { rerender } = render(wrap(<StatusBox cardId={A} />));
    await user.type(box(), 'Only for A');
    rerender(wrap(<StatusBox cardId={B} />));
    expect(box()).toHaveValue('');
    rerender(wrap(<StatusBox cardId={A} />));
    expect(box()).toHaveValue('Only for A');
    expect(loadStatusDraft(draftOwner(ME.id), B)).toBeNull();
  });

  it('shows a line left on its way, sends it only on a press, with its key, and can discard it', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify(viewOf(tileOf({ id: A }))), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    const owner = draftOwner(ME.id);
    storeStatusDraft(owner, A, { text: 'Sent before the reload', key: 'kept-key' });
    const user = userEvent.setup();
    render(wrap(<StatusBox cardId={A} />));
    expect(box()).toHaveValue('Sent before the reload');
    expect(screen.getByRole('status')).toHaveTextContent(messages.card.pendingLine);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(fetch).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: messages.card.addLine }));
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    const [, init] = fetch.mock.calls[0]!;
    expect(new Headers(init?.headers).get('Idempotency-Key')).toBe('kept-key');
    await vi.waitFor(() => expect(box()).toHaveValue(''));
    expect(loadStatusDraft(owner, A)).toBeNull();
  });

  it('Discard drops a line left on its way, and sends nothing', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    const owner = draftOwner(ME.id);
    storeStatusDraft(owner, B, { text: 'Maybe added', key: 'kept-key' });
    const user = userEvent.setup();
    render(wrap(<StatusBox cardId={B} />));
    await user.click(screen.getByRole('button', { name: messages.card.discardLine }));
    expect(box()).toHaveValue('');
    expect(loadStatusDraft(owner, B)).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
});
