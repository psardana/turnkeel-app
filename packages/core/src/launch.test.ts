import type { AgentScope, ProjectRole, Ref, WorkspaceRole } from '@turnkeel/protocol';
import { describe, expect, it } from 'vitest';
import {
  byHandGroupsOf,
  can,
  cardLookup,
  countdownTo,
  gatesByHolder,
  launchCheck,
  listingTurn,
  personPrincipal,
  turnCounts,
  turnLines,
  type AgentPrincipal,
  type CardForByHand,
  type GateForLaunch,
  type GateLineItem,
  type ListingLineItem,
  type Principal,
} from './index.js';

const ws = '11111111-1111-4111-8111-111111111111';
const p1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const today = '2026-11-12';
const viewerId = '33333333-3333-4333-8333-333333333333';
const me: Ref = { kind: 'user', id: viewerId };
const dana: Ref = { kind: 'user', id: '44444444-4444-4444-8444-444444444444' };
const bot: Ref = { kind: 'agent', id: '55555555-5555-4555-8555-555555555555' };
const apple: Ref = { kind: 'party', id: '77777777-7777-4777-8777-777777777777' };
const names: Record<string, string> = {
  [viewerId]: 'Mia',
  [dana.id]: 'Dana',
  [bot.id]: 'builder',
  [apple.id]: 'Apple',
};
const nameOf = (ref: Ref) => names[ref.id] ?? ref.id;

let made = 0;
const id = () => `00000000-0000-4000-8000-${String((made += 1)).padStart(12, '0')}`;

function person(role: WorkspaceRole | null, projectRoles: Record<string, ProjectRole> = {}) {
  return personPrincipal({
    userId: viewerId,
    memberships: [{ workspaceId: ws, role, projectRoles }],
  });
}

function agent(scopes: AgentScope[]): AgentPrincipal {
  return {
    kind: 'agent',
    agentId: bot.id,
    tokenId: '66666666-6666-4666-8666-666666666666',
    workspaceId: ws,
    scopes,
    projectIds: [p1],
    workspaceWide: false,
  };
}

function listing(fields: Partial<ListingLineItem> = {}): ListingLineItem {
  return {
    id: id(),
    projectId: p1,
    key: `listing-${made}`,
    title: `Listing ${made}`,
    store: 'chrome',
    left: 3,
    removedAt: null,
    updatedBy: { kind: 'agent', id: bot.id },
    updatedAt: `2026-11-11T10:${String(made % 60).padStart(2, '0')}:00.000Z`,
    ...fields,
  };
}

function gate(fields: Partial<GateLineItem & GateForLaunch> = {}): GateLineItem & GateForLaunch {
  return {
    id: id(),
    projectId: p1,
    key: `gate-${made}`,
    title: `Gate ${made}`,
    area: 'Store',
    pass: 'human',
    due: null,
    byHand: false,
    state: 'open',
    removedAt: null,
    waitsOn: me,
    heldChange: false,
    held: null,
    stateBy: null,
    stateAt: null,
    sourceFile: '.turnkeel/gates/store.md',
    createdAt: '2026-11-10T09:00:00.000Z',
    order: made,
    ...fields,
  };
}

describe('listingTurn', () => {
  it('waits on anyone who may mark rows until every row is marked done', () => {
    expect(listingTurn({ left: 2, removedAt: null })).toEqual({
      holder: { can: 'listing.mark' },
      reason: 'mark',
    });
    expect(listingTurn({ left: 0, removedAt: null })).toEqual({ holder: null, reason: 'none' });
    expect(listingTurn({ left: 2, removedAt: '2026-11-10T00:00:00Z' }).reason).toBe('none');
  });
});

