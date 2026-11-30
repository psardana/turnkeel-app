import { compareRanks } from '@turnkeel/core';
import type {
  Board,
  BoardCard,
  CardColumn,
  CardTile,
  MoveCardRequest,
  Ref,
  Turn,
} from '@turnkeel/protocol';
import { sameHolder, type Cell } from './drop';

/*
 * A move shown at once: a write shows at once and is rolled back with a message if the
 * server refuses it. The Board in the cache is changed the way the
 * server will change it; the server's answer then replaces it, and a refusal puts the
 * Board that was there before back.
 */

type Entry = BoardCard;

const listOf = (row: Board['groups'][number]['rows'][number], column: CardColumn) => row[column];

/** Where an entry is on the Board, or null. */
export function findOnBoard(
  board: Board,
  cardId: string,
): { entry: Entry; cell: Cell; index: number } | null {
  for (const group of board.groups) {
    for (const row of group.rows) {
      for (const column of ['todo', 'doing', 'done'] as const) {
        const index = listOf(row, column).findIndex((entry) => entry.card.id === cardId);
        if (index !== -1) {
          return {
            entry: listOf(row, column)[index]!,
            cell: { group: group.group, holder: row.holder, column },
            index,
          };
        }
      }
    }
  }
  return null;
}

/** The card's fields after a move, as the server will set them. */
export function patchOfMove(card: CardTile, request: MoveCardRequest, at: string): CardTile {
  const next: CardTile = { ...card, updatedAt: at };
  if (request.column !== undefined && request.column !== card.column) {
    next.column = request.column;
    next.doneAt = request.column === 'done' ? at : null;
  }
  if (request.owner !== undefined) {
    const owner = request.owner;
    next.owner = owner === null ? null : typeof owner === 'string' ? card.owner : owner;
  }
  if (request.waitingFor !== undefined) {
    const waiting = request.waitingFor;
    next.waitingFor =
      waiting === null
        ? null
        : {
            partyId:
              waiting.partyId ??
              (typeof waiting.party === 'object' ? waiting.party.id : null) ??
              null,
            until: waiting.until ?? null,
            note: waiting.note ?? null,
          };
  }
  return next;
}

/** The turn a card will have after a move, as far as the page can tell. */
export function predictTurn(card: CardTile, before: Turn, today: string): Turn {
  if (card.column === 'done' || card.archivedAt !== null) return { holder: null, reason: 'none' };
  if (card.waitingFor?.partyId) {
    return { holder: { kind: 'party', id: card.waitingFor.partyId }, reason: 'party' };
  }
  if (card.owner?.kind === 'party') return { holder: card.owner, reason: 'party' };
  if (card.waitingFor?.until && card.waitingFor.until > today) {
    return { holder: null, reason: 'until' };
  }
  // The page does not know the turns of the blockers; a blocked card stays blocked.
  if (before.reason === 'blocked') return before;
  if (card.owner !== null) return { holder: card.owner, reason: 'owner' };
  return { holder: null, reason: 'unassigned' };
}

export interface Destination extends Cell {
  /** The place in the cell's list, or null to put it where its rank or its date says. */
  index: number | null;
  /** The card it goes right after or right before, as a move's `after` and `before` name it. */
  after?: string | null;
  before?: string | null;
}

function insertAt(list: Entry[], entry: Entry, destination: Destination): Entry[] {
  const { column, index } = destination;
  const next = [...list];
  if (column === 'done') {
    next.unshift(entry);
    return next;
  }
  if (index !== null) {
    next.splice(Math.max(0, Math.min(index, next.length)), 0, entry);
    return next;
  }
  // Move up, Move down and a reorder name a neighbour: the card goes beside it.
  const after = destination.after
    ? next.findIndex((other) => other.card.id === destination.after)
    : -1;
  if (after !== -1) {
    next.splice(after + 1, 0, entry);
    return next;
  }
  const before = destination.before
    ? next.findIndex((other) => other.card.id === destination.before)
    : -1;
  if (before !== -1) {
    next.splice(before, 0, entry);
    return next;
  }
  const at = next.findIndex((other) => compareRanks(other.card.rank, entry.card.rank) > 0);
  next.splice(at === -1 ? next.length : at, 0, entry);
  return next;
}

/**
 * The Board with one card taken from where it is and put at `destination`, with its
 * new fields and turn. Counts follow. A row left with no card goes, except the viewer's
 * row of Your turn, which is always there.
 */
