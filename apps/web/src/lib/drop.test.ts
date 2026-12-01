import type { Ref, Turn } from '@turnkeel/protocol';
import { describe, expect, it } from 'vitest';
import { tileOf } from '@/testing/cards';
import { testId } from '@/testing/events';
import { moveMenu, placeOfCard, planDrop, type Place } from './drop';

const ME: Ref = { kind: 'user', id: testId(10) };
const SAM: Ref = { kind: 'user', id: testId(11) };
const BUILDER: Ref = { kind: 'agent', id: testId(12) };
const APPLE = testId(13);

const owned: Turn = { holder: ME, reason: 'owner' };
const mine: Place = {
  group: 'your_turn',
  holder: { kind: 'user', id: ME.id },
  column: 'todo',
  previous: null,
  next: testId(101),
};

describe('a drop on the Board (the table of drag and drop)', () => {
  it('on another column changes the column', () => {
    expect(planDrop(tileOf(), owned, mine, { ...mine, column: 'doing' }, ME)).toEqual({
      kind: 'move',
      request: { column: 'doing' },
    });
  });

  it('on Done names no place, because Done is sorted by doneAt', () => {
    expect(
      planDrop(
        tileOf(),
        owned,
        mine,
        { ...mine, column: 'done', after: testId(5), before: testId(6) },
        ME,
      ),
    ).toEqual({ kind: 'move', request: { column: 'done' } });
  });

  it('on Your turn makes the viewer the owner and clears waitingFor', () => {
    const card = tileOf({
      owner: SAM,
      waitingFor: { partyId: null, until: '2099-01-01', note: null },
    });
    const place: Place = {
      ...mine,
      group: 'waiting',
      holder: { kind: 'until', date: '2099-01-01' },
    };
    expect(planDrop(card, { holder: null, reason: 'until' }, place, mine, ME)).toEqual({
      kind: 'move',
      request: { owner: ME, waitingFor: null },
    });
  });

  it("on a person's or an agent's sub-row makes them the owner", () => {
    expect(
      planDrop(
        tileOf(),
        owned,
        mine,
        { group: 'team', holder: { kind: 'user', id: SAM.id }, column: 'todo' },
        ME,
      ),
    ).toEqual({ kind: 'move', request: { owner: SAM } });
    expect(
      planDrop(
        tileOf(),
        owned,
        mine,
        { group: 'agents', holder: { kind: 'agent', id: BUILDER.id }, column: 'doing' },
        ME,
      ),
    ).toEqual({ kind: 'move', request: { column: 'doing', owner: BUILDER } });
  });

  it('on Waiting asks whom or until when, starting from the row it was dropped on, and keeps the owner', () => {
    const plan = planDrop(
      tileOf(),
      owned,
      mine,
      { group: 'waiting', holder: { kind: 'party', id: APPLE }, column: 'todo' },
      ME,
    );
    expect(plan).toEqual({
      kind: 'ask_waiting',
      request: {},
      preset: { partyId: APPLE, until: null, note: null },
    });
  });

  it('within its own row of Waiting changes only the column, and asks nothing', () => {
    const card = tileOf({ waitingFor: { partyId: APPLE, until: null, note: null } });
    const place: Place = { ...mine, group: 'waiting', holder: { kind: 'party', id: APPLE } };
    expect(
      planDrop(
        card,
        { holder: { kind: 'party', id: APPLE }, reason: 'party' },
        place,
        { ...place, column: 'doing' },
        ME,
      ),
    ).toEqual({ kind: 'move', request: { column: 'doing' } });
  });

  it('on Unassigned clears the owner and waitingFor', () => {
    const card = tileOf({ waitingFor: { partyId: null, until: '2099-01-01', note: null } });
    expect(
      planDrop(
        card,
        { holder: null, reason: 'until' },
        mine,
        { group: 'unassigned', holder: { kind: 'nobody' }, column: 'todo' },
        ME,
      ),
    ).toEqual({ kind: 'move', request: { owner: null, waitingFor: null } });
  });

  it('between two cards names them, and back in its own place changes nothing', () => {
    expect(
      planDrop(tileOf(), owned, mine, { ...mine, after: testId(7), before: testId(8) }, ME),
    ).toEqual({
      kind: 'move',
      request: { after: testId(7), before: testId(8) },
    });
    expect(
      planDrop(tileOf(), owned, mine, { ...mine, after: null, before: testId(101) }, ME),
    ).toEqual({
      kind: 'none',
    });
  });

  it('refuses to take a blocked card out of Waiting and names the blocker', () => {
    const blocker = testId(50);
    const turn: Turn = { holder: ME, reason: 'blocked', via: blocker };
    const place: Place = { ...mine, group: 'waiting', holder: { kind: 'user', id: ME.id } };
    expect(planDrop(tileOf(), turn, place, mine, ME)).toEqual({ kind: 'refuse', blocker });
    // Inside Waiting it may still change its column.
    expect(planDrop(tileOf(), turn, place, { ...place, column: 'doing' }, ME)).toEqual({
      kind: 'move',
      request: { column: 'doing' },
    });
  });
});