describe('Listing and Gate lines', () => {
  const open = listing({ left: 4, store: 'appstore' });
  const finished = listing({ left: 0 });
  const removed = listing({ removedAt: '2026-11-11T00:00:00Z' });
  const mine = gate({ waitsOn: me });
  const danas = gate({ waitsOn: dana });
  const apples = gate({ waitsOn: apple, due: '2026-11-20' });
  const held = gate({
    waitsOn: dana,
    heldChange: true,
    held: {
      pass: 'agent',
      remove: false,
      by: { kind: 'agent', id: bot.id },
      at: '2026-11-11T12:00:00.000Z',
    },
  });
  const heldOnPassed = gate({
    state: 'passed',
    heldChange: true,
    held: { remove: true, by: { kind: 'agent', id: bot.id }, at: '2026-11-11T13:00:00.000Z' },
  });
  const passed = gate({ state: 'passed' });
  const input = (viewer: Principal) =>
    turnLines({
      viewer,
      workspaceId: ws,
      today,
      items: [],
      gates: [mine, danas, apples, held, heldOnPassed, passed],
      listings: [open, finished, removed],
      nameOf,
    });

  it('a listing with open rows is one line and one count, however many rows are open', () => {
    const lines = input(person('member'));
    const listingLines = lines.mine.filter((line) => line.kind === 'listing');
    expect(listingLines).toHaveLength(1);
    expect(listingLines[0]).toMatchObject({
      tab: 'launch',
      ref: { id: open.id, key: open.key },
      count: 4,
      title: open.title,
      from: { kind: 'agent', id: bot.id },
      at: open.updatedAt,
      context: { store: 'appstore' },
      turn: { holder: { can: 'listing.mark' }, reason: 'mark' },
    });
  });

  it('a Member gets their gates, the held changes they may confirm and the listings; the Launch count is those lines', () => {
    const lines = input(person('member'));
    expect(lines.mine.map((line) => line.ref.id).sort()).toEqual(
      [mine.id, held.id, heldOnPassed.id, open.id].sort(),
    );
    const heldLine = lines.mine.find((line) => line.ref.id === held.id);
    expect(heldLine?.turn).toEqual({ holder: { can: 'gate.confirm_change' }, reason: 'confirm' });
    expect(heldLine?.from).toEqual({ kind: 'agent', id: bot.id });
    expect(turnCounts(lines.mine).tabs.launch).toBe(4);
    expect(turnCounts(lines.mine).yourTurn).toBe(4);
    expect(lines.others.map((line) => line.ref.id).sort()).toEqual([danas.id, apples.id].sort());
    expect(lines.others.find((line) => line.ref.id === apples.id)?.group).toEqual({
      kind: 'party',
      holder: apple,
    });
  });

  it('a gate nobody has set names its file and when it was first synced', () => {
    const line = input(person('member')).mine.find((one) => one.ref.id === mine.id);
    expect(line?.from).toEqual({ kind: 'file', path: '.turnkeel/gates/store.md' });
    expect(line?.at).toBe(mine.createdAt);
  });

  it('a Reviewer gets gates that name them, and listings and held changes under "Anyone who may …"', () => {
    const lines = input(person('reviewer'));
    expect(lines.mine.map((line) => line.ref.id)).toEqual([mine.id]);
    const groups = lines.others.map((line) => [line.ref.id, line.group]);
    expect(groups).toContainEqual([open.id, { kind: 'anyone', action: 'listing.mark' }]);
    expect(groups).toContainEqual([
      heldOnPassed.id,
      { kind: 'anyone', action: 'gate.confirm_change' },
    ]);
    // A held change the viewer may not confirm is under the gate's own holder while it is open.
    expect(groups).toContainEqual([held.id, { kind: 'person', holder: dana }]);
    expect(turnCounts(lines.mine).tabs.launch).toBe(1);
  });

  it('a Tester gets no Gate and no Listing line, and no count', () => {
    const lines = input(person(null, { [p1]: 'tester' }));
    expect(lines).toEqual({ mine: [], others: [] });
  });

  it('an agent with gates:read gets the gates that wait on it, and listings only under "Anyone who may …"', () => {
    const own = gate({ waitsOn: bot });
    const lines = turnLines({
      viewer: agent(['gates:read']),
      workspaceId: ws,
      today,
      items: [],
      gates: [own],
      listings: [open],
      nameOf,
    });
    expect(lines.mine.map((line) => line.ref.id)).toEqual([own.id]);
    expect(lines.others.map((line) => line.group)).toEqual([
      { kind: 'anyone', action: 'listing.mark' },
    ]);
    // An agent may never mark a row, so a listing never waits on it.
    expect(
      can(agent(['gates:read', 'gates:sync']), 'listing.mark', { workspaceId: ws, projectId: p1 })
        .allowed,
    ).toBe(false);
  });

  it('an agent with no read scope for gates gets neither kind', () => {
    const lines = turnLines({
      viewer: agent(['cards:read']),
      workspaceId: ws,
      today,
      items: [],
      gates: [gate({ waitsOn: bot })],
      listings: [open],
      nameOf,
    });
    expect(lines).toEqual({ mine: [], others: [] });
  });
});

describe('countdownTo (Overview)', () => {
  it('days to the launch date, today, past, or none set', () => {
    expect(countdownTo('2026-11-24', today)).toEqual({ kind: 'days', days: 12 });
    expect(countdownTo('2026-11-13', today)).toEqual({ kind: 'days', days: 1 });
    expect(countdownTo(today, today)).toEqual({ kind: 'today' });
    expect(countdownTo('2026-11-01', today)).toEqual({ kind: 'past' });
    expect(countdownTo(null, today)).toEqual({ kind: 'none' });
    // Across a change of daylight saving time the count stays whole days: dates are UTC.
    expect(countdownTo('2027-04-01', '2027-03-01')).toEqual({ kind: 'days', days: 31 });
  });
});

