import { z } from 'zod';
import { repoPathSchema } from './build.js';
import { commonFields } from './common.js';
import { agentText, noticeField, personText, type TextKinds } from './human-text.js';
import { dateSchema, idSchema, timestampSchema } from './ids.js';
import { principalRefSchema } from './principal.js';
import { refSchema } from './ref.js';

/** Who may pass a gate: only a person, an agent's report, or a connector's check. */
export const gatePasses = ['human', 'agent', 'check'] as const;

export type GatePassValue = (typeof gatePasses)[number];

/** The states of a gate. */
export const gateStates = ['open', 'passed', 'failed', 'na'] as const;

export type GateState = (typeof gateStates)[number];

export const EVIDENCE_TEXT_MAX = 4000;

/** The check a `pass: check` gate names. */
export const gateCheckSchema = z.strictObject({
  connector: z.string(),
  name: z.string(),
  install: z.string().nullable(),
  params: z.record(z.string(), z.string()),
});

export type GateCheck = z.infer<typeof gateCheckSchema>;

/** The check as an agent reads it: its params are the file's text, wrapped. */
function gateCheckOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  return gateCheckSchema.extend({ params: z.record(z.string(), text.always) });
}

/**
 * A change from a sync that would weaken a gate that an agent may not pass: a new
 * `pass` away from `human` or `check`, a new check on a gate that stays `pass: check`, or
 * the removal of such a gate. `check` is there when the check would change with it, and is
 * null when the gate would have none. It is not applied until a person confirms it, and
 * until then the gate keeps its `pass` and its check.
 */
export const heldChangeSchema = z.strictObject({
  pass: z.enum(gatePasses).optional(),
  check: gateCheckSchema.nullable().optional(),
  remove: z.literal(true).optional(),
  at: timestampSchema,
  by: principalRefSchema,
  commit: z.string().nullable(),
});

export type HeldChange = z.infer<typeof heldChangeSchema>;

/** The install a `pass: check` gate's check runs on, and how it last ran. */
export const gateCheckInstallSchema = z.strictObject({
  id: idSchema,
  name: z.string(),
  lastRunAt: timestampSchema.nullable(),
  lastOkAt: timestampSchema.nullable(),
  /** Its last run ended with an error. */
  failing: z.boolean(),
  disabled: z.boolean(),
});

export type GateCheckInstall = z.infer<typeof gateCheckInstallSchema>;

/** The held change as an agent reads it: the commit's text is wrapped. */
function heldChangeOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  return heldChangeSchema.extend({
    check: gateCheckOf(text).nullable().optional(),
    commit: text.always.nullable(),
  });
}

function evidenceOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  return z.strictObject({
    id: idSchema,
    at: timestampSchema,
    by: principalRefSchema,
    /** Wrapped for an agent when a person wrote it. */
    text: text.marked,
    /** Wrapped for an agent when a person gave it, as the text is. */
    url: text.marked.nullable(),
    fileId: idSchema.nullable(),
    /** The result the check reported. */
    result: z.enum(['pass', 'fail']).nullable(),
  });
}

function gateOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  return z.strictObject({
    ...commonFields,
    projectId: idSchema,
    key: itemKeySchema,
    set: z.literal('launch'),
    /** From the file: wrapped for an agent with `by` naming the file. */
    area: text.always,
    title: text.always,
    body: text.always,
    order: z.number().int(),
    waitsOn: refSchema,
    pass: z.enum(gatePasses),
    /** From the file: its params are wrapped for an agent with `by` naming the file. */
    check: gateCheckOf(text).nullable(),
    due: dateSchema.nullable(),
    /** From the file's `milestone`: the milestone it belongs to. */
    milestoneId: idSchema.nullable(),
    byHand: z.boolean(),
    where: text.always.nullable(),
    /** From the file: wrapped for an agent with `by` naming the file. */
    link: text.always.nullable(),
    state: z.enum(gateStates),
    stateAt: timestampSchema.nullable(),
    stateBy: principalRefSchema.nullable(),
    /**
     * The agent that set the state on the word of the person in `stateBy`, with the opt-in
     * scope gates:pass, and the person's words as it quoted them.
     * Null when the person set it themselves, or a check or a sync did.
     */
    stateAgentId: idSchema.nullable(),
    stateQuote: text.always.nullable(),
    evidence: z.array(evidenceOf(text)),
    heldChange: heldChangeOf(text).nullable(),
    changedSincePassedAt: timestampSchema.nullable(),
    sourceFile: z.string(),
    removedAt: timestampSchema.nullable(),
    /**
     * For a `pass: check` gate, the connector install its check runs on, or null when the
     * project has no install of that connector yet ("No install of <connector> yet").
     * Null on every other gate.
     */
    checkInstall: gateCheckInstallSchema.nullable(),
  });
}

/** A gate, as a person reads it. */
export const gateSchema = gateOf(personText);
export type Gate = z.infer<typeof gateSchema>;
export const agentGateSchema = gateOf(agentText);
export type AgentGate = z.infer<typeof agentGateSchema>;

