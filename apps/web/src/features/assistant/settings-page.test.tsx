import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AssistantSettings, Me } from '@turnkeel/protocol';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  SessionContext,
  WorkspaceContext,
  type Session,
  type WorkspaceSession,
} from '@/features/session/session';
import { messages } from '@/messages';
import { ME } from '@/testing/cards';
import { AssistantSettingsPage } from './settings-page';

/*
 * The assistant's settings page: what it sends, and where focus stays. The
 * server is a fetch that answers from a list and records every request.
 */

const m = messages.assistant;
const session = { me: { user: { id: ME.id } } as Me, server: {} } as Session;

const saved: AssistantSettings = {
  source: 'own',
  provider: 'openai-compatible',
  baseUrl: 'https://api.openai.com/v1',
  model: 'gpt-x',
  keySet: true,
  dailyCap: 100,
  capInEffect: 100,
  usedToday: 0,
  onForHost: 'api.openai.com',
  effective: {
    provider: 'openai-compatible',
    host: 'api.openai.com',
    hostKind: 'other',
    model: 'gpt-x',
  },
  available: true,
  install: { set: false },
  canStoreKey: true,
  localAddressAllowed: false,
  demo: false,
  features: ['catch_up'],
};

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });

/** A server that answers the settings with `answers`, in turn, and records what it got. */
function serve(answers: { put?: AssistantSettings[]; test?: unknown[] } = {}) {
  const sent: { method: string; path: string; body: Record<string, unknown> | null }[] = [];
  const puts = [...(answers.put ?? [])];
  const tests = [...(answers.test ?? [])];
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    const url = new URL(String(input instanceof Request ? input.url : input), 'http://x');
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as never) : null;
    sent.push({ method, path: url.pathname, body });
    if (method === 'PUT') return Promise.resolve(json(puts.shift() ?? saved));
    if (url.pathname.endsWith('/test')) return Promise.resolve(json(tests.shift()));
    return Promise.resolve(json(saved));
  });
  return { sent, puts: () => sent.filter((entry) => entry.method === 'PUT') };
}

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

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the assistant’s settings page', () => {
  it('a typed key is cleared by the save, so it never goes with a new base URL; the form stays and the button keeps focus', async () => {
    const server = serve({
      // The first save changes nothing that the page shows; the second changes the host.
      put: [
        saved,
        { ...saved, baseUrl: 'https://openrouter.ai/api/v1', keySet: false, onForHost: null },
      ],
    });
    const user = userEvent.setup();
    render(wrap(<AssistantSettingsPage />));
    await user.click(await screen.findByRole('button', { name: m.replace }));
    const key = screen.getByLabelText(m.keyLabel);
    expect(key).toHaveFocus();
    await user.type(key, 'sk-typed-key');
    const save = screen.getByRole('button', { name: m.save });
    await user.click(save);
    await vi.waitFor(() => expect(server.puts()).toHaveLength(1));
    expect(server.puts()[0]!.body).toMatchObject({ apiKey: 'sk-typed-key' });
    // The typed key, Replace and Remove are gone; the saved key holds again.
    expect(await screen.findByText(m.keySaved)).toBeInTheDocument();
    expect(screen.queryByLabelText(m.keyLabel)).toBeNull();
    expect(save).toHaveFocus();

    const baseUrl = screen.getByLabelText(m.baseUrl);
    await user.clear(baseUrl);
    await user.type(baseUrl, 'https://openrouter.ai/api/v1');
    // The key field is drawn again for the new address, empty.
    expect(screen.getByLabelText(m.keyLabel)).toHaveValue('');
    const again = screen.getByRole('button', { name: m.saveAndTurnOn('openrouter.ai') });
    await user.click(again);
    await vi.waitFor(() => expect(server.puts()).toHaveLength(2));
    expect(server.puts()[1]!.body).not.toHaveProperty('apiKey');
    expect(server.puts()[1]!.body).toMatchObject({ baseUrl: 'https://openrouter.ai/api/v1' });
    // The form was not drawn again: the button that was pressed keeps focus.
    expect(document.activeElement?.tagName).toBe('BUTTON');
    expect(document.activeElement).toBeInTheDocument();
    expect(document.activeElement?.getAttribute('type')).toBe('submit');
  });

  it('the API is a choice a preset sets and a person can change', async () => {
    serve();
    const user = userEvent.setup();
    render(wrap(<AssistantSettingsPage />));
    const api = await screen.findByRole('group', { name: m.adapter });
    expect(within(api).getByRole('radio', { name: m.adapters['openai-compatible'] })).toBeChecked();
    await user.selectOptions(screen.getByLabelText(m.preset), 'anthropic');
    expect(within(api).getByRole('radio', { name: m.adapters.anthropic })).toBeChecked();
    expect(screen.getByLabelText(m.baseUrl)).toHaveValue('https://api.anthropic.com');
    await user.click(within(api).getByRole('radio', { name: m.adapters['openai-compatible'] }));
    expect(screen.getByLabelText(m.preset)).toHaveValue('other');
    expect(screen.getByLabelText(m.baseUrl)).toHaveValue('https://api.anthropic.com');
  });

  it('Test connection with no model typed says the provider answered and lists its models', async () => {
    const server = serve({ test: [{ ok: true, models: ['m-1', 'm-2'], modelListed: false }] });
    const user = userEvent.setup();
    render(wrap(<AssistantSettingsPage />));
    await user.clear(await screen.findByLabelText(m.model, { exact: true }));
    await user.click(screen.getByRole('button', { name: m.testConnection }));
    expect(await screen.findByText(m.listsModels(2))).toBeInTheDocument();
    expect(screen.queryByText(m.doesNotListModel)).toBeNull();
    const test = server.sent.find((entry) => entry.path.endsWith('/test'))!;
    expect(test.body).not.toHaveProperty('model');
    const pick = screen.getByLabelText(m.pickModel);
    expect(
      within(pick)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual([m.pickModelNone, 'm-1', 'm-2']);
    await user.selectOptions(pick, 'm-2');
    expect(screen.getByLabelText(m.model, { exact: true })).toHaveValue('m-2');
  });

  it('Remove says the key goes when the form is saved, and Cancel takes it back', async () => {
    const server = serve();
    const user = userEvent.setup();
    render(wrap(<AssistantSettingsPage />));
    await user.click(await screen.findByRole('button', { name: m.remove }));
    expect(screen.getByText(m.keyGoesOnSave)).toBeInTheDocument();
    const cancel = screen.getByRole('button', { name: m.cancel });
    expect(cancel).toHaveFocus();
    await user.click(cancel);
    expect(screen.getByText(m.keySaved)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: m.remove })).toHaveFocus();
    await user.click(screen.getByRole('button', { name: m.remove }));
    await user.click(screen.getByRole('button', { name: m.save }));
    await vi.waitFor(() => expect(server.puts()).toHaveLength(1));
    expect(server.puts()[0]!.body).toMatchObject({ apiKey: null });
  });

  it('turning on an Anthropic provider with no key says the key is missing, and sends nothing', async () => {
    const server = serve();
    const user = userEvent.setup();
    render(wrap(<AssistantSettingsPage />));
    await user.selectOptions(await screen.findByLabelText(m.preset), 'anthropic');
    await user.click(screen.getByRole('button', { name: m.saveAndTurnOn('api.anthropic.com') }));
    expect(await screen.findByRole('alert')).toHaveTextContent(m.keyMissing);
    expect(server.puts()).toHaveLength(0);
  });
});
