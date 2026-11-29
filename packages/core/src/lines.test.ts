import type { AgentScope, ProjectRole, Ref, TurnLine, WorkspaceRole } from '@turnkeel/protocol';
import { describe, expect, it } from 'vitest';
import {
  can,
  canReadTurn,
  cardLookup,
  cardTurn,
  firstLineOf,
  othersGroups,
  pageOfLines,
  personPrincipal,
  sameRef,
  turnCounts,
  turnLines,
  type AgentPrincipal,
  type CardForLine,
  type EpicLineItem,
  type LineItem,
  type Principal,
  type ReleaseLineItem,
} from './index.js';

const ws = '11111111-1111-4111-8111-111111111111';
const p1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const p2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const today = '2026-11-11';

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
function card(fields: Partial<CardForLine> = {}): CardForLine {
  made += 1;
  return {
    id: `00000000-0000-4000-8000-${String(made).padStart(12, '0')}`,
    projectId: p1,
    number: made,
    key: `APP-${made}`,
    title: `Card ${made}`,
    column: 'todo',
    rank: 'V',
    owner: null,
    waitingFor: null,
    blockedBy: [],
    doneAt: null,
    archivedAt: null,
    updatedAt: `2026-11-10T10:${String(made % 60).padStart(2, '0')}:00.000Z`,
    updatedBy: { kind: 'user', id: dana.id },
    ...fields,
  };
}

const item = (one: CardForLine, newestStatus: LineItem['newestStatus'] = null): LineItem => ({
  kind: 'card',
  card: one,
  newestStatus,
});

function person(role: WorkspaceRole | null, projectRoles: Record<string, ProjectRole> = {}) {
  return personPrincipal({
    userId: viewerId,
    memberships: [{ workspaceId: ws, role, projectRoles }],
  });
}

function agent(scopes: AgentScope[], projectIds = [p1]): AgentPrincipal {
  return {
    kind: 'agent',
    agentId: bot.id,
    tokenId: '66666666-6666-4666-8666-666666666666',
    workspaceId: ws,
    scopes,
    projectIds,
    workspaceWide: false,
  };
}

/**
 * A project with a card in every state there is, and a second project, so that every
 * row of the card table, every group of Waiting on others and every reach is met.
 * The viewer is Mia when a person looks, and the agent `builder` when a token does.
 */
function everyState(viewer: Ref) {
  const mine = card({ owner: viewer, column: 'doing' });
  const mineToo = card({ owner: viewer });
  const blocker = card({ owner: viewer, rank: 'B' });
  const behindMine = card({ owner: dana, blockedBy: [blocker.id] });
  const behindMineChain = card({ owner: viewer, blockedBy: [behindMine.id] });
  const danas = card({ owner: dana });
  const behindDana = card({ owner: viewer, blockedBy: [danas.id] });
  const bots = card({ owner: bot });
  const behindBot = card({ owner: dana, blockedBy: [bots.id] });
  const parties = card({ owner: viewer, waitingFor: { partyId: apple.id, until: null } });
  const partyOwned = card({ owner: apple });
  const dated = card({ owner: viewer, waitingFor: { partyId: null, until: '2026-11-20' } });
  const dueToday = card({ owner: viewer, waitingFor: { partyId: null, until: today } });
  const unassigned = card();
  const behindNobody = card({ owner: viewer, blockedBy: [unassigned.id] });
  const done = card({ owner: viewer, column: 'done', doneAt: '2026-11-09T09:00:00Z' });
  const archived = card({ owner: viewer, archivedAt: '2026-11-09T09:00:00Z' });
  const elsewhere = card({ owner: viewer, projectId: p2, key: 'WEB-1' });
  const elsewhereBlocked = card({ owner: dana, projectId: p2, key: 'WEB-2' });
  const behindElsewhere = card({ owner: viewer, projectId: p2, blockedBy: [elsewhere.id] });

  const cards = [
    mine,
    mineToo,
    blocker,
    behindMine,
    behindMineChain,
    danas,
    behindDana,
    bots,
    behindBot,
    parties,
    partyOwned,
    dated,
    dueToday,
    unassigned,
    behindNobody,
    done,
    archived,
    elsewhere,
    elsewhereBlocked,
    behindElsewhere,
  ];
  const items = cards.map((one, index) =>
    item(
      one,
      index % 3 === 0
        ? { at: `2026-11-10T12:${String(index).padStart(2, '0')}:00.000Z`, by: dana, text: 'Sent' }
        : null,
    ),
  );
  return {
    items,
    cards: { mine, mineToo, blocker, behindMine, behindMineChain, behindDana },
  };
}

