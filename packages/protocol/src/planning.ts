import { z } from 'zod';
import { commonFields } from './common.js';
import { agentText, noticeField, personText, type TextKinds } from './human-text.js';
import { dateSchema, idSchema, timestampSchema } from './ids.js';
import { controlButLineBreaks, oneLine, refusedText } from './line.js';
import { refSchema } from './ref.js';

/*
 * Planning: milestones, labels, checklist items, saved views,
 * recurrence rules and time entries, the switches of a workspace, and the requests that
 * write them. The answers of the Board's three other views are in `planning-views.ts`,
 * which needs the card's schemas.
 */

// --- Limits ------------------------------------------------------------

export const CHECKLIST_ITEMS_MAX = 50;
export const CHECKLIST_TEXT_MAX = 200;
export const CARD_LABELS_MAX = 10;
export const PROJECT_LABELS_MAX = 50;
export const LABEL_NAME_MAX = 40;
export const MILESTONE_NAME_MAX = 80;
export const MILESTONE_DESCRIPTION_MAX = 2000;
export const VIEW_NAME_MAX = 60;
export const VIEWS_PER_PERSON_MAX = 50;
export const TIME_MINUTES_MAX = 1440;
export const TIME_NOTE_MAX = 200;
export const CALENDAR_DAYS_MAX = 92;
export const GANTT_DAYS_MAX = 366;
export const RECURRENCE_DUE_AFTER_MAX = 365;
/** Milestones a project holds that are not removed. */
export const PROJECT_MILESTONES_MAX = 200;
/** Recurrence rules a project holds that are not removed, paused ones included. */
export const PROJECT_RULES_MAX = 100;

// --- The switches -------------------------------------------------------

/** The four planning features a workspace can hide. */
export const planningFeatures = ['recurring', 'timeTracking', 'gantt', 'savedViews'] as const;

export type PlanningFeature = (typeof planningFeatures)[number];

/** `planning` of a workspace: each feature is on or off, as an Owner or Admin set it. */
export const planningSwitchesSchema = z.strictObject({
  recurring: z.boolean(),
  timeTracking: z.boolean(),
  gantt: z.boolean(),
  savedViews: z.boolean(),
});

export type PlanningSwitches = z.infer<typeof planningSwitchesSchema>;

/** Every switch on: the demo, and every workspace there was before 14 Nov 2026. */
export const planningOn: PlanningSwitches = {
  recurring: true,
  timeTracking: true,
  gantt: true,
  savedViews: true,
};

/**
 * An IANA time zone name, such as `Europe/Berlin`. The server checks that it
 * knows the zone; the schema only bounds its shape.
 */
export const timeZoneSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(
    /^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/,
    'Use a time zone name such as Europe/Berlin.',
  );

// --- Milestones and labels ---------------------------------------------------------------

/** A milestone's key: 2 to 40 lower-case letters, digits and hyphens. */
export const milestoneKeySchema = z
  .string()
  .min(2)
  .max(40)
  .regex(
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
    'Use 2 to 40 lower-case letters, digits and single hyphens.',
  );

export const milestoneNameSchema = oneLine(MILESTONE_NAME_MAX);

/**
 * An epic or a milestone as a request names it: its key or its id. The
 * schemas of epics are in `epic.ts`; these two are here, where the plan and the views
 * that name an epic are.
 */
export const epicRefSchema = z.string().trim().min(1).max(40);

/** Markdown of at most 2,000 characters: line breaks and tabs, no other control character. */
export const milestoneDescriptionSchema = z
  .string()
  .max(MILESTONE_DESCRIPTION_MAX)
  .refine(
    (value) => !controlButLineBreaks.test(value),
    refusedText('Use text without control characters other than line breaks and tabs.'),
  );

/** The six colours of a label. None is teal, red or amber. */
export const labelColours = ['blue', 'violet', 'pink', 'green', 'plum', 'slate'] as const;

export type LabelColour = (typeof labelColours)[number];

export const labelNameSchema = oneLine(LABEL_NAME_MAX);

function milestoneOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  return z.strictObject({
    ...commonFields,
    projectId: idSchema,
    key: milestoneKeySchema,
    name: text.always,
    on: dateSchema,
    description: text.always.nullable(),
    removedAt: timestampSchema.nullable(),
    /** True for the project's launch milestone. */
    launch: z.boolean(),
  });
}

