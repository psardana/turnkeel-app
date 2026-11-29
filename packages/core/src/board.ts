import {
  boardGroups,
  type BoardGroupName,
  type BoardRowHolder,
  type CardColumn,
  type Ref,
  type Turn,
} from '@turnkeel/protocol';
import { sameRef } from './ref.js';
import { compareByRank, type CardForTurn } from './turn.js';

/** A card on the Board with its turn. The server passes its own tiles and gets them back in place. */
export interface BoardEntry {
  readonly card: CardForTurn & { readonly column: CardColumn };
  readonly turn: Turn;
}

export interface BoardRowLayout<Entry extends BoardEntry> {
  readonly holder: BoardRowHolder;
  /** The open cards of the row. */
  count: number;
  readonly todo: Entry[];
  readonly doing: Entry[];
  readonly done: Entry[];
}

export interface BoardGroupLayout<Entry extends BoardEntry> {
  readonly group: BoardGroupName;
  /** The open cards of the group. */
  count: number;
  readonly rows: BoardRowLayout<Entry>[];
}

const time = (value: Date | string | null) =>
  value === null ? 0 : (value instanceof Date ? value : new Date(value)).getTime();

/** Where a card goes: its group and the row in it. */
function placeOf(
  entry: BoardEntry,
  viewer: Ref,
): { group: BoardGroupName; holder: BoardRowHolder } {
  const { card, turn } = entry;
  const ownerRow = (owner: Ref | null): { group: BoardGroupName; holder: BoardRowHolder } => {
    if (owner === null) return { group: 'unassigned', holder: { kind: 'nobody' } };
    if (sameRef(owner, viewer)) return { group: 'your_turn', holder: { ...viewer } };
    if (owner.kind === 'agent') return { group: 'agents', holder: { ...owner } };
    if (owner.kind === 'party') return { group: 'waiting', holder: { ...owner } };
    return { group: 'team', holder: { ...owner } };
  };

  switch (turn.reason) {
    // A done card has no turn. It stays in the row of its owner, or in Unassigned.
    case 'none':
      return ownerRow(card.owner);
    case 'owner':
      return ownerRow(turn.holder as Ref);
    case 'unassigned':
      return { group: 'unassigned', holder: { kind: 'nobody' } };
    case 'until':
      return { group: 'waiting', holder: { kind: 'until', date: card.waitingFor?.until ?? '' } };
    case 'party':
    case 'blocked': {
      const holder = turn.holder;
      if (holder === null || Array.isArray(holder) || 'can' in holder) {
        return { group: 'waiting', holder: { kind: 'blocked' } };
      }
      const ref = holder;
      return { group: 'waiting', holder: { kind: ref.kind, id: ref.id } };
    }
    default:
      // A card's turn has only the six reasons above; the others are other kinds'.
      return ownerRow(card.owner);
  }
}

function sameHolder(a: BoardRowHolder, b: BoardRowHolder): boolean {
  if (a.kind !== b.kind) return false;
  if ('id' in a && 'id' in b) return a.id.toLowerCase() === b.id.toLowerCase();
  if (a.kind === 'until' && b.kind === 'until') return a.date === b.date;
  return true;
}

/**
 * The Board: rows are turn groups, columns are To do, In progress and Done.
 * A card's group follows the reason of its turn, so each card is in exactly one group:
 *
 * - Your turn: reason `owner` with the viewer as holder. Always there, with one row.
 * - Team: reason `owner` with another person, one row per person.
 * - Agents: reason `owner` with an agent, one row per agent.
 * - Waiting on someone else: reasons `party`, `until` and `blocked`, one row per party,
 *   per date, and per holder of a first open blocker; `blocked` holds the cards whose
 *   blocker nobody holds or the viewer may not read.
 * - Unassigned: reason `unassigned`.
 *
 * A done card has no turn: it stays in the row of its owner, in Done, or in Unassigned
 * when it has none. To do and In progress are sorted by rank, then number; Done by
 * `doneAt`, newest first. Rows are ordered by the holder's name (`nameOf`); dates come
 * after the names, earliest first, and the `blocked` row last. Archived cards are left
 * out by whoever calls this.
 */
export function boardLayout<Entry extends BoardEntry>(
  entries: readonly Entry[],
  viewer: Ref,
  nameOf: (ref: Ref) => string = (ref) => ref.id,
): BoardGroupLayout<Entry>[] {
  const groups = boardGroups.map((group): BoardGroupLayout<Entry> => ({
    group,
    count: 0,
    rows:
      group === 'your_turn'
        ? [{ holder: { ...viewer }, count: 0, todo: [], doing: [], done: [] }]
        : [],
  }));

  for (const entry of entries) {
    const place = placeOf(entry, viewer);
    const group = groups.find((candidate) => candidate.group === place.group)!;
    let row = group.rows.find((candidate) => sameHolder(candidate.holder, place.holder));
    if (!row) {
      row = { holder: place.holder, count: 0, todo: [], doing: [], done: [] };
      group.rows.push(row);
    }
    if (entry.card.doneAt !== null || entry.card.column === 'done') {
      row.done.push(entry);
      continue;
    }
    row[entry.card.column].push(entry);
    row.count += 1;
    group.count += 1;
  }

  const holderKey = (holder: BoardRowHolder): [number, string] => {
    switch (holder.kind) {
      case 'user':
      case 'agent':
      case 'party':
        return [0, `${nameOf(holder).toLowerCase()}\u0000${holder.id.toLowerCase()}`];
      case 'until':
        return [1, holder.date];
      case 'blocked':
        return [2, ''];
      case 'nobody':
        return [3, ''];
    }
  };
  for (const group of groups) {
    group.rows.sort((a, b) => {
      const [x, xs] = holderKey(a.holder);
      const [y, ys] = holderKey(b.holder);
      return x - y || (xs < ys ? -1 : xs > ys ? 1 : 0);
    });
    for (const row of group.rows) {
      row.todo.sort((a, b) => compareByRank(a.card, b.card));
      row.doing.sort((a, b) => compareByRank(a.card, b.card));
      row.done.sort(
        (a, b) => time(b.card.doneAt) - time(a.card.doneAt) || b.card.number - a.card.number,
      );
    }
  }
  return groups;
}
