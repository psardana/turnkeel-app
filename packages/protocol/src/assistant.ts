import { z } from 'zod';
import { idSchema, localeSchema } from './ids.js';
import { oneLineText } from './text.js';

/*
 * The assistant: the shapes of its four
 * endpoints and of the stream a draft answers with. No adapter, instruction or key is
 * here; those are the server's.
 */

/** The two adapters. */
export const assistantProviders = ['anthropic', 'openai-compatible'] as const;

export type AssistantProvider = (typeof assistantProviders)[number];

/** Where a workspace's provider comes from: the install's default, or its own settings. */
export const assistantSources = ['install', 'own'] as const;

export type AssistantSource = (typeof assistantSources)[number];

/** Every feature of the assistant. Some of them are built (`assistantFeaturesBuilt`). */
export const assistantFeatures = [
  'catch_up',
  'summarise_feedback',
  'translate_asset',
  'translate_post',
  'draft_card',
  'draft_reply',
  'draft_changelog',
  'draft_posts',
] as const;

export type AssistantFeature = (typeof assistantFeatures)[number];

/** The features that are built. */
export const assistantFeaturesBuilt = [
  'catch_up',
  'summarise_feedback',
  'translate_asset',
  'translate_post',
  'draft_card',
  'draft_reply',
  'draft_changelog',
  'draft_posts',
] as const satisfies readonly AssistantFeature[];

/** What a feature can be pressed on. */
export const assistantSubjectTypes = [
  'card',
  'build',
  'asset',
  'post',
  'inbox_item',
  'release',
  'project',
] as const;

export type AssistantSubjectType = (typeof assistantSubjectTypes)[number];

/**
 * What the base URL is, read from its text with no name looked up:
 * `this_machine` for a loopback address or `localhost`, `private` for another local
 * address written as numbers, `other` for everything else, a name included.
 */
export const hostKinds = ['this_machine', 'private', 'other'] as const;

export type HostKind = (typeof hostKinds)[number];

/** How a call ended. `running` is a call that has not ended yet. */
export const assistantOutcomes = [
  'running',
  'ok',
  'stopped',
  'refused',
  'timed_out',
  'interrupted',
] as const;

export type AssistantOutcome = (typeof assistantOutcomes)[number];

/** The assistant's limits. Each is a starting point, none was measured. */
export const ASSISTANT_DAILY_CAP_DEFAULT = 100;
export const ASSISTANT_DAILY_CAP_MAX = 10_000;
export const ASSISTANT_BASE_URL_MAX = 500;
export const ASSISTANT_MODEL_MAX = 200;
/** The longest key the settings take. A provider's key is far shorter. */
export const ASSISTANT_API_KEY_MAX = 1000;

/** `GET /workspaces/:ws/assistant`: what a page reads to know whether to draw a control. */
export const assistantStateSchema = z.strictObject({
  available: z.boolean(),
  host: z.string().optional(),
  hostKind: z.enum(hostKinds).optional(),
  model: z.string().optional(),
  features: z.array(z.enum(assistantFeatures)).optional(),
});

export type AssistantState = z.infer<typeof assistantStateSchema>;

/** What a call would use now: the workspace's own provider or the install's default. */
export const assistantEffectiveSchema = z.strictObject({
  provider: z.enum(assistantProviders),
  host: z.string(),
  hostKind: z.enum(hostKinds),
  model: z.string(),
});

export type AssistantEffective = z.infer<typeof assistantEffectiveSchema>;

/** `GET /workspaces/:ws/assistant/settings`: what the settings page shows. Never the key. */
export const assistantSettingsSchema = z.strictObject({
  source: z.enum(assistantSources),
  provider: z.enum(assistantProviders).nullable(),
  baseUrl: z.string().nullable(),
  model: z.string().nullable(),
  keySet: z.boolean(),
  dailyCap: z.number().int(),
  capInEffect: z.number().int(),
  usedToday: z.number().int(),
  onForHost: z.string().nullable(),
  effective: assistantEffectiveSchema.nullable(),
  available: z.boolean(),
  install: z.union([
    z.strictObject({ set: z.literal(false) }),
    z.strictObject({
      set: z.literal(true),
      provider: z.enum(assistantProviders),
      host: z.string(),
      hostKind: z.enum(hostKinds),
      model: z.string(),
      dailyCap: z.number().int(),
    }),
  ]),
  canStoreKey: z.boolean(),
  localAddressAllowed: z.boolean(),
  demo: z.boolean(),
  features: z.array(z.enum(assistantFeatures)),
});

export type AssistantSettings = z.infer<typeof assistantSettingsSchema>;

/** A base URL as typed: trimmed, at most 500 characters. Its rules are checked by the server. */
const baseUrlSchema = z.string().trim().min(1).max(ASSISTANT_BASE_URL_MAX);

