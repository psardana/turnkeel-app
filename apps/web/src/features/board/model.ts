import type { Board, BoardCard, BoardRowHolder, CardColumn, People, Ref } from '@turnkeel/protocol';
import type { MoveSubject } from '@/features/card/move-runner';
import type { DropPlan } from '@/lib/drop';
import type { Names } from '@/lib/holders';
import type { CardAbilities } from '@/lib/permissions';
import type { BoardSearch } from './search';

/** What every part of the Board needs. */
export interface BoardContext {
  board: Board;
  viewer: Ref;
  names: Names;
  people: People | undefined;
  keyOf: (id: string) => string | null;
  can: CardAbilities;
  slug: string;
  project: string;
  search: BoardSearch;
  /** The key of the open card, whose tile is drawn selected. */
  openKey: string | null;
  run: (plan: DropPlan, subject: MoveSubject) => void;
}

export const holderKey = (holder: BoardRowHolder) =>
  holder.kind === 'until'
    ? `until:${holder.date}`
    : 'id' in holder
      ? `${holder.kind}:${holder.id}`
      : holder.kind;

/** Every card's key by its id, for the blocked tag of a tile. */
export function keysOf(board: Board): Map<string, string> {
  const map = new Map<string, string>();
  for (const group of board.groups) {
    for (const row of group.rows) {
      for (const entry of [...row.todo, ...row.doing, ...row.done])
        map.set(entry.card.id, entry.card.key);
    }
  }
  return map;
}

const tilesOf = (row: Board['groups'][number]['rows'][number]) =>
  row.todo.length + row.doing.length + row.done.length;

/**
 * The groups the Board draws: Your turn always; Team when the
 * workspace has more than one person, or when it holds a card; Agents, Waiting on
 * someone else and Unassigned when they hold a card.
 */
export function visibleGroups(board: Board, people: People | undefined): Board['groups'] {
  return board.groups.filter((group) => {
    if (group.group === 'your_turn') return true;
    const any = group.rows.some((row) => tilesOf(row) > 0);
    if (group.group === 'team') return any || (people?.people.length ?? 0) > 1;
    return any;
  });
}

/**
 * The rows of a group on a phone: one list, by column, In progress
 * then To do, each by rank; Done last, newest first.
 */
export function phoneRows(
  group: Board['groups'][number],
): { entry: BoardCard; holder: BoardRowHolder; column: CardColumn }[] {
  const rows: { entry: BoardCard; holder: BoardRowHolder; column: CardColumn }[] = [];
  const byRank = (a: BoardCard, b: BoardCard) =>
    a.card.rank < b.card.rank ? -1 : a.card.rank > b.card.rank ? 1 : a.card.number - b.card.number;
  for (const column of ['doing', 'todo'] as const) {
    const list = group.rows.flatMap((row) =>
      row[column].map((entry) => ({ entry, holder: row.holder, column })),
    );
    list.sort((a, b) => byRank(a.entry, b.entry));
    rows.push(...list);
  }
  const done = group.rows.flatMap((row) =>
    row.done.map((entry) => ({ entry, holder: row.holder, column: 'done' as const })),
  );
  done.sort((a, b) => ((a.entry.card.doneAt ?? '') < (b.entry.card.doneAt ?? '') ? 1 : -1));
  rows.push(...done);
  return rows;
}
