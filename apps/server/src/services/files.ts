import { randomUUID } from 'node:crypto';
import { can, principalRef } from '@turnkeel/core';
import {
  fileAttachments,
  unfinishedUploads,
  type Database,
  type FileRow,
  type Repositories,
} from '@turnkeel/db';
import {
  docImageTypes,
  listingFileTypes,
  type CompleteFileResponse,
  type DeclareFileRequest,
  type DeclareFileResponse,
  type FilePurpose,
  type RuleId,
} from '@turnkeel/protocol';
import { imageSize, inlineTypes } from '../files/dimensions.js';
import { digestStream, storageKeyOf, type FileStorage } from '../files/storage.js';
import { HttpError, assertAllowed, notFound } from '../http/errors.js';
import { messages } from '../messages.js';
import { authorize, openProject, openWorkspace, reposOf } from './access.js';
import { openPlace } from './places.js';

/*
 * Files: an upload is three calls. Declare it, PUT the bytes to the
 * address the declaration gave, and complete it, when the server checks the size and the
 * SHA-256 itself and marks the file ready. A file never changes after that, and is read
 * only through an item the reader may read.
 */

/** How long an upload or download address works. */
const UPLOAD_MINUTES = 10;
const DOWNLOAD_SECONDS = 60;

/** What the file services need besides the request. */
export interface FileDeps {
  readonly storage: FileStorage;
  readonly maxFileBytes: number;
}

/**
 * `POST /workspaces/:ws/projects/:p/files`, under `file.upload` for its purpose. An
 * agent token needs the scope that goes with the purpose. Declaring appends no event:
 * `file.uploaded` comes when the upload completes.
 */
export async function declareFile(
  ctx: ServiceContext,
  deps: FileDeps,
  slug: string,
  address: string,
  input: DeclareFileRequest,
): Promise<DeclareFileResponse> {
  const workspace = await openWorkspace(ctx, slug);
  const project = await openProject(ctx, workspace, address, 'file.upload');
  // An agent's receipt names the person on whose word it uploads it; any other
  // upload, and a person's, names nobody.
  const onWord = await authorizeOnWord(
    ctx,
    'file.upload',
    { workspaceId: workspace.id, projectId: project.id, purpose: input.purpose },
    { onWordOf: input.onWordOf, quote: input.quote },
  );
  if (project.archivedAt !== null) {
    throw new HttpError('project_archived', messages.errors.projectArchived);
  }
  if (input.bytes > deps.maxFileBytes) {
    throw new HttpError('payload_too_large', messages.items.fileTooLarge(deps.maxFileBytes));
  }
  // A listing row names images, videos and PDFs, and nothing else.
  if (
    input.purpose === 'listing_file' &&
    !Object.values(listingFileTypes).includes(input.mime.toLowerCase())
  ) {
    throw new HttpError('unprocessable', messages.items.listingFileType);
  }
  // A doc shows PNG, JPEG, GIF and WebP images, and nothing else.
  if (
    input.purpose === 'doc_image' &&
    !Object.values(docImageTypes).includes(input.mime.toLowerCase())
  ) {
    throw new HttpError('unprocessable', messages.docs.imageType);
  }
  const { principal } = ctx.caller;
  // At most 50 uploads that are not complete per token; the job removes them after 24 hours.
  if (
    principal.kind === 'agent' &&
    (await reposOf(ctx.db, workspace.id).files.countUnreadyOfToken(principal.tokenId)) >=
      UNFINISHED_UPLOADS_PER_TOKEN
  ) {
    throw new HttpError('too_many_requests', messages.items.tooManyUploads);
  }
  const id = randomUUID();
  const storageKey = storageKeyOf(workspace.id, project.id, id);
  const stamp = stampOf(ctx);
  const created = await reposOf(ctx.db, workspace.id).files.create(
    {
      id,
      projectId: project.id,
      storageKey,
      name: input.name,
      mime: input.mime.toLowerCase(),
      bytes: input.bytes,
      sha256: input.sha256,
      purpose: input.purpose,
      uploadedByKind: stamp.by.kind,
      uploadedById: stamp.by.id,
      uploadedWithToken: principal.kind === 'agent' ? principal.tokenId : null,
      onWordOfId: onWord?.userId ?? null,
      quote: onWord?.quote ?? null,
    },
    stamp,
  );
  const expiresAt = new Date(Date.now() + UPLOAD_MINUTES * 60 * 1000);
  const target = deps.storage.uploadUrl(
    storageKey,
    { bytes: input.bytes, sha256: input.sha256, mime: input.mime.toLowerCase() },
    expiresAt,
  );
  return {
    fileId: created.id,
    upload: {
      method: 'PUT',
      url: target.url,
      headers: target.headers,
      expiresAt: expiresAt.toISOString(),
    },
  };
}

