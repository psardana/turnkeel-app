import type { Board, BoardCard, CardTile, CardView, Ref } from '@turnkeel/protocol';
import { testId } from './events';

/** The viewer of the card tests. */
export const ME: Ref = { kind: 'user', id: testId(10) };

/** A card's tile for a test, owned by the viewer, in To do. */
export function tileOf(overrides: Partial<CardTile> = {}): CardTile {
  return {
    id: testId(100),
    workspaceId: testId(1),
    createdAt: '2026-11-10T09:00:00.000Z',
    createdBy: { kind: 'user', id: ME.id },
    updatedAt: '2026-11-10T09:00:00.000Z',
    updatedBy: { kind: 'user', id: ME.id },
    projectId: testId(2),
    number: 1,
    key: 'APP-1',
    title: 'Write the store description',
    owner: ME,
    column: 'todo',
    priority: 'normal',
    rank: '0002',
    area: null,
    waitingFor: null,
    blockedBy: [],
    byHand: false,
    links: [],
    source: null,
    doneAt: null,
    archivedAt: null,
    rev: 1,
    titleBy: 'user',
    titleDraft: null,
    dueOn: null,
    startOn: null,
    milestoneId: null,
    labelIds: [],
    recurrenceId: null,
    epicId: null,
    ...overrides,
  };
}

export const entryOf = (card: CardTile): BoardCard => ({
  card,
  turn: card.owner
    ? { holder: card.owner, reason: 'owner' }
    : { holder: null, reason: 'unassigned' },
  statusLine: null,
  overdue: false,
  labels: [],
  milestone: null,
  epic: null,
  checklist: { done: 0, total: 0 },
});

/** A Board with the viewer's row in Your turn and an empty group for each other one. */
export function boardOf(todo: CardTile[], doing: CardTile[] = []): Board {
  return {
    today: '2026-11-11',
    todayEndsAt: '2026-11-12T00:00:00.000Z',
    groups: [
      {
        group: 'your_turn',
        count: todo.length + doing.length,
        rows: [
          {
            holder: { kind: 'user', id: ME.id },
            count: todo.length + doing.length,
            todo: todo.map(entryOf),
            doing: doing.map(entryOf),
            done: [],
          },
        ],
      },
      { group: 'team', count: 0, rows: [] },
      { group: 'agents', count: 0, rows: [] },
      { group: 'waiting', count: 0, rows: [] },
      { group: 'unassigned', count: 0, rows: [] },
    ],
    doneShown: 0,
    doneTotal: 0,
    planToday: '2026-11-11',
  };
}

/** The open card of a test, from a tile and a body. */
export function viewOf(card: CardTile, body = ''): CardView {
  return {
    today: '2026-11-11',
    todayEndsAt: '2026-11-12T00:00:00.000Z',
    card: { ...card, body, bodyBy: 'user', bodyDraft: null },
    turn: card.owner
      ? { holder: card.owner, reason: 'owner' }
      : { holder: null, reason: 'unassigned' },
    statusLines: [],
    blockers: [],
    unblocks: [],
    planToday: '2026-11-11',
    overdue: false,
    checklist: [],
    milestone: null,
    labels: [],
    epic: null,
    recurrence: null,
    time: null,
  };
}
