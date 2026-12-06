import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import type {
  AgentSession,
  AgentToken,
  AgentWithTokens,
  Me,
  People,
  SessionList,
  TurnLine,
} from '@turnkeel/protocol';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { SessionContext, WorkspaceContext, type Session } from '@/features/session/session';
import { ListLine } from '@/features/turn/turn-page';
import { expiryOf } from '@/lib/agents';
import { namesOf } from '@/lib/holders';
import { abilitiesIn } from '@/lib/permissions';
import { testId } from '@/testing/events';
import { AgentsPage } from './agents-page';
import { TokensPage } from './tokens-page';

const WORKSPACE = testId(1);
const PROJECT = testId(2);
const AGENT = testId(30);
const stamp = { kind: 'user' as const, id: testId(10) };

const me: Me = {
  user: {
    id: testId(10),
    name: 'Pat',
    email: 'pat@example.com',
    emailVerified: true,
    createdAt: '2026-11-11T09:00:00.000Z',
  },
  local: true,
  canCreateWorkspace: false,
  workspaces: [
    {
      workspace: {
        id: WORKSPACE,
        workspaceId: WORKSPACE,
        createdAt: '2026-11-11T09:00:00.000Z',
        createdBy: stamp,
        updatedAt: '2026-11-11T09:00:00.000Z',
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

const people: People = {
  people: [{ userId: testId(10), name: 'Pat', handle: 'pat' }],
  agents: [{ id: AGENT, name: 'claude', kind: 'claude-code' }],
  parties: [],
};

function sessionOf(n: number, overrides: Partial<AgentSession> = {}): AgentSession {
  return {
    id: testId(100 + n),
    workspaceId: WORKSPACE,
    createdAt: '2026-11-12T08:00:00.000Z',
    createdBy: stamp,
    updatedAt: '2026-11-12T08:00:00.000Z',
    updatedBy: stamp,
    agentId: AGENT,
    projectId: PROJECT,
    tool: 'claude-code',
    externalId: `external-${n}`,
    title: `Session ${n}`,
    titleIsDefault: false,
    state: 'needs_you',
    line: 'Needs your permission to continue',
    needsKind: 'permission',
    needs: 'Needs your permission to continue',
    lastEventAt: '2026-11-12T08:30:00.000Z',
    startedAt: '2026-11-12T08:00:00.000Z',
    endedAt: null,
    openToolCalls: 0,
    pr: null,
    linked: null,
    ...overrides,
  };
}

function listOf(items: AgentSession[], overrides: Partial<SessionList> = {}): SessionList {
  return {
    items,
    lastEventAt: items[0]?.lastEventAt ?? null,
    refusedLastHour: 0,
    now: '2026-11-12T08:31:00.000Z',
    nextAfter: null,
    ...overrides,
  };
}

/** The address a request went to, as `api` sends a string. */
const urlOf = (input: RequestInfo | URL) =>
  new URL(
    typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
    'http://localhost',
  );

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });

/** Answers the reads the pages make; `sessions` by the `after` it was asked for. */
function serve(answers: { sessions?: Record<string, SessionList>; agents?: AgentWithTokens[] }) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
    const url = urlOf(input);
    if (url.pathname.endsWith('/sessions')) {
      return Promise.resolve(json(answers.sessions?.[url.searchParams.get('after') ?? ''] ?? {}));
    }
    if (url.pathname.endsWith('/people')) return Promise.resolve(json(people));
    if (url.pathname.endsWith('/agents')) return Promise.resolve(json(answers.agents ?? []));
    if (url.pathname.endsWith('/members')) return Promise.resolve(json([]));
    if (url.pathname.endsWith('/projects')) return Promise.resolve(json([]));
    return Promise.resolve(new Response(null, { status: 404 }));
  });
}

