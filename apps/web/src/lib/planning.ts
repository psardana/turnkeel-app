import { can, nextRuleDates, type RuleOfDates } from '@turnkeel/core';
import { queryOptions } from '@tanstack/react-query';
import {
  calendarSchema,
  cardTimeSchema,
  cardViewSchema,
  ganttSchema,
  labelSchema,
  milestoneSchema,
  planningAtStart,
  planSchema,
  recurrenceListSchema,
  recurrenceRuleSchema,
  savedViewListSchema,
  savedViewSchema,
  timeEntrySchema,
  timelineSchema,
  timeZoneListSchema,
  workspaceSchema,
  type AddChecklistRequest,
  type BoardView,
  type CreateLabelRequest,
  type CreateMilestoneRequest,
  type CreateRecurrenceRequest,
  type CreateTimeEntryRequest,
  type CreateViewRequest,
  type DueFilter,
  type Me,
  type PlanCardRequest,
  type PlanningSwitches,
  type PlanViewQuery,
  type RecurrenceRule,
  type RecurrenceUnit,
  type UpdateChecklistItemRequest,
  type UpdateLabelRequest,
  type UpdateMilestoneRequest,
  type UpdateRecurrenceRequest,
  type UpdateTimeEntryRequest,
  type UpdateViewRequest,
} from '@turnkeel/protocol';
import { z } from 'zod';
import { api, seg } from './api';
import { formatDate } from './dates';
import { messages } from '@/messages';
import { principalOf } from './permissions';
import { keys } from './queries';

/*
 * Planning in the web app: the reads and
 * writes of a card's plan and checklist, milestones, labels, saved views, recurrence
 * rules and time entries, the Board's three other views, and what a page works out from
 * them. The switches come from `GET /me`: a feature that is off has no route link, no
 * field and no view.
 */

const ws_ = (ws: string) => `/workspaces/${seg(ws)}`;
const project_ = (ws: string, project: string) => `${ws_(ws)}/projects/${seg(project)}`;

/** The switches of a workspace as `GET /me` carries them; a new workspace's while it is not known yet. */
export function planningOf(me: Me | undefined, workspaceId: string): PlanningSwitches {
  const found = me?.workspaces.find((one) => one.workspace.id === workspaceId);
  return found?.workspace.planning ?? planningAtStart;
}

/** What the person may do of planning in one project. */
export interface PlanningAbilities {
  /** A card's dates, milestone, labels and checklist: `card.update`. */
  planCards: boolean;
  writeMilestones: boolean;
  writeLabels: boolean;
  /** Make and change epics: `epic.write`. */
  writeEpics: boolean;
  /** Accept or drop a proposed epic: `epic.accept`, a person's. */
  acceptEpics: boolean;
  /** Remove a milestone, a label or an epic: `planning.remove`. */
  remove: boolean;
  /** The launch milestone and its date: `project.update`. */
  launch: boolean;
  shareViews: boolean;
  writeRules: boolean;
  /** Everyone's time: `time.read`. Each person reads their own without it. */
  readAllTime: boolean;
  writeTime: boolean;
  manageTime: boolean;
  readGates: boolean;
  readBuilds: boolean;
}

export function planningAbilities(
  me: Me,
  workspaceId: string,
  projectId: string,
): PlanningAbilities {
  const principal = principalOf(me);
  const allowed = (action: string) =>
    can(principal, action as 'card.read', { workspaceId, projectId }).allowed;
  return {
    planCards: allowed('card.update'),
    writeMilestones: allowed('milestone.write'),
    writeLabels: allowed('label.write'),
    writeEpics: allowed('epic.write'),
    acceptEpics: allowed('epic.accept'),
    remove: allowed('planning.remove'),
    launch: allowed('project.update'),
    shareViews: allowed('view.share'),
    writeRules: allowed('recurrence.write'),
    readAllTime: allowed('time.read'),
    writeTime: allowed('time.write'),
    manageTime: allowed('time.manage'),
    readGates: allowed('gate.read'),
    readBuilds: allowed('build.read'),
  };
}

// --- Query keys --------------------------------------------------------------------------

export const planningKeys = {
  /** Everything of planning in the workspace: milestones, labels, the views of the Board. */
  all: (ws: string) => [...keys.workspace(ws), 'planning'] as const,
  plan: (ws: string, project: string) =>
    [...keys.workspace(ws), 'planning', 'plan', project.toUpperCase()] as const,
  view: (ws: string, project: string, view: BoardView, query: PlanViewQuery) =>
    [...keys.workspace(ws), 'planning', view, project.toUpperCase(), query] as const,
  saved: (ws: string, project: string) =>
    [...keys.workspace(ws), 'planning', 'saved', project.toUpperCase()] as const,
  rules: (ws: string, project: string) =>
    [...keys.workspace(ws), 'planning', 'rules', project.toUpperCase()] as const,
  time: (ws: string) => [...keys.workspace(ws), 'planning', 'time'] as const,
  timeZones: ['time-zones'] as const,
};

