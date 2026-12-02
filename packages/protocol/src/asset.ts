import { z } from 'zod';
import { authorMarkers, draftMarks } from './card.js';
import { commonFields } from './common.js';
import { agentText, noticeField, personText, type TextKinds } from './human-text.js';
import { idSchema, localeSchema, timestampSchema } from './ids.js';
import { refSchema } from './ref.js';
import { itemKeySchema, longText, oneLineText } from './text.js';

/** What an asset is. */
export const assetKinds = ['image', 'video', 'text'] as const;

export type AssetKind = (typeof assetKinds)[number];

/** The one shared decision on an asset. */
export const assetDecisionStatuses = ['approved', 'changes'] as const;

export type AssetDecisionStatus = (typeof assetDecisionStatuses)[number];

/**
 * Where an asset stands for review (`read_reviews`): `waiting` while it has no decision
 * or changed since the one it has, else the decision's status.
 */
export const reviewStatuses = ['waiting', 'approved', 'changes'] as const;

export type ReviewStatus = (typeof reviewStatuses)[number];

export const ASSET_TITLE_MAX = 140;
export const ASSET_NOTE_MAX = 4000;
export const ASSET_TEXT_MAX = 20_000;
export const ASSET_FLAG_MAX = 40;
export const ASSET_NOTE_TEXT_MAX = 10_000;

function groupOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  return z.strictObject({
    ...commonFields,
    projectId: idSchema,
    key: itemKeySchema,
    /** Whose text is not recorded: always wrapped for an agent (last row). */
    title: text.always,
    intro: text.always.nullable(),
    order: z.number().int(),
    hidden: z.boolean(),
  });
}

function assetOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  return z.strictObject({
    ...commonFields,
    projectId: idSchema,
    key: itemKeySchema,
    groupId: idSchema,
    title: text.marked,
    kind: z.enum(assetKinds),
    note: text.marked.nullable(),
    flags: z.array(text.marked),
    order: z.number().int(),
    proposedBy: refSchema,
    textBy: z.enum(authorMarkers),
    archivedAt: timestampSchema.nullable(),
  });
}

function variantOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  return z.strictObject({
    id: idSchema,
    assetId: idSchema,
    locale: localeSchema,
    fileId: idSchema.nullable(),
    text: text.marked.nullable(),
    posterFileId: idSchema.nullable(),
    width: z.number().int().nullable(),
    height: z.number().int().nullable(),
    bytes: z.number().int().nullable(),
    sha256: z.string(),
    version: z.number().int().positive(),
    changedAt: timestampSchema,
    draft: z.enum(draftMarks).nullable(),
  });
}

/**
 * The shared decision: who decided, when, and every locale's version and
 * content hash at that moment. R21 compares the hashes and the set of locales.
 */
function assetDecisionOf<Always extends z.ZodType>(always: Always) {
  return z.strictObject({
    status: z.enum(assetDecisionStatuses),
    by: refSchema,
    at: timestampSchema,
    versions: z.record(z.string(), z.number().int()),
    hashes: z.record(z.string(), z.string()),
    /**
     * The agent that decided on the word of the person in `by`, with assets:decide. Null
     * when the person decided themselves.
     */
    agentId: idSchema.nullable(),
    /** What the person said, as that agent quoted it: always wrapped for an agent. */
    quote: always.nullable(),
  });
}

export type AssetDecision = z.infer<typeof assetDecisionSchema>;

function assetNoteOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  return z.strictObject({
    id: idSchema,
    assetId: idSchema,
    userId: idSchema,
    /** Only a person writes one: always wrapped for an agent. */
    text: text.always,
    rev: z.number().int().positive(),
    at: timestampSchema,
    /** The agent that wrote it on the person's word, with assets:decide, or null. */
    agentId: idSchema.nullable(),
    /** What the person said, as that agent quoted it. */
    quote: text.always.nullable(),
  });
}

function assetViewOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  return z.strictObject({
    asset: assetOf(text),
    group: z.strictObject({ id: idSchema, key: z.string(), title: text.always }),
    variants: z.array(variantOf(text)),
    decision: assetDecisionOf(text.always).nullable(),
    /** A variant's version went up, or a locale came or went, since the decision. */
    changedSinceDecision: z.boolean(),
    status: z.enum(reviewStatuses),
    notes: z.array(assetNoteOf(text)),
  });
}

export const assetGroupSchema = groupOf(personText);
export type AssetGroup = z.infer<typeof assetGroupSchema>;
export const assetSchema = assetOf(personText);
export type Asset = z.infer<typeof assetSchema>;
export const assetVariantSchema = variantOf(personText);
export type AssetVariant = z.infer<typeof assetVariantSchema>;
export const assetNoteSchema = assetNoteOf(personText);
export type AssetNote = z.infer<typeof assetNoteSchema>;

/** One asset with its variants, its decision and the reviewers' notes. Every write to an asset answers with it. */
export const assetViewSchema = assetViewOf(personText);
export type AssetView = z.infer<typeof assetViewSchema>;
export const agentAssetViewSchema = z.strictObject({
  ...assetViewOf(agentText).shape,
  ...noticeField,
});
export type AgentAssetView = z.infer<typeof agentAssetViewSchema>;

function assetListOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  return z.strictObject({
    groups: z.array(groupOf(text)),
    items: z.array(assetViewOf(text)),
    /**
     * When the reader last finished a visit to the Review view of the project (ReviewSeen),
     * which "New since your last visit" counts from. Null for a person who has
     * not finished one yet, and always for an agent, which has none.
     */
    seenAt: timestampSchema.nullable(),
  });
}

