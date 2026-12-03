import { z } from 'zod';
import { filePurposes } from './agent.js';
import { commonFields } from './common.js';
import { idSchema, timestampSchema } from './ids.js';
import { principalRefSchema } from './principal.js';
import { oneLineText, sha256Schema } from './text.js';

/** The longest file name kept. */
export const FILE_NAME_MAX = 255;

/**
 * A file: kept in S3-compatible storage, or in a folder in local mode. It
 * belongs to a project, never changes once it is ready, and is read only through an
 * item the reader may read. `name` is a person's or a repository's text.
 */
export const fileSchema = z.strictObject({
  ...commonFields,
  projectId: idSchema,
  name: z.string(),
  mime: z.string(),
  bytes: z.number().int().nonnegative(),
  sha256: z.string(),
  width: z.number().int().nullable(),
  height: z.number().int().nullable(),
  purpose: z.enum(filePurposes),
  uploadedBy: principalRefSchema,
  readyAt: timestampSchema.nullable(),
});

export type FileInfo = z.infer<typeof fileSchema>;

/** A media type such as `image/png`. */
const mimeSchema = z
  .string()
  .max(200)
  .regex(/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i, 'Use a media type.');

/**
 * `POST /workspaces/:ws/projects/:p/files`: declares an upload. The
 * size and the checksum are checked when it completes.
 */
export const declareFileRequestSchema = z.strictObject({
  name: oneLineText(FILE_NAME_MAX),
  mime: mimeSchema,
  bytes: z.number().int().nonnegative(),
  sha256: sha256Schema,
  purpose: z.enum(filePurposes),
  /**
   * An agent's receipt is uploaded on the word of a person who may write Money there, with
   * money:write. Nobody else sends them.
   */
  ...onWordFields,
});

export type DeclareFileRequest = z.infer<typeof declareFileRequestSchema>;

/**
 * The answer: the file's id and where to PUT its bytes, for a few minutes. `headers` are
 * the headers the PUT must carry, because the URL is signed for them.
 */
export const declareFileResponseSchema = z.strictObject({
  fileId: idSchema,
  upload: z.strictObject({
    method: z.literal('PUT'),
    url: z.string(),
    headers: z.record(z.string(), z.string()),
    expiresAt: timestampSchema,
  }),
});

export type DeclareFileResponse = z.infer<typeof declareFileResponseSchema>;

/** The answer of `POST /files/:id/complete`: the file, ready. */
export const completeFileResponseSchema = z.strictObject({
  fileId: idSchema,
  bytes: z.number().int().nonnegative(),
  sha256: z.string(),
  width: z.number().int().nullable(),
  height: z.number().int().nullable(),
  readyAt: timestampSchema,
});

export type CompleteFileResponse = z.infer<typeof completeFileResponseSchema>;