/** A milestone. Its name and description are always wrapped for an agent (7.1). */
export const milestoneSchema = milestoneOf(personText);

export type Milestone = z.infer<typeof milestoneSchema>;

export const agentMilestoneSchema = milestoneOf(agentText);

export type AgentMilestone = z.infer<typeof agentMilestoneSchema>;

export function milestoneBriefOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  return z.strictObject({
    id: idSchema,
    key: milestoneKeySchema,
    name: text.always,
    on: dateSchema,
  });
}

/** What a card, a gate or a build shows of its milestone. */
export const milestoneBriefSchema = milestoneBriefOf(personText);

export type MilestoneBrief = z.infer<typeof milestoneBriefSchema>;

export const agentMilestoneBriefSchema = milestoneBriefOf(agentText);

function labelOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  return z.strictObject({
    ...commonFields,
    projectId: idSchema,
    name: text.always,
    colour: z.enum(labelColours),
    removedAt: timestampSchema.nullable(),
  });
}

/** A label. Its name is always wrapped for an agent (7.1). */
export const labelSchema = labelOf(personText);

export type Label = z.infer<typeof labelSchema>;

export const agentLabelSchema = labelOf(agentText);

export type AgentLabel = z.infer<typeof agentLabelSchema>;

export function labelTagOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  return z.strictObject({ id: idSchema, name: text.always, colour: z.enum(labelColours) });
}

/** What a tile and the open card show of a label: its name and colour. */
export const labelTagSchema = labelTagOf(personText);

export type LabelTag = z.infer<typeof labelTagSchema>;

export const agentLabelTagSchema = labelTagOf(agentText);

/** `GET .../projects/:p/milestones` and `.../labels`, and `read_plan`. */
function planOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  return z.strictObject({
    milestones: z.array(
      z.strictObject({
        ...milestoneOf(text).shape,
        /** How much is done: cards done, and gates passed or not applicable. */
        progress: z.strictObject({
          done: z.number().int().nonnegative(),
          of: z.number().int().nonnegative(),
        }),
      }),
    ),
    labels: z.array(labelOf(text)),
  });
}

export const planSchema = planOf(personText);

export type Plan = z.infer<typeof planSchema>;

export const agentPlanSchema = z.strictObject({ ...planOf(agentText).shape, ...noticeField });

export type AgentPlan = z.infer<typeof agentPlanSchema>;

// --- Checklist items ---------------------------------------------------------------------

export const checklistTextSchema = oneLine(CHECKLIST_TEXT_MAX);

export function checklistItemOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  return z.strictObject({
    id: idSchema,
    cardId: idSchema,
    /** Wrapped for an agent unless an agent or the system wrote it (`textBy`). */
    text: text.marked,
    rank: z.string(),
    done: z.boolean(),
    /** Who ticked it and when, from the principal and the server's clock. */
    doneBy: refSchema.nullable(),
    doneAt: timestampSchema.nullable(),
    textBy: z.enum(['user', 'outside', 'agent', 'system']),
  });
}

/** One item of a card's checklist. It is not a card: no owner, no turn. */
export const checklistItemSchema = checklistItemOf(personText);

export type ChecklistItem = z.infer<typeof checklistItemSchema>;

export const agentChecklistItemSchema = checklistItemOf(agentText);

export type AgentChecklistItem = z.infer<typeof agentChecklistItemSchema>;

/** `GET`, and the answer of every write, of a card's checklist by key (`update_checklist`). */
export const checklistSchema = z.strictObject({
  cardId: idSchema,
  key: z.string(),
  items: z.array(checklistItemSchema),
});

export type Checklist = z.infer<typeof checklistSchema>;

export const agentChecklistSchema = z.strictObject({
  cardId: idSchema,
  key: z.string(),
  items: z.array(agentChecklistItemSchema),
  ...noticeField,
});

const uniqueIdList = (max: number) =>
  z
    .array(idSchema)
    .max(max)
    .refine(
      (ids) => new Set(ids.map((id) => id.toLowerCase())).size === ids.length,
      'Name each item once.',
    );

/** `POST /cards/:id/checklist`: items added at the end, or after `after`. */
export const addChecklistRequestSchema = z.strictObject({
  texts: z.array(checklistTextSchema).min(1).max(CHECKLIST_ITEMS_MAX),
  after: idSchema.optional(),
});

export type AddChecklistRequest = z.infer<typeof addChecklistRequestSchema>;

