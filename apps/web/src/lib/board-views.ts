import type {
  BoardView,
  Calendar,
  PlanCard,
  PlanGate,
  PlanPost,
  SavedView,
  ViewQuery,
} from '@turnkeel/protocol';
import type { BoardSearch, GanttZoom } from '@/features/board/search';
import { dayKey, formatDate } from '@/lib/dates';
import { messages } from '@/messages';

/*
 * What the Board's other views work out: the days of a
 * month from Monday, the entries of each day, the geometry of the Gantt and its drags,
 * and how a saved view opens. Pure functions, so they are tested on their own. A date is
 * a calendar day, `2026-11-12`, with no time and no zone: it is counted in UTC, where no
 * day is longer than another.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

const pad = (value: number) => String(value).padStart(2, '0');

function utcOf(date: string): number {
  const [year = 1970, month = 1, day = 1] = date.split('-').map(Number);
  return Date.UTC(year, month - 1, day);
}

const dateOfUtc = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export const addDays = (date: string, days: number): string =>
  dateOfUtc(utcOf(date) + days * DAY_MS);

/** Days from `a` to `b`: 0 for the same day, negative when `b` is earlier. */
export const daysBetween = (a: string, b: string): number =>
  Math.round((utcOf(b) - utcOf(a)) / DAY_MS);

/** 1 for Monday to 7 for Sunday. */
export function weekdayOf(date: string): number {
  const day = new Date(utcOf(date)).getUTCDay();
  return day === 0 ? 7 : day;
}

/** The Monday of a date's week. */
export const mondayOf = (date: string): string => addDays(date, 1 - weekdayOf(date));

// --- The Calendar ----------------------------------------------------------------------------

/** `2026-11` of `2026-11-12`. */
export const monthOf = (date: string): string => date.slice(0, 7);

export function shiftMonth(month: string, by: number): string {
  const [year = 1970, number = 1] = month.split('-').map(Number);
  const total = year * 12 + (number - 1) + by;
  return `${Math.floor(total / 12)}-${pad((total % 12) + 1)}`;
}

/** The first and the last day of a month. */
export function monthRange(month: string): { first: string; last: string } {
  const first = `${month}-01`;
  return { first, last: addDays(`${shiftMonth(month, 1)}-01`, -1) };
}

/** "November 2026". */
export function monthName(month: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC',
    month: 'long',
    year: 'numeric',
  }).format(new Date(utcOf(`${month}-01`)));
}

/** "November", for "Nothing is due in November." */
export function monthNameAlone(month: string): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', month: 'long' }).format(
    new Date(utcOf(`${month}-01`)),
  );
}

export interface CalendarDay {
  date: string;
  /** False for the days of the months before and after, which fill the first and last week. */
  inMonth: boolean;
}

/** The weeks of a month's grid, Monday first, each of seven days. */
export function calendarWeeks(month: string): CalendarDay[][] {
  const { first, last } = monthRange(month);
  const start = mondayOf(first);
  const end = addDays(mondayOf(last), 6);
  const weeks: CalendarDay[][] = [];
  for (let monday = start; monday <= end; monday = addDays(monday, 7)) {
    weeks.push(
      Array.from({ length: 7 }, (_, index) => {
        const date = addDays(monday, index);
        return { date, inMonth: monthOf(date) === month };
      }),
    );
  }
  return weeks;
}

/** The days the Calendar reads for a month: its whole grid, from the first Monday. */
export function calendarRange(month: string): { from: string; to: string } {
  const weeks = calendarWeeks(month);
  return { from: weeks[0]![0]!.date, to: weeks.at(-1)![6]!.date };
}

export type CalendarEntry =
  | { kind: 'launch'; date: string }
  | { kind: 'milestone'; date: string; milestone: Calendar['milestones'][number] }
  | { kind: 'card'; date: string; card: PlanCard }
  | { kind: 'gate'; date: string; gate: PlanGate }
  /** A post on the day of its `scheduledAt` in the viewer's zone, or of its `plannedAt` (Projected). */
  | { kind: 'post'; date: string; post: PlanPost; projected: boolean };

/**
 * The entries of each day: the launch date and the milestones of
 * the day first, as they name it, then its cards, its gates and its posts in the order the
 * server gave them. A launch milestone stands for the launch date, which is then not drawn
 * twice. A post with a time is on the day of that time in the viewer's time zone
 * (`timeZone`, the browser's when not given); one with a planned date only is on that date,
 * marked Projected.
 */
