import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Gate, Listing, Me, ProjectRole } from '@turnkeel/protocol';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SessionContext, WorkspaceContext, type Session } from '@/features/session/session';
import { abilitiesIn } from '@/lib/permissions';
import { testId } from '@/testing/events';
import { GateView } from './gate-view';
import { ListingView } from './listing-view';

const WORKSPACE = testId(1);
const PROJECT = testId(2);
const stamp = { kind: 'user' as const, id: testId(10) };
const at = '2026-11-12T08:00:00.000Z';

function meAs(role: 'owner' | 'viewer', projectRoles: Record<string, ProjectRole> = {}): Me {
  return {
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
        role,
        handle: 'pat',
        projectRoles,
        view: { hiddenTabs: [], introsSeen: [], start: 'new' },
      },
    ],
  };
}

function gateOf(overrides: Partial<Gate> = {}): Gate {
  return {
    id: testId(40),
    workspaceId: WORKSPACE,
    projectId: PROJECT,
    createdAt: at,
    createdBy: stamp,
    updatedAt: at,
    updatedBy: stamp,
    key: 'asc-review',
    set: 'launch',
    area: 'App Store',
    title: 'Review status is Ready for distribution',
    body: 'Line one\nLine two',
    order: 0,
    waitsOn: { kind: 'user', id: testId(10) },
    pass: 'human',
    check: null,
    due: null,
    milestoneId: null,
    byHand: false,
    where: null,
    link: null,
    state: 'open',
    stateAt: null,
    stateBy: null,
    stateAgentId: null,
    stateQuote: null,
    evidence: [],
    heldChange: null,
    changedSincePassedAt: null,
    sourceFile: '.turnkeel/gates/store.md',
    removedAt: null,
    checkInstall: null,
    ...overrides,
  };
}

const listing: Listing = {
  id: testId(50),
  workspaceId: WORKSPACE,
  projectId: PROJECT,
  createdAt: at,
  createdBy: stamp,
  updatedAt: at,
  updatedBy: stamp,
  key: 'chrome-web-store',
  title: 'Chrome Web Store',
  store: 'chrome',
  intro: 'Fill these in.',
  groups: [{ title: 'Store listing', intro: null }],
  sourceFile: '.turnkeel/listings/chrome.md',
  removedAt: null,
  rows: [
    {
      key: 'name',
      n: 1,
      group: 'Store listing',
      label: 'Name',
      value: 'A name that is much too long',
      limit: 10,
      locale: null,
      where: 'Store listing tab',
      do: null,
      when: null,
      link: null,
      note: null,
      files: [],
      doneAt: null,
      doneBy: null,
      doneAgentId: null,
      doneQuote: null,
    },
    {
      key: 'agree',
      n: 2,
      group: 'Store listing',
      label: 'Accept the agreement',
      value: '',
      limit: null,
      locale: null,
      where: null,
      do: 'Press Accept',
      when: null,
      link: null,
      note: null,
      files: [],
      doneAt: at,
      doneBy: stamp,
      doneAgentId: null,
      doneQuote: null,
    },
  ],
};

/** The people and agents the reads name, for the lines on a person's word. */
const named = {
  people: [{ userId: testId(11), name: 'Dana', handle: 'dana' }],
  agents: [{ id: testId(50), name: 'builder', kind: 'script' as const }],
};

function show(me: Me, ui: ReactNode, who: Partial<typeof named> = {}) {
  vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const body = url.includes('/people')
      ? { people: who.people ?? [], agents: who.agents ?? [], parties: [] }
      : { people: [], agents: [], parties: [], items: [], nextBefore: null };
    return Promise.resolve(
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <SessionContext value={{ me, server: {} } as Session}>
        <WorkspaceContext
          value={{ entry: me.workspaces[0]!, slug: 'acme', abilities: abilitiesIn(me, WORKSPACE) }}
        >
          {ui}
        </WorkspaceContext>
      </SessionContext>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  vi.restoreAllMocks();
});

/** Unmounts what `show` drew, for a second view in the same test. */
function cleanupAll() {
  cleanup();
  vi.restoreAllMocks();
}