describe('Move to…', () => {
  const holders = {
    people: [
      { userId: ME.id, name: 'Olive Owner' },
      { userId: SAM.id, name: 'Sam' },
    ],
    agents: [
      { id: BUILDER.id, name: 'builder', disabled: false },
      { id: testId(14), name: 'old', disabled: true },
    ],
  };

  it('offers every place a drag reaches, with the current column and holder ticked', () => {
    const menu = moveMenu(tileOf(), owned, { ...mine, previous: testId(99) }, ME, holders);
    expect(
      menu.columns.map((entry) => [entry.kind === 'column' && entry.column, entry.current]),
    ).toEqual([
      ['todo', true],
      ['doing', false],
      ['done', false],
    ]);
    expect(menu.turn.map((entry) => entry.kind)).toEqual([
      'your_turn',
      'person',
      'agent',
      'waiting',
      'unassigned',
    ]);
    expect(menu.turn[0]?.current).toBe(true);
    expect(menu.order.map((entry) => [entry.kind, entry.plan])).toEqual([
      ['up', { kind: 'move', request: { before: testId(99) } }],
      ['down', { kind: 'move', request: { after: testId(101) } }],
    ]);
    expect(menu.blockedBy).toBeUndefined();
  });

  it('offers no order in Done, and no entry of Whose turn that would be refused for a blocked card', () => {
    const done = moveMenu(
      tileOf({ column: 'done' }),
      { holder: null, reason: 'none' },
      { ...mine, column: 'done' },
      ME,
      holders,
    );
    expect(done.order).toEqual([]);
    const blocker = testId(50);
    const blocked = moveMenu(
      tileOf(),
      { holder: SAM, reason: 'blocked', via: blocker },
      { ...mine, group: 'waiting', holder: { kind: 'user', id: SAM.id } },
      ME,
      holders,
    );
    expect(blocked.blockedBy).toBe(blocker);
    expect(blocked.turn.map((entry) => entry.kind)).toEqual(['waiting']);
  });
});

describe('the place of a card from its turn', () => {
  it('follows the reason of the turn, and a done card stays in its owner row', () => {
    expect(placeOfCard(tileOf(), owned, ME)).toEqual({
      group: 'your_turn',
      holder: { kind: 'user', id: ME.id },
    });
    expect(
      placeOfCard(tileOf({ owner: BUILDER }), { holder: BUILDER, reason: 'owner' }, ME).group,
    ).toBe('agents');
    expect(
      placeOfCard(
        tileOf({ waitingFor: { partyId: APPLE, until: null, note: null } }),
        { holder: { kind: 'party', id: APPLE }, reason: 'party' },
        ME,
      ),
    ).toEqual({ group: 'waiting', holder: { kind: 'party', id: APPLE } });
    expect(
      placeOfCard(tileOf({ owner: null }), { holder: null, reason: 'unassigned' }, ME).group,
    ).toBe('unassigned');
    expect(placeOfCard(tileOf({ owner: SAM }), { holder: null, reason: 'none' }, ME)).toEqual({
      group: 'team',
      holder: { kind: 'user', id: SAM.id },
    });
  });
});