/** The ref of a principal that sees lines. */
const refOf = (principal: Principal): Ref =>
  principal.kind === 'agent' ? { kind: 'agent', id: principal.agentId } : me;

const viewers: [string, Principal][] = [
  ['an Owner', person('owner')],
  ['an Admin', person('admin')],
  ['a Member', person('member')],
  ['a Reviewer', person('reviewer')],
  ['a Viewer', person('viewer')],
  ['a Member of one project only', person(null, { [p1]: 'member' })],
  ['a Viewer who is a Tester in one project', person('viewer', { [p1]: 'tester' })],
  ['a Tester', person(null, { [p1]: 'tester' })],
  ['an agent with cards:read', agent(['cards:read'])],
  [
    'an agent with cards:read and gates:read on two projects',
    agent(['cards:read', 'gates:read'], [p1, p2]),
  ],
  ['an agent with gates:read only', agent(['gates:read'])],
];

describe('turnLines: lines and counts agree', () => {
  it.each(viewers)('lines and counts agree, for %s', (_name, viewer) => {
    const viewerRef = refOf(viewer);
    const { items } = everyState(viewerRef);
    const lines = turnLines({ viewer, workspaceId: ws, today, items, nameOf });
    const mayRead = (projectId: string) =>
      can(viewer, 'card.read', { workspaceId: ws, projectId }).allowed;
    const lookup = cardLookup(
      items.map((one) => one.card),
      (one) => mayRead(one.projectId),
    );

    const ids = (list: readonly TurnLine[]) => list.map((line) => line.ref.id);
    const mineIds = new Set(ids(lines.mine));
    const otherIds = new Set(ids(lines.others));

    // No item is in both lists, and every line stands for one card.
    for (const id of mineIds) expect(otherIds.has(id)).toBe(false);
    expect(mineIds.size).toBe(lines.mine.length);
    expect(otherIds.size).toBe(lines.others.length);

    for (const { card: one } of items) {
      const readable = mayRead(one.projectId);
      const turn = cardTurn(one, today, lookup);
      const holdsIt =
        turn.holder !== null && !('can' in turn.holder) && !Array.isArray(turn.holder)
          ? sameRef(turn.holder, viewerRef)
          : false;
      if (!readable) {
        // R27: an item the viewer may not read is in neither list.
        expect(mineIds.has(one.id) || otherIds.has(one.id), one.key).toBe(false);
        continue;
      }
      if (turn.reason === 'none') {
        expect(mineIds.has(one.id) || otherIds.has(one.id), one.key).toBe(false);
        continue;
      }
      // Every line that waits on the viewer stands for an item that waits on the viewer
      // by turn(). The only such items in no such line are cards with an open blocker,
      // which are always in the other list.
      if (holdsIt && turn.reason !== 'blocked') expect(mineIds.has(one.id), one.key).toBe(true);
      else expect(mineIds.has(one.id), one.key).toBe(false);
      if (holdsIt && turn.reason === 'blocked') {
        const peopleRead = can(viewer, 'people.read', {
          workspaceId: ws,
          projectId: one.projectId,
        }).allowed;
        expect(otherIds.has(one.id), one.key).toBe(peopleRead);
      }
    }

    // The count of Your turn is the number of those lines, and each tab's count is
    // what its lines add up to.
    const counts = turnCounts(lines.mine);
    expect(counts.yourTurn).toBe(lines.mine.length);
    const byTab = {
      board: 0,
      agents: 0,
      launch: 0,
      testing: 0,
      review: 0,
      decisions: 0,
      inbox: 0,
      money: 0,
      releases: 0,
    };
    for (const line of lines.mine) byTab[line.tab] += line.tab === 'testing' ? line.count : 1;
    expect(counts.tabs).toEqual(byTab);
    // These lines hold cards alone, so the Board count is the cards with reason owner and the
    // viewer as holder.
    expect(counts.tabs.board).toBe(
      lines.mine.filter((line) => line.turn.reason === 'owner').length,
    );
  });

  it("a card blocked by the viewer's own open card is in Waiting and is not counted", () => {
    const viewer = person('member');
    const { items, cards } = everyState(me);
    const lines = turnLines({ viewer, workspaceId: ws, today, items, nameOf });
    const counts = turnCounts(lines.mine);

    // The blocker is the viewer's own card, and it is the line that waits.
    expect(lines.mine.map((line) => line.ref.id)).toContain(cards.blocker.id);
    // The cards behind it are not lines that wait on the viewer and are not counted…
    for (const behind of [cards.behindMine, cards.behindMineChain]) {
      expect(lines.mine.map((line) => line.ref.id)).not.toContain(behind.id);
      // …they are in Waiting on others, under Behind your own turn.
      const line = lines.others.find((other) => other.ref.id === behind.id);
      expect(line?.group).toEqual({ kind: 'behind_you' });
      expect(line?.turn).toMatchObject({ holder: me, reason: 'blocked' });
    }
    expect(counts.tabs.board).toBe(lines.mine.length);
    expect(counts.yourTurn).toBe(lines.mine.length);
  });

  it('a Tester gets no Card line and no count, and an empty other list', () => {
    const lines = turnLines({
      viewer: person(null, { [p1]: 'tester' }),
      workspaceId: ws,
      today,
      items: everyState(me).items,
    });
    expect(lines).toEqual({ mine: [], others: [] });
    expect(turnCounts(lines.mine).yourTurn).toBe(0);
  });

  it('a person with a role in one project gets only that project', () => {
    const lines = turnLines({
      viewer: person(null, { [p2]: 'member' }),
      workspaceId: ws,
      today,
      items: everyState(me).items,
    });
    for (const line of [...lines.mine, ...lines.others]) expect(line.projectId).toBe(p2);
    expect(lines.mine.length).toBeGreaterThan(0);
  });

  it('an agent gets the cards it waits on in its projects, and none with no read scope for cards', () => {
    const items = everyState(bot).items;
    const reader = turnLines({ viewer: agent(['cards:read']), workspaceId: ws, today, items });
    expect(reader.mine.length).toBeGreaterThan(0);
    for (const line of reader.mine) {
      expect(line.turn.holder).toEqual(bot);
      expect(line.projectId).toBe(p1);
    }
    const gatesOnly = turnLines({ viewer: agent(['gates:read']), workspaceId: ws, today, items });
    expect(gatesOnly).toEqual({ mine: [], others: [] });
  });
});