/** A model's name: one line of at most 200 characters without control characters. */
export const assistantModelSchema = oneLineText(ASSISTANT_MODEL_MAX);

const apiKeySchema = z
  .string()
  .trim()
  .min(1)
  .max(ASSISTANT_API_KEY_MAX)
  .regex(/^[\x21-\x7e]+$/, 'Use the key as the provider gave it, without spaces.');

/** `PUT /workspaces/:ws/assistant/settings`. Every field may be left out. */
export const updateAssistantSettingsRequestSchema = z.strictObject({
  source: z.enum(assistantSources).optional(),
  provider: z.enum(assistantProviders).nullable().optional(),
  baseUrl: baseUrlSchema.nullable().optional(),
  model: assistantModelSchema.nullable().optional(),
  apiKey: apiKeySchema.nullable().optional(),
  dailyCap: z.number().int().min(1).max(ASSISTANT_DAILY_CAP_MAX).optional(),
  on: z.boolean().optional(),
});

export type UpdateAssistantSettingsRequest = z.infer<typeof updateAssistantSettingsRequestSchema>;

/** `POST /workspaces/:ws/assistant/test`: the values in the form, or the install's default. */
export const testAssistantRequestSchema = z.discriminatedUnion('source', [
  z.strictObject({ source: z.literal('install') }),
  z.strictObject({
    source: z.literal('own'),
    provider: z.enum(assistantProviders),
    baseUrl: baseUrlSchema,
    model: assistantModelSchema.optional(),
    apiKey: apiKeySchema.optional(),
  }),
]);

export type TestAssistantRequest = z.infer<typeof testAssistantRequestSchema>;

/** How a failed test or call ended. */
export const assistantFailureKinds = ['refused', 'timed_out'] as const;

export type AssistantFailureKind = (typeof assistantFailureKinds)[number];

/** The answer of Test connection: 200 whichever way it went. */
export const testAssistantResponseSchema = z.union([
  z.strictObject({
    ok: z.literal(true),
    models: z.array(z.string()),
    modelListed: z.boolean(),
  }),
  z.strictObject({
    ok: z.literal(false),
    kind: z.enum(assistantFailureKinds),
    status: z.number().int().optional(),
  }),
]);

export type TestAssistantResponse = z.infer<typeof testAssistantResponseSchema>;

/**
 * `POST /workspaces/:ws/assistant/drafts`: starts a call. The answer is a stream. `request`
 * is what a person typed into Ask, for `draft_posts` alone.
 */
export const startDraftRequestSchema = z.strictObject({
  feature: z.enum(assistantFeatures),
  subject: z.strictObject({ type: z.enum(assistantSubjectTypes), id: idSchema }),
  locale: localeSchema.optional(),
  request: z.string().trim().min(1).max(1_000).optional(),
});

export type StartDraftRequest = z.infer<typeof startDraftRequestSchema>;

/** Who a letter in what was sent stands for. It goes to the page and never to the provider. */
export const legendEntrySchema = z.strictObject({
  as: z.string(),
  ref: z.strictObject({ kind: z.enum(['user', 'agent', 'party']), id: idSchema }),
});

export type LegendEntry = z.infer<typeof legendEntrySchema>;

/** `event: start` of a draft's stream. */
export const draftStartSchema = z.strictObject({
  callId: idSchema,
  provider: z.enum(assistantProviders),
  host: z.string(),
  hostKind: z.enum(hostKinds),
  model: z.string(),
  inputCut: z.boolean(),
  legend: z.array(legendEntrySchema),
});

export type DraftStart = z.infer<typeof draftStartSchema>;

/** `event: delta`: the next piece of the answer, as plain text. */
export const draftDeltaSchema = z.strictObject({ text: z.string() });

export type DraftDelta = z.infer<typeof draftDeltaSchema>;

/** `event: done`: how the call ended, and the token counts when the provider gave them. */
export const draftDoneSchema = z.strictObject({
  outcome: z.enum(['ok', 'stopped', 'timed_out']),
  truncated: z.boolean(),
  /**
   * True when the server cut the answer to what the field it is for holds, such as the
   * 2,000 characters of a status line for `catch_up`. `truncated` is then true too.
   */
  cutToFit: z.literal(true).optional(),
  inputTokens: z.number().int().nonnegative().optional(),
  outputTokens: z.number().int().nonnegative().optional(),
});

export type DraftDone = z.infer<typeof draftDoneSchema>;

/**
 * `event: error`: a call that failed after it started. Never the provider's text.
 * `interrupted` is a server that was stopped in the middle of the call.
 */
export const draftErrorSchema = z.strictObject({
  code: z.enum([...assistantFailureKinds, 'interrupted']),
});

export type DraftError = z.infer<typeof draftErrorSchema>;

/** The `draft` field of a save that names a call. */
export const draftCallIdSchema = idSchema;
