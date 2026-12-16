import type {
  DueFilter,
  GateState,
  PlanningFeature,
  PlanningSwitches,
  RecurrenceUnit,
} from '@turnkeel/protocol';

/*
 * The pure parts of planning: days in a
 * time zone, overdue, the Board's due filter, the dates of a recurrence rule
 * a milestone's progress and the switches. Dates are `YYYY-MM-DD` strings,
 * days with no time and no zone. Days in a time zone are worked out
 * with `Intl.DateTimeFormat`, which does no I/O.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Whether a planning feature is on in a workspace. A switch the stored value does not
 * name is on, as the row reader has it, so the two never disagree.
 */
export function featureOn(planning: PlanningSwitches, feature: PlanningFeature): boolean {
  return planning[feature] !== false;
}

const formats = new Map<string, Intl.DateTimeFormat>();

function formatIn(timeZone: string): Intl.DateTimeFormat {
  let format = formats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    formats.set(timeZone, format);
  }
  return format;
}

/** True when the runtime knows the IANA time zone `timeZone`. */
export function isKnownTimeZone(timeZone: string): boolean {
  try {
    formatIn(timeZone);
    return true;
  } catch {
    return false;
  }
}

/**
 * The IANA names that the runtime's list gives under an older alias (ICU follows CLDR,
 * which keeps names such as `Asia/Calcutta`). A person looks for Kolkata or Kyiv.
 */
const CANONICAL_ZONES: Readonly<Record<string, string>> = {
  'Africa/Asmera': 'Africa/Asmara',
  'America/Buenos_Aires': 'America/Argentina/Buenos_Aires',
  'America/Catamarca': 'America/Argentina/Catamarca',
  'America/Coral_Harbour': 'America/Atikokan',
  'America/Cordoba': 'America/Argentina/Cordoba',
  'America/Godthab': 'America/Nuuk',
  'America/Indianapolis': 'America/Indiana/Indianapolis',
  'America/Jujuy': 'America/Argentina/Jujuy',
  'America/Louisville': 'America/Kentucky/Louisville',
  'America/Mendoza': 'America/Argentina/Mendoza',
  'Asia/Calcutta': 'Asia/Kolkata',
  'Asia/Katmandu': 'Asia/Kathmandu',
  'Asia/Rangoon': 'Asia/Yangon',
  'Asia/Saigon': 'Asia/Ho_Chi_Minh',
  'Atlantic/Faeroe': 'Atlantic/Faroe',
  'Europe/Kiev': 'Europe/Kyiv',
  'Pacific/Enderbury': 'Pacific/Kanton',
  'Pacific/Ponape': 'Pacific/Pohnpei',
  'Pacific/Truk': 'Pacific/Chuuk',
};

/**
 * The time zones a workspace is offered: the runtime's
 * list with each older alias replaced by its canonical IANA name, when the runtime knows
 * that name, sorted, `UTC` first. An alias stored before is still accepted and kept.
 */
export function offeredTimeZones(known: readonly string[] = Intl.supportedValuesOf('timeZone')) {
  const names = new Set<string>();
  for (const zone of known) {
    const canonical = CANONICAL_ZONES[zone];
    names.add(canonical !== undefined && isKnownTimeZone(canonical) ? canonical : zone);
  }
  names.delete('UTC');
  return ['UTC', ...[...names].sort()];
}

/**
 * The date it is at `at` in `timeZone`: the workspace's date. Overdue is
 * worked out from it and recurrence rules make their cards by it.
 */
