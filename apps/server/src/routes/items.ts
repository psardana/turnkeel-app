import {
  updateCardRequestSchema,
  addStatusRequestSchema,
  assetDecisionRequestSchema,
  gateConfirmRequestSchema,
  buildReplyRequestSchema,
  buildMarkRequestSchema,
  buildNoteRequestSchema,
  assetListQuerySchema,
  createAssetGroupRequestSchema,
  decideRequestSchema,
  decisionListQuerySchema,
  feedbackQuerySchema,
  feedbackReadRequestSchema,
  gateCheckRequestSchema,
  gateListQuerySchema,
  gateStateRequestSchema,
  gateSyncRequestSchema,
  itemKeySchema,
  moveByKeyRequestSchema,
  proposeAssetRequestSchema,
  putAssetNoteRequestSchema,
  putBuildRequestSchema,
  scenarioRequestSchema,
  putMarkRequestSchema,
  putNoteRequestSchema,
  recordDecisionRequestSchema,
  replyRequestSchema,
  setTestersRequestSchema,
  updateAssetGroupRequestSchema,
  updateDecisionRequestSchema,
} from '@turnkeel/protocol';
import type { AppEnv } from '../http/context.js';
import { contextOf, type AppDeps } from '../http/deps.js';
import { notFound } from '../http/errors.js';
import { runKeyed } from '../http/idempotency.js';
import { parseBody, parseQuery, readJson } from '../http/validate.js';
import * as assets from '../services/assets.js';
import * as builds from '../services/builds.js';
import * as decisions from '../services/decisions.js';
import * as gates from '../services/gates.js';

/*
 * The back ends of builds, gates, assets and decisions (Testing, Gates, Review,
 * Decisions), tested through the API. Handlers are thin: each calls one service function, which the MCP tools call
 * too. An answer to an agent token has its human text wrapped and carries `notice`.
 *
 * | Route                                           | Action               | Events                     |
 * |-------------------------------------------------|----------------------|----------------------------|
 * | GET  /workspaces/:ws/projects/:p/builds         | build.read           |                            |
 * | PUT  /workspaces/:ws/projects/:p/builds/:key    | build.post           | build.posted               |
 * | GET  /builds/:id                                | build.read           |                            |
 * | POST /builds/:id/archive                        | build.archive        | build.archived             |
 * | PUT  /builds/:id/testers                        | build.testers        | build.testers_changed      |
 * | POST /builds/:id/scenarios, PUT and DELETE .../scenarios/:feature | build.post, a person | build.posted |
 * | PUT  /steps/:id/note, /steps/:id/mark           | step.note, step.mark | step.noted, step.marked    |
 * | PUT  /features/:id/mark                         | step.mark            | feature.marked             |
 * | POST /steps/:id/replies                         | step.reply           | step.replied               |
 * | GET  /builds/:id/feedback, .../:p/feedback      | feedback.read        | none, ever                 |
 * | POST /builds/:id/feedback/read, .../:p/feedback/read | feedback.read   | feedback.read when it moved|
 * | POST /features/:id/seen                         | build.read, a person | none                 |
 * | GET  /workspaces/:ws/projects/:p/gates          | gate.read            |                            |
 * | POST /workspaces/:ws/projects/:p/gates/sync     | gate.sync            | gate.synced, change_held   |
 * | POST /gates/:id/check                           | gate.check           | gate.checked, state_changed|
 * | POST /gates/:id/state                           | gate.pass            | gate.state_changed         |
 * | POST /gates/:id/confirm-change                  | gate.confirm_change  | gate.change_confirmed      |
 * | GET, POST /workspaces/:ws/projects/:p/asset-groups, PATCH /asset-groups/:id | asset_group.write | asset_group.changed |
 * | GET  /workspaces/:ws/projects/:p/assets         | asset.read           |                            |
 * | PUT  /workspaces/:ws/projects/:p/assets/:key    | asset.propose        | asset.proposed, changed    |
 * | POST, DELETE /assets/:id/decision               | asset.decide         | asset.decided, cleared     |
 * | PUT  /assets/:id/note                           | asset.note           | asset.noted                |
 * | POST /assets/:id/archive                        | asset.archive        | asset.archived             |
 * | GET, POST /workspaces/:ws/decisions             | decision.read, .propose | decision.proposed       |
 * | GET, PATCH /decisions/:id                       | decision.read, .propose | decision.updated        |
 * | POST /decisions/:id/decide                      | decision.decide, .relay | decision.decided        |
 *
 * Addressed by key, as the MCP tools are, so each needs only its tool's scope:
 *
 * | POST /workspaces/:ws/cards/:key/move            | card.move            | card.moved                 |
 * | POST /workspaces/:ws/cards/:key/status          | card.status.add      | card.status_added          |
 * | PATCH /workspaces/:ws/cards/:key                 | card.update          | card.updated               |
 * | POST /workspaces/:ws/projects/:p/gates/:key/check | gate.check         | gate.checked               |
 * | POST /workspaces/:ws/projects/:p/gates/:key/state | gate.pass          | gate.state_changed         |
 * | POST …/projects/:p/gates/:key/confirm-change     | gate.confirm_change | gate.change_confirmed     |
 * | PUT  …/projects/:p/listings/:listing/rows/:row/done | listing.mark     | listing.row_marked         |
 * | POST /workspaces/:ws/projects/:p/builds/:build/replies | step.reply    | step.replied               |
 * | PUT  …/projects/:p/builds/:build/marks, /notes   | step.mark, step.note | step.marked,
 * step.noted |
 * | GET, POST …/projects/:p/builds/:build/feedback[/read] | feedback.read  | feedback.read when it moved|
 *
 * Every write that can be repeated takes an `Idempotency-Key`; a kept answer is
 * given again only to a caller who may still do the write (`services/kept.ts`).
 */