async function renderAt(path: string, ui: ReactNode, viewer: Me = me) {
  vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRootRoute({ component: () => <Outlet /> });
  const page = createRoute({ getParentRoute: () => root, path: '$', component: () => ui });
  const router = createRouter({
    routeTree: root.addChildren([page]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  render(
    <QueryClientProvider client={client}>
      <SessionContext value={{ me: viewer, server: {} } as Session}>
        <WorkspaceContext
          value={{
            entry: viewer.workspaces[0]!,
            slug: 'acme',
            abilities: abilitiesIn(viewer, WORKSPACE),
          }}
        >
          <RouterProvider router={router} />
        </WorkspaceContext>
      </SessionContext>
    </QueryClientProvider>,
  );
  await router.load();
}

// The viewer is in India, five and a half hours ahead of UTC, and the server in UTC.
const zone = process.env.TZ;
beforeAll(() => {
  process.env.TZ = 'Asia/Kolkata';
});
afterAll(() => {
  process.env.TZ = zone;
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the Agents tab', () => {
  it('names each Dismiss by the agent and the linked key, or the start time with seconds', async () => {
    serve({
      sessions: {
        '': listOf([
          sessionOf(1, { linked: { kind: 'card', id: testId(50), key: 'APP-12' } }),
          sessionOf(2, { startedAt: '2026-11-12T08:33:22.000Z' }),
        ]),
      },
    });
    await renderAt('/w/acme/settings/sessions', <AgentsPage />);
    expect(
      await screen.findByRole('button', { name: "Dismiss claude's session on APP-12" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: "Dismiss claude's session started 14:03:22" }),
    ).toBeInTheDocument();
  });

  it('writes a default title from the agent’s name and the start in the viewer’s time zone', async () => {
    serve({
      sessions: {
        '': listOf([
          sessionOf(1, {
            title: 'claude, started 2026-11-12 08:33 UTC',
            titleIsDefault: true,
            startedAt: '2026-11-12T08:33:22.000Z',
          }),
        ]),
      },
    });
    await renderAt('/w/acme/settings/sessions', <AgentsPage />);
    expect(
      await screen.findByRole('heading', { name: 'claude, started 12 Nov, 14:03' }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/UTC/)).not.toBeInTheDocument();
  });

  it('counts "ago" and the 10-minute warning from the server’s time, not the device’s', async () => {
    // The device is 30 minutes behind the server.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-12T10:00:00.000Z'));
    serve({
      sessions: {
        '': listOf(
          [
            sessionOf(1, {
              state: 'working',
              needs: null,
              lastEventAt: '2026-11-12T10:15:00.000Z',
            }),
          ],
          { now: '2026-11-12T10:30:00.000Z' },
        ),
      },
    });
    await renderAt('/w/acme/settings/sessions', <AgentsPage />);
    expect(await screen.findByText('Reported 15 min ago')).toBeInTheDocument();
    expect(screen.getByText(/No event has arrived for 10 minutes/)).toBeInTheDocument();
  });

  it('links a linked card to the card open on the Board', async () => {
    serve({
      sessions: {
        '': listOf([sessionOf(1, { linked: { kind: 'card', id: testId(50), key: 'APP-12' } })]),
      },
    });
    await renderAt('/w/acme/settings/sessions', <AgentsPage />);
    const link = await screen.findByRole('link', { name: 'Card APP-12' });
    expect(link).toHaveAttribute('href', '/w/acme/board?project=APP&card=APP-12');
  });

  it('shows the pull request as a link to it, with its CI state in words', async () => {
    serve({
      sessions: {
        '': listOf([
          sessionOf(1, {
            pr: { url: 'https://github.com/acme/app/pull/41', number: 41, ci: 'passing' },
          }),
          sessionOf(2, {
            pr: { url: 'https://github.com/acme/app/pull/42', number: 42, ci: 'failing' },
          }),
          sessionOf(3, {
            pr: { url: 'https://github.com/acme/app/pull/43', number: 43, ci: 'running' },
          }),
          sessionOf(4, { pr: { url: 'https://github.com/acme/app/pull/44', number: 44 } }),
        ]),
      },
    });
    await renderAt('/w/acme/settings/sessions', <AgentsPage />);
    const link = await screen.findByRole('link', { name: 'Pull request #41' });
    expect(link).toHaveAttribute('href', 'https://github.com/acme/app/pull/41');
    expect(link).toHaveAttribute('rel', expect.stringContaining('noopener'));
    const row = (n: number) =>
      screen.getByRole('heading', { name: `Session ${n}` }).closest('article')!;
    expect(within(row(1)).getByText('CI passing')).toBeInTheDocument();
    expect(within(row(2)).getByText('CI failing')).toBeInTheDocument();
    expect(within(row(3)).getByText('CI running')).toBeInTheDocument();
    // Without a CI state the row shows the pull request alone.
    expect(within(row(4)).getByRole('link', { name: 'Pull request #44' })).toBeInTheDocument();
    expect(within(row(4)).queryByText(/^CI /)).not.toBeInTheDocument();
  });

  it('reads the next page of sessions with Show more', async () => {
    const user = userEvent.setup();
    const fetch = serve({
      sessions: {
        '': listOf([sessionOf(1)], { nextAfter: 'page-2' }),
        'page-2': listOf([sessionOf(2, { title: 'An older session' })]),
      },
    });
    await renderAt('/w/acme/settings/sessions', <AgentsPage />);
    await screen.findByRole('heading', { name: 'Session 1' });
    expect(screen.queryByRole('heading', { name: 'An older session' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Show more' }));
    expect(await screen.findByRole('heading', { name: 'An older session' })).toBeInTheDocument();
    const asked = fetch.mock.calls.map(([input]) => urlOf(input));
    expect(
      asked.some(
        (url) =>
          url.pathname.endsWith('/sessions') &&
          url.searchParams.get('after') === 'page-2' &&
          url.searchParams.get('limit') === '100',
      ),
    ).toBe(true);
    expect(screen.queryByRole('button', { name: 'Show more' })).not.toBeInTheDocument();
  });
});

describe('Agents and tokens', () => {
  it('divides token rows by hairlines, with no box', async () => {
    serve({
      agents: [
        {
          agent: {
            id: AGENT,
            workspaceId: WORKSPACE,
            createdAt: '2026-11-11T09:00:00.000Z',
            createdBy: stamp,
            updatedAt: '2026-11-11T09:00:00.000Z',
            updatedBy: stamp,
            name: 'claude',
            kind: 'claude-code',
            ownerUserId: testId(10),
            disabledAt: null,
          },
          tokens: ['Hooks', 'CI'].map((name, index) => ({
            id: testId(60 + index),
            workspaceId: WORKSPACE,
            createdAt: '2026-11-11T09:00:00.000Z',
            createdBy: stamp,
            updatedAt: '2026-11-11T09:00:00.000Z',
            updatedBy: stamp,
            agentId: AGENT,
            name,
            prefix: `tk_${index}`,
            scopes: ['sessions:write'],
            projectIds: [PROJECT],
            workspaceWide: false,
            expiresAt: null,
            revokedAt: null,
            lastUsedAt: null,
            spendCap: null,
            preset: null,
          })),
        },
      ],
    });
    await renderAt('/w/acme/settings/agents', <TokensPage />);
    const tokens = await screen.findByRole('list', { name: 'Tokens of claude' });
    const rows = within(tokens).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row).toHaveClass('border-b');
      expect(row.className).not.toMatch(/rounded|bg-/);
    }
  });

  it('"Acts on your word" is its own group of switches, off, and only an Owner turns one on', async () => {
    const agent: AgentWithTokens = {
      agent: {
        id: AGENT,
        workspaceId: WORKSPACE,
        createdAt: '2026-11-11T09:00:00.000Z',
        createdBy: stamp,
        updatedAt: '2026-11-11T09:00:00.000Z',
        updatedBy: stamp,
        name: 'claude',
        kind: 'claude-code',
        ownerUserId: testId(10),
        disabledAt: null,
      },
      tokens: [],
    };
    // The switch measures its knob.
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    const user = userEvent.setup();
    for (const role of ['owner', 'admin'] as const) {
      const viewer: Me = { ...me, workspaces: [{ ...me.workspaces[0]!, role }] };
      serve({ agents: [agent] });
      await renderAt('/w/acme/settings/agents', <TokensPage />, viewer);
      await user.click(await screen.findByRole('button', { name: 'New token for claude' }));
      const dialog = await screen.findByRole('dialog');
      await user.click(within(dialog).getByRole('button', { name: 'Advanced: every scope' }));
      // The scopes grid holds the standard scopes only: decisions:decide is not a checkbox.
      expect(within(dialog).queryByRole('checkbox', { name: /decisions:decide/ })).toBeNull();
      expect(within(dialog).getByRole('checkbox', { name: /decisions:propose/ })).not.toBeChecked();
      const group = within(dialog).getByRole('group', { name: 'Acts on your word' });
      const toggle = within(group).getByRole('switch', { name: /decisions:decide/ });
      expect(toggle).not.toBeChecked();
      expect(
        within(group).getByText(/on that person's word/, { exact: false }),
      ).toBeInTheDocument();
      if (role === 'owner') {
        expect(toggle).toBeEnabled();
        await user.click(toggle);
        expect(toggle).toBeChecked();
      } else {
        expect(toggle).toBeDisabled();
        expect(within(group).getByText('Only an Owner can give these.')).toBeInTheDocument();
      }
      cleanup();
    }
    vi.unstubAllGlobals();
  });

  it('ends a token on the last moment of the chosen day in the viewer’s time zone', () => {
    // 23:59:59.999 in India is 18:29:59.999 in UTC.
    expect(expiryOf('2026-12-01')).toBe('2026-12-01T18:29:59.999Z');
  });
});

describe('a Session line in Your turn', () => {
  const line: TurnLine = {
    kind: 'session',
    tab: 'agents',
    projectId: PROJECT,
    ref: { id: testId(101) },
    turn: { holder: stamp, reason: 'owner' },
    count: 1,
    title: 'claude, started 2026-11-12 08:33 UTC',
    from: { kind: 'agent', id: AGENT },
    at: '2026-11-12T08:40:00.000Z',
    context: {
      state: 'needs_you',
      needs: 'Needs your permission to continue',
      line: 'Needs your permission to continue',
      tool: 'codex',
      startedAt: '2026-11-12T08:33:22.000Z',
      titleIsDefault: true,
      linked: null,
    },
  };

  it('shows the agent’s tool after its name, and the default title in the viewer’s time zone', async () => {
    await renderAt(
      '/w/acme/turn',
      <ul>
        <ListLine
          line={line}
          form="full"
          viewer={stamp}
          names={namesOf(people)}
          onChoose={() => undefined}
          href={(item) => `/w/acme/turn?item=${item}`}
          selected={false}
        />
      </ul>,
    );
    const link = await screen.findByRole('link');
    expect(link).toHaveTextContent('Codex');
    expect(link).toHaveTextContent('claude, started 12 Nov, 14:03');
    expect(link).not.toHaveTextContent('UTC');
  });
});