/** The most uploads a token may have declared and not completed. */
const UNFINISHED_UPLOADS_PER_TOKEN = 50;

/** True when the caller declared the file: the same principal and, for an agent, the same token. */
function declaredBy(ctx: ServiceContext, file: FileRow): boolean {
  const self = principalRef(ctx.caller.principal);
  if (file.uploadedByKind !== self.kind || file.uploadedById !== self.id.toLowerCase())
    return false;
  const { principal } = ctx.caller;
  return principal.kind !== 'agent' || file.uploadedWithToken === principal.tokenId;
}

/**
 * `POST /files/:id/complete`, under `file.upload`: the server reads the stored object,
 * works out its size and SHA-256, compares them with what was declared, reads an image's
 * dimensions and sets `readyAt`. A mismatch removes the object and answers 422. Appends
 * `file.uploaded`.
 */
export async function completeFile(
  ctx: ServiceContext,
  deps: FileDeps,
  idParam: string,
): Promise<CompleteFileResponse> {
  const place = await openPlace(ctx, 'file', idParam, 'file.upload');
  const repos = reposOf(ctx.db, place.workspace.id);
  const file = await repos.files.get(place.id);
  if (!file) throw notFound();
  // A receipt an agent declared on a person's word is completed on that word, as it is
  // now: the person must still be one who may write Money there.
  const person =
    file.onWordOfId === null
      ? null
      : personOfId(
          await loadDirectory(ctx.db, place.workspace.id),
          place.workspace.id,
          file.onWordOfId,
        );
  await authorize(ctx, 'file.upload', {
    workspaceId: place.workspace.id,
    projectId: file.projectId,
    purpose: file.purpose,
    ...(ctx.caller.principal.kind === 'agent' ? { onWordOf: person?.principal ?? null } : {}),
  });
  if (!declaredBy(ctx, file)) throw new HttpError('forbidden', messages.items.uploadOtherPrincipal);
  if (file.readyAt !== null)
    return keptTransaction(ctx, place.workspace.id, () => Promise.resolve(completed(file)));

  // Hashed as a stream: a large file is never whole in memory.
  const stored = await deps.storage.stream(file.storageKey);
  if (stored === null) throw new HttpError('unprocessable', messages.items.fileMissing);
  const digest = await digestStream(stored);
  if (digest.bytes !== file.bytes || digest.sha256 !== file.sha256) {
    await deps.storage.remove(file.storageKey);
    throw new HttpError('checksum_mismatch', messages.items.checksumMismatch);
  }
  const size = file.mime.startsWith('image/') ? imageSize(digest.head) : null;
  return keptTransaction(ctx, place.workspace.id, async (tx) => {
    const txRepos = reposOf(tx, place.workspace.id);
    await txRepos.workspace.lock();
    const ready = await txRepos.files.markReady(
      file.id,
      { width: size?.width ?? null, height: size?.height ?? null, readyAt: nowOf(ctx) },
      stampOf(ctx),
    );
    if (!ready) return completed((await txRepos.files.get(file.id)) ?? file);
    await appendEvent(ctx, txRepos, {
      type: 'file.uploaded',
      subject: { type: 'file', id: file.id },
      projectId: file.projectId,
      data: {
        name: file.name,
        mime: file.mime,
        bytes: file.bytes,
        purpose: file.purpose,
        ...(file.onWordOfId === null
          ? {}
          : {
              onWordOf: { kind: 'user', id: file.onWordOfId },
              ...(file.quote === null ? {} : { quote: file.quote }),
            }),
      },
    });
    return completed(ready);
  });
}

