import type {
  BoardGroupName,
  BoardRowHolder,
  CardColumn,
  CardTile,
  MoveCardRequest,
  Ref,
  Turn,
} from '@turnkeel/protocol';

/*
 * What a drop on the Board, or an entry of "Move to…", asks the server to do (the table of
 * drag and drop).
 * Pure, so that every row of the table is tested without a browser.
 */

/** A cell of the Board: a group, one of its sub-rows, and a column. */
export interface Cell {
  group: BoardGroupName;
  holder: BoardRowHolder;
  column: CardColumn;
}

/** Where a tile is now: its cell and its neighbours there. */
export interface Place extends Cell {
  /** The tile above it in its cell, or null at the top. */
  previous: string | null;
  /** The tile under it in its cell, or null at the end. */
  next: string | null;
}

/** Where a tile is dropped: a cell, and the tiles it lands between there. */
export interface Target extends Cell {
  after?: string | null;
  before?: string | null;
}

/** What the dialog "Waiting on whom, or until when?" starts with. */
export interface WaitingPreset {
  partyId: string | null;
  until: string | null;
  note: string | null;
}

export type DropPlan =
  /** Nothing changes: the tile is back where it was. */
  | { kind: 'none' }
  /** A blocked card cannot leave Waiting; `blocker` is the id of its first open blocker. */
  | { kind: 'refuse'; blocker: string | null }
  | { kind: 'move'; request: MoveCardRequest }
  /** Waiting on someone else: ask whom or until when, then send `request` with `waitingFor`. */
  | { kind: 'ask_waiting'; request: MoveCardRequest; preset: WaitingPreset };

const sameRef = (a: Ref | null, b: Ref | null) =>
  a !== null && b !== null && a.kind === b.kind && a.id.toLowerCase() === b.id.toLowerCase();

/** Whether two sub-rows are the same row. */
export function sameHolder(a: BoardRowHolder, b: BoardRowHolder): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'until' && b.kind === 'until') return a.date === b.date;
  if ('id' in a && 'id' in b) return a.id.toLowerCase() === b.id.toLowerCase();
  return true;
}

export const sameCell = (a: Cell, b: Cell) =>
  a.group === b.group && a.column === b.column && sameHolder(a.holder, b.holder);

/** The holder of a sub-row as a ref, for a person's or an agent's row. */
function refOfRow(holder: BoardRowHolder): Ref | null {
  return holder.kind === 'user' || holder.kind === 'agent' || holder.kind === 'party'
    ? { kind: holder.kind, id: holder.id }
    : null;
}

function presetOf(holder: BoardRowHolder, card: CardTile): WaitingPreset {
  if (holder.kind === 'party') return { partyId: holder.id, until: null, note: null };
  if (holder.kind === 'until') return { partyId: null, until: holder.date, note: null };
  return {
    partyId: card.waitingFor?.partyId ?? null,
    until: card.waitingFor?.until ?? null,
    note: card.waitingFor?.note ?? null,
  };
}

/**
 * The plan for a drop, by where it lands:
 *
 * - another column: `column`; Done is sorted by `doneAt`, so a drop there names no place;
 * - Your turn: `owner` becomes the viewer and `waitingFor` is cleared;
 * - a person's or an agent's sub-row: `owner` becomes them and `waitingFor` is cleared;
 * - Waiting on someone else: ask whom or until when, then set `waitingFor`; the owner stays;
 * - Unassigned: `owner` becomes null, and `waitingFor` is cleared, or the card would stay
 *   in Waiting;
 * - between two cards: `after` and `before` name them, not in Done.
 *
 * A card whose turn is `blocked` cannot be dragged out of Waiting: the plan refuses and
 * names the blocker.
 */