export function dayIn(at: Date, timeZone: string): string {
  const parts = formatIn(timeZone).formatToParts(at);
  const part = (type: string) => parts.find((one) => one.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

const toTime = (date: string) => Date.parse(`${date}T00:00:00.000Z`);
const fromTime = (time: number) => new Date(time).toISOString().slice(0, 10);

/** `date` moved by `days` days, counted as dates: summer time moves nothing. */
export function addDays(date: string, days: number): string {
  return fromTime(toTime(date) + days * DAY_MS);
}

/** How many days `to` is after `from`. */
export function daysBetween(from: string, to: string): number {
  return Math.round((toTime(to) - toTime(from)) / DAY_MS);
}

/** The day of the week, 1 (Monday) to 7 (Sunday). */
export function weekdayOf(date: string): number {
  const day = new Date(toTime(date)).getUTCDay();
  return day === 0 ? 7 : day;
}

/** The last day of a month, 28 to 31. `month` is 1 to 12. */
export function lastDayOf(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

// --- Overdue and the due filter ------------------------------------------------------

/** What overdue needs of a card. */
export interface CardForOverdue {
  readonly dueOn: string | null;
  readonly doneAt: unknown;
  readonly archivedAt: unknown;
}

/**
 * R73: a card is overdue while its `dueOn` is before `today`, the workspace's date, and it
 * is neither done nor archived. Every place that says overdue reads this function.
 */
export function isCardOverdue(card: CardForOverdue, today: string): boolean {
  return card.dueOn !== null && card.dueOn < today && !card.doneAt && !card.archivedAt;
}

/** What overdue needs of a gate. */
export interface GateForOverdue {
  readonly due: string | null;
  readonly state: GateState;
  readonly removedAt: unknown;
}

/** R73: a gate is overdue while its `due` is before `today`, it is open or failed, and it is not removed. */
export function isGateOverdue(gate: GateForOverdue, today: string): boolean {
  return (
    gate.due !== null &&
    gate.due < today &&
    (gate.state === 'open' || gate.state === 'failed') &&
    !gate.removedAt
  );
}

/**
 * The Board's due filter: `overdue`; `today`; `week`, which is `today` and the six
 * days after it; `none`; `any`.
 */
export function dueMatches(filter: DueFilter, card: CardForOverdue, today: string): boolean {
  switch (filter) {
    case 'overdue':
      return isCardOverdue(card, today);
    case 'today':
      return card.dueOn === today;
    case 'week':
      return card.dueOn !== null && card.dueOn >= today && card.dueOn <= addDays(today, 6);
    case 'none':
      return card.dueOn === null;
    case 'any':
      return card.dueOn !== null;
  }
}

/**
 * The due filter applied to a gate, by its `due` as `dueMatches` reads a card's
 * `dueOn`: `overdue` is `isGateOverdue`, so a passed or removed gate is never overdue.
 */
export function gateDueMatches(filter: DueFilter, gate: GateForOverdue, today: string): boolean {
  switch (filter) {
    case 'overdue':
      return isGateOverdue(gate, today);
    case 'today':
      return gate.due === today;
    case 'week':
      return gate.due !== null && gate.due >= today && gate.due <= addDays(today, 6);
    case 'none':
      return gate.due === null;
    case 'any':
      return gate.due !== null;
  }
}

// --- Recurrence rules -----------------------------------------------

/** The rule of dates of a recurrence rule. */
export interface RuleOfDates {
  readonly every: number;
  readonly unit: RecurrenceUnit;
  /** For `week`: 1 (Monday) to 7. */
  readonly weekdays: readonly number[];
  /** For `month`: 1 to 31; a month without that day uses its last day. */
  readonly monthDay: number | null;
  readonly startsOn: string;
}

const yearMonth = (date: string) => ({
  year: Number(date.slice(0, 4)),
  month: Number(date.slice(5, 7)),
  day: Number(date.slice(8, 10)),
});

/** The Monday of the week `date` is in. */
const mondayOf = (date: string) => addDays(date, 1 - weekdayOf(date));

/** True when `date` is a date of the rule: on or after `startsOn`, in its pattern. */
export function isRuleDate(rule: RuleOfDates, date: string): boolean {
  if (date < rule.startsOn) return false;
  switch (rule.unit) {
    case 'day':
      return daysBetween(rule.startsOn, date) % rule.every === 0;
    case 'week': {
      if (!rule.weekdays.includes(weekdayOf(date))) return false;
      const weeks = daysBetween(mondayOf(rule.startsOn), mondayOf(date)) / 7;
      return weeks % rule.every === 0;
    }
    case 'month': {
      const start = yearMonth(rule.startsOn);
      const at = yearMonth(date);
      const months = (at.year - start.year) * 12 + (at.month - start.month);
      if (months % rule.every !== 0) return false;
      const wanted = Math.min(rule.monthDay ?? 1, lastDayOf(at.year, at.month));
      return at.day === wanted;
    }
  }
}

/** The longest gap between two dates of any rule, with room: 12 months or 52 weeks or 365 days. */
const SEARCH_DAYS = 800;

/** The first date of the rule on or after `date` (and never before `startsOn`). */
export function firstRuleDateOnOrAfter(rule: RuleOfDates, date: string): string {
  let day = date < rule.startsOn ? rule.startsOn : date;
  for (let step = 0; step < SEARCH_DAYS; step += 1) {
    if (isRuleDate(rule, day)) return day;
    day = addDays(day, 1);
  }
  throw new Error('A rule of dates has no date within its longest gap.');
}

/** The first date of the rule after `date`. */
export function firstRuleDateAfter(rule: RuleOfDates, date: string): string {
  return firstRuleDateOnOrAfter(rule, addDays(date, 1));
}

/** The next `count` dates of the rule from `from` on: "Next cards: 16 Nov, 23 Nov, 30 Nov". */
export function nextRuleDates(rule: RuleOfDates, from: string, count: number): string[] {
  const dates: string[] = [];
  let day = from;
  while (dates.length < count) {
    const next = firstRuleDateOnOrAfter(rule, day);
    dates.push(next);
    day = addDays(next, 1);
  }
  return dates;
}

/** What the job knows of the card a rule made last. */
export interface LastCardOfRule {
  /** Neither done nor archived. */
  readonly open: boolean;
  /** The workspace's date on which it was done or archived, when it is closed. */
  readonly closedOn: string | null;
}

/**
 * One run of the recurrence job for one rule: the rule's `nextOn` after the
 * run, and whether to make a card today. A rule has at most one open card: while the card
 * it made last is open, `nextOn` is empty, so a card reopened before its date puts the rule
 * back to waiting. Once that card is done or archived, the next card comes on the first
 * date of the rule after the day it closed, or on or after `startsOn` for a rule that has
 * made none; a date that has passed is moved to the first date on or after `today`, so the
 * dates missed are never made.
 */
export function recurrenceStep(input: {
  readonly rule: RuleOfDates;
  readonly nextOn: string | null;
  readonly last: LastCardOfRule | null;
  readonly today: string;
}): { nextOn: string | null; make: boolean } {
  const { rule, last, today } = input;
  if (last !== null && last.open) return { nextOn: null, make: false };
  let nextOn = input.nextOn;
  if (nextOn === null) {
    nextOn =
      last === null || last.closedOn === null
        ? firstRuleDateOnOrAfter(rule, rule.startsOn)
        : firstRuleDateAfter(rule, last.closedOn);
  }
  if (nextOn < today) nextOn = firstRuleDateOnOrAfter(rule, today);
  if (nextOn === today) return { nextOn: null, make: true };
  return { nextOn, make: false };
}

// --- Milestones ---------------------------------------------------------------------------

/**
 * How much of a milestone is done: its cards that are done and its gates that
 * are passed or not applicable, of its cards and gates that are neither archived nor
 * removed. Its builds are listed and not counted.
 */
export function milestoneProgress(
  cards: readonly { readonly doneAt: unknown; readonly archivedAt: unknown }[],
  gates: readonly { readonly state: GateState; readonly removedAt: unknown }[],
): { done: number; of: number } {
  let done = 0;
  let of = 0;
  for (const card of cards) {
    if (card.archivedAt) continue;
    of += 1;
    if (card.doneAt) done += 1;
  }
  for (const gate of gates) {
    if (gate.removedAt) continue;
    of += 1;
    if (gate.state === 'passed' || gate.state === 'na') done += 1;
  }
  return { done, of };
}

/** A milestone whose date is before `today` and that is not all done says "Past its date". */
export function pastItsDate(on: string, progress: { done: number; of: number }, today: string) {
  return on < today && progress.done < progress.of;
}
