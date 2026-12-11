import {
  createInstallRequestSchema,
  gateFileChangeRequestSchema,
  itemKeySchema,
  listingRowDoneRequestSchema,
  listingSyncRequestSchema,
  projectSyncRequestSchema,
  updateInstallRequestSchema,
} from '@turnkeel/protocol';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { AppEnv } from '../http/context.js';
import { contextOf, type AppDeps } from '../http/deps.js';
import { notFound } from '../http/errors.js';
import { runKeyed } from '../http/idempotency.js';
import { parseBody, readJson } from '../http/validate.js';
import * as connectors from '../services/connectors.js';
import type { KeyedWrite, ServiceContext } from '../services/context.js';
import { keptInProject } from '../services/kept.js';
import { launchOf } from '../services/launch.js';
import * as listings from '../services/listings.js';
import * as sync from '../services/sync.js';
import { idOr404 } from '../services/access.js';

/*
 * Launch and the connector runtime (Gates, Listings, Connectors). Handlers
 * are thin: each calls one service function.
 *
 * | Route                                              | Action            | Events                          |
 * |----------------------------------------------------|-------------------|---------------------------------|
 * | GET  /workspaces/:ws/projects/:p/launch            | gate.read         |                                 |
 * | GET  /workspaces/:ws/projects/:p/listings          | listing.read      |                                 |
 * | POST /workspaces/:ws/projects/:p/listings/sync     | listing.sync      | listing.synced                  |
 * | POST /workspaces/:ws/projects/:p/sync              | gate.sync, listing.sync, doc.sync for the parts sent | gate.synced, listing.synced, docs.synced… |
 * | PUT  /listings/:id/rows/:key/done                  | listing.mark      | listing.row_marked              |
 * | GET  /workspaces/:ws/projects/:p/gate-file-changes | gate.read; an agent gate.sync |                    |
 * | POST /workspaces/:ws/projects/:p/gate-file-changes | gate.confirm_change, a person | gate.file_change_made |
 * | POST …/gate-file-changes/:id/withdraw               | gate.confirm_change, a person | gate.file_change_withdrawn |
 * | GET  /workspaces/:ws/projects/:p/gates/:key/form   | gate.confirm_change, a person |                       |
 * | GET  /connectors                                   | a person          |                                 |
 * | GET  /workspaces/:ws/connectors                    | connector.read    |                                 |
 * | POST /workspaces/:ws/connectors                    | connector.manage  | connector.installed             |
 * | PATCH /connector-installs/:id                      | connector.manage  | connector.updated               |
 * | DELETE /connector-installs/:id                     | connector.manage  | connector.removed               |
 * | POST /connector-installs/:id/run                   | connector.manage  | gate.checked, connector.failed… |
 * | POST /connector-installs/:id/test                  | connector.manage  | none
 *           |
 */
export function launchRoutes(v1: Hono<AppEnv>, deps: AppDeps) {
  const ctx = (c: Context<AppEnv>) => contextOf(c, deps);
  const keyed = (
    c: Context<AppEnv>,
    input: { raw: unknown; check: (workspaceId: string) => Promise<void> },
    run: (written: ServiceContext) => Promise<unknown>,
  ) =>
    runKeyed(
      c,
      deps.db,
      { status: 200, body: input.raw, check: input.check },
      (written: KeyedWrite | null) => run(contextOf(c, deps, written)),
    );

  v1.get('/workspaces/:ws/projects/:p/launch', async (c) =>
    c.json(await launchOf(ctx(c), c.req.param('ws'), c.req.param('p'))),
  );

  // --- Listings --------------------------------------------------------------------
  v1.get('/workspaces/:ws/projects/:p/listings', async (c) =>
    c.json(await listings.listListings(ctx(c), c.req.param('ws'), c.req.param('p'))),
  );
  v1.post('/workspaces/:ws/projects/:p/listings/sync', async (c) => {
    const raw = await readJson(c);
    const body = parseBody(listingSyncRequestSchema, raw);
    return keyed(
      c,
      { raw, check: keptInProject(ctx(c), c.req.param('p'), 'listing.sync') },
      (written) => listings.syncListings(written, c.req.param('ws'), c.req.param('p'), body),
    );
  });
  // `turnkeel sync`: the gates, the listings and the docs in one transaction.
  v1.post('/workspaces/:ws/projects/:p/sync', async (c) => {
    const raw = await readJson(c);
    const body = parseBody(projectSyncRequestSchema, raw);
    const kept = sync
      .syncActions(body)
      .map((action) => keptInProject(ctx(c), c.req.param('p'), action));
    return keyed(
      c,
      {
        raw,
        check: async (workspaceId) => {
          for (const check of kept) await check(workspaceId);
        },
      },
      (written) => sync.syncProject(written, c.req.param('ws'), c.req.param('p'), body),
    );
  });
  // --- A gate made in the app: pending file changes ------------
  v1.get('/workspaces/:ws/projects/:p/gate-file-changes', async (c) =>
    c.json(await gateFiles.listGateFileChanges(ctx(c), c.req.param('ws'), c.req.param('p'))),
  );
  v1.post('/workspaces/:ws/projects/:p/gate-file-changes', async (c) => {
    const body = parseBody(gateFileChangeRequestSchema, await readJson(c));
    return c.json(
      await gateFiles.makeGateFileChange(ctx(c), c.req.param('ws'), c.req.param('p'), body),
      201,
    );
  });
  v1.post('/workspaces/:ws/projects/:p/gate-file-changes/:id/withdraw', async (c) =>
    c.json(
      await gateFiles.withdrawGateFileChange(
        ctx(c),
        c.req.param('ws'),
        c.req.param('p'),
        idOr404(c.req.param('id')),
      ),
    ),
  );
  v1.get('/workspaces/:ws/projects/:p/gates/:key/form', async (c) => {
    const key = c.req.param('key');
    if (!itemKeySchema.safeParse(key).success) throw notFound();
    return c.json(await gateFiles.gateForm(ctx(c), c.req.param('ws'), c.req.param('p'), key));
  });
  v1.put('/listings/:id/rows/:key/done', async (c) => {
    const raw = await readJson(c);
    const body = parseBody(listingRowDoneRequestSchema, raw);
    const rowKey = c.req.param('key');
    if (!itemKeySchema.safeParse(rowKey).success) throw notFound();
    // An agent's tick on a person's word may carry an Idempotency-Key.
    return keyed(
      c,
      {
        raw,
        check: (workspaceId) =>
          listings.checkKeptListingMark(ctx(c), c.req.param('id'), body, workspaceId),
      },
      (written) => listings.markListingRow(written, c.req.param('id'), rowKey, body),
    );
  });

  // --- Connectors --------------------------------------------------------------------
  v1.get('/connectors', (c) =>
    c.json({ items: connectors.listConnectors(ctx(c), deps.connectors) }),
  );
  v1.get('/workspaces/:ws/connectors', async (c) =>
    c.json(await connectors.listInstalls(ctx(c), deps.connectors, c.req.param('ws'))),
  );
  v1.post('/workspaces/:ws/connectors', async (c) => {
    const body = parseBody(createInstallRequestSchema, await readJson(c));
    return c.json(
      await connectors.createInstall(ctx(c), deps.connectors, c.req.param('ws'), body),
      201,
    );
  });
  v1.patch('/connector-installs/:id', async (c) => {
    const body = parseBody(updateInstallRequestSchema, await readJson(c));
    return c.json(await connectors.updateInstall(ctx(c), deps.connectors, c.req.param('id'), body));
  });
  v1.delete('/connector-installs/:id', async (c) =>
    c.json(await connectors.removeInstall(ctx(c), c.req.param('id'))),
  );
  v1.post('/connector-installs/:id/run', async (c) =>
    c.json(await connectors.runInstallNow(ctx(c), deps.connectors, c.req.param('id'))),
  );
  // Test connection: reads the vendor once or twice and stores nothing.
  v1.post('/connector-installs/:id/test', async (c) =>
    c.json(await connectors.testInstall(ctx(c), deps.connectors, c.req.param('id'))),
  );
}

