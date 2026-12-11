import { z } from 'zod';
import { repoPathSchema } from './build.js';
import { commonFields } from './common.js';
import { agentText, noticeField, personText, type TextKinds } from './human-text.js';
import { idSchema, timestampSchema } from './ids.js';
import { principalRefSchema } from './principal.js';
import { listingStores } from './listing-store.js';
import { itemKeySchema, sha256Schema } from './text.js';

/*
 * Listings: helpers for filling in a store or a profile by hand, defined
 * in `.turnkeel/listings/*.md` in the product's repository and synced. Everything of a
 * listing comes from its file except the done marks of its rows. Every text of a listing
 * is repository text, so it reaches an agent wrapped, with `by` naming the file.
 */

export { listingStores, type ListingStore } from './listing-store.js';

/**
 * The kinds of file a listing row may name, by the extension of its path, with the media
 * type each is uploaded as: images, videos and PDF. A row that names any
 * other file fails the sync, the CLI uploads nothing else, and the server takes no other
 * media type for the purpose `listing_file`.
 */
export const listingFileTypes: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.pdf': 'application/pdf',
};

/** The largest file `turnkeel sync` uploads for a listing row: the server's default limit. */
export const LISTING_FILE_MAX_BYTES = 100 * 1024 * 1024;

/** The media type of a listing row's file, from its path, or null for a kind no row may name. */
export function listingFileType(path: string): string | null {
  const dot = path.lastIndexOf('.');
  const slash = path.lastIndexOf('/');
  if (dot <= slash + 1) return null;
  const extension = path.slice(dot).toLowerCase();
  return Object.hasOwn(listingFileTypes, extension) ? (listingFileTypes[extension] ?? null) : null;
}

/** A file a row names: its path in the repository, and the file sync uploaded for it. */
function listingFileOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  return z.strictObject({
    path: repoPathSchema,
    /** Null while the path has no upload that is ready. */
    fileId: idSchema.nullable(),
    /** The uploaded file's name, which whoever uploaded it gave (wrapped for an agent). */
    name: text.always.nullable(),
    mime: z.string().nullable(),
    width: z.number().int().positive().nullable(),
    height: z.number().int().positive().nullable(),
  });
}

export const listingFileSchema = listingFileOf(personText);

export type ListingFile = z.infer<typeof listingFileSchema>;

function rowOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  return z.strictObject({
    key: itemKeySchema,
    /** Its place in the listing, from 1, in file order. */
    n: z.number().int().positive(),
    /** The title of its group. */
    group: text.always,
    label: text.always,
    /** The text to paste, exactly as the file has it. Empty for a step with nothing to paste. */
    value: text.always,
    /** How many characters the store takes, from the file. */
    limit: z.number().int().positive().nullable(),
    locale: z.string().nullable(),
    where: text.always.nullable(),
    do: text.always.nullable(),
    when: text.always.nullable(),
    link: text.always.nullable(),
    /** Markdown shown under the value. */
    note: text.always.nullable(),
    files: z.array(listingFileOf(text)),
    doneAt: timestampSchema.nullable(),
    doneBy: principalRefSchema.nullable(),
    /**
     * The agent that ticked it on the word of the person in `doneBy`, with gates:pass, and
     * the person's words as it quoted them. Null otherwise.
     */
    doneAgentId: idSchema.nullable(),
    doneQuote: text.always.nullable(),
  });
}

function listingOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  return z.strictObject({
    ...commonFields,
    projectId: idSchema,
    key: itemKeySchema,
    title: text.always,
    store: z.enum(listingStores),
    /** Markdown above the rows: facts, what to do first, what is still open. */
    intro: text.always.nullable(),
    groups: z.array(z.strictObject({ title: text.always, intro: text.always.nullable() })),
    rows: z.array(rowOf(text)),
    sourceFile: z.string(),
    /** Set when the listing's file left the repository. A removed listing is kept, and shown nowhere. */
    removedAt: timestampSchema.nullable(),
  });
}

/** A listing, as a person reads it. */
export const listingSchema = listingOf(personText);
export type Listing = z.infer<typeof listingSchema>;
export type ListingRow = Listing['rows'][number];
export const agentListingSchema = listingOf(agentText);
export type AgentListing = z.infer<typeof agentListingSchema>;

/** `GET /workspaces/:ws/projects/:p/listings`: the listings of the project in file order. */
export const listingListSchema = z.strictObject({ items: z.array(listingSchema) });
export type ListingList = z.infer<typeof listingListSchema>;
export const agentListingListSchema = z.strictObject({
  items: z.array(agentListingSchema),
  ...noticeField,
});
export type AgentListingList = z.infer<typeof agentListingListSchema>;

/** One listing file as `turnkeel sync` sends it. */
export const listingFileTextSchema = z.strictObject({
  path: repoPathSchema,
  text: z.string().max(200_000),
});

/**
 * `POST /workspaces/:ws/projects/:p/listings/sync`, under `listing.sync`.
 * Every listing file of the repository, so that a listing that left them is marked
 * removed. `dryRun` changes nothing and appends no event, and answers with the files the
 * rows name and the SHA-256 the server holds for each. `files` maps a path a row names to
 * the `fileId` the CLI uploaded for it with the purpose `listing_file`.
 */
export const listingSyncRequestSchema = z.strictObject({
  files: z.array(listingFileTextSchema).max(200),
  dryRun: z.boolean().optional(),
  uploads: z.record(repoPathSchema, idSchema).optional(),
  commit: z.string().max(80).optional(),
  branch: z.string().max(200).optional(),
});

export type ListingSyncRequest = z.infer<typeof listingSyncRequestSchema>;

/** What a listing sync did, or would do with `dryRun`. */
export const listingSyncResponseSchema = z.strictObject({
  dryRun: z.boolean(),
  created: z.array(z.string()),
  updated: z.array(z.string()),
  removed: z.array(z.string()),
  unchanged: z.number().int().nonnegative(),
  /** Every value over its limit, with where it is (sync reports each). */
  overLimit: z.array(
    z.strictObject({
      listing: z.string(),
      row: z.string(),
      file: z.string(),
      line: z.number().int().positive(),
      length: z.number().int().nonnegative(),
      limit: z.number().int().positive(),
    }),
  ),
  /** Rows whose value changed, so their done mark was cleared. */
  untick: z.array(z.strictObject({ listing: z.string(), row: z.string() })),
  /** Every file the rows name, with the SHA-256 of the file the server holds for that path, or null. */
  files: z.array(z.strictObject({ path: repoPathSchema, sha256: sha256Schema.nullable() })),
});

export type ListingSyncResponse = z.infer<typeof listingSyncResponseSchema>;

/**
 * `PUT /listings/:id/rows/:key/done`, under `listing.mark`: a person, or an agent
 * with gates:pass on the word of `onWordOf`, with an optional `quote`.
 */
export const listingRowDoneRequestSchema = z.strictObject({
  done: z.boolean(),
  ...onWordFields,
});

export type ListingRowDoneRequest = z.infer<typeof listingRowDoneRequestSchema>;
