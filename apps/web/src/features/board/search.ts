import {
  boardViews,
  dueFilters,
  epicFilterSchema,
  labelFilterSchema,
  milestoneKeySchema,
  ownerFilterSchema,
  type BoardView,
  type DueFilter,
} from '@turnkeel/protocol';

/**
 * The Board's URL, since filters are part of the URL: the project by its key, the
 * text search, one person or one agent, how many done cards are shown, and the open
 * card by its key. Also the labels (ids joined by commas, so a link
 * survives a rename), a milestone by its key, the due filter, the saved view that is
 * open, and what each of the other views keeps of its own: the Calendar's month and
 * its List, the Gantt's first day, its zoom and its Table.
 */
export interface BoardSearch {
  project?: string;
  q?: string;
  /** `user:<id>` or `agent:<id>`. */
  owner?: string;
  done?: number;
  card?: string;
  label?: string;
  milestone?: string;
  due?: DueFilter;
  /** An epic's key, or `none` for the cards in no epic. */
  epic?: string;
  /** Group by epic: Lanes by epic instead of by whose turn. */
  by?: 'epic';
  /** The id of the saved view that is open. */
  saved?: string;
  /** The Calendar's month, `2026-11`. */
  month?: string;
  /**
   * The form a person picked: the Calendar's Month or List, the Gantt's Chart or Table.
   * Without it each view takes the form of its width.
   */
  layout?: BoardLayout;
  /** The Gantt's first day. */
  from?: string;
  zoom?: GanttZoom;
}

export const boardLayouts = ['month', 'list', 'chart', 'table'] as const;

/** Reads the URL. A value that does not fit is left out, never an error. */
export function parseBoardSearch(search: Record<string, unknown>): BoardSearch {
  const result: BoardSearch = {};
  if (typeof search.project === 'string' && /^[A-Za-z]{2,6}$/.test(search.project)) {
    result.project = search.project.toUpperCase();
  }
  if (typeof search.q === 'string' && search.q.trim() !== '') result.q = search.q.slice(0, 200);
  if (
    typeof search.owner === 'string' &&
    search.owner !== 'none' &&
    ownerFilterSchema.safeParse(search.owner).success
  ) {
    result.owner = search.owner;
  }
  const done = Number(search.done);
  if (Number.isInteger(done) && done > 6 && done <= 200) result.done = done;
  if (typeof search.card === 'string' && /^[A-Za-z]{2,6}-[1-9][0-9]*$/.test(search.card)) {
    result.card = search.card.toUpperCase();
  }
  if (typeof search.label === 'string' && labelFilterSchema.safeParse(search.label).success) {
    const ids = [...new Set(search.label.toLowerCase().split(','))];
    result.label = ids.join(',');
  }
  if (
    typeof search.milestone === 'string' &&
    milestoneKeySchema.safeParse(search.milestone).success
  ) {
    result.milestone = search.milestone;
  }
  if (typeof search.due === 'string' && (dueFilters as readonly string[]).includes(search.due)) {
    result.due = search.due as DueFilter;
  }
  if (typeof search.epic === 'string' && epicFilterSchema.safeParse(search.epic).success) {
    result.epic = search.epic;
  }
  if (search.by === 'epic') result.by = 'epic';
  if (typeof search.saved === 'string' && UUID.test(search.saved)) {
    result.saved = search.saved.toLowerCase();
  }
  if (typeof search.month === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(search.month)) {
    result.month = search.month;
  }
  if (
    typeof search.layout === 'string' &&
    (boardLayouts as readonly string[]).includes(search.layout)
  ) {
    result.layout = search.layout as BoardLayout;
  }
  if (
    isDateOnly(search.from) &&
    new Date(`${search.from}T00:00:00Z`).toISOString().startsWith(search.from)
  ) {
    result.from = search.from;
  }
  if (search.zoom === 'month') result.zoom = 'month';
  return result;
}

/**
 * What the view switch keeps when it moves to another view: the project and the filters,
 * and Group by epic, which only Lanes draws.
 */
export function filtersOf(search: BoardSearch): BoardFilterSearch {
  const result: BoardFilterSearch = {};
  for (const name of [
    'project',
    'q',
    'owner',
    'label',
    'milestone',
    'due',
    'epic',
    'by',
  ] as const) {
    const value = search[name];
    if (value !== undefined) (result as Record<string, unknown>)[name] = value;
  }
  return result;
}

export { boardViews };