describe('launchCheck', () => {
  it('"ready" when no gate is open, else X of N open; a failed gate is open, a removed one is not counted', () => {
    expect(launchCheck([gate({ state: 'passed' }), gate({ state: 'na' })])).toEqual({
      total: 2,
      open: 0,
      ready: true,
    });
    expect(
      launchCheck([
        gate({ state: 'open' }),
        gate({ state: 'failed' }),
        gate({ state: 'passed' }),
        gate({ state: 'open', removedAt: '2026-11-10T00:00:00Z' }),
      ]),
    ).toEqual({ total: 3, open: 2, ready: false });
  });

  it('a gate whose removal is held still counts', () => {
    const held = gate({
      heldChange: true,
      held: { remove: true, by: { kind: 'agent', id: bot.id }, at: '2026-11-11T00:00:00Z' },
    });
    expect(launchCheck([held])).toEqual({ total: 1, open: 1, ready: false });
  });
});

describe('gatesByHolder (Overview)', () => {
  it('one entry per holder with what is open for them, parties first, then people, agents and confirmers', () => {
    const a = gate({ waitsOn: bot });
    const b = gate({ waitsOn: dana });
    const c = gate({ waitsOn: apple });
    const d = gate({ waitsOn: me });
    const e = gate({ waitsOn: dana, heldChange: true });
    const passed = gate({ waitsOn: apple, state: 'passed' });
    const entries = gatesByHolder([a, b, c, d, e, passed], nameOf);
    expect(entries.map((entry) => [entry.holder, entry.gates.map((one) => one.id)])).toEqual([
      [apple, [c.id]],
      [dana, [b.id, e.id]],
      [me, [d.id]],
      [bot, [a.id]],
      [{ can: 'gate.confirm_change' }, [e.id]],
    ]);
  });
});

describe('byHandGroupsOf (By hand)', () => {
  let number = 100;
  function card(fields: Partial<CardForByHand> = {}): CardForByHand {
    number += 1;
    return {
      id: id(),
      projectId: p1,
      number,
      key: `APP-${number}`,
      title: `Card ${number}`,
      column: 'todo',
      rank: 'V',
      owner: me,
      waitingFor: null,
      blockedBy: [],
      doneAt: null,
      archivedAt: null,
      byHand: true,
      ...fields,
    };
  }

  it('puts each item in the first group that fits: waiting, on a date, do now', () => {
    const blocker = card({ byHand: false, owner: dana, key: 'APP-1' });
    const party = card({ waitingFor: { partyId: apple.id, until: null } });
    const partyOwned = card({ owner: apple });
    const blocked = card({ blockedBy: [blocker.id] });
    const blockedAndDated = card({
      blockedBy: [blocker.id],
      waitingFor: { partyId: null, until: '2026-11-20' },
    });
    const dated = card({ waitingFor: { partyId: null, until: '2026-11-20' } });
    const datedPast = card({ waitingFor: { partyId: null, until: '2026-11-01' } });
    const plain = card();
    const notByHand = card({ byHand: false });
    const done = card({ doneAt: '2026-11-10T00:00:00Z', column: 'done' });
    const cards = [
      blocker,
      party,
      partyOwned,
      blocked,
      blockedAndDated,
      dated,
      datedPast,
      plain,
      notByHand,
      done,
    ];

    const gateDue = gate({ byHand: true, due: '2026-11-18' });
    const gateNow = gate({ byHand: true });
    const gateParty = gate({ byHand: true, waitsOn: apple });
    const gateAgent = gate({ byHand: true, waitsOn: bot });
    const gatePassed = gate({ byHand: true, state: 'passed' });
    const gateNotByHand = gate();
    const gateCheck = gate({ byHand: true, pass: 'check' });

    const groups = byHandGroupsOf({
      today,
      cards,
      gates: [gateDue, gateNow, gateParty, gateAgent, gatePassed, gateNotByHand, gateCheck],
      listings: [
        { id: id(), key: 'chrome', title: 'Chrome Web Store', store: 'chrome', left: 2 },
        { id: id(), key: 'done', title: 'All done', store: 'other', left: 0 },
      ],
      lookup: cardLookup(cards),
    });
    const ids = (group: string) =>
      groups.find((one) => one.group === group)?.items.map((one) => one.id) ?? [];
    expect(groups.map((one) => one.group)).toEqual(['now', 'date', 'waiting']);
    expect(new Set(ids('waiting'))).toEqual(
      new Set([party.id, partyOwned.id, blocked.id, blockedAndDated.id]),
    );
    expect(ids('date')).toEqual([datedPast.id, gateDue.id, dated.id]);
    const now = groups.find((one) => one.group === 'now')?.items ?? [];
    expect(now.map((one) => one.kind)).toEqual(['card', 'gate', 'gate', 'listing']);
    expect(now.find((one) => one.kind === 'card')?.id).toBe(plain.id);
    // A gate that only its check sets is listed, without Done (the page leaves Done out).
    expect(
      now
        .filter((one) => one.kind === 'gate')
        .map((one) => one.id)
        .sort(),
    ).toEqual([gateNow.id, gateCheck.id].sort());
    const blockedItem = groups
      .find((one) => one.group === 'waiting')
      ?.items.find((one) => one.id === blocked.id);
    expect(blockedItem).toMatchObject({ kind: 'card', blockedBy: 'APP-1', waitingOn: dana });
  });
});
