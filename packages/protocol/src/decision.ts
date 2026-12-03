import { z } from 'zod';
import { decisionStatuses } from './agent.js';
import { authorMarkers, holderInputSchema } from './card.js';
import { commonFields } from './common.js';
import { agentText, noticeField, personText, type TextKinds } from './human-text.js';
import { dateSchema, idSchema, timestampSchema } from './ids.js';
import { principalRefSchema } from './principal.js';
import { refSchema } from './ref.js';
import { filledText, longText, oneLineText } from './text.js';

/** Where a decision's words came from. */
export const decisionSourceKinds = ['session', 'message', 'doc', 'other'] as const;

export const DECISION_TITLE_MAX = 140;
export const DECISION_WORDS_MAX = 4000;
export const DECISION_CONTEXT_MAX = 10_000;
export const DECISION_TAG_MAX = 40;

function decisionOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  return z.strictObject({
    ...commonFields,
    /** Null for a decision of the whole workspace. */
    projectId: idSchema.nullable(),
    title: text.marked,
    /** What the person said, word for word: always wrapped for an agent. */
    words: text.always,
    decidedBy: refSchema.nullable(),
    decidedOn: dateSchema.nullable(),
    status: z.enum(decisionStatuses),
    statusBy: principalRefSchema.nullable(),
    statusAt: timestampSchema.nullable(),
    /**
     * The person on whose word an agent set the status; `statusBy`
     * is then the agent. Null when a person set it, and while it is `proposed`.
     */
    statusOnWordOf: principalRefSchema.nullable(),
    /** What that person said, as the agent quoted it: a person's words, always wrapped for an agent. */
    statusQuote: text.always.nullable(),
    context: text.marked.nullable(),
    source: z
      .strictObject({
        kind: z.enum(decisionSourceKinds),
        /** Wrapped for an agent, as the note is: a person or an agent typed it. */
        ref: text.marked.nullable(),
        note: text.marked.nullable(),
      })
      .nullable(),
    supersedesId: idSchema.nullable(),
    replacedById: idSchema.nullable(),
    tags: z.array(text.marked),
    recordedBy: principalRefSchema,
    textBy: z.enum(authorMarkers),
    rev: z.number().int().positive(),
  });
}

/** A decision, as a person reads it. */
export const decisionSchema = decisionOf(personText);
export type Decision = z.infer<typeof decisionSchema>;
export const agentDecisionSchema = z.strictObject({
  ...decisionOf(agentText).shape,
  ...noticeField,
});
export type AgentDecision = z.infer<typeof agentDecisionSchema>;

export const decisionListSchema = z.strictObject({ items: z.array(decisionSchema) });
export type DecisionList = z.infer<typeof decisionListSchema>;
export const agentDecisionListSchema = z.strictObject({
  items: z.array(decisionOf(agentText)),
  ...noticeField,
});
export type AgentDecisionList = z.infer<typeof agentDecisionListSchema>;

const decisionSourceInputSchema = z.strictObject({
  kind: z.enum(decisionSourceKinds),
  ref: oneLineText(500).optional(),
  note: longText(2000).optional(),
});

const tagsSchema = z.array(oneLineText(DECISION_TAG_MAX)).max(20);

/** The longest quote of the person an agent may give with a status it sets on their word. */
export const DECISION_QUOTE_MAX = ON_WORD_QUOTE_MAX;

/**
 * `POST /workspaces/:ws/decisions`, under `decision.propose`. `project` is the
 * project's slug or key; without it the decision is the workspace's. An agent records
 * it as `proposed`, must say where the words came from, and cannot send `supersedesId`
 * A person with `decision.decide` may record it as `accepted`.
 */
export const recordDecisionRequestSchema = z.strictObject({
  title: oneLineText(DECISION_TITLE_MAX),
  words: filledText(DECISION_WORDS_MAX),
  decidedBy: holderInputSchema.optional(),
  decidedOn: dateSchema.optional(),
  source: decisionSourceInputSchema.optional(),
  context: longText(DECISION_CONTEXT_MAX).optional(),
  tags: tagsSchema.optional(),
  project: z.string().min(1).max(40).optional(),
  status: z.enum(['proposed', 'accepted']).optional(),
  supersedesId: idSchema.optional(),
  /**
   * An agent with `decisions:decide` records it as `accepted` on this person's word, in
   * the same transaction. Only an agent sends it, and only with `status: accepted`.
   */
  onWordOf: onWordOfSchema.optional(),
  quote: quoteSchema.optional(),
});

