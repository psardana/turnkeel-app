import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { LaunchAnswer, Me } from '@turnkeel/protocol';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionContext, WorkspaceContext, type Session } from '@/features/session/session';
import { abilitiesIn } from '@/lib/permissions';
import { testId } from '@/testing/events';
import { postView } from '@/testing/review';
import { ByHandView } from './launch-page';

/*
 * By hand's Done and Undo: Done is the gate's ordinary write, the
 * toast offers Undo for ten seconds, and Undo is the write that puts the gate back, never
 * Done again. The toast is caught here, so what it was given is what is checked.
 */

const toasts = vi.hoisted(() => ({
  shown: [] as {
    text: string;
    options: { duration?: number; action?: { label: string; onClick: () => void } };
  }[],
}));

vi.mock('sonner', () => {
  const toast = Object.assign(
    (text: string, options: (typeof toasts.shown)[number]['options'] = {}) => {
      toasts.shown.push({ text, options });
    },
    { success: vi.fn(), error: vi.fn(), message: vi.fn(), dismiss: vi.fn() },
  );
  return { toast, Toaster: () => null };
});

const WORKSPACE = testId(1);
const PROJECT = testId(2);
const GATE = testId(40);
const POST = testId(400);
const stamp = { kind: 'user' as const, id: testId(10) };
const at = '2026-11-12T08:00:00.000Z';

const me: Me = {
  user: {
    id: testId(10),
    name: 'Pat',
    email: 'pat@example.com',
    emailVerified: true,
    createdAt: at,
  },
  local: true,
  canCreateWorkspace: false,
  workspaces: [
    {
      workspace: {
        id: WORKSPACE,
        workspaceId: WORKSPACE,
        createdAt: at,
        createdBy: stamp,
        updatedAt: at,
        updatedBy: stamp,
        name: 'Acme',
        slug: 'acme',
        baseCurrency: 'USD',
        timeZone: 'UTC',
        planning: { recurring: true, timeTracking: true, gantt: true, savedViews: true },
        tabsOff: [],
        tabsKeptAt: null,
        demo: false,
        deletedAt: null,
      },
      role: 'owner',
      handle: 'pat',
      projectRoles: {},
      view: { hiddenTabs: [], introsSeen: [], start: 'new' },
    },
  ],
};

const answer: LaunchAnswer = {
  today: '2026-11-12',
  now: at,
  launchDate: null,
  countdown: { kind: 'none' },
  check: { total: 1, open: 1, ready: false, runs: [] },
  holders: [],
  byHand: [
    {
      group: 'now',
      items: [
        {
          kind: 'gate',
          id: GATE,
          key: 'privacy',
          title: 'Privacy form',
          state: 'failed',
          pass: 'human',
          date: null,
        },
      ],
    },
    {
      group: 'date',
      items: [
        {
          kind: 'post',
          id: POST,
          title: 'Export any note as a PDF',
          channel: 'X',
          rev: 3,
          scheduledAt: null,
          plannedAt: '2026-12-02',
          date: '2026-12-02',
          manual: true,
        },
      ],
    },
    { group: 'waiting', items: [] },
  ],
};

const gateBody = {
  id: GATE,
  workspaceId: WORKSPACE,
  projectId: PROJECT,
  createdAt: at,
  createdBy: stamp,
  updatedAt: at,
  updatedBy: stamp,
  key: 'privacy',
  set: 'launch',
  area: 'Store',
  title: 'Privacy form',
  body: '',
  order: 0,
  waitsOn: stamp,
  pass: 'human',
  check: null,
  due: null,
  milestoneId: null,
  byHand: true,
  where: null,
  link: null,
  state: 'passed',
  stateAt: at,
  stateBy: stamp,
  stateAgentId: null,
  stateQuote: null,
  evidence: [],
  heldChange: null,
  changedSincePassedAt: null,
  sourceFile: '.turnkeel/gates/store.md',
  removedAt: null,
  checkInstall: null,
};

/** Every write the page made: its method, its path and its body. */
let writes: { method: string; path: string; body: unknown }[] = [];

beforeEach(() => {
  toasts.shown = [];
  writes = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    const href = input instanceof Request ? input.url : input.toString();
    const url = new URL(href, 'http://localhost');
    const method = (init?.method ?? 'GET').toUpperCase();
    if (method !== 'GET') {
      writes.push({
        method,
        path: url.pathname,
        body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : null,
      });
    }
    const body = url.pathname.endsWith('/launch')
      ? answer
      : url.pathname.endsWith('/state')
        ? gateBody
        : url.pathname.startsWith('/api/v1/posts/')
          ? postView({
              status: url.pathname.endsWith('/posted') ? 'posted' : 'approved',
              manual: true,
            })
          : url.pathname.endsWith('/people')
            ? { people: [], agents: [], parties: [] }
            : { items: [] };
    return Promise.resolve(
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

function show() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <SessionContext value={{ me, server: {} } as Session}>
        <WorkspaceContext
          value={{ entry: me.workspaces[0]!, slug: 'acme', abilities: abilitiesIn(me, WORKSPACE) }}
        >
          <ByHandView project={{ id: PROJECT, key: 'APP', slug: 'app' }} go={() => undefined} />
        </WorkspaceContext>
      </SessionContext>
    </QueryClientProvider>,
  );
}

describe('By hand', () => {
  it('draws the three groups with their head rows, an empty one with "Nothing here."', async () => {
    show();
    for (const name of ['Do now', 'On a date', 'Waiting on someone else']) {
      expect(await screen.findByRole('heading', { name: new RegExp(name) })).toBeInTheDocument();
    }
    const waiting = screen.getByRole('region', { name: /Waiting on someone else/ });
    expect(within(waiting).getByText('Nothing here.')).toBeInTheDocument();
  });

  it('Done sets the gate to Passed; the toast offers Undo for ten seconds, which sets back the state it had', async () => {
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByRole('button', { name: 'Done: Privacy form' }));
    await waitFor(() => expect(toasts.shown).toHaveLength(1));
    expect(writes).toEqual([
      { method: 'POST', path: `/api/v1/gates/${GATE}/state`, body: { state: 'passed' } },
    ]);
    const [shown] = toasts.shown;
    expect(shown?.text).toBe('Done: Privacy form.');
    expect(shown?.options.duration).toBe(10_000);
    expect(shown?.options.action?.label).toBe('Undo');
    shown?.options.action?.onClick();
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[1]).toEqual({
      method: 'POST',
      path: `/api/v1/gates/${GATE}/state`,
      body: { state: 'failed' },
    });
  });

  it('a post row has its kind label and title; Done is Mark posted, and Undo for ten seconds is its unpost', async () => {
    const user = userEvent.setup();
    show();
    const date = await screen.findByRole('region', { name: /On a date/ });
    expect(within(date).getByText('Post')).toBeInTheDocument();
    expect(
      within(date).getByRole('link', { name: 'Export any note as a PDF' }),
    ).toBeInTheDocument();
    expect(within(date).getByText('Projected')).toBeInTheDocument();
    await user.click(within(date).getByRole('button', { name: 'Done: Export any note as a PDF' }));
    await waitFor(() => expect(toasts.shown).toHaveLength(1));
    expect(writes).toEqual([{ method: 'POST', path: `/api/v1/posts/${POST}/posted`, body: {} }]);
    const [shown] = toasts.shown;
    expect(shown?.options.duration).toBe(10_000);
    expect(shown?.options.action?.label).toBe('Undo');
    shown?.options.action?.onClick();
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[1]).toEqual({ method: 'POST', path: `/api/v1/posts/${POST}/unpost`, body: {} });
  });
});