// --- Reads -----------------------------------------------------------------------------------

/** A project's milestones with their progress, and its labels (`read_plan`). */
export const planQuery = (ws: string, project: string) =>
  queryOptions({
    queryKey: planningKeys.plan(ws, project),
    queryFn: ({ signal }) => api('GET', `${project_(ws, project)}/plan`, planSchema, { signal }),
  });

const queryString = (query: PlanViewQuery) => {
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(query)) {
    if (value !== undefined && value !== '') search.set(name, String(value));
  }
  const text = search.toString();
  return text === '' ? '' : `?${text}`;
};

export const calendarQuery = (ws: string, project: string, query: PlanViewQuery) =>
  queryOptions({
    queryKey: planningKeys.view(ws, project, 'calendar', query),
    queryFn: ({ signal }) =>
      api('GET', `${project_(ws, project)}/calendar${queryString(query)}`, calendarSchema, {
        signal,
      }),
  });

export const timelineQuery = (ws: string, project: string, query: PlanViewQuery) =>
  queryOptions({
    queryKey: planningKeys.view(ws, project, 'timeline', query),
    queryFn: ({ signal }) =>
      api('GET', `${project_(ws, project)}/timeline${queryString(query)}`, timelineSchema, {
        signal,
      }),
  });

export const ganttQuery = (ws: string, project: string, query: PlanViewQuery) =>
  queryOptions({
    queryKey: planningKeys.view(ws, project, 'gantt', query),
    queryFn: ({ signal }) =>
      api('GET', `${project_(ws, project)}/gantt${queryString(query)}`, ganttSchema, { signal }),
  });

export const savedViewsQuery = (ws: string, project: string) =>
  queryOptions({
    queryKey: planningKeys.saved(ws, project),
    queryFn: ({ signal }) =>
      api('GET', `${project_(ws, project)}/views`, savedViewListSchema, { signal }),
  });

export const rulesQuery = (ws: string, project: string) =>
  queryOptions({
    queryKey: planningKeys.rules(ws, project),
    queryFn: ({ signal }) =>
      api('GET', `${project_(ws, project)}/recurring`, recurrenceListSchema, { signal }),
  });

export const timeZonesQuery = queryOptions({
  queryKey: planningKeys.timeZones,
  queryFn: ({ signal }) => api('GET', '/time-zones', timeZoneListSchema, { signal }),
  staleTime: Infinity,
});

// --- Writes ----------------------------------------------------------------------------------

export const planCard = (id: string, body: PlanCardRequest) =>
  api('POST', `/cards/${seg(id)}/plan`, cardViewSchema, { body });

export const addChecklistItems = (cardId: string, body: AddChecklistRequest) =>
  api('POST', `/cards/${seg(cardId)}/checklist`, cardViewSchema, { body });

export const updateChecklistItem = (id: string, body: UpdateChecklistItemRequest) =>
  api('PATCH', `/checklist-items/${seg(id)}`, cardViewSchema, { body });

export const removeChecklistItem = (id: string) =>
  api('DELETE', `/checklist-items/${seg(id)}`, cardViewSchema);

export const createMilestone = (ws: string, project: string, body: CreateMilestoneRequest) =>
  api('POST', `${project_(ws, project)}/milestones`, milestoneSchema, { body });

export const updateMilestone = (id: string, body: UpdateMilestoneRequest) =>
  api('PATCH', `/milestones/${seg(id)}`, milestoneSchema, { body });

export const removeMilestone = (id: string) =>
  api('DELETE', `/milestones/${seg(id)}`, milestoneSchema);

export const createLabel = (ws: string, project: string, body: CreateLabelRequest) =>
  api('POST', `${project_(ws, project)}/labels`, labelSchema, { body });

export const updateLabel = (id: string, body: UpdateLabelRequest) =>
  api('PATCH', `/labels/${seg(id)}`, labelSchema, { body });

export const removeLabel = (id: string) => api('DELETE', `/labels/${seg(id)}`, labelSchema);

export const createView = (ws: string, project: string, body: CreateViewRequest) =>
  api('POST', `${project_(ws, project)}/views`, savedViewSchema, { body });

export const updateView = (id: string, body: UpdateViewRequest) =>
  api('PATCH', `/views/${seg(id)}`, savedViewSchema, { body });

export const removeView = (id: string) => api('DELETE', `/views/${seg(id)}`, savedViewSchema);

export const createRule = (ws: string, project: string, body: CreateRecurrenceRequest) =>
  api('POST', `${project_(ws, project)}/recurring`, recurrenceRuleSchema, { body });