export type RecordDecisionRequest = z.infer<typeof recordDecisionRequestSchema>;

/**
 * `record_decision`: the same, with `source` required, no status and no
 * `supersedesId`. `accept: true` records it as accepted on the word of `onWordOf`, which
 * needs `decisions:decide`.
 */
export const recordDecisionInputSchema = z.strictObject({
  title: oneLineText(DECISION_TITLE_MAX),
  words: filledText(DECISION_WORDS_MAX),
  decidedBy: z.string().min(1).max(100).optional(),
  decidedOn: dateSchema.optional(),
  source: decisionSourceInputSchema,
  context: longText(DECISION_CONTEXT_MAX).optional(),
  tags: tagsSchema.optional(),
  project: z.string().min(1).max(40).optional(),
  workspaceWide: z.boolean().optional(),
  accept: z.literal(true).optional(),
  onWordOf: onWordOfSchema.optional(),
  quote: quoteSchema.optional(),
  idempotencyKey: z.string().min(1).max(200).optional(),
});

export type RecordDecisionInput = z.infer<typeof recordDecisionInputSchema>;

/** `PATCH /decisions/:id`, while `proposed`. It carries the `rev` it was based on. */
export const updateDecisionRequestSchema = z.strictObject({
  rev: z.number().int().positive(),
  title: oneLineText(DECISION_TITLE_MAX).optional(),
  words: filledText(DECISION_WORDS_MAX).optional(),
  decidedBy: holderInputSchema.nullable().optional(),
  decidedOn: dateSchema.nullable().optional(),
  source: decisionSourceInputSchema.nullable().optional(),
  context: longText(DECISION_CONTEXT_MAX).nullable().optional(),
  tags: tagsSchema.optional(),
  supersedesId: idSchema.nullable().optional(),
});

export type UpdateDecisionRequest = z.infer<typeof updateDecisionRequestSchema>;

/**
 * `POST /decisions/:id/decide`, under `decision.decide`: every status change, `done`
 * included. `supersedesId` while the decision is `proposed`. With `rev`, the status
 * changes only while the decision's `rev` is that one; the bulk Accept, Reject and
 * Park of the Decisions tab send it. An agent with `decisions:decide` sends `onWordOf`, and
 * may send `quote`, and then sets only `accepted`, `rejected` or `parked`.
 */
export const decideRequestSchema = z.strictObject({
  status: z.enum(['accepted', 'rejected', 'parked', 'done']),
  supersedesId: idSchema.optional(),
  rev: z.number().int().positive().optional(),
  onWordOf: onWordOfSchema.optional(),
  quote: quoteSchema.optional(),
});

export type DecideRequest = z.infer<typeof decideRequestSchema>;

/** The statuses an agent sets on a person's word: never `done`, never back to `proposed`. */
export const relayStatuses = ['accepted', 'rejected', 'parked'] as const;

/** The query of the decision log and the input of `read_decisions`. */
export const decisionListQuerySchema = z.strictObject({
  query: z.string().trim().min(1).max(200).optional(),
  status: z
    .string()
    .transform((value) => value.split(',').map((part) => part.trim()))
    .pipe(z.array(z.enum(decisionStatuses)).min(1))
    .optional(),
  tags: z
    .string()
    .transform((value) => value.split(',').map((part) => part.trim()))
    .pipe(z.array(z.string().min(1).max(DECISION_TAG_MAX)).min(1))
    .optional(),
  project: z.string().min(1).max(40).optional(),
});

export type DecisionListQuery = z.infer<typeof decisionListQuerySchema>;

/** The 409 of a PATCH whose `rev` is not the stored one: the decision as it is now. */
export const decisionRevConflictSchema = z.strictObject({
  error: z.strictObject({ code: z.literal('rev_mismatch'), message: z.string(), rule: z.string() }),
  current: decisionSchema,
});
