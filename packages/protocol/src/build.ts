import { z } from 'zod';
import { milestoneBriefOf, milestoneKeySchema } from './planning.js';
import { authorMarkers } from './card.js';
import { commonFields } from './common.js';
import { agentText, noticeField, personText, type TextKinds } from './human-text.js';
import { idSchema, timestampSchema } from './ids.js';
import { principalKinds, principalRefSchema } from './principal.js';
import { refKinds, refSchema } from './ref.js';
import { filledText, itemKeySchema, longText, oneLineText } from './text.js';

/** What a build runs on. */
export const buildPlatforms = ['ios', 'android', 'web', 'extension', 'other'] as const;

export type BuildPlatform = (typeof buildPlatforms)[number];

export const BUILD_TITLE_MAX = 140;
export const BUILD_NOTE_MAX = 4000;
export const STEP_TEXT_MAX = 2000;
export const NOTE_TEXT_MAX = 10_000;
export const REPLY_TEXT_MAX = 4000;
export const MAX_FEATURES = 100;
export const MAX_STEPS = 200;

/**
 * A build's version, such as `1.4.0 (46)`: an identifier, not prose. Letters, digits,
 * spaces, dots, hyphens, underscores, plus signs and brackets, so that it reaches agents
 * as a plain value.
 */
export const buildVersionSchema = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .regex(/^[A-Za-z0-9][A-Za-z0-9 ._+()-]*$/, 'Use letters, digits, dots, hyphens and brackets.');

/** The path of a step template in the product's repository, such as `.turnkeel/steps/first-run.md`. */
export const repoPathSchema = z
  .string()
  .min(1)
  .max(300)
  .regex(/^[A-Za-z0-9._][A-Za-z0-9._/-]*$/, 'Use a relative path of letters, digits and . _ - /.')
  .refine((value) => !value.split('/').includes('..'), 'A path cannot climb out with ..');

/**
 * Who wrote something of a build, as a reader who reads only their own notes (a Tester)
 * gets it: the kind alone, with no id, unless it is the reader themselves. Everyone else
 * gets the full ref.
 */
export const kindOnlyRefSchema = z.strictObject({ kind: z.enum(refKinds) });
export const refOrKindSchema = z.union([refSchema, kindOnlyRefSchema]);
export type RefOrKind = z.infer<typeof refOrKindSchema>;
const principalOrKindSchema = z.union([
  principalRefSchema,
  z.strictObject({ kind: z.enum(principalKinds) }),
]);

/** An agent's own run of a step. */
function agentRunOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  return z.strictObject({
    result: z.enum(['pass', 'fail']),
    note: text.marked.nullable(),
    fileIds: z.array(idSchema),
    at: timestampSchema,
    by: refOrKindSchema,
  });
}

function buildOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  return z.strictObject({
    ...commonFields,
    createdBy: principalOrKindSchema,
    updatedBy: principalOrKindSchema,
    projectId: idSchema,
    key: itemKeySchema,
    title: text.marked,
    note: text.marked.nullable(),
    platform: z.enum(buildPlatforms),
    version: z.string().nullable(),
    /**
     * Who is asked to test it: user ids. A reader who reads only their own notes gets
     * their own id when they are asked, and nothing else.
     */
    testers: z.array(idSchema),
    postedBy: refOrKindSchema,
    textBy: z.enum(authorMarkers),
    sourceFile: z.string().nullable(),
    agentReadAt: timestampSchema.nullable(),
    archivedAt: timestampSchema.nullable(),
    /** Its milestone, whose name `build.read` covers. */
    milestone: milestoneBriefOf(text).nullable(),
  });
}

function featureOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  return z.strictObject({
    id: idSchema,
    buildId: idSchema,
    key: itemKeySchema,
    title: text.marked,
    summary: text.marked.nullable(),
    order: z.number().int(),
    /**
     * The person who added it in Testing as a scenario, null when it came with a post of
     * the build. A reader who reads only their own notes gets the kind alone.
     */
    addedBy: refOrKindSchema.nullable(),
    /** False when its steps wait on the person who added it, not on the build's testers. */
    askTesters: z.boolean(),
    /** The platform it is for, when it is not the build's own. */
    platform: z.enum(buildPlatforms).nullable(),
  });
}

function stepOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  return z.strictObject({
    id: idSchema,
    featureId: idSchema,
    key: itemKeySchema,
    n: z.number().int().positive(),
    text: text.marked,
    expect: text.marked.nullable(),
    /** When the step was first posted: a step newer than a person's seen mark is New. */
    createdAt: timestampSchema,
    changedAt: timestampSchema.nullable(),
    removedAt: timestampSchema.nullable(),
    agentRun: agentRunOf(text).nullable(),
  });
}

/**
 * One person's note on a step. It is a person's words, so it is always wrapped
 * for an agent. `agentId` is set when an agent wrote it on that person's word, with
 * testing:mark, and `quote` is what the agent quoted them saying:
 * the note is then the agent's on the person's word, never the person's own.
 */
function noteOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  return z.strictObject({
    id: idSchema,
    stepId: idSchema,
    userId: idSchema,
    text: text.always,
    rev: z.number().int().positive(),
    at: timestampSchema,
    agentId: idSchema.nullable(),
    quote: text.always.nullable(),
  });
}

/**
 * A done mark on a step or on a whole feature. `userId` is the person whose
 * mark it is. `agentId` is set when an agent set it on that person's word, with
 * testing:mark, and `quote` is what the agent quoted them saying.
 */
function markOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  return z.strictObject({
    id: idSchema,
    stepId: idSchema.nullable(),
    featureId: idSchema.nullable(),
    userId: idSchema,
    done: z.boolean(),
    at: timestampSchema,
    agentId: idSchema.nullable(),
    quote: text.always.nullable(),
  });
}

export type StepMark = z.infer<typeof stepMarkSchema>;

function replyOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  return z.strictObject({
    id: idSchema,
    stepId: idSchema,
    by: refOrKindSchema,
    text: text.marked,
    at: timestampSchema,
  });
}

export const buildSchema = buildOf(personText);
export type Build = z.infer<typeof buildSchema>;
export const agentBuildSchema = buildOf(agentText);
export type AgentBuild = z.infer<typeof agentBuildSchema>;
export const featureSchema = featureOf(personText);
export type Feature = z.infer<typeof featureSchema>;
export const stepSchema = stepOf(personText);
export type Step = z.infer<typeof stepSchema>;
export const stepNoteSchema = noteOf(personText);
export type StepNote = z.infer<typeof stepNoteSchema>;
export const stepReplySchema = replyOf(personText);
export type StepReply = z.infer<typeof stepReplySchema>;

function buildViewOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  return z.strictObject({
    build: buildOf(text),
    features: z.array(
      z.strictObject({
        feature: featureOf(text),
        steps: z.array(
          z.strictObject({
            step: stepOf(text),
            replies: z.array(replyOf(text)),
            /** The notes the reader may read: everyone's with `step.notes.read`, else their own. */
            notes: z.array(noteOf(text)),
            marks: z.array(markOf(text)),
          }),
        ),
        /** The marks on the whole feature that the reader may read. */
        marks: z.array(markOf(text)),
        /**
         * When the reader last opened the feature (FeatureSeen), null when never.
         * Only a person has one; an agent's answer leaves it out.
         */
        seenAt: timestampSchema.nullable().optional(),
      }),
    ),
  });
}

/** `GET /builds/:id`, and the answer of every write to a build. */
export const buildViewSchema = buildViewOf(personText);
export type BuildView = z.infer<typeof buildViewSchema>;
export const agentBuildViewSchema = z.strictObject({
  ...buildViewOf(agentText).shape,
  ...noticeField,
});
export type AgentBuildView = z.infer<typeof agentBuildViewSchema>;

/** `GET /workspaces/:ws/projects/:p/builds`: the builds that are not archived, newest first. */
export const buildListSchema = z.strictObject({ items: z.array(buildSchema) });
export type BuildList = z.infer<typeof buildListSchema>;
export const agentBuildListSchema = z.strictObject({
  items: z.array(agentBuildSchema),
  ...noticeField,
});
export type AgentBuildList = z.infer<typeof agentBuildListSchema>;

// --- Posting steps ------------------------------------------------------------------

export const agentRunInputSchema = z.strictObject({
  result: z.enum(['pass', 'fail']),
  note: longText(NOTE_TEXT_MAX).optional(),
  fileIds: z.array(idSchema).max(20).default([]),
});

export const stepInputSchema = z.strictObject({
  key: itemKeySchema,
  text: filledText(STEP_TEXT_MAX),
  expect: filledText(STEP_TEXT_MAX).optional(),
  agentRun: agentRunInputSchema.optional(),
});