/** `GET /workspaces/:ws/projects/:p/gates`: the gates of the project in file order, removed ones last. */
export const gateListSchema = z.strictObject({ items: z.array(gateSchema) });
export type GateList = z.infer<typeof gateListSchema>;
export const agentGateListSchema = z.strictObject({
  items: z.array(agentGateSchema),
  ...noticeField,
});
export type AgentGateList = z.infer<typeof agentGateListSchema>;

/** The query of the gate list, and the input of `list_gates`. `waitsOn` takes `@handle`, `agent:name` or a party's name. */
export const gateListQuerySchema = z.strictObject({
  state: z
    .string()
    .transform((value) => value.split(',').map((part) => part.trim()))
    .pipe(z.array(z.enum(gateStates)).min(1))
    .optional(),
  waitsOn: z.string().min(1).max(100).optional(),
});

export type GateListQuery = z.infer<typeof gateListQuerySchema>;

/** One gate file as `turnkeel sync` sends it: the path in the repository and the text. */
export const gateFileSchema = z.strictObject({
  path: repoPathSchema,
  text: z.string().max(200_000),
});

/**
 * `POST /workspaces/:ws/projects/:p/gates/sync`, under `gate.sync`. Every
 * gate file of the repository, so that a gate that left them is marked removed.
 * `dryRun` changes nothing and appends no event.
 */
export const gateSyncRequestSchema = z.strictObject({
  files: z.array(gateFileSchema).max(200),
  dryRun: z.boolean().optional(),
  commit: commitSchema.optional(),
  branch: branchSchema.optional(),
});

export type GateSyncRequest = z.infer<typeof gateSyncRequestSchema>;

/** What a sync did, or would do with `dryRun`. Every held change is listed. */
export const gateSyncResponseSchema = z.strictObject({
  dryRun: z.boolean(),
  created: z.array(z.string()),
  updated: z.array(z.string()),
  removed: z.array(z.string()),
  held: z.array(
    z.strictObject({
      key: z.string(),
      /** `pass` when the gate's pass would change, `check` when only its check would, `remove` for its removal. */
      change: z.enum(['pass', 'check', 'remove']),
      pass: z.enum(gatePasses).optional(),
      /** The check it would have, as `connector.name`, or null for none; there when the check would change. */
      check: z.string().nullable().optional(),
    }),
  ),
  /** Held changes that this sync no longer asks for, and so were dropped. */
  dropped: z.array(z.string()),
  /** Passed gates whose text, `pass` or check changed: they stay passed and are marked. */
  changedSincePassed: z.array(z.string()),
  unchanged: z.number().int().nonnegative(),
  /**
   * The parties the gate files name in `waitsOn` that the workspace did not have: made by
   * this sync, or with `dryRun` the ones it would make.
   */
  partiesCreated: z.array(z.string()),
  /**
   * The paths of the pending file changes whose text this sync brought, marked delivered,
   * or with `dryRun` those it would mark.
   */
  delivered: z.array(z.string()),
});

export type GateSyncResponse = z.infer<typeof gateSyncResponseSchema>;

/** `POST /gates/:id/check` and `check_gate`: a check's result with its evidence. */
export const gateCheckRequestSchema = z.strictObject({
  /**
   * The check's result. Left out, the request adds evidence alone and sets no state: what
   * Add evidence on Launch's Checklist sends. `check_gate` and the CLI always
   * send one.
   */
  result: z.enum(['pass', 'fail']).optional(),
  evidence: z.strictObject({
    text: filledText(EVIDENCE_TEXT_MAX),
    url: httpUrlSchema.optional(),
    fileId: idSchema.optional(),
  }),
});

export type GateCheckRequest = z.infer<typeof gateCheckRequestSchema>;

/**
 * The answer of a check: the gate, whether the check set its state, and, when it did
 * not, why: `needsHuman` on a `pass: human` gate, `needsCheck` on a `pass: check` gate.
 */
function gateCheckResponseOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  return z.strictObject({
    gate: gateOf(text),
    stateChanged: z.boolean(),
    needsHuman: z.literal(true).optional(),
    needsCheck: z.literal(true).optional(),
  });
}

export const gateCheckResponseSchema = gateCheckResponseOf(personText);
export type GateCheckResponse = z.infer<typeof gateCheckResponseSchema>;
export const agentGateCheckResponseSchema = z.strictObject({
  ...gateCheckResponseOf(agentText).shape,
  ...noticeField,
});
export type AgentGateCheckResponse = z.infer<typeof agentGateCheckResponseSchema>;

/**
 * `POST /gates/:id/state`, under `gate.pass`: a person, or an agent with gates:pass on the
 * word of `onWordOf`, a person who may pass the gate, with an optional `quote`.
 */
export const gateStateRequestSchema = z.strictObject({
  state: z.enum(gateStates),
  ...onWordFields,
});

export type GateStateRequest = z.infer<typeof gateStateRequestSchema>;

export type GateConfirmRequest = z.infer<typeof gateConfirmRequestSchema>;