function completed(file: FileRow): CompleteFileResponse {
  return {
    fileId: file.id,
    bytes: file.bytes,
    sha256: file.sha256,
    width: file.width,
    height: file.height,
    readyAt: (file.readyAt ?? new Date()).toISOString(),
  };
}

/**
 * `GET /files/:id`, under `file.read`: allowed only through an item the caller may read,
 * and then a redirect to a short-lived address. Raster images and videos may be
 * shown in a page; every other file is a download.
 */
export async function fileDownload(
  ctx: ServiceContext,
  deps: FileDeps,
  idParam: string,
): Promise<string> {
  const place = await openPlace(ctx, 'file', idParam, 'file.read');
  const file = await reposOf(ctx.db, place.workspace.id).files.get(place.id);
  if (!file || file.readyAt === null) throw notFound();
  // A suggested receipt's file is read by a person who reads Money there, never by an
  // agent, until a person confirms it.
  const attachedTo = (await fileAttachments(ctx.db, file.id, {
    suggestions: ctx.caller.principal.kind === 'user',
  })) as FilePurpose[];
  const decision = can(ctx.caller.principal, 'file.read', {
    workspaceId: place.workspace.id,
    projectId: file.projectId,
    attachedTo,
    uploadedBy: { kind: file.uploadedByKind, id: file.uploadedById },
  });
  assertAllowed(decision);
  return deps.storage.downloadUrl(
    file.storageKey,
    { name: file.name, mime: file.mime, inline: inlineTypes.has(file.mime) },
    new Date(Date.now() + DOWNLOAD_SECONDS * 1000),
  );
}

/**
 * R47: a `fileId` given to a tool or an endpoint must be ready, be in the same project,
 * have the purpose of the item it is attached to, and be either uploaded by the same
 * principal or already attached to that same item (`attachedHere`).
 */
export async function usableFile(
  ctx: ServiceContext,
  repos: Repositories,
  fileId: string,
  need: { projectId: string; purpose: FilePurpose; attachedHere?: (id: string) => boolean },
): Promise<FileRow> {
  const file = await repos.files.get(fileId.toLowerCase());
  const rule: RuleId = 'R47';
  if (!file) throw new HttpError('file_not_usable', messages.items.fileNotUsable, rule);
  if (file.readyAt === null)
    throw new HttpError('file_not_ready', messages.items.fileNotReady, rule);
  const self = principalRef(ctx.caller.principal);
  const own = file.uploadedByKind === self.kind && file.uploadedById === self.id.toLowerCase();
  if (
    file.projectId !== need.projectId ||
    file.purpose !== need.purpose ||
    (!own && !(need.attachedHere?.(file.id) ?? false))
  ) {
    throw new HttpError('file_not_usable', messages.items.fileNotUsable, rule);
  }
  return file;
}

/** The job that removes uploads never completed within 24 hours. It appends no event. */
export async function removeUnfinishedUploads(db: Database, storage: FileStorage): Promise<number> {
  const before = new Date(Date.now() - 24 * 60 * 60 * 1000);
  let removed = 0;
  for (const upload of await unfinishedUploads(db, before)) {
    await storage.remove(upload.storageKey);
    await reposOf(db, upload.workspaceId).files.removeUnready(upload.id);
    removed += 1;
  }
  return removed;
}