export const updateRule = (id: string, body: UpdateRecurrenceRequest) =>
  api('PATCH', `/recurring/${seg(id)}`, recurrenceRuleSchema, { body });

export const removeRule = (id: string) =>
  api('DELETE', `/recurring/${seg(id)}`, recurrenceRuleSchema);

export const cardTimeQuery = (ws: string, cardId: string) =>
  queryOptions({
    queryKey: [...planningKeys.time(ws), cardId.toLowerCase()] as const,
    queryFn: ({ signal }) => api('GET', `/cards/${seg(cardId)}/time`, cardTimeSchema, { signal }),
  });

export const recordTime = (cardId: string, body: CreateTimeEntryRequest) =>
  api('POST', `/cards/${seg(cardId)}/time`, timeEntrySchema, { body });

export const updateTime = (id: string, body: UpdateTimeEntryRequest) =>
  api('PATCH', `/time-entries/${seg(id)}`, timeEntrySchema, { body });

export const removeTime = (id: string) =>
  api('DELETE', `/time-entries/${seg(id)}`, timeEntrySchema);

/** `PATCH /workspaces/:ws` with the switches or the time zone (`workspace.update`). */
export const updateWorkspacePlanning = (
  ws: string,
  body: { planning?: Partial<PlanningSwitches>; timeZone?: string },
) => api('PATCH', ws_(ws), workspaceSchema, { body });

// --- What the pages work out -----------------------------------------------------------------

/** "Due 18 Nov", or "Overdue, due 10 Nov". */
export function dueText(dueOn: string, overdue: boolean, now: Date = new Date()): string {
  const date = formatDate(dueOn, now);
  return overdue ? `Overdue, due ${date}` : `Due ${date}`;
}

/** "3 h 20 min", "45 min", "2 h". */
export function formatMinutes(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${rest} min`;
  if (rest === 0) return `${hours} h`;
  return `${hours} h ${rest} min`;
}

const weekdayNames = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

/** A rule in words: "Every week on Monday", "Every 2 months on the 31st". */
export function ruleInWords(rule: {
  every: number;
  unit: RecurrenceUnit;
  weekdays: readonly number[];
  monthDay: number | null;
}): string {
  const unit = rule.every === 1 ? rule.unit : `${rule.every} ${rule.unit}s`;
  const every = `Every ${unit}`;
  if (rule.unit === 'week' && rule.weekdays.length > 0) {
    const days = rule.weekdays.map((day) => weekdayNames[day - 1] ?? '');
    const list =
      days.length === 1 ? days[0] : `${days.slice(0, -1).join(', ')} and ${days.at(-1) ?? ''}`;
    return `${every} on ${list}`;
  }
  if (rule.unit === 'month' && rule.monthDay !== null)
    return `${every} on the ${ordinal(rule.monthDay)}`;
  return every;
}

function ordinal(day: number): string {
  const tens = day % 100;
  if (tens >= 11 && tens <= 13) return `${day}th`;
  return `${day}${['th', 'st', 'nd', 'rd'][day % 10] ?? 'th'}`;
}

/** "Next cards: 16 Nov, 23 Nov, 30 Nov", worked out by `core`. */
export function nextCardDates(rule: RuleOfDates, from: string, count = 3): string[] {
  try {
    return nextRuleDates(rule, from, count);
  } catch {
    return [];
  }
}

/**
 * Where a rule stands, for its line in the settings: "Next card on 16 Nov", or "Waits for
 * APP-31 to be done". The server says the next date before its job has run
 * a paused rule makes none, which its Paused tag says.
 */
export function ruleState(rule: RecurrenceRule, now: Date = new Date()): string | null {
  const m = messages.planning;
  if (rule.lastCard?.open) return m.ruleWaits(rule.lastCard.key);
  if (rule.pausedAt !== null || rule.nextOn === null) return null;
  return m.ruleNextOn(formatDate(rule.nextOn, now));
}

/** The due filter's words. */
export const dueFilterNames: Record<DueFilter, string> = {
  overdue: 'Overdue',
  today: 'Due today',
  week: 'Due in 7 days',
  none: 'No due date',
  any: 'Has a due date',
};

/** The view switch's words, and each view's path under the Board. */
export const boardViewNames: Record<BoardView, string> = {
  lanes: 'Lanes',
  calendar: 'Calendar',
  timeline: 'Timeline',
  gantt: 'Gantt',
};

/** Today's date in a time zone, as `YYYY-MM-DD`. */
export function todayIn(timeZone: string, now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
  return parts;
}

/** `{ items }` of milestones or labels, for a page that lists them alone. */
export const listOf = <T extends z.ZodType>(item: T) => z.object({ items: z.array(item) });