export function entriesByDay(calendar: Calendar, timeZone?: string): Map<string, CalendarEntry[]> {
  const days = new Map<string, CalendarEntry[]>();
  const add = (entry: CalendarEntry) => {
    const list = days.get(entry.date);
    if (list) list.push(entry);
    else days.set(entry.date, [entry]);
  };
  const launchMilestone = calendar.milestones.some(
    (milestone) => milestone.launch && milestone.on === calendar.launchDate,
  );
  if (calendar.launchDate !== null && !launchMilestone) {
    add({ kind: 'launch', date: calendar.launchDate });
  }
  for (const milestone of calendar.milestones) {
    add({ kind: 'milestone', date: milestone.on, milestone });
  }
  for (const card of calendar.cards) {
    if (card.dueOn !== null) add({ kind: 'card', date: card.dueOn, card });
  }
  for (const gate of calendar.gates) {
    if (gate.due !== null) add({ kind: 'gate', date: gate.due, gate });
  }
  for (const post of calendar.posts) {
    if (post.scheduledAt !== null) {
      add({ kind: 'post', date: dayKey(post.scheduledAt, timeZone), post, projected: false });
    } else if (post.plannedAt !== null) {
      add({ kind: 'post', date: post.plannedAt, post, projected: true });
    }
  }
  return days;
}

/** A cell shows three entries, then "N more". */
export function cellEntries<Entry>(
  entries: readonly Entry[],
  max = 3,
): { shown: Entry[]; more: number } {
  if (entries.length <= max) return { shown: [...entries], more: 0 };
  return { shown: entries.slice(0, max), more: entries.length - max };
}

/** The days of a month that have an entry, in order: the List form leaves the others out. */
export function listDays(days: Map<string, CalendarEntry[]>, month: string): string[] {
  return [...days.keys()]
    .filter((date) => monthOf(date) === month && (days.get(date)?.length ?? 0) > 0)
    .sort();
}

// --- The Timeline ----------------------------------------------------------------------------

/**
 * Where each date sits on the Timeline's strip, from 0 to 1: the axis runs from the
 * earliest of the dates to the latest, today included.
 */
export function stripScale(dates: readonly string[], today: string): (date: string) => number {
  const all = [...dates, today].sort();
  const first = all[0] ?? today;
  const span = daysBetween(first, all.at(-1) ?? today);
  if (span === 0) return () => 0.5;
  return (date) => daysBetween(first, date) / span;
}

/**
 * A milestone's key suggested from its name: lower-case letters and digits
 * joined by single hyphens, at most 40. Empty when the name gives fewer than two.
 */
export function milestoneKeyFrom(name: string): string {
  const key = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
  return key.length >= 2 ? key : '';
}

// --- The Gantt -------------------------------------------------------------------------------

/** A day's width: 32 px with the zoom Week, 8 px with Month. */
export const DAY_WIDTH: Record<GanttZoom, number> = { week: 32, month: 8 };

/** How many days the chart shows, and how far Previous and Next move it. */
const SPAN: Record<GanttZoom, number> = { week: 56, month: 182 };
const STEP: Record<GanttZoom, number> = { week: 28, month: 91 };

/** A row of the chart is 36 px high, and its bar 20 px. */
export const ROW_HEIGHT = 36;
export const BAR_HEIGHT = 20;

/** The days the chart shows: from the URL's first day, or from the Monday a week before today. */
export function ganttWindow(
  today: string,
  from: string | undefined,
  zoom: GanttZoom,
): { from: string; to: string; days: number } {
  const first = from ?? mondayOf(addDays(today, -7));
  const days = SPAN[zoom];
  return { from: first, to: addDays(first, days - 1), days };
}

/** The first day after Previous (-1) or Next (1). */
export const ganttShift = (from: string, zoom: GanttZoom, direction: -1 | 1): string =>
  addDays(from, direction * STEP[zoom]);

/** Where a bar sits in the chart: from the start of its first day to the end of its last. */
export function barOf(
  startOn: string,
  dueOn: string,
  from: string,
  dayWidth: number,
): { left: number; width: number } {
  return {
    left: daysBetween(from, startOn) * dayWidth,
    width: (daysBetween(startOn, dueOn) + 1) * dayWidth,
  };
}

/** Whole days from a distance dragged, as a drag snaps to days. */
export const daysOfPixels = (pixels: number, dayWidth: number): number =>
  Math.round(pixels / dayWidth) + 0;

export type DragPart = 'move' | 'start' | 'end';

export interface PlanDates {
  startOn: string;
  dueOn: string;
}

/**
 * The dates after a drag of a number of days: the body moves both,
 * each end moves one, and an end never passes the other.
 */