/** The largest body a webhook may have: the hook receiver's limit. */
const MAX_WEBHOOK_BODY_BYTES = 1024 * 1024;

/** How many requests one install id takes in a minute; the rest get the same 404. */
export const WEBHOOKS_PER_MINUTE = 60;

/** How many install ids the limiter remembers at once; past it the oldest window is forgotten. */
const LIMITER_ENTRIES_MAX = 10_000;

/**
 * Counts the requests of each install id in a window of a minute, in memory. A server
 * that restarts starts counting again, which is enough to stop a flood from reaching
 * the database and `verify()` on every request.
 */
export function createWebhookLimiter(perMinute: number = WEBHOOKS_PER_MINUTE) {
  const windows = new Map<string, { start: number; count: number }>();
  return (installId: string, now: number = Date.now()): boolean => {
    const key = installId.toLowerCase();
    const window = windows.get(key);
    if (!window || now - window.start >= 60_000) {
      windows.delete(key);
      if (windows.size >= LIMITER_ENTRIES_MAX) {
        const oldest = windows.keys().next().value;
        if (oldest !== undefined) windows.delete(oldest);
      }
      windows.set(key, { start: now, count: 1 });
      return true;
    }
    window.count += 1;
    return window.count <= perMinute;
  };
}

/**
 * `POST /webhooks/:installId`. The raw body, as bytes and as text, and
 * the headers go to the connector's `verify()`, and `webhook()` is called only when it
 * accepts. An unknown install, a disabled one, one whose connector takes no webhooks, a
 * request that fails the check and one past the install's limit of requests a minute get
 * the same 404, with no body. The install id is not a secret. Nothing of a body is logged.
 */
export function webhookRoutes(app: Hono<AppEnv>, deps: AppDeps) {
  const hooks = new Hono<AppEnv>();
  const allowed = createWebhookLimiter();
  hooks.use('*', bodyLimit({ maxSize: MAX_WEBHOOK_BODY_BYTES, onError: () => notFoundResponse() }));
  hooks.post('/:installId', async (c) => {
    let installId: string;
    try {
      installId = idOr404(c.req.param('installId'));
    } catch {
      return notFoundResponse();
    }
    if (!allowed(installId)) return notFoundResponse();
    // The body is read once, as the bytes that arrived; a signature is checked over them.
    const rawBody = new Uint8Array(await c.req.arrayBuffer());
    const body = new TextDecoder().decode(rawBody);
    const headers: Record<string, string> = {};
    c.req.raw.headers.forEach((value, name) => {
      headers[name.toLowerCase()] = value;
    });
    const accepted = await connectors.receiveWebhook(
      deps.db,
      deps.connectors,
      deps.logger,
      installId,
      { rawBody, body, headers },
    );
    return accepted ? c.body(null, 204) : notFoundResponse();
  });
  app.route('/webhooks', hooks);
}

function notFoundResponse(): Response {
  return new Response(null, { status: 404 });
}
