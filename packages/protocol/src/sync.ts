import { z } from 'zod';
import { repoPathSchema } from './build.js';
import { gateFileSchema, gateSyncResponseSchema } from './gate.js';
import { idSchema } from './ids.js';
import { listingFileTextSchema, listingSyncResponseSchema } from './listing.js';

/*
 * `POST /workspaces/:ws/projects/:p/sync`: what `turnkeel sync` sends,
 * the gate files, the listing files and the docs in one call that applies all of it or
 * none of it. Each part is under its own action: `gate.sync` when gates
 * are sent, `listing.sync` when listings are, `doc.sync` when docs are. A part that is
 * null is left as it is, and a call that sends no part is refused.
 */

export const projectSyncRequestSchema = z
  .strictObject({
    /** Every gate file of the repository, or null to leave the gates as they are. An empty list marks every gate removed. */
    gates: z.array(gateFileSchema).max(200).nullable(),
    /** Every listing file of the repository, or null to leave the listings as they are. */
    listings: z.array(listingFileTextSchema).max(200).nullable(),
    /** Every doc that `docs.yml` lists, or null (or left out) to leave the docs as they are. */
    docs: docSyncPartSchema.nullable().optional(),
    /** Changes nothing and appends no event; answers with the files the rows and the docs name. */
    dryRun: z.boolean().optional(),
    /** Each path a listing row names, mapped to the `fileId` uploaded for it (purpose `listing_file`). */
    uploads: z.record(repoPathSchema, idSchema).optional(),
    commit: commitSchema.optional(),
    branch: branchSchema.optional(),
  })
  .refine((body) => body.gates !== null || body.listings !== null || (body.docs ?? null) !== null, {
    message: 'Send gates, listings or docs.',
    params: { unprocessable: true },
  });

export type ProjectSyncRequest = z.infer<typeof projectSyncRequestSchema>;

/** What the sync did, or would do with `dryRun`: the answer of each part, null for a part not sent. */
export const projectSyncResponseSchema = z.strictObject({
  dryRun: z.boolean(),
  gates: gateSyncResponseSchema.nullable(),
  listings: listingSyncResponseSchema.nullable(),
  docs: docSyncResponseSchema.nullable(),
});

export type ProjectSyncResponse = z.infer<typeof projectSyncResponseSchema>;