/** `PATCH /checklist-items/:id`: its text, its tick, or its place. */
export const updateChecklistItemRequestSchema = z
  .strictObject({
    text: checklistTextSchema.optional(),
    done: z.boolean().optional(),
    before: idSchema.optional(),
    after: idSchema.optional(),
  })
  .refine((value) => Object.keys(value).length > 0, 'Say what to change.');

export type UpdateChecklistItemRequest = z.infer<typeof updateChecklistItemRequestSchema>;

/** `POST /workspaces/:ws/cards/:key/checklist`: the input of `update_checklist`. */
export const changeChecklistRequestSchema = z
  .strictObject({
    add: z.array(checklistTextSchema).max(CHECKLIST_ITEMS_MAX).optional(),
    done: uniqueIdList(CHECKLIST_ITEMS_MAX).optional(),
    notDone: uniqueIdList(CHECKLIST_ITEMS_MAX).optional(),
    edit: z
      .array(z.strictObject({ item: idSchema, text: checklistTextSchema }))
      .max(CHECKLIST_ITEMS_MAX)
      .optional(),
    remove: uniqueIdList(CHECKLIST_ITEMS_MAX).optional(),
  })
  .refine((value) => Object.keys(value).length > 0, 'Say what to change.');

export type ChangeChecklistRequest = z.infer<typeof changeChecklistRequestSchema>;

// --- The plan of a card -----------------------------------------------------

/** A label as a request names it: its id, or its name in the card's project. */
const labelRefSchema = z
  .string()
  .trim()
  .min(1)
  .max(LABEL_NAME_MAX + 4);

/**
 * `POST /cards/:id/plan` and `.../cards/:key/plan`, under `card.update`. It changes the
 * card's dates, milestone, labels and epic and nothing else, not `rev` or `updatedAt`.
 * `milestone` and `epic` are a key or an id. Labels are added and removed by id or
 * name.
 */