export type StepInput = z.infer<typeof stepInputSchema>;

const uniqueKeys = <T extends { key: string }>(items: readonly T[]) =>
  new Set(items.map((item) => item.key.toLowerCase())).size === items.length;

export const featureInputSchema = z.strictObject({
  key: itemKeySchema,
  title: oneLineText(BUILD_TITLE_MAX),
  summary: longText(BUILD_NOTE_MAX).optional(),
  steps: z
    .array(stepInputSchema)
    .max(MAX_STEPS)
    .refine(uniqueKeys, 'Give each step of a feature its own key.'),
});

export type FeatureInput = z.infer<typeof featureInputSchema>;

/**
 * `post_test_steps` and `PUT /workspaces/:ws/projects/:p/builds/:key`:
 * a build with its features and steps. Steps are matched by key; a changed step is
 * marked changed, and one left out is marked removed with its notes kept. `sourceFile`
 * is sent by `turnkeel post-steps --template` and makes the text repository text.
 */
export const postStepsRequestSchema = z.strictObject({
  build: z.strictObject({
    key: itemKeySchema,
    title: oneLineText(BUILD_TITLE_MAX),
    note: longText(BUILD_NOTE_MAX).optional(),
    platform: z.enum(buildPlatforms),
    version: buildVersionSchema.optional(),
    /** A milestone key, or null to clear it; left out, it stays as it is. */
    milestone: milestoneKeySchema.nullable().optional(),
  }),
  features: z
    .array(featureInputSchema)
    .max(MAX_FEATURES)
    .refine(uniqueKeys, 'Give each feature its own key.'),
  sourceFile: repoPathSchema.optional(),
});

export type PostStepsRequest = z.infer<typeof postStepsRequestSchema>;

/**
 * `POST /builds/:id/scenarios` and `PUT /builds/:id/scenarios/:feature`: a
 * person adds a scenario to a build, or changes one they added. A step with `key` is that
 * step of the scenario, kept by key as a post keeps it; one without gets a new key.
 */
export const scenarioRequestSchema = z.strictObject({
  title: oneLineText(BUILD_TITLE_MAX),
  summary: longText(BUILD_NOTE_MAX).optional(),
  platform: z.enum(buildPlatforms).nullable().optional(),
  askTesters: z.boolean().default(true),
  steps: z
    .array(
      z.strictObject({
        key: itemKeySchema.optional(),
        text: filledText(STEP_TEXT_MAX),
        expect: filledText(STEP_TEXT_MAX).optional(),
      }),
    )
    .min(1, 'Give the scenario at least one step.')
    .max(MAX_STEPS)
    .refine(
      (steps) => {
        const keys = steps.flatMap((step) => (step.key ? [step.key.toLowerCase()] : []));
        return new Set(keys).size === keys.length;
      },
      { message: 'Give each step of a scenario its own key.' },
    ),
});

/** The body of the REST form: the same, with the build's key in the path. */
export const putBuildRequestSchema = z.strictObject({
  build: postStepsRequestSchema.shape.build.omit({ key: true }),
  features: postStepsRequestSchema.shape.features,
  sourceFile: repoPathSchema.optional(),
});

export type PutBuildRequest = z.infer<typeof putBuildRequestSchema>;

/** `PUT /builds/:id/testers`, under `build.testers`. */
export const setTestersRequestSchema = z.strictObject({
  testers: z.array(idSchema).max(200),
});

export type SetTestersRequest = z.infer<typeof setTestersRequestSchema>;

/**
 * `PUT /steps/:id/note`: a person's own note, saved as they type. `rev` is the rev of the
 * note the text was based on, and 0 when it was based on no note at all; a note that is
 * not at that rev is a conflict. Without `rev` the text
 * is saved over whatever is there.
 */
export const putNoteRequestSchema = z.strictObject({
  text: longText(NOTE_TEXT_MAX),
  rev: z.number().int().nonnegative().optional(),
  /** An agent with testing:mark writes the note of this person, on their word. */
  ...onWordFields,
});

export type PutNoteRequest = z.infer<typeof putNoteRequestSchema>;

/**
 * The answer of `PUT /steps/:id/note`: the note as saved, or, when the text was white
 * space alone, word that the person's note on the step is deleted.
 */
export const deletedNoteSchema = z.strictObject({
  stepId: idSchema,
  userId: idSchema,
  deleted: z.literal(true),
});

export type DeletedNote = z.infer<typeof deletedNoteSchema>;