describe('turnLines: what a Card line holds and how lines are ordered', () => {
  it('who and when: the newest status line, unless the card was moved or edited after it', () => {
    const viewer = person('member');
    const older = card({ owner: me, updatedAt: '2026-11-10T10:00:00.000Z' });
    const newer = card({ owner: me, updatedAt: '2026-11-10T15:00:00.000Z' });
    const none = card({
      owner: me,
      updatedAt: '2026-11-10T11:00:00.000Z',
      updatedBy: { kind: 'system', id: '00000000-0000-0000-0000-000000000000' },
    });
    const status = { at: '2026-11-10T12:00:00.000Z', by: bot, text: 'Built it.' };
    const lines = turnLines({
      viewer,
      workspaceId: ws,
      today,
      items: [item(older, status), item(newer, status), item(none)],
    });
    const byId = new Map(lines.mine.map((line) => [line.ref.id, line]));
    expect(byId.get(older.id)).toMatchObject({
      from: bot,
      at: status.at,
      context: { statusLine: 'Built it.', column: 'todo' },
      ref: { id: older.id, key: older.key },
      kind: 'card',
      tab: 'board',
      count: 1,
    });
    expect(byId.get(newer.id)).toMatchObject({ from: dana, at: newer.updatedAt });
    expect(byId.get(none.id)).toMatchObject({
      from: { kind: 'system' },
      context: { statusLine: null },
    });
    // Newest first.
    expect(lines.mine.map((line) => line.ref.id)).toEqual([newer.id, older.id, none.id]);
  });

  it('ties go by key, APP-9 before APP-12', () => {
    const at = '2026-11-10T10:00:00.000Z';
    const twelve = card({ owner: me, key: 'APP-12', updatedAt: at });
    const nine = card({ owner: me, key: 'APP-9', updatedAt: at });
    const lines = turnLines({
      viewer: person('member'),
      workspaceId: ws,
      today,
      items: [item(twelve), item(nine)],
    });
    expect(lines.mine.map((line) => line.ref.key)).toEqual(['APP-9', 'APP-12']);
  });

  it('Waiting on others is grouped in its order, and counts each group', () => {
    const viewer = person('member');
    const lines = turnLines({
      viewer,
      workspaceId: ws,
      today,
      items: everyState(me).items,
      nameOf,
    });
    const kinds = othersGroups(lines.others).map((entry) => entry.group.kind);
    const order = [
      'behind_you',
      'agent',
      'person',
      'party',
      'anyone',
      'until',
      'blocked',
      'unassigned',
    ];
    expect([...kinds].sort((a, b) => order.indexOf(a) - order.indexOf(b))).toEqual(kinds);
    expect(kinds).toEqual([
      'behind_you',
      'agent',
      'person',
      'party',
      'until',
      'blocked',
      'unassigned',
    ]);
    const total = othersGroups(lines.others).reduce((sum, entry) => sum + entry.count, 0);
    expect(total).toBe(lines.others.length);
    // A card behind an open blocker is under whoever holds that blocker.
    const behindBot = lines.others.find(
      (line) => line.group?.kind === 'agent' && line.turn.reason === 'blocked',
    );
    expect(behindBot?.turn.holder).toEqual(bot);
  });

  it('pages 50 at a time unless asked, and the next page goes on after the last line', () => {
    const viewer = person('member');
    const items = Array.from({ length: 7 }, () => item(card({ owner: me })));
    const { mine } = turnLines({ viewer, workspaceId: ws, today, items });
    const first = pageOfLines(mine, 'mine', { limit: 3 });
    expect(first.lines).toHaveLength(3);
    expect(first.nextAfter).toBeDefined();
    const second = pageOfLines(mine, 'mine', { limit: 3, after: first.nextAfter });
    const third = pageOfLines(mine, 'mine', { limit: 3, after: second.nextAfter });
    expect([...first.lines, ...second.lines, ...third.lines]).toEqual(mine);
    expect(third.nextAfter).toBeUndefined();
    // A line that leaves between two pages does not shift the next one.
    const without = mine.filter((line) => line.ref.id !== first.lines[1]!.ref.id);
    expect(pageOfLines(without, 'mine', { limit: 3, after: first.nextAfter }).lines).toEqual(
      second.lines,
    );
    // An `after` that cannot be read starts at the beginning.
    expect(pageOfLines(mine, 'mine', { limit: 2, after: 'not a cursor' }).lines).toEqual(
      mine.slice(0, 2),
    );
  });
});