export const planCardRequestSchema = z
  .strictObject({
    dueOn: dateSchema.nullable().optional(),
    startOn: dateSchema.nullable().optional(),
    milestone: z.string().trim().min(1).max(40).nullable().optional(),
    addLabels: z.array(labelRefSchema).max(CARD_LABELS_MAX).optional(),
    removeLabels: z.array(labelRefSchema).max(PROJECT_LABELS_MAX).optional(),
    /** Its epic by key or id, or null to take it out of its epic. */
    epic: epicRefSchema.nullable().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, 'Say what to change.');

export type PlanCardRequest = z.infer<typeof planCardRequestSchema>;

// --- Milestones and labels: writes --------------------------------------------------------

/** `POST .../projects/:p/milestones`, under `milestone.write`. */
export const createMilestoneRequestSchema = z.strictObject({
  key: milestoneKeySchema,
  name: milestoneNameSchema,
  on: dateSchema,
  description: milestoneDescriptionSchema.nullable().default(null),
});

export type CreateMilestoneRequest = z.infer<typeof createMilestoneRequestSchema>;

/** `PATCH /milestones/:id`. A change of the launch milestone's date needs `project.update`. */
export const updateMilestoneRequestSchema = z
  .strictObject({
    key: milestoneKeySchema.optional(),
    name: milestoneNameSchema.optional(),
    on: dateSchema.optional(),
    description: milestoneDescriptionSchema.nullable().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, 'Say what to change.');

export type UpdateMilestoneRequest = z.infer<typeof updateMilestoneRequestSchema>;

/** `PUT .../projects/:p/milestones/:key` (`save_milestone`): makes it with `name` and `on`, or changes it. */
export const saveMilestoneRequestSchema = z
  .strictObject({
    name: milestoneNameSchema.optional(),
    on: dateSchema.optional(),
    description: milestoneDescriptionSchema.nullable().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, 'Say what to change.');

export type SaveMilestoneRequest = z.infer<typeof saveMilestoneRequestSchema>;

/** `POST .../projects/:p/labels`, under `label.write`. */
export const createLabelRequestSchema = z.strictObject({
  name: labelNameSchema,
  colour: z.enum(labelColours),
});

export type CreateLabelRequest = z.infer<typeof createLabelRequestSchema>;

/** `PATCH /labels/:id`: rename or recolour. */
export const updateLabelRequestSchema = z
  .strictObject({ name: labelNameSchema.optional(), colour: z.enum(labelColours).optional() })
  .refine((value) => Object.keys(value).length > 0, 'Say what to change.');

export type UpdateLabelRequest = z.infer<typeof updateLabelRequestSchema>;

/** `save_label` over REST: a label by its name, made with `colour`, or renamed or recoloured. */
export const saveLabelRequestSchema = z.strictObject({
  name: labelNameSchema,
  colour: z.enum(labelColours).optional(),
  rename: labelNameSchema.optional(),
});

export type SaveLabelRequest = z.infer<typeof saveLabelRequestSchema>;

/** `PUT /builds/:id/milestone`, under `build.post`: a milestone key, or null. */
export const buildMilestoneRequestSchema = z.strictObject({
  milestone: milestoneKeySchema.nullable(),
});

export type BuildMilestoneRequest = z.infer<typeof buildMilestoneRequestSchema>;

/** `GET .../projects/:p/milestones` and `.../labels` with `removed=true` list removed ones too. */
export const planQuerySchema = z.strictObject({
  removed: z.enum(['true', 'false']).optional(),
});

// --- The Board's filters and views --------------------------------------------------------

/** The due filter of the Board. `week` is `today` and the six days after it. */
export const dueFilters = ['overdue', 'today', 'week', 'none', 'any'] as const;

export type DueFilter = (typeof dueFilters)[number];

/** The four views of the Board. */
export const boardViews = ['lanes', 'calendar', 'timeline', 'gantt'] as const;

export type BoardView = (typeof boardViews)[number];

/** `label` in a URL: label ids joined by commas, so that a link survives a rename. */
export const labelFilterSchema = z
  .string()
  .max(40 * 37)
  .regex(
    /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}(,[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})*$/,
  );

/**
 * Whose cards a filter keeps: `user:<id>`, `agent:<id>`, `party:<id>`, or `none` for the
 * cards with no owner.
 */
export const ownerFilterSchema = z.union([
  z.literal('none'),
  z
    .string()
    .regex(
      /^(user|agent|party):[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/,
    ),
]);

/** The filters of the Board that a saved view keeps, and the views read. */
export const viewQuerySchema = z.strictObject({
  // Checked as the Board's own: any other text was a 500.
  owner: ownerFilterSchema.optional(),
  q: z.string().trim().min(1).max(200).optional(),
  label: labelFilterSchema.optional(),
  milestone: milestoneKeySchema.optional(),
  due: z.enum(dueFilters).optional(),
  /** An epic's key or `none`, and Group by epic. */
  epic: epicFilterSchema.optional(),
  group: z.literal('epic').optional(),
});

export type ViewQuery = z.infer<typeof viewQuerySchema>;

export const savedViewSchema = z.strictObject({
  ...commonFields,
  projectId: idSchema,
  ownerUserId: idSchema,
  name: z.string(),
  shared: z.boolean(),
  view: z.enum(boardViews),
  query: viewQuerySchema,
});

export type SavedView = z.infer<typeof savedViewSchema>;

export const savedViewListSchema = z.strictObject({ items: z.array(savedViewSchema) });

export type SavedViewList = z.infer<typeof savedViewListSchema>;

export const viewNameSchema = oneLine(VIEW_NAME_MAX);

/** `POST .../projects/:p/views`: a person saves the view they are on. */
export const createViewRequestSchema = z.strictObject({
  name: viewNameSchema,
  shared: z.boolean().default(false),
  view: z.enum(boardViews),
  query: viewQuerySchema.default({}),
});

export type CreateViewRequest = z.infer<typeof createViewRequestSchema>;

export const updateViewRequestSchema = z
  .strictObject({
    name: viewNameSchema.optional(),
    shared: z.boolean().optional(),
    view: z.enum(boardViews).optional(),
    query: viewQuerySchema.optional(),
  })
  .refine((value) => Object.keys(value).length > 0, 'Say what to change.');

export type UpdateViewRequest = z.infer<typeof updateViewRequestSchema>;

// --- Recurrence rules ---------------------------------------------------------------------

export const recurrenceUnits = ['day', 'week', 'month'] as const;

export type RecurrenceUnit = (typeof recurrenceUnits)[number];

/** The rule of dates of a recurrence rule. */
export const recurrenceRuleFieldsSchema = z
  .strictObject({
    every: z.number().int().min(1).max(365),
    unit: z.enum(recurrenceUnits),
    weekdays: z.array(z.number().int().min(1).max(7)).max(7).optional(),
    monthDay: z.number().int().min(1).max(31).optional(),
    startsOn: dateSchema,
    dueAfterDays: z.number().int().min(0).max(RECURRENCE_DUE_AFTER_MAX).default(0),
  })
  .superRefine((value, ctx) => {
    const max = value.unit === 'day' ? 365 : value.unit === 'week' ? 52 : 12;
    if (value.every > max) {
      ctx.addIssue({ code: 'custom', path: ['every'], message: `Use 1 to ${max}.` });
    }
    if (value.unit === 'week' && (value.weekdays === undefined || value.weekdays.length === 0)) {
      ctx.addIssue({ code: 'custom', path: ['weekdays'], message: 'Name one or more weekdays.' });
    }
    if (value.unit !== 'week' && value.weekdays !== undefined && value.weekdays.length > 0) {
      ctx.addIssue({ code: 'custom', path: ['weekdays'], message: 'Weekdays go with weeks.' });
    }
    if (value.unit === 'month' && value.monthDay === undefined) {
      ctx.addIssue({ code: 'custom', path: ['monthDay'], message: 'Name the day of the month.' });
    }
    if (value.unit !== 'month' && value.monthDay !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['monthDay'],
        message: 'A day of the month goes with months.',
      });
    }
  });

export type RecurrenceRuleFields = z.infer<typeof recurrenceRuleFieldsSchema>;

function templateOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  return z.strictObject({
    title: text.always,
    body: text.always,
    owner: refSchema.nullable(),
    priority: z.enum(['high', 'normal', 'low']),
    area: text.always.nullable(),
    labelIds: z.array(idSchema),
    milestoneId: idSchema.nullable(),
    checklist: z.array(text.always),
  });
}

function recurrenceOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  return z.strictObject({
    ...commonFields,
    projectId: idSchema,
    /** Written by a person; always wrapped for an agent. */
    template: templateOf(text),
    every: z.number().int().positive(),
    unit: z.enum(recurrenceUnits),
    weekdays: z.array(z.number().int().min(1).max(7)),
    monthDay: z.number().int().min(1).max(31).nullable(),
    startsOn: dateSchema,
    dueAfterDays: z.number().int().nonnegative(),
    /** The date the job makes the next card; null while the card it made last is open. */
    nextOn: dateSchema.nullable(),
    lastCardId: idSchema.nullable(),
    /** The key of the card the rule made last, and whether it is still open. */
    lastCard: z.strictObject({ id: idSchema, key: z.string(), open: z.boolean() }).nullable(),
    pausedAt: timestampSchema.nullable(),
    removedAt: timestampSchema.nullable(),
    textBy: z.enum(['user', 'outside']),
    /** True when the template's owner can no longer hold a card: its cards are unassigned. */
    ownerGone: z.boolean(),
  });
}

/** A recurrence rule. */
export const recurrenceRuleSchema = recurrenceOf(personText);

export type RecurrenceRule = z.infer<typeof recurrenceRuleSchema>;

export const agentRecurrenceRuleSchema = recurrenceOf(agentText);

export const recurrenceListSchema = z.strictObject({ items: z.array(recurrenceRuleSchema) });

export type RecurrenceList = z.infer<typeof recurrenceListSchema>;

export const agentRecurrenceListSchema = z.strictObject({
  items: z.array(agentRecurrenceRuleSchema),
  ...noticeField,
});

/** A template as a request gives it, when the rule is not made from a card. */
export const recurrenceTemplateInputSchema = z.strictObject({
  title: oneLine(140),
  body: z
    .string()
    .max(50_000)
    .refine(
      (value) => !controlButLineBreaks.test(value),
      refusedText('Use text without control characters other than line breaks and tabs.'),
    )
    .default(''),
  owner: refSchema.nullable().default(null),
  priority: z.enum(['high', 'normal', 'low']).default('normal'),
  area: oneLine(60).nullable().default(null),
  labelIds: z.array(idSchema).max(CARD_LABELS_MAX).default([]),
  milestoneId: idSchema.nullable().default(null),
  checklist: z.array(checklistTextSchema).max(CHECKLIST_ITEMS_MAX).default([]),
});

export type RecurrenceTemplateInput = z.infer<typeof recurrenceTemplateInputSchema>;

/**
 * `POST .../projects/:p/recurring`, under `recurrence.write`, a person's session only.
 * `fromCard` makes the template from a card; `template` gives it.
 */