/** `GET /workspaces/:ws/projects/:p/assets`, and what `read_reviews` returns. */
export const assetListSchema = assetListOf(personText);
export type AssetList = z.infer<typeof assetListSchema>;
export const agentAssetListSchema = z.strictObject({
  ...assetListOf(agentText).shape,
  ...noticeField,
});
export type AgentAssetList = z.infer<typeof agentAssetListSchema>;

/** The query of the asset list: one asset by key, and the review statuses to keep. */
export const assetListQuerySchema = z.strictObject({
  asset: itemKeySchema.optional(),
  status: z
    .string()
    .transform((value) => value.split(',').map((part) => part.trim()))
    .pipe(z.array(z.enum(reviewStatuses)).min(1))
    .optional(),
  archived: z.enum(['true', 'false']).optional(),
});

export type AssetListQuery = z.infer<typeof assetListQuerySchema>;

/** One variant of a propose: a locale and a file, or a locale and a text. */
export const variantInputSchema = z
  .strictObject({
    locale: localeSchema,
    fileId: idSchema.optional(),
    text: longText(ASSET_TEXT_MAX).optional(),
    /**
     * The assistant call a text came from: Draft in <language>
     * for this asset and this locale, started by the same person. The server then
     * sets the variant's draft mark.
     */
    draft: idSchema.optional(),
  })
  .refine(
    (value) => (value.fileId === undefined) !== (value.text === undefined),
    'Give each variant a fileId or a text.',
  )
  .refine(
    (value) => value.draft === undefined || value.text !== undefined,
    'Only a text variant names an assistant call.',
  );

export type VariantInput = z.infer<typeof variantInputSchema>;

/**
 * `PUT /workspaces/:ws/projects/:p/assets/:key` and `propose_asset`: creates
 * or updates an asset. A group that does not exist is created, titled `groupTitle` or
 * the key. A changed variant gets a new version, so an earlier approval stops counting.
 */
export const proposeAssetRequestSchema = z.strictObject({
  title: oneLineText(ASSET_TITLE_MAX),
  group: itemKeySchema,
  groupTitle: oneLineText(ASSET_TITLE_MAX).optional(),
  kind: z.enum(assetKinds),
  note: longText(ASSET_NOTE_MAX).optional(),
  flags: z.array(oneLineText(ASSET_FLAG_MAX)).max(20).optional(),
  variants: z
    .array(variantInputSchema)
    .min(1)
    .max(100)
    .refine(
      (variants) =>
        new Set(variants.map((variant) => variant.locale.toLowerCase())).size === variants.length,
      'Give each locale once.',
    ),
});

export type ProposeAssetRequest = z.infer<typeof proposeAssetRequestSchema>;

/**
 * `POST /assets/:id/decision`, a person with `asset.decide` only. `versions` is what
 * the person saw: each locale's version as the page drew it. When it is sent and the asset
 * changed since (a version, or a locale that came or went), the decision is refused with
 * 409 `rev_mismatch` and the current asset (as for posts).
 */
export const assetDecisionRequestSchema = z.strictObject({
  status: z.enum(assetDecisionStatuses),
  versions: z.record(z.string().max(35), z.number().int().nonnegative()).optional(),
  /** An agent with assets:decide names the person whose word it is. */
  ...onWordFields,
});

export type AssetDecisionRequest = z.infer<typeof assetDecisionRequestSchema>;

/** `PUT /assets/:id/note`: a reviewer's own note, saved as they type. */
export const putAssetNoteRequestSchema = z.strictObject({
  text: longText(ASSET_NOTE_TEXT_MAX),
  rev: z.number().int().positive().optional(),
  /** An agent with assets:decide writes the note of the person it names. */
  ...onWordFields,
});

/**
 * The MCP tool `decide_asset`: with assets:decide, approve an asset or
 * ask for changes on the word of `onWordOf`, a person who may decide assets, by its key in
 * `project`. `note`, when given, is that person's note on the asset, written in the same
 * call. `versions` is what the person saw, as `read_reviews` gave it.
 */
export const decideAssetInputSchema = z.strictObject({
  project: z.string().min(1).max(40).optional(),
  asset: itemKeySchema,
  status: z.enum(assetDecisionStatuses),
  versions: z.record(z.string().max(35), z.number().int().nonnegative()).optional(),
  note: longText(ASSET_NOTE_TEXT_MAX).optional(),
  onWordOf: onWordOfSchema,
  quote: onWordQuoteSchema.optional(),
  idempotencyKey: z.string().min(1).max(200).optional(),
});

export type PutAssetNoteRequest = z.infer<typeof putAssetNoteRequestSchema>;

/** `POST .../asset-groups`, a person with `asset_group.write`. */
export const createAssetGroupRequestSchema = z.strictObject({
  key: itemKeySchema,
  title: oneLineText(ASSET_TITLE_MAX),
  intro: longText(ASSET_NOTE_MAX).nullable().optional(),
  order: z.number().int().optional(),
  hidden: z.boolean().optional(),
});

export type CreateAssetGroupRequest = z.infer<typeof createAssetGroupRequestSchema>;

/** `PATCH /asset-groups/:id`. */
export const updateAssetGroupRequestSchema = z
  .strictObject({
    title: oneLineText(ASSET_TITLE_MAX),
    intro: longText(ASSET_NOTE_MAX).nullable(),
    order: z.number().int(),
    hidden: z.boolean(),
  })
  .partial()
  .refine((value) => Object.keys(value).length > 0, 'Say what to change.');

export type UpdateAssetGroupRequest = z.infer<typeof updateAssetGroupRequestSchema>;
