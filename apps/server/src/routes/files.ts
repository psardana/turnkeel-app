import { declareFileRequestSchema } from '@turnkeel/protocol';
import type { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { AppEnv } from '../http/context.js';
import { contextOf, type AppDeps } from '../http/deps.js';
import { HttpError, notFound } from '../http/errors.js';
import { IDEMPOTENCY_HEADER, runKeyed } from '../http/idempotency.js';
import { parseBody, readJson } from '../http/validate.js';
import { keptOnItem } from '../services/kept.js';
import { messages } from '../messages.js';
import { contentDisposition, sha256Hex, type FolderStorage } from '../files/storage.js';
import { completeFile, declareFile, fileDownload } from '../services/files.js';

/*
 * Files. An upload is three calls: declare, PUT the bytes to the
 * address that comes back, complete.
 *
 * | Route                                    | Action      | Answer               | Events        |
 * |------------------------------------------|-------------|----------------------|---------------|
 * | POST /workspaces/:ws/projects/:p/files   | file.upload | DeclareFileResponse  | none    |
 * | POST /files/:id/complete                 | file.upload | CompleteFileResponse | file.uploaded |
 * | GET  /files/:id                          | file.read   | 302 to the file      | none          |
 */
export function fileRoutes(v1: Hono<AppEnv>, deps: AppDeps) {
  v1.post('/workspaces/:ws/projects/:p/files', async (c) => {
    // The answer holds a signed upload address, which no kept answer may hold.
    if (c.req.header(IDEMPOTENCY_HEADER) !== undefined) {
      throw new HttpError('bad_request', messages.items.declareNotKeyed);
    }
    const body = parseBody(declareFileRequestSchema, await readJson(c));
    const answer = await declareFile(
      contextOf(c, deps),
      deps.files,
      c.req.param('ws'),
      c.req.param('p'),
      body,
    );
    c.header('Cache-Control', 'no-store');
    return c.json(answer, 201);
  });

  v1.post('/files/:id/complete', async (c) => {
    const raw = await readJson(c);
    const check = keptOnItem(contextOf(c, deps), 'file', c.req.param('id'), 'file.upload');
    return runKeyed(c, deps.db, { status: 200, body: raw, check }, (keyed) =>
      completeFile(contextOf(c, deps, keyed), deps.files, c.req.param('id')),
    );
  });

  v1.get('/files/:id', async (c) => {
    const url = await fileDownload(contextOf(c, deps), deps.files, c.req.param('id'));
    c.header('Cache-Control', 'no-store');
    return c.redirect(url, 302);
  });
}

/**
 * `PUT` and `GET /api/v1/local-files/:key`: the bytes of files kept in
 * a folder, at addresses signed with a secret of this start. The signature is the whole
 * of the check: no session and no token. The PUT takes exactly the declared size and
 * SHA-256, and the server works both out itself. They are registered before the API's
 * own body limit, because a file may be larger than a request.
 */
export function localFileRoutes(app: Hono<AppEnv>, deps: AppDeps) {
  if (deps.files.storage.kind !== 'folder') {
    app.all('/api/v1/local-files/*', () => {
      throw notFound();
    });
    return;
  }
  const storage = deps.files.storage as FolderStorage;

  app.put(
    '/api/v1/local-files/:key',
    async (c, next) => {
      const query = c.req.query();
      if (!storage.verify('put', c.req.param('key'), query)) {
        throw new HttpError('forbidden', messages.items.uploadLinkBad);
      }
      const declared = Number(query.bytes);
      const length = Number(c.req.header('content-length') ?? declared);
      if (
        !Number.isSafeInteger(declared) ||
        length !== declared ||
        declared > deps.files.maxFileBytes
      ) {
        throw new HttpError('checksum_mismatch', messages.items.checksumMismatch);
      }
      // The limit counts a streamed body too: one without Content-Length is cut at the
      // declared size, which is never over the file limit.
      return bodyLimit({
        maxSize: Math.min(declared, deps.files.maxFileBytes),
        onError: () => {
          throw new HttpError('checksum_mismatch', messages.items.checksumMismatch);
        },
      })(c, next);
    },
    async (c) => {
      const key = c.req.param('key');
      const query = c.req.query();
      const declared = Number(query.bytes);
      const bytes = new Uint8Array(await c.req.arrayBuffer());
      if (bytes.byteLength !== declared || sha256Hex(bytes) !== query.sha256) {
        throw new HttpError('checksum_mismatch', messages.items.checksumMismatch);
      }
      await storage.write(key, bytes);
      return c.body(null, 200);
    },
  );

  app.get('/api/v1/local-files/:key', async (c) => {
    const key = c.req.param('key');
    const query = c.req.query();
    if (!storage.verify('get', key, query)) throw notFound();
    const bytes = await storage.read(key);
    if (bytes === null) throw notFound();
    c.header('Content-Type', query.mime ?? 'application/octet-stream');
    c.header(
      'Content-Disposition',
      contentDisposition(
        query.disposition === 'inline' ? 'inline' : 'attachment',
        query.name ?? 'file',
      ),
    );
    c.header('Cache-Control', 'private, max-age=60');
    return c.body(bytes as Uint8Array<ArrayBuffer>, 200);
  });
}
