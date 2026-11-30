import { describe, expect, it } from 'vitest';
import { boardOf, ME, tileOf } from '@/testing/cards';
import { testId } from '@/testing/events';
import { destinationOf, findOnBoard, moveOnBoard, patchOfMove, predictTurn } from './board-move';

const A = tileOf({ id: testId(101), key: 'APP-1', rank: '0001' });
const B = tileOf({ id: testId(102), key: 'APP-2', rank: '0002' });
const C = tileOf({ id: testId(103), key: 'APP-3', rank: '0003' });
const SAM = { kind: 'user' as const, id: testId(11) };

describe('a move shown at once on the Board', () => {
  it('Move up, Move down and a reorder on a phone show at once, at the place they name', () => {
    const board = boardOf([A, B, C]);
    const place = {
      group: 'your_turn' as const,
      holder: { kind: 'user' as const, id: ME.id },
      column: 'todo' as const,
    };
    const order = (next: typeof board) =>
      next.groups[0]!.rows[0]!.todo.map((entry) => entry.card.key);
    const turn = { holder: ME, reason: 'owner' as const };
    const at = '2026-11-11T10:00:00.000Z';
    // Move up: C goes before B.
    const up = destinationOf(C, place, { before: B.id }, ME)!;
    expect(order(moveOnBoard(board, C.id, up, patchOfMove(C, { before: B.id }, at), turn))).toEqual(
      ['APP-1', 'APP-3', 'APP-2'],
    );
    // Move down: A goes after B.
    const down = destinationOf(A, place, { after: B.id }, ME)!;
    expect(
      order(moveOnBoard(board, A.id, down, patchOfMove(A, { after: B.id }, at), turn)),
    ).toEqual(['APP-2', 'APP-1', 'APP-3']);
    // A reorder between two cards.
    const between = destinationOf(A, place, { after: B.id, before: C.id }, ME)!;
    expect(
      order(moveOnBoard(board, A.id, between, patchOfMove(A, { after: B.id }, at), turn)),
    ).toEqual(['APP-2', 'APP-1', 'APP-3']);
  });

  it('takes the card from its cell and puts it at the place it was dropped, with the counts', () => {
    const board = boardOf([A, B], [C]);
    const moved = patchOfMove(B, { column: 'doing' }, '2026-11-11T10:00:00.000Z');
    const next = moveOnBoard(
      board,
      B.id,
      { group: 'your_turn', holder: { kind: 'user', id: ME.id }, column: 'doing', index: 0 },
      moved,
      { holder: ME, reason: 'owner' },
    );
    const row = next.groups[0]!.rows[0]!;
    expect(row.todo.map((entry) => entry.card.key)).toEqual(['APP-1']);
    expect(row.doing.map((entry) => entry.card.key)).toEqual(['APP-2', 'APP-3']);
    expect(row.doing[0]?.card.column).toBe('doing');
    expect(row.count).toBe(3);
    // The Board in the cache before the move is left as it was, for a rollback.
    expect(board.groups[0]!.rows[0]!.todo).toHaveLength(2);
  });

  it('makes the row of a new holder, and goes by rank when no place is named', () => {
    const board = boardOf([A, B, C]);
    const moved = patchOfMove(C, { owner: SAM }, '2026-11-11T10:00:00.000Z');
    const destination = destinationOf(
      C,
      { group: 'your_turn', holder: { kind: 'user', id: ME.id }, column: 'todo' },
      { owner: SAM },
      ME,
    );
    expect(destination).toEqual({
      group: 'team',
      holder: { kind: 'user', id: SAM.id },
      column: 'todo',
      index: null,
    });
    const next = moveOnBoard(
      board,
      C.id,
      destination!,
      moved,
      predictTurn(moved, { holder: ME, reason: 'owner' }, '2026-11-11'),
    );
    expect(next.groups[1]!.rows).toHaveLength(1);
    expect(next.groups[1]!.count).toBe(1);
    expect(findOnBoard(next, C.id)?.entry.turn).toEqual({ holder: SAM, reason: 'owner' });
    // The viewer's row of Your turn stays, also when it is empty.
    const empty = moveOnBoard(
      boardOf([A]),
      A.id,
      { ...destination!, index: 0 },
      patchOfMove(A, { owner: SAM }, ''),
      { holder: SAM, reason: 'owner' },
    );
    expect(empty.groups[0]!.rows).toHaveLength(1);
    expect(empty.groups[0]!.count).toBe(0);
  });

  it('puts a card that now waits in the row of its party or its date', () => {
    const party = testId(40);
    expect(
      destinationOf(
        A,
        { group: 'your_turn', holder: { kind: 'user', id: ME.id }, column: 'todo' },
        { waitingFor: { partyId: party } },
        ME,
      ),
    ).toMatchObject({
      group: 'waiting',
      holder: { kind: 'party', id: party },
    });
    expect(
      destinationOf(
        A,
        { group: 'your_turn', holder: { kind: 'user', id: ME.id }, column: 'todo' },
        { waitingFor: { until: '2099-01-01' } },
        ME,
      ),
    ).toMatchObject({
      group: 'waiting',
      holder: { kind: 'until', date: '2099-01-01' },
    });
    // A party named by a name that is new has no id yet: the answer places it.
    expect(
      destinationOf(
        A,
        { group: 'your_turn', holder: { kind: 'user', id: ME.id }, column: 'todo' },
        { waitingFor: { party: 'Apple' } },
        ME,
      ),
    ).toBeNull();
    expect(
      predictTurn(
        patchOfMove(A, { waitingFor: { until: '2099-01-01' } }, ''),
        { holder: ME, reason: 'owner' },
        '2026-11-11',
      ),
    ).toEqual({
      holder: null,
      reason: 'until',
    });
  });

  it('sets doneAt when a card goes to Done and clears it when it leaves', () => {
    const done = patchOfMove(A, { column: 'done' }, '2026-11-11T10:00:00.000Z');
    expect(done.doneAt).toBe('2026-11-11T10:00:00.000Z');
    expect(predictTurn(done, { holder: ME, reason: 'owner' }, '2026-11-11')).toEqual({
      holder: null,
      reason: 'none',
    });
    expect(patchOfMove(done, { column: 'todo' }, '').doneAt).toBeNull();
  });
});