describe('the gate view (Checklist)', () => {
  it('offers Passed, Failed, Not applicable and Open to whoever may pass gates, with the current one pressed', () => {
    show(meAs('owner'), <GateView gate={gateOf()} />);
    const group = screen.getByRole('group', { name: 'State' });
    const buttons = within(group).getAllByRole('button');
    expect(buttons.map((button) => button.textContent)).toEqual([
      'Passed',
      'Failed',
      'Not applicable',
      'Open',
    ]);
    expect(within(group).getByRole('button', { name: 'Open' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(
      screen.getByText('To change this gate, edit its file and run turnkeel sync.'),
    ).toBeInTheDocument();
    expect(screen.getByText('.turnkeel/gates/store.md')).toBeInTheDocument();
  });

  it('draws no state control on a gate that only its check sets, and says when its connector has no install', () => {
    show(
      meAs('owner'),
      <GateView
        gate={gateOf({
          pass: 'check',
          check: {
            connector: 'app-store-connect',
            name: 'review-status',
            install: null,
            params: {},
          },
        })}
      />,
    );
    expect(screen.queryByRole('group', { name: 'State' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Passed' })).not.toBeInTheDocument();
    expect(screen.getByText(/Only its connector check sets the state/)).toHaveTextContent(
      'app-store-connect is not connected yet',
    );
  });

  it('a held change shows "A change from the repository waits to be confirmed" with Confirm for whoever may confirm it', () => {
    const held = gateOf({
      heldChange: { pass: 'agent', at, by: { kind: 'agent', id: testId(30) }, commit: null },
    });
    show(meAs('owner'), <GateView gate={held} />);
    const box = screen.getByRole('region', { name: 'Change waiting to be confirmed' });
    expect(box).toHaveTextContent('A change from the repository waits to be confirmed');
    expect(box).toHaveTextContent("After this change, an agent's check passes it.");
    expect(within(box).getByRole('button', { name: 'Confirm' })).toBeInTheDocument();
  });

  it('a held change of a check gate says what its check would become', () => {
    const check = {
      connector: 'app-store-connect',
      name: 'review-status',
      install: 'main',
      params: { platform: 'ios', version: '1.2' },
    };
    const held = gateOf({
      pass: 'check',
      check: { ...check, params: { platform: 'ios', version: '1.3' } },
      heldChange: {
        at,
        by: { kind: 'agent', id: testId(30) },
        commit: null,
        check,
      },
    });
    show(meAs('owner'), <GateView gate={held} />);
    expect(
      screen.getByRole('region', { name: 'Change waiting to be confirmed' }),
    ).toHaveTextContent(
      'Its check would become: app-store-connect.review-status, on the install main, platform ios, version 1.2.',
    );
  });

  it('a held move away from check says the gate would have no check', () => {
    const held = gateOf({
      heldChange: {
        pass: 'agent',
        at,
        by: { kind: 'agent', id: testId(30) },
        commit: null,
        check: null,
      },
    });
    show(meAs('owner'), <GateView gate={held} />);
    expect(
      screen.getByRole('region', { name: 'Change waiting to be confirmed' }),
    ).toHaveTextContent("After this change, an agent's check passes it. It would have no check.");
  });

  it('a Viewer gets no state control, no Confirm and no Add evidence', () => {
    const held = gateOf({
      heldChange: { remove: true, at, by: { kind: 'agent', id: testId(30) }, commit: null },
    });
    show(meAs('viewer'), <GateView gate={held} />);
    expect(screen.queryByRole('group', { name: 'State' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Confirm' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add evidence' })).not.toBeInTheDocument();
  });
});

describe('gates:pass on a person’s word (R83)', () => {
  it('a state an agent set says so, names the person, and labels the quote as the agent’s', async () => {
    show(
      meAs('owner'),
      <GateView
        gate={gateOf({
          state: 'passed',
          stateAt: at,
          stateBy: { kind: 'user', id: testId(11) },
          stateAgentId: testId(50),
          stateQuote: 'Screens are up, pass it.',
        })}
      />,
      named,
    );
    expect(await screen.findByText("Passed by builder on Dana's word")).toBeInTheDocument();
    expect(screen.getByText('As quoted by builder')).toBeInTheDocument();
    expect(screen.getByText('“Screens are up, pass it.”')).toBeInTheDocument();
  });

  it('a state a person set says nothing of a word, and the viewer’s own word reads "your"', async () => {
    show(
      meAs('owner'),
      <GateView gate={gateOf({ state: 'passed', stateAt: at, stateBy: stamp })} />,
    );
    expect(screen.queryByText(/word/)).toBeNull();
    cleanupAll();
    show(
      meAs('owner'),
      <GateView
        gate={gateOf({
          state: 'failed',
          stateAt: at,
          stateBy: stamp,
          stateAgentId: testId(50),
          stateQuote: null,
        })}
      />,
      named,
    );
    expect(await screen.findByText('Failed by builder on your word')).toBeInTheDocument();
    expect(screen.queryByText(/As quoted by/)).toBeNull();
  });

  it('a row an agent ticked names the agent and the person, never the person alone', async () => {
    const ticked: Listing = {
      ...listing,
      rows: listing.rows.map((row) =>
        row.key === 'agree'
          ? {
              ...row,
              doneBy: { kind: 'user', id: testId(11) },
              doneAgentId: testId(50),
              doneQuote: 'I accepted it.',
            }
          : row,
      ),
    };
    show(meAs('owner'), <ListingView listing={ticked} />, named);
    expect(await screen.findByText("Ticked by builder on Dana's word")).toBeInTheDocument();
    expect(screen.getByText('“I accepted it.”')).toBeInTheDocument();
  });
});

describe('a listing (Listings)', () => {
  it('shows each row with its number, its count against the limit, and Copy only for a value', () => {
    show(meAs('owner'), <ListingView listing={listing} />);
    expect(screen.getByRole('heading', { name: 'Chrome Web Store' })).toBeInTheDocument();
    expect(screen.getByLabelText('28 characters, 18 over the limit of 10')).toHaveTextContent(
      '28 / 10· 18 over',
    );
    expect(screen.getByRole('button', { name: 'Copy Name' })).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Copy Accept the agreement' }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Accept the agreement done' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Name done' })).not.toBeChecked();
  });

  it('Copy puts the exact value on the clipboard', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    show(meAs('owner'), <ListingView listing={listing} />);
    await user.click(screen.getByRole('button', { name: 'Copy Name' }));
    expect(writeText).toHaveBeenCalledWith('A name that is much too long');
    expect(await screen.findByText('Copied')).toBeInTheDocument();
  });

  it('a Viewer cannot tick a row', () => {
    show(meAs('viewer'), <ListingView listing={listing} />);
    expect(screen.getByRole('checkbox', { name: 'Name done' })).toBeDisabled();
  });
});