export function draggedDates(dates: PlanDates, part: DragPart, days: number): PlanDates {
  if (part === 'move') {
    return { startOn: addDays(dates.startOn, days), dueOn: addDays(dates.dueOn, days) };
  }
  if (part === 'start') {
    const startOn = addDays(dates.startOn, days);
    return { startOn: startOn > dates.dueOn ? dates.dueOn : startOn, dueOn: dates.dueOn };
  }
  const dueOn = addDays(dates.dueOn, days);
  return { startOn: dates.startOn, dueOn: dueOn < dates.startOn ? dates.startOn : dueOn };
}

/** The day heads of the chart: each day with Week, a head per week with Month. */
export interface GanttHead {
  date: string;
  left: number;
  width: number;
}

export function ganttDays(from: string, days: number, dayWidth: number): GanttHead[] {
  return Array.from({ length: days }, (_, index) => ({
    date: addDays(from, index),
    left: index * dayWidth,
    width: dayWidth,
  }));
}

/** The weeks of the chart, from each Monday; the first may start before `from`. */
export function ganttWeeks(from: string, days: number, dayWidth: number): GanttHead[] {
  const weeks: GanttHead[] = [];
  const end = addDays(from, days - 1);
  for (let monday = mondayOf(from); monday <= end; monday = addDays(monday, 7)) {
    const start = monday < from ? from : monday;
    const last = addDays(monday, 6) > end ? end : addDays(monday, 6);
    weeks.push({
      date: monday,
      left: daysBetween(from, start) * dayWidth,
      width: (daysBetween(start, last) + 1) * dayWidth,
    });
  }
  return weeks;
}

export interface GanttRowDates {
  id: string;
  key: string;
  startOn: string;
  dueOn: string;
  blockedBy: readonly string[];
  /** The keys of the open blockers the card starts before. */
  startsBeforeDue: readonly string[];
}

export interface Arrow {
  /** The blocker's id and the card's id. */
  from: string;
  to: string;
  start: { x: number; y: number };
  end: { x: number; y: number };
  /** The card starts before this blocker is due: drawn dashed in the colour of Needs changes. */
  early: boolean;
  /**
   * Where the arrow crosses the rows between the two, when the plain way would run over
   * another card's bar: an x clear of every bar of those rows.
   */
  via?: number;
}

/** How far a vertical leg keeps from a bar it passes. */
const ARROW_CLEARANCE = 3;

/**
 * The arrows of the chart: one from the end of each blocker's bar to
 * the start of the card's bar, for each blocker on the chart.
 */
export function arrowsOf(rows: readonly GanttRowDates[], from: string, dayWidth: number): Arrow[] {
  const index = new Map(rows.map((row, place) => [row.id.toLowerCase(), place]));
  const arrows: Arrow[] = [];
  rows.forEach((row, place) => {
    for (const blockerId of row.blockedBy) {
      const at = index.get(blockerId.toLowerCase());
      if (at === undefined) continue;
      const blocker = rows[at]!;
      const before = barOf(blocker.startOn, blocker.dueOn, from, dayWidth);
      const after = barOf(row.startOn, row.dueOn, from, dayWidth);
      const arrow: Arrow = {
        from: blocker.id,
        to: row.id,
        start: { x: before.left + before.width, y: at * ROW_HEIGHT + ROW_HEIGHT / 2 },
        end: { x: after.left, y: place * ROW_HEIGHT + ROW_HEIGHT / 2 },
        early: row.startsBeforeDue.includes(blocker.key),
      };
      // The bars of the rows between: the vertical leg must not run over one of them, or
      // it reads as if that card were the one blocked.
      const between = rows
        .slice(Math.min(at, place) + 1, Math.max(at, place))
        .map((one) => barOf(one.startOn, one.dueOn, from, dayWidth));
      const clear = (x: number) =>
        between.every(
          (bar) => x < bar.left - ARROW_CLEARANCE || x > bar.left + bar.width + ARROW_CLEARANCE,
        );
      const out = arrow.start.x + 6;
      const into = arrow.end.x - 6;
      const plain = into >= out ? out : into;
      if (!clear(plain)) {
        const candidates = [
          into,
          out,
          ...between.flatMap((bar) => [bar.left - 6, bar.left + bar.width + 6]),
        ].filter((x) => x >= 0 && clear(x));
        candidates.sort((a, b) => Math.abs(a - plain) - Math.abs(b - plain));
        if (candidates[0] !== undefined) arrow.via = candidates[0];
      }
      arrows.push(arrow);
    }
  });
  return arrows;
}

/**
 * An arrow as an SVG path: out of the blocker's end, down or up to the card's row, and
 * into the start of its bar. When the card starts before the blocker ends, the path
 * goes back under the blocker's row first. With `via`, it crosses the rows between at
 * that x, clear of their bars.
 */
