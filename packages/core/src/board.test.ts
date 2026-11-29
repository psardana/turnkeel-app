import type { CardColumn, Ref } from '@turnkeel/protocol';
import { describe, expect, it } from 'vitest';
import { boardLayout, cardLookup, cardTurn, type BoardEntry, type CardForTurn } from './index.js';

const p1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const me: Ref = { kind: 'user', id: '33333333-3333-4333-8333-333333333333' };
const dana: Ref = { kind: 'user', id: '44444444-4444-4444-8444-444444444444' };
const bea: Ref = { kind: 'user', id: '48888888-4444-4444-8444-444444444444' };
const bot: Ref = { kind: 'agent', id: '55555555-5555-4555-8555-555555555555' };
const apple: Ref = { kind: 'party', id: '77777777-7777-4777-8777-777777777777' };
const names: Record<string, string> = {
  [dana.id]: 'Dana',
  [bea.id]: 'Bea',
  [bot.id]: 'builder',
  [apple.id]: 'Apple',
};
const today = '2026-11-11';

type Card = CardForTurn & { column: CardColumn };

let made = 0;
function card(fields: Partial<Card> = {}): Card {
  made += 1;
  return {
    id: `00000000-0000-4000-8000-${String(made).padStart(12, '0')}`,
    projectId: p1,
    number: made,
    rank: 'V',
    column: 'todo',
    owner: null,
    waitingFor: null,
    blockedBy: [],
    doneAt: null,
    archivedAt: null,
    ...fields,
  };
}

function layout(cards: Card[]) {
  const lookup = cardLookup(cards);
  const entries: BoardEntry[] = cards.map((one) => ({
    card: one,
    turn: cardTurn(one, today, lookup),
  }));
  return boardLayout(entries, me, (ref) => names[ref.id] ?? ref.id);
}

const idsOf = (entries: readonly BoardEntry[]) => entries.map((entry) => entry.card.id);

describe('boardLayout: the Board', () => {
  it('has every group in order, and Your turn always, with one row for the viewer', () => {
    const groups = layout([]);
    expect(groups.map((group) => group.group)).toEqual([
      'your_turn',
      'team',
      'agents',
      'waiting',
      'unassigned',
    ]);
    expect(groups[0]!.rows).toEqual([{ holder: me, count: 0, todo: [], doing: [], done: [] }]);
    for (const group of groups.slice(1)) expect(group.rows).toEqual([]);
  });

  it('puts each card in exactly one group, by the reason of its turn', () => {
    const mine = card({ owner: me });
    const danas = card({ owner: dana, column: 'doing' });
    const beas = card({ owner: bea });
    const bots = card({ owner: bot });
    const party = card({ owner: me, waitingFor: { partyId: apple.id, until: null } });
    const dated = card({ owner: me, waitingFor: { partyId: null, until: '2026-12-01' } });
    const behindBot = card({ owner: me, blockedBy: [bots.id] });
    const nobody = card();
    const behindNobody = card({ owner: dana, blockedBy: [nobody.id] });
    const groups = layout([mine, danas, beas, bots, party, dated, behindBot, nobody, behindNobody]);
    const [yourTurn, team, agents, waiting, unassigned] = groups;

    expect(idsOf(yourTurn!.rows[0]!.todo)).toEqual([mine.id]);
    // One row per person, by name: Bea before Dana.
    expect(team!.rows.map((row) => row.holder)).toEqual([bea, dana]);
    expect(idsOf(team!.rows[1]!.doing)).toEqual([danas.id]);
    expect(agents!.rows.map((row) => row.holder)).toEqual([bot]);
    // Waiting: by holder name (Apple, builder), then the date, then the blocked row.
    expect(waiting!.rows.map((row) => row.holder)).toEqual([
      apple,
      bot,
      { kind: 'until', date: '2026-12-01' },
      { kind: 'blocked' },
    ]);
    expect(idsOf(waiting!.rows[1]!.todo)).toEqual([behindBot.id]);
    expect(idsOf(waiting!.rows[3]!.todo)).toEqual([behindNobody.id]);
    expect(unassigned!.rows).toEqual([
      expect.objectContaining({ holder: { kind: 'nobody' }, count: 1 }),
    ]);
    // The header says how many cards each group holds.
    expect(groups.map((group) => group.count)).toEqual([1, 2, 1, 4, 1]);
  });

  it('a done card stays in the row of its owner, in Done, or in Unassigned, and is not counted', () => {
    const doneMine = card({ owner: me, column: 'done', doneAt: '2026-11-09T10:00:00Z' });
    const doneDana = card({ owner: dana, column: 'done', doneAt: '2026-11-10T10:00:00Z' });
    const doneNobody = card({ column: 'done', doneAt: '2026-11-08T10:00:00Z' });
    const doneParty = card({ owner: apple, column: 'done', doneAt: '2026-11-08T10:00:00Z' });
    const groups = layout([doneMine, doneDana, doneNobody, doneParty]);
    expect(idsOf(groups[0]!.rows[0]!.done)).toEqual([doneMine.id]);
    expect(groups[1]!.rows).toEqual([
      expect.objectContaining({ holder: dana, count: 0, done: [expect.anything()] }),
    ]);
    expect(idsOf(groups[3]!.rows[0]!.done)).toEqual([doneParty.id]);
    expect(idsOf(groups[4]!.rows[0]!.done)).toEqual([doneNobody.id]);
    expect(groups.map((group) => group.count)).toEqual([0, 0, 0, 0, 0]);
  });

  it('sorts To do and In progress by rank, then number, and Done by doneAt, newest first', () => {
    const third = card({ owner: me, rank: 'k' });
    const first = card({ owner: me, rank: 'B' });
    const second = card({ owner: me, rank: 'B' });
    const older = card({ owner: me, column: 'done', doneAt: '2026-11-01T10:00:00Z' });
    const newer = card({ owner: me, column: 'done', doneAt: '2026-11-05T10:00:00Z' });
    const [yourTurn] = layout([third, first, second, older, newer]);
    expect(idsOf(yourTurn!.rows[0]!.todo)).toEqual([first.id, second.id, third.id]);
    expect(idsOf(yourTurn!.rows[0]!.done)).toEqual([newer.id, older.id]);
  });

  it("a card blocked by the viewer's own card is in Waiting, in the viewer's row there", () => {
    const blocker = card({ owner: me });
    const blocked = card({ owner: dana, blockedBy: [blocker.id] });
    const groups = layout([blocker, blocked]);
    expect(idsOf(groups[0]!.rows[0]!.todo)).toEqual([blocker.id]);
    expect(groups[3]!.rows).toEqual([
      expect.objectContaining({ holder: me, count: 1, todo: [expect.anything()] }),
    ]);
  });
});
