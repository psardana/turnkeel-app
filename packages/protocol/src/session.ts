import { z } from 'zod';
import { agentKinds } from './agent.js';
import { commonFields } from './common.js';
import { idSchema, timestampSchema } from './ids.js';
import { itemKeySchema } from './text.js';

/** The states of an agent session. */
export const sessionStates = [
  'working',
  'needs_you',
  'idle',
  'done',
  'failed',
  'stale',
  'dismissed',
] as const;

export type SessionState = (typeof sessionStates)[number];

/** The states a report may set: `stale` is the job's and `dismissed` a person's. */
export const reportedSessionStates = ['working', 'needs_you', 'idle', 'done', 'failed'] as const;

export type ReportedSessionState = (typeof reportedSessionStates)[number];

/** The groups of the Agents tab. */
export const sessionGroups = ['needs_you', 'working', 'idle'] as const;

export type SessionGroup = (typeof sessionGroups)[number];

/** What a session that needs you needs. */
export const needsKinds = ['permission', 'input', 'form', 'other'] as const;

export type NeedsKind = (typeof needsKinds)[number];

/** What a session is linked to: the card, gate or build its newest Turnkeel tool call named. */
export const sessionLinkKinds = ['card', 'gate', 'build'] as const;

export type SessionLinkKind = (typeof sessionLinkKinds)[number];

/** The longest title a session keeps, after cleaning. A longer one is cut, never refused. */
export const SESSION_TITLE_MAX = 140;

/** The most open sessions (neither done nor dismissed) one agent may have. */
export const OPEN_SESSIONS_PER_AGENT = 200;

/** The most new sessions the requests of one token may make in a minute. */
export const NEW_SESSIONS_PER_TOKEN_MINUTE = 60;

/**
 * An agent session, as a person reads it. No agent token reads sessions
 * so there is no agent form. A session holds a title, a state and fixed
 * phrases, and never prompts, tool input, tool output or transcript text.
 *
 * `line` and `needs` are fixed phrases the server chose by the kind of event, never
 * text from a message. `linked` names the card, gate or build by its key.
 */
export const agentSessionSchema = z.strictObject({
  ...commonFields,
  agentId: idSchema,
  projectId: idSchema.nullable(),
  tool: z.enum(agentKinds),
  externalId: z.string(),
  title: z.string(),
  /**
   * True while the title is the default one, "<agent name>, started <time>": a page then
   * writes it from the agent's name and `startedAt` in the viewer's time zone.
   */
  titleIsDefault: z.boolean(),
  state: z.enum(sessionStates),
  line: z.string(),
  needsKind: z.enum(needsKinds).nullable(),
  needs: z.string().nullable(),
  lastEventAt: timestampSchema,
  startedAt: timestampSchema,
  endedAt: timestampSchema.nullable(),
  openToolCalls: z.number().int().nonnegative(),
  /** The pull request of the linked card, or null. */
  pr: z
    .strictObject({
      url: z.string(),
      number: z.number().int(),
      ci: z.enum(['passing', 'failing', 'running']).optional(),
    })
    .nullable(),
  linked: z
    .strictObject({ kind: z.enum(sessionLinkKinds), id: idSchema, key: z.string() })
    .nullable(),
});

export type AgentSession = z.infer<typeof agentSessionSchema>;

/**
 * `GET /workspaces/:ws/sessions`: the sessions a person may read, newest
 * report first; when the newest event of any of them arrived; and how many hook events
 * of this workspace's tokens were refused in the last hour.
 */
export const sessionListSchema = z.strictObject({
  items: z.array(agentSessionSchema),
  lastEventAt: timestampSchema.nullable(),
  refusedLastHour: z.number().int().nonnegative(),
  /** The server's time when it answered, which "ago" and the 10-minute warning count from. */
  now: timestampSchema,
  /** `after` of the next page, or null on the last one. */
  nextAfter: z.string().nullable(),
});

export type SessionList = z.infer<typeof sessionListSchema>;

/** The most sessions one page of `GET /workspaces/:ws/sessions` holds, unless `limit` says fewer. */
export const SESSION_PAGE_SIZE = 100;

/** `GET /workspaces/:ws/sessions?limit=&after=`: a page of at most `limit` sessions, newest report first. */
export const sessionListQuerySchema = z.strictObject({
  limit: z.coerce.number().int().min(1).max(SESSION_PAGE_SIZE).optional(),
  after: z.string().min(1).max(200).optional(),
});

export type SessionListQuery = z.infer<typeof sessionListQuerySchema>;

/**
 * `report_session` and `POST /workspaces/:ws/sessions/report`: for agents
 * that have no hooks. `session` is the agent's own id for the session. It takes no free
 * status text. `needs` is used only with `needs_you`. At most one of `card`, `gate` and
 * `build`, which become the session's link; they name a key in `project`.
 */
export const reportSessionRequestSchema = z
  .strictObject({
    session: z.string().trim().min(1).max(200),
    state: z.enum(reportedSessionStates),
    needs: z.enum(needsKinds).optional(),
    // Cut to 140 after cleaning, never refused for its length.
    title: z.string().optional(),
    project: z.string().min(1).max(40).optional(),
    card: z.string().min(1).max(40).optional(),
    gate: itemKeySchema.optional(),
    build: itemKeySchema.optional(),
  })
  .refine(
    (value) => [value.card, value.gate, value.build].filter((key) => key !== undefined).length <= 1,
    'Name at most one of card, gate and build.',
  )
  .refine(
    (value) => value.needs === undefined || value.state === 'needs_you',
    'needs goes only with the state needs_you.',
  );

export type ReportSessionRequest = z.infer<typeof reportSessionRequestSchema>;

/** The answer of `report_session`: the session's id and state, and whether the report changed anything. */
export const reportSessionResponseSchema = z.strictObject({
  sessionId: idSchema,
  state: z.enum(sessionStates),
  changed: z.boolean(),
});

export type ReportSessionResponse = z.infer<typeof reportSessionResponseSchema>;

/**
 * One entry of `claude agents --json`, reduced by the CLI to six fields. The others (`cwd`, `pid`, `id`, `kind`) are dropped by the CLI and never sent.
 * `startedAt` is Unix milliseconds, as Claude Code writes it.
 */
export const reconcileEntrySchema = z.strictObject({
  sessionId: z.string().trim().min(1).max(200),
  state: z.string().max(40).optional(),
  status: z.string().max(40).optional(),
  waitingFor: z.string().max(200).optional(),
  name: z.string().optional(),
  /** At most the last moment a JavaScript date can hold, so it is always a date. */
  startedAt: z
    .number()
    .int()
    .nonnegative()
    .refine((value) => value <= 8_640_000_000_000_000, {
      message: 'startedAt is no date: Unix milliseconds up to 8640000000000000.',
      params: { unprocessable: true },
    })
    .optional(),
});

export type ReconcileEntry = z.infer<typeof reconcileEntrySchema>;

/** `POST /workspaces/:ws/sessions/reconcile`. */
export const reconcileRequestSchema = z.strictObject({
  entries: z.array(reconcileEntrySchema).max(500),
});

export type ReconcileRequest = z.infer<typeof reconcileRequestSchema>;

/**
 * What a reconcile did: how many sessions it made, changed and left as they were, and how
 * many entries it skipped because the agent already had the most open sessions it may.
 */
export const reconcileResponseSchema = z.strictObject({
  created: z.number().int().nonnegative(),
  changed: z.number().int().nonnegative(),
  unchanged: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
});

export type ReconcileResponse = z.infer<typeof reconcileResponseSchema>;