export function planDrop(
  card: CardTile,
  turn: Turn,
  place: Place,
  target: Target,
  viewer: Ref,
): DropPlan {
  if (turn.reason === 'blocked' && target.group !== 'waiting') {
    return { kind: 'refuse', blocker: turn.via ?? null };
  }
  const request: MoveCardRequest = {};
  if (target.column !== card.column) request.column = target.column;

  if (target.column !== 'done') {
    const after = target.after ?? null;
    const before = target.before ?? null;
    const unchanged = sameCell(place, target) && after === place.previous && before === place.next;
    if (!unchanged) {
      if (after !== null) request.after = after;
      if (before !== null) request.before = before;
    }
  }

  const giveTo = (owner: Ref | null) => {
    if (owner === null ? card.owner !== null : !sameRef(card.owner, owner)) request.owner = owner;
    if (card.waitingFor !== null) request.waitingFor = null;
  };

  switch (target.group) {
    case 'your_turn':
      giveTo(viewer);
      break;
    case 'team':
    case 'agents': {
      const owner = refOfRow(target.holder);
      if (owner !== null) giveTo(owner);
      break;
    }
    case 'unassigned':
      giveTo(null);
      break;
    case 'waiting':
      // A done card has no turn; it keeps its owner's row.
      if (target.column === 'done') break;
      // Within its own row only the column or the place changes.
      if (place.group === 'waiting' && sameHolder(place.holder, target.holder)) break;
      return { kind: 'ask_waiting', request, preset: presetOf(target.holder, card) };
  }
  return Object.keys(request).length === 0 ? { kind: 'none' } : { kind: 'move', request };
}

/**
 * The group and the sub-row a card is in, from its turn, for a page
 * that has the card and not the Board, such as the open card. A done card has no turn
 * and stays in its owner's row, or in Unassigned.
 */
export function placeOfCard(
  card: Pick<CardTile, 'owner' | 'waitingFor'>,
  turn: Turn,
  viewer: Ref,
): Pick<Cell, 'group' | 'holder'> {
  const ownerRow = (): Pick<Cell, 'group' | 'holder'> => {
    const owner = card.owner;
    if (owner === null) return { group: 'unassigned', holder: { kind: 'nobody' } };
    if (sameRef(owner, viewer))
      return { group: 'your_turn', holder: { kind: 'user', id: owner.id } };
    if (owner.kind === 'agent') return { group: 'agents', holder: { kind: 'agent', id: owner.id } };
    if (owner.kind === 'party')
      return { group: 'waiting', holder: { kind: 'party', id: owner.id } };
    return { group: 'team', holder: { kind: 'user', id: owner.id } };
  };
  switch (turn.reason) {
    case 'party': {
      const id = card.waitingFor?.partyId ?? card.owner?.id;
      return { group: 'waiting', holder: id ? { kind: 'party', id } : { kind: 'blocked' } };
    }
    case 'until':
      return card.waitingFor?.until
        ? { group: 'waiting', holder: { kind: 'until', date: card.waitingFor.until } }
        : { group: 'waiting', holder: { kind: 'blocked' } };
    case 'blocked': {
      const holder = turn.holder;
      if (holder !== null && !Array.isArray(holder) && 'kind' in holder) {
        return { group: 'waiting', holder: { kind: holder.kind, id: holder.id } };
      }
      return { group: 'waiting', holder: { kind: 'blocked' } };
    }
    case 'unassigned':
      return { group: 'unassigned', holder: { kind: 'nobody' } };
    case 'owner':
    case 'none':
    default:
      // A card's turn has six reasons; the others are other kinds'.
      return ownerRow();
  }
}

/** One entry of "Move to…". */
export type MoveEntry =
  | { kind: 'column'; column: CardColumn; current: boolean; plan: DropPlan }
  | { kind: 'your_turn'; current: boolean; plan: DropPlan }
  | { kind: 'person'; userId: string; name: string; current: boolean; plan: DropPlan }
  | { kind: 'agent'; agentId: string; name: string; current: boolean; plan: DropPlan }
  | { kind: 'waiting'; current: boolean; plan: DropPlan }
  | { kind: 'unassigned'; current: boolean; plan: DropPlan }
  | { kind: 'up'; current: false; plan: DropPlan }
  | { kind: 'down'; current: false; plan: DropPlan };