export function itemRoutes(v1: Hono<AppEnv>, deps: AppDeps) {
  const ctx = (c: Parameters<typeof contextOf>[0]) => contextOf(c, deps);
  const key = (value: string) => {
    if (!itemKeySchema.safeParse(value).success) throw notFound();
    return value;
  };

  // --- Testing ---------------------------------------------------------------------
  v1.get('/workspaces/:ws/projects/:p/builds', async (c) =>
    c.json(
      await builds.listBuilds(ctx(c), c.req.param('ws'), c.req.param('p'), {
        archived: c.req.query('archived') === 'true',
      }),
    ),
  );
  v1.put('/workspaces/:ws/projects/:p/builds/:key', async (c) => {
    const raw = await readJson(c);
    const body = parseBody(putBuildRequestSchema, raw);
    const buildKey = key(c.req.param('key'));
    return keyed(
      c,
      { raw, check: keptInProject(ctx(c), c.req.param('p'), 'build.post') },
      (written) =>
        builds.postSteps(written, c.req.param('ws'), c.req.param('p'), {
          ...body,
          build: { ...body.build, key: buildKey },
        }),
    );
  });
  v1.get('/builds/:id', async (c) => c.json(await builds.getBuild(ctx(c), c.req.param('id'))));
  v1.post('/builds/:id/archive', async (c) =>
    keyed(
      c,
      {
        raw: await readJson(c),
        check: keptOnItem(ctx(c), 'build', c.req.param('id'), 'build.archive'),
      },
      (written) => builds.archiveBuild(written, c.req.param('id')),
    ),
  );
  v1.put('/builds/:id/testers', async (c) => {
    const raw = await readJson(c);
    const body = parseBody(setTestersRequestSchema, raw);
    return keyed(
      c,
      { raw, check: keptOnItem(ctx(c), 'build', c.req.param('id'), 'build.testers') },
      (written) => builds.setTesters(written, c.req.param('id'), body),
    );
  });
  v1.put('/steps/:id/note', async (c) => {
    const raw = await readJson(c);
    const body = parseBody(putNoteRequestSchema, raw);
    return keyed(
      c,
      {
        raw,
        check: (workspaceId) =>
          builds.checkKeptNoteOrMark(ctx(c), 'note', c.req.param('id'), body, workspaceId),
      },
      (written) => builds.putStepNote(written, c.req.param('id'), body),
    );
  });
  v1.put('/steps/:id/mark', async (c) => {
    const raw = await readJson(c);
    const body = parseBody(putMarkRequestSchema, raw);
    return keyed(
      c,
      {
        raw,
        check: (workspaceId) =>
          builds.checkKeptNoteOrMark(ctx(c), 'step', c.req.param('id'), body, workspaceId),
      },
      (written) => builds.putMark(written, 'step', c.req.param('id'), body),
    );
  });
  v1.put('/features/:id/mark', async (c) => {
    const raw = await readJson(c);
    const body = parseBody(putMarkRequestSchema, raw);
    return keyed(
      c,
      {
        raw,
        check: (workspaceId) =>
          builds.checkKeptNoteOrMark(ctx(c), 'feature', c.req.param('id'), body, workspaceId),
      },
      (written) => builds.putMark(written, 'feature', c.req.param('id'), body),
    );
  });
  v1.post('/steps/:id/replies', async (c) => {
    const raw = await readJson(c);
    const body = parseBody(replyRequestSchema, raw);
    const check = () => builds.checkKeptReply(ctx(c), c.req.param('id'));
    return keyed(c, { status: 201, raw, check }, (written) =>
      builds.addReply(written, c.req.param('id'), body),
    );
  });
  v1.get('/builds/:id/feedback', async (c) => {
    const query = parseQuery(feedbackQuerySchema, c);
    return c.json(
      await builds.feedback(
        ctx(c),
        { build: c.req.param('id') },
        { all: query.all ?? false, move: false },
      ),
    );
  });
  v1.get('/workspaces/:ws/projects/:p/feedback', async (c) => {
    const query = parseQuery(feedbackQuerySchema, c);
    return c.json(
      await builds.feedback(
        ctx(c),
        { slug: c.req.param('ws'), project: c.req.param('p') },
        { all: query.all ?? false, move: false },
      ),
    );
  });
  v1.post('/builds/:id/feedback/read', async (c) => {
    const raw = await readJson(c);
    const body = parseBody(feedbackReadRequestSchema, raw);
    return keyed(
      c,
      { raw, check: keptOnItem(ctx(c), 'build', c.req.param('id'), 'feedback.read') },
      (written) =>
        builds.feedback(
          written,
          { build: c.req.param('id') },
          { all: body.all ?? false, move: true },
        ),
    );
  });
  v1.post('/workspaces/:ws/projects/:p/feedback/read', async (c) => {
    const raw = await readJson(c);
    const body = parseBody(feedbackReadRequestSchema, raw);
    return keyed(
      c,
      { raw, check: keptInProject(ctx(c), c.req.param('p'), 'feedback.read') },
      (written) =>
        builds.feedback(
          written,
          { slug: c.req.param('ws'), project: c.req.param('p') },
          { all: body.all ?? false, move: true },
        ),
    );
  });
  v1.post('/features/:id/seen', async (c) =>
    keyed(
      c,
      {
        raw: await readJson(c),
        check: keptOnItem(ctx(c), 'feature', c.req.param('id'), 'build.read'),
      },
      (written) => builds.markFeatureSeen(written, c.req.param('id')),
    ),
  );
  v1.post('/workspaces/:ws/projects/:p/builds/:build/feedback/read', async (c) => {
    const raw = await readJson(c);
    const body = parseBody(feedbackReadRequestSchema, raw);
    return keyed(
      c,
      { raw, check: keptInProject(ctx(c), c.req.param('p'), 'feedback.read') },
      (written) =>
        feedbackOfBuildKey(written, c.req.param('ws'), c.req.param('p'), c.req.param('build'), {
          all: body.all ?? false,
          move: true,
        }),
    );
  });

  // --- Gates -----------------------------------------------------------------------
  v1.get('/workspaces/:ws/projects/:p/gates', async (c) => {
    const query = parseQuery(gateListQuerySchema, c);
    return c.json(await gates.listGates(ctx(c), c.req.param('ws'), c.req.param('p'), query));
  });
  v1.post('/workspaces/:ws/projects/:p/gates/sync', async (c) => {
    const raw = await readJson(c);
    const body = parseBody(gateSyncRequestSchema, raw);
    return keyed(
      c,
      { raw, check: keptInProject(ctx(c), c.req.param('p'), 'gate.sync') },
      (written) => gates.syncGates(written, c.req.param('ws'), c.req.param('p'), body),
    );
  });
  v1.post('/gates/:id/check', async (c) => {
    const raw = await readJson(c);
    const body = parseBody(gateCheckRequestSchema, raw);
    return keyed(
      c,
      { raw, check: keptOnItem(ctx(c), 'gate', c.req.param('id'), 'gate.check') },
      (written) => gates.checkGate(written, c.req.param('id'), body),
    );
  });
  v1.post('/workspaces/:ws/projects/:p/gates/:key/check', async (c) => {
    const raw = await readJson(c);
    const body = parseBody(gateCheckRequestSchema, raw);
    return keyed(
      c,
      { raw, check: keptInProject(ctx(c), c.req.param('p'), 'gate.check') },
      (written) =>
        checkGateByKey(written, c.req.param('ws'), c.req.param('p'), c.req.param('key'), body),
    );
  });
  v1.post('/gates/:id/state', async (c) => {
    const raw = await readJson(c);
    const body = parseBody(gateStateRequestSchema, raw);
    return keyed(
      c,
      {
        raw,
        // R50, R83: the person's word is asked again as it is now.
        check: (workspaceId) =>
          gates.checkKeptGateState(ctx(c), c.req.param('id'), body, workspaceId),
      },
      (written) => gates.setGateState(written, c.req.param('id'), body),
    );
  });
  v1.post('/workspaces/:ws/cards/:key/status', async (c) => {
    const raw = await readJson(c);
    const body = parseBody(addStatusRequestSchema, raw);
    return keyed(c, { status: 201, raw, check: keptCard(c, 'card.status.add') }, async (written) =>
      addStatusByKey(
        written,
        await openWorkspace(written, c.req.param('ws')),
        c.req.param('key'),
        body,
      ),
    );
  });

  // --- Review ----------------------------------------------------------------------
  v1.get('/workspaces/:ws/projects/:p/asset-groups', async (c) => {
    const list = await assets.listAssets(ctx(c), c.req.param('ws'), c.req.param('p'), {});
    return c.json({ items: list.groups, ...('notice' in list ? { notice: list.notice } : {}) });
  });
  v1.post('/workspaces/:ws/projects/:p/asset-groups', async (c) => {
    const raw = await readJson(c);
    const body = parseBody(createAssetGroupRequestSchema, raw);
    return keyed(
      c,
      { status: 201, raw, check: keptInProject(ctx(c), c.req.param('p'), 'asset_group.write') },
      (written) => assets.createAssetGroup(written, c.req.param('ws'), c.req.param('p'), body),
    );
  });
  v1.patch('/asset-groups/:id', async (c) => {
    const raw = await readJson(c);
    const body = parseBody(updateAssetGroupRequestSchema, raw);
    return keyed(
      c,
      { raw, check: keptOnItem(ctx(c), 'asset_group', c.req.param('id'), 'asset_group.write') },
      (written) => assets.updateAssetGroup(written, c.req.param('id'), body),
    );
  });
  v1.get('/workspaces/:ws/projects/:p/assets', async (c) => {
    const query = parseQuery(assetListQuerySchema, c);
    return c.json(await assets.listAssets(ctx(c), c.req.param('ws'), c.req.param('p'), query));
  });
  v1.put('/workspaces/:ws/projects/:p/assets/:key', async (c) => {
    const raw = await readJson(c);
    const body = parseBody(proposeAssetRequestSchema, raw);
    const assetKey = key(c.req.param('key'));
    return keyed(
      c,
      { raw, check: keptInProject(ctx(c), c.req.param('p'), 'asset.propose') },
      (written) =>
        assets.proposeAsset(written, c.req.param('ws'), c.req.param('p'), assetKey, body),
    );
  });
  v1.post('/assets/:id/decision', async (c) => {
    const raw = await readJson(c);
    const body = parseBody(assetDecisionRequestSchema, raw);
    return keyed(
      c,
      {
        raw,
        check: (workspaceId) =>
          assets.checkKeptOnWord(ctx(c), c.req.param('id'), 'asset.decide', body, workspaceId),
      },
      (written) => assets.decideAsset(written, c.req.param('id'), body),
    );
  });
  v1.delete('/assets/:id/decision', async (c) =>
    keyed(
      c,
      { raw: {}, check: keptOnItem(ctx(c), 'asset', c.req.param('id'), 'asset.decide') },
      (written) => assets.clearAssetDecision(written, c.req.param('id')),
    ),
  );
  v1.put('/assets/:id/note', async (c) => {
    const raw = await readJson(c);
    const body = parseBody(putAssetNoteRequestSchema, raw);
    return keyed(
      c,
      {
        raw,
        check: (workspaceId) =>
          assets.checkKeptOnWord(ctx(c), c.req.param('id'), 'asset.note', body, workspaceId),
      },
      (written) => assets.putAssetNote(written, c.req.param('id'), body),
    );
  });
  v1.post('/assets/:id/archive', async (c) =>
    keyed(
      c,
      {
        raw: await readJson(c),
        check: keptOnItem(ctx(c), 'asset', c.req.param('id'), 'asset.archive'),
      },
      (written) => assets.archiveAsset(written, c.req.param('id')),
    ),
  );

  // --- Decisions -------------------------------------------------------------------
  v1.get('/workspaces/:ws/decisions', async (c) => {
    const query = parseQuery(decisionListQuerySchema, c);
    return c.json(await decisions.listDecisions(ctx(c), c.req.param('ws'), query));
  });
  v1.post('/workspaces/:ws/decisions', async (c) => {
    const raw = await readJson(c);
    const body = parseBody(recordDecisionRequestSchema, raw);
    const check = (workspaceId: string) =>
      decisions.checkKeptDecision(ctx(c), workspaceId, body.project);
    return keyed(c, { status: 201, raw, check }, (written) =>
      decisions.recordDecision(written, c.req.param('ws'), body),
    );
  });
  v1.get('/decisions/:id', async (c) =>
    c.json(await decisions.getDecision(ctx(c), c.req.param('id'))),
  );
  v1.patch('/decisions/:id', async (c) => {
    const raw = await readJson(c);
    const body = parseBody(updateDecisionRequestSchema, raw);
    return keyed(
      c,
      { raw, check: keptOnItem(ctx(c), 'decision', c.req.param('id'), 'decision.propose') },
      (written) => decisions.updateDecision(written, c.req.param('id'), body),
    );
  });
  v1.post('/decisions/:id/decide', async (c) => {
    const raw = await readJson(c);
    const body = parseBody(decideRequestSchema, raw);
    return keyed(
      c,
      {
        raw,
        check: (workspaceId) =>
          decisions.checkKeptDecide(ctx(c), c.req.param('id'), body, workspaceId),
      },
      (written) => decisions.decideDecision(written, c.req.param('id'), body),
    );
  });
}
