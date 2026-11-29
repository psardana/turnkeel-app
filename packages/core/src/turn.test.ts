import type { Ref } from '@turnkeel/protocol';
import { describe, expect, it } from 'vitest';
import {
  MAX_BLOCKER_CHAIN,
  cardLookup,
  cardTurn,
  serverDay,
  turn,
  type CardForTurn,
} from './index.js';

const p1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const mia: Ref = { kind: 'user', id: '33333333-3333-4333-8333-333333333333' };
const bot: Ref = { kind: 'agent', id: '55555555-5555-4555-8555-555555555555' };
const apple: Ref = { kind: 'party', id: '77777777-7777-4777-8777-777777777777' };
const today = '2026-11-11';

let made = 0;
function card(fields: Partial<CardForTurn> = {}): CardForTurn {
  made += 1;
  return {
    id: `00000000-0000-4000-8000-${String(made).padStart(12, '0')}`,
    projectId: p1,
    number: made,
    rank: 'V',
    owner: null,
    waitingFor: null,
    blockedBy: [],
    doneAt: null,
    archivedAt: null,
    ...fields,
  };
}

const turnOf = (target: CardForTurn, ...others: CardForTurn[]) =>
  cardTurn(target, today, cardLookup([target, ...others]));

describe('turn() of a card: the card table, first row that fits', () => {
  it('none: a done or an archived card has no turn', () => {
    expect(turnOf(card({ owner: mia, doneAt: '2026-11-10T10:00:00Z' }))).toEqual({
      holder: null,
      reason: 'none',
    });
    expect(turnOf(card({ owner: mia, archivedAt: new Date() }))).toEqual({
      holder: null,
      reason: 'none',
    });
  });

  it('party: waitingFor names a party, or the owner is one', () => {
    expect(turnOf(card({ owner: mia, waitingFor: { partyId: apple.id, until: null } }))).toEqual({
      holder: apple,
      reason: 'party',
    });
    expect(turnOf(card({ owner: apple }))).toEqual({ holder: apple, reason: 'party' });
    // A party and a date: the party row fits first.
    expect(
      turnOf(card({ owner: mia, waitingFor: { partyId: apple.id, until: '2026-12-01' } })),
    ).toEqual({ holder: apple, reason: 'party' });
  });

  it('until: waits on nobody until the date, and is back with its owner from that date on', () => {
    const later = card({ owner: mia, waitingFor: { partyId: null, until: '2026-11-12' } });
    expect(turnOf(later)).toEqual({ holder: null, reason: 'until' });
    const due = card({ owner: mia, waitingFor: { partyId: null, until: today } });
    expect(turnOf(due)).toEqual({ holder: mia, reason: 'owner' });
    expect(cardTurn(later, '2026-11-12', cardLookup([later]))).toEqual({
      holder: mia,
      reason: 'owner',
    });
  });

  it('blocked: an open blocker holds the turn, named in via', () => {
    const blocker = card({ owner: bot });
    const blocked = card({ owner: mia, blockedBy: [blocker.id] });
    expect(turnOf(blocked, blocker)).toEqual({ holder: bot, reason: 'blocked', via: blocker.id });
  });

  it('blocked: a done or archived blocker, or an unknown one, blocks nothing', () => {
    const done = card({ owner: bot, doneAt: '2026-11-01T00:00:00Z' });
    const archived = card({ owner: bot, archivedAt: '2026-11-01T00:00:00Z' });
    const blocked = card({
      owner: mia,
      blockedBy: [done.id, archived.id, '99999999-9999-4999-8999-999999999999'],
    });
    expect(turnOf(blocked, done, archived)).toEqual({ holder: mia, reason: 'owner' });
  });

  it('blocked: via is the first open blocker by rank, then by number', () => {
    const later = card({ owner: bot, rank: 'k' });
    const first = card({ owner: apple, rank: 'B' });
    const tie = card({ owner: mia, rank: 'B' });
    const blocked = card({ owner: mia, blockedBy: [later.id, tie.id, first.id] });
    expect(turnOf(blocked, later, first, tie)).toEqual({
      holder: apple,
      reason: 'blocked',
      via: first.id,
    });
  });

  it('blocked: the holder is the holder of the blocker, nobody for an unassigned or dated one', () => {
    const nobody = card();
    expect(turnOf(card({ blockedBy: [nobody.id] }), nobody)).toEqual({
      holder: null,
      reason: 'blocked',
      via: nobody.id,
    });
    const dated = card({ owner: bot, waitingFor: { partyId: null, until: '2026-12-01' } });
    expect(turnOf(card({ blockedBy: [dated.id] }), dated)).toEqual({
      holder: null,
      reason: 'blocked',
      via: dated.id,
    });
  });

  it('blocked: a chain of blockers is followed for at most 10 cards', () => {
    // The limit is ten: the number is written here, not read from the code.
    expect(MAX_BLOCKER_CHAIN).toBe(10);
    const chain = [card({ owner: bot })];
    for (let index = 1; index <= 10; index += 1) {
      chain.push(card({ owner: mia, blockedBy: [chain[index - 1]!.id] }));
    }
    // The last card is behind ten cards; the tenth is the one that holds no blocker.
    const last = chain[10]!;
    expect(cardTurn(last, today, cardLookup(chain))).toEqual({
      holder: bot,
      reason: 'blocked',
      via: chain[9]!.id,
    });
    // One more card in the chain, and the holder is out of reach.
    const further = card({ owner: mia, blockedBy: [last.id] });
    expect(cardTurn(further, today, cardLookup([...chain, further]))).toEqual({
      holder: null,
      reason: 'blocked',
      via: last.id,
    });
  });

  it('a blocker the viewer may not read gives no holder, and is not named as via', () => {
    const hidden = card({ owner: bot });
    const blocked = card({ owner: mia, blockedBy: [hidden.id] });
    const lookup = cardLookup([hidden, blocked], (one) => one.id !== hidden.id);
    expect(cardTurn(blocked, today, lookup)).toEqual({ holder: null, reason: 'blocked' });

    // Further down the chain: the first blocker is named, the holder is not.
    const middle = card({ owner: mia, blockedBy: [hidden.id] });
    const top = card({ owner: mia, blockedBy: [middle.id] });
    const chained = cardLookup([hidden, middle, top], (one) => one.id !== hidden.id);
    expect(cardTurn(top, today, chained)).toEqual({
      holder: null,
      reason: 'blocked',
      via: middle.id,
    });
  });

  it('owner and unassigned', () => {
    expect(turnOf(card({ owner: bot }))).toEqual({ holder: bot, reason: 'owner' });
    expect(turnOf(card())).toEqual({ holder: null, reason: 'unassigned' });
  });

  it('turn(item, today) answers a card as cardTurn does', () => {
    const one = card({ owner: mia });
    expect(turn({ kind: 'card', card: one }, today, { cards: cardLookup([one]) })).toEqual({
      holder: mia,
      reason: 'owner',
    });
  });

  it("names the server's date in UTC and the moment it ends", () => {
    expect(serverDay(new Date('2026-11-11T23:59:59.999Z'))).toEqual({
      today: '2026-11-11',
      todayEndsAt: '2026-11-12T00:00:00.000Z',
    });
    expect(serverDay(new Date('2026-12-31T08:00:00Z'))).toEqual({
      today: '2026-12-31',
      todayEndsAt: '2027-01-01T00:00:00.000Z',
    });
  });
});
