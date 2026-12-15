import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {
  AssetDecision,
  AssetView as AssetViewData,
  Me,
  WorkspaceRole,
} from '@turnkeel/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SessionContext, WorkspaceContext, type Session } from '@/features/session/session';
import { clearSuggestions } from '@/lib/assistant';
import { abilitiesIn } from '@/lib/permissions';
import { testId } from '@/testing/events';
import {
  asset,
  BUILDER,
  meWith,
  draftStream,
  mockApi,
  people,
  PROJECT,
  SAM,
  variant,
  VIEWER,
  WORKSPACE,
  type Sent,
} from '@/testing/review';
import { AssetView } from './asset-view';

/*
 * An asset's view from the page's side: where it stands in words,
 * Approve and Needs changes as toggles that a second press clears, the compare with Show
 * differences, and Draft in <language> drawn only where it may be used.
 */

const CALL = testId(710);

function show(
  view: AssetViewData,
  options: { role?: WorkspaceRole; assistant?: boolean; locales?: string[] } = {},
) {
  const { role = 'owner', assistant = false, locales = ['en', 'de'] } = options;
  const me: Me = meWith(role);
  const sent: Sent[] = mockApi(
    (method, path) => {
      if (path.endsWith('/people')) return people;
      if (path.endsWith('/assistant')) {
        return assistant
          ? {
              available: true,
              host: 'example.com',
              hostKind: 'other',
              model: 'm',
              features: ['translate_asset'],
            }
          : { available: false };
      }
      if (path.endsWith('/assistant/drafts'))
        return draftStream(CALL, 'Schreibe, exportiere und teile deine Notizen.');
      if (method !== 'GET') return view;
      return { groups: [], items: [], seenAt: null };
    },
    (impl) => vi.spyOn(globalThis, 'fetch').mockImplementation(impl),
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <SessionContext value={{ me, server: {} } as Session}>
        <WorkspaceContext
          value={{ entry: me.workspaces[0]!, slug: 'acme', abilities: abilitiesIn(me, WORKSPACE) }}
        >
          <AssetView view={view} project={{ id: PROJECT, key: 'APP', locales }} />
        </WorkspaceContext>
      </SessionContext>
    </QueryClientProvider>,
  );
  return sent;
}

afterEach(() => {
  clearSuggestions();
  vi.restoreAllMocks();
  cleanup();
});

const decided = (
  status: 'approved' | 'changes',
  by: string,
  hashes: Record<string, string> = { en: 'hash-en', de: 'hash-de' },
): AssetDecision => ({
  status,
  by: { kind: 'user', id: by },
  at: '2026-11-08T10:00:00.000Z',
  versions: { en: 1, de: 1 },
  hashes,
  agentId: null,
  quote: null,
});

const changedSinceSam = () =>
  asset({
    kind: 'image',
    variants: [
      variant('en', { fileId: testId(900), text: null, sha256: 'hash-en' }),
      variant('de', {
        fileId: testId(901),
        text: null,
        sha256: 'new-de',
        changedAt: '2026-11-11T09:00:00.000Z',
      }),
    ],
    decision: decided('approved', SAM),
    changedSinceDecision: true,
    status: 'waiting',
  });

describe('where an asset stands', () => {
  it('"Changed since Sam approved" to everyone else, and "Changed since you approved" to the person who approved', async () => {
    show(changedSinceSam());
    expect(await screen.findByText('Changed since Sam approved')).toBeInTheDocument();
    expect(screen.getByText('Approved by Sam, 8 Nov')).toBeInTheDocument();
    cleanup();
    vi.restoreAllMocks();
    show({ ...changedSinceSam(), decision: decided('approved', VIEWER) });
    expect(await screen.findByText('Changed since you approved')).toBeInTheDocument();
  });

  it('"Redone since Sam\'s note" and "Redone since your note" after Needs changes and a change', async () => {
    show({ ...changedSinceSam(), decision: decided('changes', SAM) });
    expect(await screen.findByText("Redone since Sam's note")).toBeInTheDocument();
    cleanup();
    vi.restoreAllMocks();
    show({ ...changedSinceSam(), decision: decided('changes', VIEWER) });
    expect(await screen.findByText('Redone since your note')).toBeInTheDocument();
  });

  it('a changed approval no longer counts: Approve is not pressed and reads Approve again', async () => {
    show(changedSinceSam());
    const approve = await screen.findByRole('button', { name: 'Approve' });
    expect(approve).toHaveAttribute('aria-pressed', 'false');
  });
});