export function moveOnBoard(
  board: Board,
  cardId: string,
  destination: Destination,
  card: CardTile,
  turn: Turn,
): Board {
  const found = findOnBoard(board, cardId);
  if (found === null) return board;
  const entry: Entry = { ...found.entry, card, turn };
  const groups = board.groups.map((group) => {
    let rows = group.rows.map((row) => ({
      ...row,
      todo: row.todo.filter((other) => other.card.id !== cardId),
      doing: row.doing.filter((other) => other.card.id !== cardId),
      done: row.done.filter((other) => other.card.id !== cardId),
    }));
    if (group.group === destination.group) {
      let index = rows.findIndex((row) => sameHolder(row.holder, destination.holder));
      if (index === -1) {
        rows = [...rows, { holder: destination.holder, count: 0, todo: [], doing: [], done: [] }];
        index = rows.length - 1;
      }
      const row = rows[index]!;
      rows[index] = {
        ...row,
        [destination.column]: insertAt(listOf(row, destination.column), entry, destination),
      };
    }
    rows = rows
      .map((row) => ({ ...row, count: row.todo.length + row.doing.length }))
      .filter(
        (row) =>
          group.group === 'your_turn' || row.todo.length + row.doing.length + row.done.length > 0,
      );
    return { ...group, rows, count: rows.reduce((sum, row) => sum + row.count, 0) };
  });
  return { ...board, groups };
}

/** Whether a ref names the viewer. */
export const isViewer = (ref: Ref | null, viewer: Ref) =>
  ref !== null && ref.kind === viewer.kind && ref.id.toLowerCase() === viewer.id.toLowerCase();

/**
 * Where a card lands after a move, from the request: the row of its new owner, or of
 * what it now waits on, else the row it is in. `index` is the place in the cell when the
 * request names one; without it the card goes beside the neighbour that `after` or
 * `before` names, as Move up, Move down and a reorder on a phone do, or else where its
 * rank or its date puts it.
 */
export function destinationOf(
  card: CardTile,
  place: Cell,
  request: MoveCardRequest,
  viewer: Ref,
  index: number | null = null,
): Destination | null {
  const found = destinationOfCell(card, place, request, viewer, index);
  if (found === null || (request.after === undefined && request.before === undefined)) {
    return found;
  }
  return {
    ...found,
    ...(request.after === undefined ? {} : { after: request.after }),
    ...(request.before === undefined ? {} : { before: request.before }),
  };
}

function destinationOfCell(
  card: CardTile,
  place: Cell,
  request: MoveCardRequest,
  viewer: Ref,
  index: number | null,
): Destination | null {
  const column = request.column ?? card.column;
  const waiting = request.waitingFor;
  if (waiting !== undefined && waiting !== null) {
    const partyId =
      waiting.partyId ?? (typeof waiting.party === 'object' ? waiting.party.id : null);
    if (partyId) return { group: 'waiting', holder: { kind: 'party', id: partyId }, column, index };
    if (waiting.until && waiting.party === undefined) {
      return { group: 'waiting', holder: { kind: 'until', date: waiting.until }, column, index };
    }
    // A party named by a new name: its id comes with the answer.
    return null;
  }
  if (request.owner !== undefined || waiting === null) {
    const owner = request.owner === undefined ? card.owner : request.owner;
    if (owner === null) return { group: 'unassigned', holder: { kind: 'nobody' }, column, index };
    if (typeof owner === 'string') return null;
    if (isViewer(owner, viewer)) {
      return { group: 'your_turn', holder: { kind: 'user', id: owner.id }, column, index };
    }
    if (owner.kind === 'agent') {
      return { group: 'agents', holder: { kind: 'agent', id: owner.id }, column, index };
    }
    if (owner.kind === 'party') {
      return { group: 'waiting', holder: { kind: 'party', id: owner.id }, column, index };
    }
    return { group: 'team', holder: { kind: 'user', id: owner.id }, column, index };
  }
  return { group: place.group, holder: place.holder, column, index };
}

/**
 * The Board with one card put back where a snapshot had it, with the fields and turn it
 * had there; every other card stays as the Board shows it now. A failed move undoes
 * only its own card, not the moves of other cards made since.
 */
export function restoreOnBoard(board: Board, snapshot: Board, cardId: string): Board {
  const was = findOnBoard(snapshot, cardId);
  if (was === null) {
    // The card was not on that Board: it leaves this one.
    return {
      ...board,
      groups: board.groups.map((group) => ({
        ...group,
        rows: group.rows.map((row) => ({
          ...row,
          todo: row.todo.filter((other) => other.card.id !== cardId),
          doing: row.doing.filter((other) => other.card.id !== cardId),
          done: row.done.filter((other) => other.card.id !== cardId),
        })),
      })),
    };
  }
  if (findOnBoard(board, cardId) === null) return board;
  return moveOnBoard(
    board,
    cardId,
    { ...was.cell, index: was.index },
    was.entry.card,
    was.entry.turn,
  );
}
