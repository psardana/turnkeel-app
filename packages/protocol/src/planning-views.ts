import { z } from 'zod';
import { cardColumns, cardKeySchema } from './card.js';
import { agentText, noticeField, personText, type TextKinds } from './human-text.js';
import { dateSchema, idSchema, timestampSchema } from './ids.js';
import { labelTagOf, milestoneKeySchema, viewQuerySchema } from './planning.js';
import { postStatuses } from './post-status.js';
import { turnSchema } from './turn.js';

/*
 * The answers of the Board's other views (section 8): the Calendar,
 * the Timeline and the Gantt. Each carries `today`, the workspace's date that overdue was
 * worked out for, and lists only what the caller may read.
 */

function planCardOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  return z.strictObject({
    id: idSchema,
    key: cardKeySchema,
    title: text.marked,
    column: z.enum(cardColumns),
    doneAt: timestampSchema.nullable(),
    dueOn: dateSchema.nullable(),
    startOn: dateSchema.nullable(),
    milestoneId: idSchema.nullable(),
    labels: z.array(labelTagOf(text)),
    blockedBy: z.array(idSchema),
    turn: turnSchema,
    overdue: z.boolean(),
  });
}

export const planCardSchema = planCardOf(personText);

export type PlanCard = z.infer<typeof planCardSchema>;

function planGateOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  return z.strictObject({
    id: idSchema,
    key: z.string(),
    title: text.marked,
    area: text.always,
    state: z.enum(['open', 'passed', 'failed', 'na']),
    due: dateSchema.nullable(),
    milestoneId: idSchema.nullable(),
    turn: turnSchema,
    overdue: z.boolean(),
  });
}

export const planGateSchema = planGateOf(personText);

export type PlanGate = z.infer<typeof planGateSchema>;

function planMilestoneOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  return z.strictObject({
    id: idSchema,
    key: milestoneKeySchema,
    name: text.always,
    on: dateSchema,
    description: text.always.nullable(),
    launch: z.boolean(),
  });
}

function planPostOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  return z.strictObject({
    id: idSchema,
    /** Its title, or null when it has none; the page then shows its channel. */
    title: text.marked.nullable(),
    channel: text.always,
    status: z.enum(postStatuses),
    scheduledAt: timestampSchema.nullable(),
    /** A projected date: the Calendar marks it Projected. */
    plannedAt: dateSchema.nullable(),
    turn: turnSchema,
  });
}

export const planPostSchema = planPostOf(personText);

export type PlanPost = z.infer<typeof planPostSchema>;

/** The filters every view takes, as the Board's. */
export const planViewQuerySchema = z.strictObject({
  ...viewQuerySchema.shape,
  from: dateSchema.optional(),
  to: dateSchema.optional(),
});

export type PlanViewQuery = z.infer<typeof planViewQuerySchema>;

function calendarOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  return z.strictObject({
    today: dateSchema,
    from: dateSchema,
    to: dateSchema,
    /** Cards whose `dueOn` is in the range, done ones included. */
    cards: z.array(planCardOf(text)),
    /** Gates whose `due` is in the range, for a caller with `gate.read`. */
    gates: z.array(planGateOf(text)),
    milestones: z.array(planMilestoneOf(text)),
    /** The project's launch date when it is in the range. */
    launchDate: dateSchema.nullable(),
    /**
     * Posts whose `scheduledAt` falls in the range or within a day of it (the page
     * puts each on its day in the viewer's time zone), or whose `plannedAt` is in it, for a
     * caller with `post.read`. Skipped posts are left out.
     */
    posts: z.array(planPostOf(text)),
  });
}

/** `GET .../projects/:p/calendar`, with posts. */
export const calendarSchema = calendarOf(personText);

export type Calendar = z.infer<typeof calendarSchema>;

export const agentCalendarSchema = z.strictObject({
  ...calendarOf(agentText).shape,
  ...noticeField,
});

function buildBriefOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  return z.strictObject({
    id: idSchema,
    key: z.string(),
    title: text.marked,
    milestoneId: idSchema.nullable(),
    archivedAt: timestampSchema.nullable(),
  });
}

function timelineOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  return z.strictObject({
    today: dateSchema,
    launchDate: dateSchema.nullable(),
    milestones: z.array(
      z.strictObject({
        ...planMilestoneOf(text).shape,
        progress: z.strictObject({
          done: z.number().int().nonnegative(),
          of: z.number().int().nonnegative(),
        }),
        /** Its date is before `today` and it is not all done. */
        pastItsDate: z.boolean(),
        cards: z.array(planCardOf(text)),
        gates: z.array(planGateOf(text)),
        builds: z.array(buildBriefOf(text)),
        /**
         * The gate files that name it, which keep it from being removed: only for a
         * caller who reads gates, and wrapped for an agent, as a file's path is its text.
         */
        gateFiles: z.array(text.always),
      }),
    ),
    /** What belongs to no milestone. */
    none: z.strictObject({ cards: z.array(planCardOf(text)), gates: z.array(planGateOf(text)) }),
  });
}

/** `GET .../projects/:p/timeline`. */
export const timelineSchema = timelineOf(personText);

export type Timeline = z.infer<typeof timelineSchema>;

export const agentTimelineSchema = z.strictObject({
  ...timelineOf(agentText).shape,
  ...noticeField,
});

function ganttOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  const card = planCardOf(text);
  return z.strictObject({
    today: dateSchema,
    from: dateSchema,
    to: dateSchema,
    /** Cards with a start not after their due date, by `startOn`, then `rank`. */
    rows: z.array(
      z.strictObject({
        ...card.shape,
        /** The keys of the open blockers this card starts before. */
        startsBeforeDue: z.array(z.string()),
      }),
    ),
    /** Open cards that lack a date, or whose start is after their due date. */
    notOnChart: z.array(card),
  });
}

/** `GET .../projects/:p/gantt`, while the Gantt is on. */
export const ganttSchema = ganttOf(personText);

export type Gantt = z.infer<typeof ganttSchema>;

export const agentGanttSchema = z.strictObject({ ...ganttOf(agentText).shape, ...noticeField });