describe('on a person’s word (R83)', () => {
  it('a decision and a note an agent wrote on a person’s word name the agent and the person, with the quote as the agent’s', async () => {
    show(
      asset({
        decision: { ...decided('approved', SAM), agentId: BUILDER, quote: 'Ship it.' },
        status: 'approved',
        notes: [
          {
            id: testId(950),
            assetId: testId(300),
            userId: SAM,
            text: 'Shorter would be better.',
            rev: 1,
            at: '2026-11-08T10:00:00.000Z',
            agentId: BUILDER,
            quote: 'Tell them shorter.',
          },
        ],
      }),
    );
    expect(await screen.findByText("Approved by builder on Sam's word, 8 Nov")).toBeInTheDocument();
    expect(screen.getAllByText('As quoted by builder')).toHaveLength(2);
    expect(screen.getByText('Ship it.')).toBeInTheDocument();
    expect(screen.getByText("builder on Sam's word")).toBeInTheDocument();
    expect(screen.getByText('Tell them shorter.')).toBeInTheDocument();
  });
});

describe('Approve and Needs changes', () => {
  it('Approve decides, and pressing the chosen one again clears it', async () => {
    const user = userEvent.setup();
    const sent = show(asset());
    await user.click(await screen.findByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      method: 'POST',
      path: `/api/v1/assets/${testId(200)}/decision`,
      body: { status: 'approved' },
    });
    // The decision names each locale's version as the page drew it.
    const drawn = asset().variants;
    expect((sent[0]?.body as { versions?: unknown }).versions).toEqual(
      Object.fromEntries(drawn.map((one) => [one.locale.toLowerCase(), one.version])),
    );
    expect(drawn.length).toBeGreaterThan(0);
    cleanup();
    vi.restoreAllMocks();

    const again = show(asset({ decision: decided('approved', SAM), status: 'approved' }));
    const pressed = await screen.findByRole('button', { name: 'Approve' });
    expect(pressed).toHaveAttribute('aria-pressed', 'true');
    await user.click(pressed);
    await waitFor(() => expect(again).toHaveLength(1));
    expect(again[0]).toMatchObject({
      method: 'DELETE',
      path: `/api/v1/assets/${testId(200)}/decision`,
    });
  });

  it('a Member is not offered a decision but may archive; a Reviewer decides and may not archive; a Viewer has neither', async () => {
    show(asset(), { role: 'member' });
    await screen.findByRole('heading', { name: 'Short description' });
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.getByRole('button', { name: 'More for Short description' })).toBeInTheDocument();
    cleanup();
    vi.restoreAllMocks();

    show(asset(), { role: 'reviewer' });
    await screen.findByRole('heading', { name: 'Short description' });
    expect(screen.getByRole('button', { name: 'Needs changes' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'More for Short description' })).toBeNull();
    expect(
      screen.getByRole('textbox', { name: 'Your note on Short description' }),
    ).toBeInTheDocument();
    cleanup();
    vi.restoreAllMocks();

    show(asset(), { role: 'viewer' });
    await screen.findByRole('heading', { name: 'Short description' });
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'More for Short description' })).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
  });
});