export function arrowPath(arrow: Arrow): string {
  const { start, end } = arrow;
  const out = start.x + 6;
  const into = end.x - 6;
  if (arrow.via !== undefined) {
    // Along the border under the blocker's row, through the rows between at `via`, and
    // along the border over the card's row.
    const down = end.y > start.y ? 1 : -1;
    const leave = start.y + (down * ROW_HEIGHT) / 2;
    const arrive = end.y - (down * ROW_HEIGHT) / 2;
    return `M ${start.x} ${start.y} H ${out} V ${leave} H ${arrow.via} V ${arrive} H ${into} V ${end.y} H ${end.x}`;
  }
  if (into >= out) {
    return `M ${start.x} ${start.y} H ${out} V ${end.y} H ${end.x}`;
  }
  const between = start.y + (end.y > start.y ? ROW_HEIGHT / 2 : -ROW_HEIGHT / 2);
  return `M ${start.x} ${start.y} H ${out} V ${between} H ${into} V ${end.y} H ${end.x}`;
}

/** What a card has of its dates, in words, for "Not on the chart". */
export function datesInWords(
  card: { startOn: string | null; dueOn: string | null },
  now: Date = new Date(),
): string {
  const m = messages.boardViews.gantt;
  const start = card.startOn === null ? null : formatDate(card.startOn, now);
  const due = card.dueOn === null ? null : formatDate(card.dueOn, now);
  if (start !== null && due !== null) return m.startsAndDue(start, due);
  if (due !== null) return m.dueNoStart(due);
  if (start !== null) return m.startsNoDue(start);
  return m.noDates;
}

// --- Saved views -----------------------------------------------------------------------------

/** The filters a saved view keeps, from the URL. */
export function queryOfSearch(search: BoardSearch): ViewQuery {
  const query: ViewQuery = {};
  if (search.owner !== undefined) query.owner = search.owner;
  if (search.q !== undefined) query.q = search.q;
  if (search.label !== undefined) query.label = search.label;
  if (search.milestone !== undefined) query.milestone = search.milestone;
  if (search.due !== undefined) query.due = search.due;
  if (search.epic !== undefined) query.epic = search.epic;
  if (search.by !== undefined) query.group = search.by;
  return query;
}

/**
 * Where a saved view opens: at its view's URL with its filters and
 * `saved`; a view of the Gantt as Lanes while the Gantt is off; and without a label or a
 * milestone that the project no longer has. `labels` and `milestones` are what the
 * project has now, or null while they are not known.
 */
export function openingOf(
  view: Pick<SavedView, 'id' | 'view' | 'query'>,
  project: string,
  have: {
    gantt: boolean;
    labels: ReadonlySet<string> | null;
    milestones: ReadonlySet<string> | null;
    /** The keys of the project's epics; an epic that is gone is dropped from the filter. */
    epics?: ReadonlySet<string> | null;
  },
): { view: BoardView; search: BoardSearch } {
  const search: BoardSearch = { project, saved: view.id };
  const { query } = view;
  if (query.owner !== undefined) search.owner = query.owner;
  if (query.q !== undefined) search.q = query.q;
  if (query.due !== undefined) search.due = query.due;
  if (query.label !== undefined) {
    const ids = query.label
      .toLowerCase()
      .split(',')
      .filter((id) => have.labels === null || have.labels.has(id));
    if (ids.length > 0) search.label = ids.join(',');
  }
  if (
    query.milestone !== undefined &&
    (have.milestones === null || have.milestones.has(query.milestone))
  ) {
    search.milestone = query.milestone;
  }
  if (
    query.epic !== undefined &&
    (query.epic === 'none' ||
      have.epics === undefined ||
      have.epics === null ||
      have.epics.has(query.epic))
  ) {
    search.epic = query.epic;
  }
  if (query.group !== undefined) search.by = query.group;
  return { view: view.view === 'gantt' && !have.gantt ? 'lanes' : view.view, search };
}

/**
 * Whether the head draws Views: once a filter is set, the view is not
 * Lanes, or there is a view to open.
 */
export function viewsShown(filtered: boolean, view: BoardView, views: number): boolean {
  return filtered || view !== 'lanes' || views > 0;
}

/**
 * Whether the person may rename or remove a view: their own view while it is
 * not shared, and a shared one under `view.share`.
 */
export function mayChangeView(
  view: Pick<SavedView, 'ownerUserId' | 'shared'>,
  userId: string,
  shareViews: boolean,
): boolean {
  if (view.shared) return shareViews;
  return view.ownerUserId.toLowerCase() === userId.toLowerCase();
}