export const createRecurrenceRequestSchema = z
  .strictObject({
    fromCard: idSchema.optional(),
    template: recurrenceTemplateInputSchema.optional(),
    rule: recurrenceRuleFieldsSchema,
  })
  .refine(
    (value) => (value.fromCard === undefined) !== (value.template === undefined),
    'Give fromCard or template, one of them.',
  );

export type CreateRecurrenceRequest = z.infer<typeof createRecurrenceRequestSchema>;

/** `PATCH /recurring/:id`: the rule, the template, or `paused`. */
export const updateRecurrenceRequestSchema = z
  .strictObject({
    rule: recurrenceRuleFieldsSchema.optional(),
    template: recurrenceTemplateInputSchema.optional(),
    paused: z.boolean().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, 'Say what to change.');

export type UpdateRecurrenceRequest = z.infer<typeof updateRecurrenceRequestSchema>;

/** A card's rule, as the open card shows it ("From a rule"). */
export const recurrenceBriefSchema = z.strictObject({
  id: idSchema,
  every: z.number().int().positive(),
  unit: z.enum(recurrenceUnits),
  weekdays: z.array(z.number().int().min(1).max(7)),
  monthDay: z.number().int().min(1).max(31).nullable(),
  removed: z.boolean(),
});

export type RecurrenceBrief = z.infer<typeof recurrenceBriefSchema>;

// --- Time entries -------------------------------------------------------------------------

export const timeNoteSchema = oneLine(TIME_NOTE_MAX);

/** Time a person worked on a card on one day. People only. */
export const timeEntrySchema = z.strictObject({
  ...commonFields,
  projectId: idSchema,
  cardId: idSchema,
  userId: idSchema,
  on: dateSchema,
  minutes: z.number().int().min(1).max(TIME_MINUTES_MAX),
  note: z.string().nullable(),
});

export type TimeEntry = z.infer<typeof timeEntrySchema>;

/** The time of one card a person may read: everyone's with `time.read`, else their own. */
export const cardTimeSchema = z.strictObject({
  totalMinutes: z.number().int().nonnegative(),
  /** True when the entries are everyone's; false when they are the caller's own. */
  everyone: z.boolean(),
  entries: z.array(timeEntrySchema),
});

export type CardTime = z.infer<typeof cardTimeSchema>;

/** `POST /cards/:id/time`: never a person; the entry is the caller's. */
export const createTimeEntryRequestSchema = z.strictObject({
  on: dateSchema,
  minutes: z.number().int().min(1).max(TIME_MINUTES_MAX),
  note: timeNoteSchema.nullable().default(null),
});

export type CreateTimeEntryRequest = z.infer<typeof createTimeEntryRequestSchema>;

export const updateTimeEntryRequestSchema = z
  .strictObject({
    on: dateSchema.optional(),
    minutes: z.number().int().min(1).max(TIME_MINUTES_MAX).optional(),
    note: timeNoteSchema.nullable().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, 'Say what to change.');

export type UpdateTimeEntryRequest = z.infer<typeof updateTimeEntryRequestSchema>;

/** `GET .../projects/:p/time`: totals by person, area or card, between two dates. */
export const timeTotalsQuerySchema = z.strictObject({
  by: z.enum(['person', 'area', 'card']).default('person'),
  from: dateSchema.optional(),
  to: dateSchema.optional(),
});

export type TimeTotalsQuery = z.infer<typeof timeTotalsQuerySchema>;

export const timeTotalsSchema = z.strictObject({
  by: z.enum(['person', 'area', 'card']),
  /** True when the totals are everyone's (`time.read`); false when they are the caller's own. */
  everyone: z.boolean(),
  rows: z.array(
    z.strictObject({
      /** A user id, an area as it is now (null for "No area"), or a card id. */
      key: z.string().nullable(),
      month: z.string().regex(/^\d{4}-\d{2}$/),
      minutes: z.number().int().nonnegative(),
    }),
  ),
});

export type TimeTotals = z.infer<typeof timeTotalsSchema>;

/** `PATCH /workspaces/:ws` with `planning`: any of the four switches. */
export const planningPatchSchema = z
  .strictObject({
    recurring: z.boolean().optional(),
    timeTracking: z.boolean().optional(),
    gantt: z.boolean().optional(),
    savedViews: z.boolean().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, 'Name a switch.');

/** `GET /time-zones`: the zones the server knows. */
export const timeZoneListSchema = z.strictObject({ items: z.array(z.string()) });