export interface MoveMenu {
  /** Why the entries of Whose turn are left out: the id of the blocking card. */
  blockedBy: string | null | undefined;
  columns: MoveEntry[];
  turn: MoveEntry[];
  order: MoveEntry[];
}

/**
 * Who a card can be given to, from `GET /workspaces/:ws/people`. `disabled` is there
 * only for a reader with `agent.read`; without it every agent is
 * offered, and the server's 422 says which cannot hold the card.
 */
export interface Holders {
  people: readonly { userId: string; name: string }[];
  agents: readonly { id: string; name: string; disabled?: boolean | undefined }[];
}

export const COLUMNS: readonly CardColumn[] = ['todo', 'doing', 'done'];

/**
 * Every place a drag can reach, as entries of "Move to…": the columns, whose
 * turn it is, and the order. An entry that would be refused is not offered, and the
 * menu says why. The current column and holder carry a tick.
 */
export function moveMenu(
  card: CardTile,
  turn: Turn,
  place: Place,
  viewer: Ref,
  holders: Holders,
): MoveMenu {
  const plan = (target: Target) => planDrop(card, turn, place, target, viewer);
  const blocked = turn.reason === 'blocked';
  const keep = { column: card.column };

  const columns: MoveEntry[] = COLUMNS.map((column) => ({
    kind: 'column',
    column,
    current: card.column === column,
    plan: plan({ group: place.group, holder: place.holder, column }),
  }));

  const turnEntries: MoveEntry[] = [];
  if (!blocked) {
    turnEntries.push({
      kind: 'your_turn',
      current: place.group === 'your_turn',
      plan: plan({ group: 'your_turn', holder: { kind: 'user', id: viewer.id }, ...keep }),
    });
    for (const person of holders.people) {
      if (sameRef({ kind: 'user', id: person.userId }, viewer)) continue;
      const holder = { kind: 'user', id: person.userId } as const;
      turnEntries.push({
        kind: 'person',
        userId: person.userId,
        name: person.name,
        current: place.group === 'team' && sameHolder(place.holder, holder),
        plan: plan({ group: 'team', holder, ...keep }),
      });
    }
    for (const agent of holders.agents) {
      if (agent.disabled) continue;
      const holder = { kind: 'agent', id: agent.id } as const;
      turnEntries.push({
        kind: 'agent',
        agentId: agent.id,
        name: agent.name,
        current: place.group === 'agents' && sameHolder(place.holder, holder),
        plan: plan({ group: 'agents', holder, ...keep }),
      });
    }
  }
  // Always asks, also for a card that waits already: it changes whom or until when.
  turnEntries.push({
    kind: 'waiting',
    current: place.group === 'waiting',
    plan: {
      kind: 'ask_waiting',
      request: {},
      preset: {
        partyId: card.waitingFor?.partyId ?? null,
        until: card.waitingFor?.until ?? null,
        note: card.waitingFor?.note ?? null,
      },
    },
  });
  if (!blocked) {
    turnEntries.push({
      kind: 'unassigned',
      current: place.group === 'unassigned',
      plan: plan({ group: 'unassigned', holder: { kind: 'nobody' }, ...keep }),
    });
  }

  // Move up and Move down name the neighbour. Not in Done, which is sorted by date.
  const order: MoveEntry[] = [];
  if (card.column !== 'done') {
    if (place.previous !== null) {
      order.push({ kind: 'up', current: false, plan: plan({ ...place, before: place.previous }) });
    }
    if (place.next !== null) {
      order.push({ kind: 'down', current: false, plan: plan({ ...place, after: place.next }) });
    }
  }
  return { blockedBy: blocked ? (turn.via ?? null) : undefined, columns, turn: turnEntries, order };
}