describe('Compare languages and Show differences', () => {
  it('outlines the figure whose content is not the one decided on, and says how each stands', async () => {
    const user = userEvent.setup();
    show(changedSinceSam());
    await user.click(await screen.findByRole('button', { name: 'Compare languages' }));
    const dialog = await screen.findByRole('dialog');
    const toggle = within(dialog).getByRole('switch', { name: 'Show differences' });
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(dialog.querySelector('[data-diff]')).toBeNull();
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    expect(within(dialog).getByText('Same as Sam approved')).toBeInTheDocument();
    expect(within(dialog).getByText('Changed 11 Nov, after Sam approved')).toBeInTheDocument();
    expect(dialog.querySelector('[data-locale="de"]')).toHaveAttribute('data-diff', 'changed');
    expect(dialog.querySelector('[data-locale="en"]')).toHaveAttribute('data-diff', 'same');
    // Escape closes it, and focus returns to the button that opened it.
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('button', { name: 'Compare languages' })).toHaveFocus();
  });

  it('a locale added after the decision, and one removed since, say so', async () => {
    const user = userEvent.setup();
    show(
      asset({
        variants: [variant('en', { sha256: 'hash-en' }), variant('de', { sha256: 'hash-de' })],
        decision: decided('approved', SAM, { en: 'hash-en', fr: 'hash-fr' }),
        changedSinceDecision: true,
      }),
      { locales: ['en', 'de', 'fr'] },
    );
    await user.click(await screen.findByRole('button', { name: 'Compare languages' }));
    await user.click(screen.getByRole('switch', { name: 'Show differences' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('Added after Sam approved')).toBeInTheDocument();
    expect(within(dialog).getByText('Removed after Sam approved')).toBeInTheDocument();
  });

  it('has no Show differences when the asset has no decision', async () => {
    const user = userEvent.setup();
    show(asset());
    await user.click(await screen.findByRole('button', { name: 'Compare languages' }));
    expect(within(screen.getByRole('dialog')).queryByRole('switch')).toBeNull();
  });
});

describe('Draft in <language> on an asset', () => {
  it('is the one button of a missing locale of a text asset, and Accept proposes the asset with that text and the call', async () => {
    const user = userEvent.setup();
    const sent = show(
      asset({ variants: [variant('en', { text: 'Write, export and share your notes.' })] }),
      {
        assistant: true,
      },
    );
    const missing = await screen.findByRole('group', { name: 'German, missing' });
    await user.click(await within(missing).findByRole('button', { name: 'Draft in German' }));
    const draft = await screen.findByText('Schreibe, exportiere und teile deine Notizen.');
    expect(draft).toHaveAttribute('lang', 'de');
    await user.click(screen.getByRole('button', { name: 'Save as German text' }));
    await waitFor(() => expect(sent.some((one) => one.method === 'PUT')).toBe(true));
    expect(sent.find((one) => one.method === 'PUT')).toEqual({
      method: 'PUT',
      path: '/api/v1/workspaces/acme/projects/APP/assets/short-description',
      body: {
        title: 'Short description',
        group: 'play',
        kind: 'text',
        note: 'German headline is one word longer.',
        flags: [],
        variants: [
          { locale: 'en', text: 'Write, export and share your notes.' },
          { locale: 'de', text: 'Schreibe, exportiere und teile deine Notizen.', draft: CALL },
        ],
      },
    });
  });

  it('is not drawn while the assistant is off, for a Reviewer, on a picture, or with no other locale that has text', async () => {
    const text = asset({ variants: [variant('en')] });
    const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
    for (const [view, options] of [
      [text, { assistant: false }],
      [text, { assistant: true, role: 'reviewer' as const }],
      [
        asset({ kind: 'image', variants: [variant('en', { fileId: testId(900), text: null })] }),
        { assistant: true },
      ],
      [asset({ variants: [variant('en', { text: null })] }), { assistant: true }],
    ] as const) {
      show(view, options);
      await screen.findByRole('heading', { name: 'Short description' });
      await settle();
      expect(screen.queryByRole('button', { name: /Draft in/ })).toBeNull();
      cleanup();
      vi.restoreAllMocks();
    }
  });

  it('a variant saved from a suggestion carries "Drafted by the assistant" under the locale’s name', async () => {
    show(asset({ variants: [variant('en'), variant('de', { draft: 'assistant' })] }));
    const figure = (await screen.findByText('German')).closest('figure')!;
    expect(within(figure).getByText('Drafted by the assistant')).toBeInTheDocument();
  });
});