export const putNoteAnswerSchema = z.union([stepNoteSchema, deletedNoteSchema]);

export type PutNoteAnswer = z.infer<typeof putNoteAnswerSchema>;

/** `PUT /steps/:id/mark` and `PUT /features/:id/mark`: a person's own done mark. */
export const putMarkRequestSchema = z.strictObject({
  done: z.boolean(),
  /** An agent with testing:mark sets the mark of this person, on their word. */
  ...onWordFields,
});

export type PutMarkRequest = z.infer<typeof putMarkRequestSchema>;

/** `POST /steps/:id/replies` and `reply_to_step`. */
export const replyRequestSchema = z.strictObject({ text: filledText(REPLY_TEXT_MAX) });

export type ReplyRequest = z.infer<typeof replyRequestSchema>;

/** `POST /workspaces/:ws/projects/:p/builds/:build/replies`: `reply_to_step` over REST. */
export const buildReplyRequestSchema = z.strictObject({
  feature: itemKeySchema,
  step: itemKeySchema,
  text: filledText(REPLY_TEXT_MAX),
});

export type BuildReplyRequest = z.infer<typeof buildReplyRequestSchema>;

/** `reply_to_step`: a step named by the keys of its build, feature and step. */
export const replyToStepInputSchema = z.strictObject({
  project: z.string().min(1).max(40).optional(),
  build: itemKeySchema,
  feature: itemKeySchema,
  step: itemKeySchema,
  text: filledText(REPLY_TEXT_MAX),
  idempotencyKey: z.string().min(1).max(200).optional(),
});

export type ReplyToStepInput = z.infer<typeof replyToStepInputSchema>;

/**
 * `mark_step`: with testing:mark, set the done mark of `onWordOf` on a
 * step, named by the keys of its build, feature and step, because that person said so.
 * Without `step`, the mark is on the whole feature.
 */
export const markStepInputSchema = z.strictObject({
  project: z.string().min(1).max(40).optional(),
  build: itemKeySchema,
  feature: itemKeySchema,
  step: itemKeySchema.optional(),
  done: z.boolean(),
  onWordOf: onWordOfSchema,
  quote: onWordQuoteSchema.optional(),
  idempotencyKey: z.string().min(1).max(200).optional(),
});

// --- Feedback -----------------------------------------------------------------------

function feedbackItemOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  return z.strictObject({
    kind: z.enum(['note', 'mark', 'feature_mark']),
    feature: z.strictObject({ key: z.string(), title: text.marked }),
    /** Null for a mark on a whole feature. */
    step: z.strictObject({ key: z.string(), n: z.number().int(), text: text.marked }).nullable(),
    /**
     * Who wrote it: the person, or the agent that wrote it on their word with
     * testing:mark, never the person then.
     */
    by: refSchema,
    /** The person on whose word the agent in `by` wrote it; null when a person wrote it. */
    onWordOf: refSchema.nullable(),
    /** What that person said, as the agent quoted it. */
    quote: text.always.nullable(),
    /** The note's text; null for a mark. */
    text: text.always.nullable(),
    /** The mark; null for a note. */
    done: z.boolean().nullable(),
    at: timestampSchema,
    /** Newer than the build's `agentReadAt`. */
    new: z.boolean(),
  });
}

function feedbackOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  return z.strictObject({
    builds: z.array(
      z.strictObject({
        buildId: idSchema,
        key: z.string(),
        title: text.marked,
        /** True when this read moved `agentReadAt`. Always false for a GET. */
        moved: z.boolean(),
        agentReadAt: timestampSchema.nullable(),
        items: z.array(feedbackItemOf(text)),
      }),
    ),
  });
}

/** The feedback on one build or on every unarchived build of a project. */
export const feedbackSchema = feedbackOf(personText);
export type Feedback = z.infer<typeof feedbackSchema>;
export const agentFeedbackSchema = z.strictObject({
  ...feedbackOf(agentText).shape,
  ...noticeField,
});
export type AgentFeedback = z.infer<typeof agentFeedbackSchema>;

/** The query of the GETs and the body of the POSTs of feedback: `all` returns everything, not only what is New. */
export const feedbackQuerySchema = z.strictObject({
  all: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .optional(),
});

export const feedbackReadRequestSchema = z.strictObject({ all: z.boolean().optional() });

export type FeedbackReadRequest = z.infer<typeof feedbackReadRequestSchema>;