describe('pageOfLines: the cursor of Waiting on others', () => {
  it('holds ids, keys and times, never a name, and pages every group through', () => {
    const viewer = person('member');
    const { others } = turnLines({
      viewer,
      workspaceId: ws,
      today,
      items: everyState(me).items,
      nameOf,
    });
    expect(others.length).toBeGreaterThan(3);
    const seen: TurnLine[] = [];
    let after: string | undefined;
    for (let page = 0; page < others.length; page += 1) {
      const next = pageOfLines(others, 'others', { limit: 1, after, nameOf });
      seen.push(...next.lines);
      if (next.nextAfter === undefined) break;
      const decoded = decodeURIComponent(atob(next.nextAfter));
      for (const name of Object.values(names)) {
        expect(decoded.toLowerCase(), decoded).not.toContain(name.toLowerCase());
      }
      after = next.nextAfter;
    }
    expect(seen).toEqual(others);
  });
});

describe('canReadTurn: who may ask whose turn it is', () => {
  it('every person who reaches the workspace, a Tester included; nobody else', () => {
    expect(canReadTurn(person(null, { [p1]: 'tester' }), ws).allowed).toBe(true);
    expect(canReadTurn(person('viewer'), ws).allowed).toBe(true);
    expect(canReadTurn(personPrincipal({ userId: viewerId }), ws)).toMatchObject({
      allowed: false,
      kind: 'not_found',
    });
  });

  it('an agent token with any read scope, and no other', () => {
    expect(canReadTurn(agent(['gates:read']), ws).allowed).toBe(true);
    expect(canReadTurn(agent(['cards:write']), ws)).toMatchObject({
      allowed: false,
      kind: 'forbidden',
      rule: 'R12',
    });
    expect(
      canReadTurn(
        { ...agent(['cards:read']), workspaceId: '22222222-2222-4222-8222-222222222222' },
        ws,
      ),
    ).toMatchObject({ allowed: false, kind: 'not_found' });
  });
});

describe('firstLineOf', () => {
  it('takes the first line that holds text, without the marks a Markdown line starts with', () => {
    expect(firstLineOf(null)).toBeNull();
    expect(firstLineOf('  \n\n')).toBeNull();
    expect(firstLineOf('Families keep one list.\nSecond line.')).toBe('Families keep one list.');
    expect(firstLineOf('\n# The idea\nMore')).toBe('The idea');
    expect(firstLineOf('- one\n- two')).toBe('one');
    expect(firstLineOf('> quoted   words')).toBe('quoted words');
    expect(firstLineOf('1. first')).toBe('first');
  });
});
