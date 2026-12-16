import { offeredTimeZones } from '@turnkeel/core';
import {
  addChecklistRequestSchema,
  buildMilestoneRequestSchema,
  changeChecklistRequestSchema,
  createEpicRequestSchema,
  createLabelRequestSchema,
  epicKeySchema,
  epicListQuerySchema,
  createMilestoneRequestSchema,
  createRecurrenceRequestSchema,
  createTimeEntryRequestSchema,
  createViewRequestSchema,
  listCardsQuerySchema,
  milestoneKeySchema,
  planCardRequestSchema,
  planQuerySchema,
  planViewQuerySchema,
  saveEpicRequestSchema,
  saveMilestoneRequestSchema,
  timeTotalsQuerySchema,
  updateChecklistItemRequestSchema,
  updateEpicRequestSchema,
  updateLabelRequestSchema,
  updateMilestoneRequestSchema,
  updateRecurrenceRequestSchema,
  updateTimeEntryRequestSchema,
  updateViewRequestSchema,
} from '@turnkeel/protocol';
import type { Context, Hono } from 'hono';
import type { AppEnv } from '../http/context.js';
import { contextOf, type AppDeps } from '../http/deps.js';
import { HttpError, notFound } from '../http/errors.js';
import { runKeyed } from '../http/idempotency.js';
import { parseBody, parseQuery, readJson } from '../http/validate.js';
import { openWorkspace, openWorkspaceById } from '../services/access.js';
import { setBuildMilestone } from '../services/builds.js';
import { cardIdOf } from '../services/by-key.js';
import * as cards from '../services/cards.js';
import type { KeyedWrite, ServiceContext } from '../services/context.js';
import { keptInProject, keptOnItem } from '../services/kept.js';
import * as planning from '../services/planning.js';
import * as recurrence from '../services/recurrence.js';
import * as time from '../services/time.js';
import * as views from '../services/views.js';
import { messages } from '../messages.js';
import { listCards } from '../services/list-cards.js';

/*
 * Planning. Handlers are thin: each calls one service
 * function, which the MCP tools call too. The routes of time and of saved views refuse an
 * agent token with 403, and append `access.denied`, before they read a body.
 *
 * | Route                                            | Action                         | Events              |
 * |--------------------------------------------------|--------------------------------|---------------------|
 * | POST /cards/:id/plan, …/cards/:key/plan          | card.update                    | card.planned        |
 * | POST /cards/:id/checklist, …/cards/:key/checklist| card.update                    | checklist.changed   |
 * | PATCH, DELETE /checklist-items/:id               | card.update                    | checklist.changed   |
 * | GET  …/projects/:p/calendar, timeline, gantt     | card.read                      |                     |
 * | GET, POST …/projects/:p/milestones               | card.read, milestone.write     | milestone.changed   |
 * | PUT  …/projects/:p/milestones/:key               | milestone.write                | milestone.changed   |
 * | PATCH, DELETE /milestones/:id                    | milestone.write, planning.remove | milestone.changed |
 * | GET, POST …/projects/:p/labels                   | card.read, label.write         | label.changed       |
 * | PATCH, DELETE /labels/:id                        | label.write, planning.remove   | label.changed       |
 * | GET, POST …/projects/:p/epics                    | card.read; epic.write, or epic.propose with state proposed | epic.changed |
 * | PUT  …/projects/:p/epics/:key                    | epic.write                     | epic.changed        |
 * | PATCH, DELETE /epics/:id                         | epic.write, planning.remove    | epic.changed        |
 * | POST /epics/:id/accept, /epics/:id/drop          | epic.accept (a person)    |
 * epic.changed        |
 * | GET, POST …/projects/:p/views                    | card.read; view.share to share | view.changed        |
 * | PATCH, DELETE /views/:id                         | owner, or view.share           | view.changed        |
 * | GET, POST …/projects/:p/recurring                | card.read, recurrence.write    | recurrence.changed  |
 * | PATCH, DELETE /recurring/:id                     | recurrence.write               | recurrence.changed  |
 * | GET, POST /cards/:id/time                        | own, time.read; time.write     | time_entry.changed  |
 * | PATCH, DELETE /time-entries/:id                  | time.write, time.manage        | time_entry.changed  |
 * | GET  …/projects/:p/time                          | own, or time.read              |                     |
 * | PUT  /builds/:id/milestone                       | build.post                     | build.milestone_changed |
 * | GET  /time-zones                                 | a signed-in caller             |                     |
 */
export function planningRoutes(v1: Hono<AppEnv>, deps: AppDeps) {
  const ctx = (c: Context<AppEnv>) => contextOf(c, deps);
  const keyed = (
    c: Context<AppEnv>,
    input: { raw: unknown; status?: 200 | 201; check: (workspaceId: string) => Promise<void> },
    run: (written: ServiceContext) => Promise<unknown>,
  ) =>
    runKeyed(
      c,
      deps.db,
      { status: input.status ?? 200, body: input.raw, check: input.check },
      (written: KeyedWrite | null) => run(contextOf(c, deps, written)),
    );
  const keptCardById = (c: Context<AppEnv>) => async (workspaceId: string) => {
    void workspaceId;
    await cards.checkKeptCardWrite(ctx(c), c.req.param('id') ?? '', 'card.update');
  };
  const keptCardByKey = (c: Context<AppEnv>) => async (workspaceId: string) => {
    const workspace = await openWorkspaceById(ctx(c), workspaceId);
    const id = await cardIdOf(ctx(c), workspace, c.req.param('key') ?? '');
    await cards.checkKeptCardWrite(ctx(c), id, 'card.update');
  };
  const refuseAgentTime = (c: Context<AppEnv>, action: 'time.read' | 'time.write') =>
    views.refuseAgent(ctx(c), action, 'R76', messages.planning.timePersonOnly);
  const refuseAgentView = (c: Context<AppEnv>) =>
    views.refuseAgent(ctx(c), 'view.share', 'R80', messages.planning.viewsPersonOnly);

  // --- A card's plan and checklist -----------------------------------------------------
  v1.post('/cards/:id/plan', async (c) => {
    const raw = await readJson(c);
    const body = parseBody(planCardRequestSchema, raw);
    return keyed(c, { raw, check: keptCardById(c) }, (written) =>
      planning.planCard(written, c.req.param('id'), body),
    );
  });
  v1.post('/workspaces/:ws/cards/:key/plan', async (c) => {
    const raw = await readJson(c);
    const body = parseBody(planCardRequestSchema, raw);
    return keyed(c, { raw, check: keptCardByKey(c) }, async (written) =>
      planning.planCardByKey(
        written,
        await openWorkspace(written, c.req.param('ws')),
        c.req.param('key'),
        body,
      ),
    );
  });
  v1.post('/cards/:id/checklist', async (c) => {
    const raw = await readJson(c);
    const body = parseBody(addChecklistRequestSchema, raw);
    return keyed(c, { raw, status: 201, check: keptCardById(c) }, (written) =>
      planning.addChecklistItems(written, c.req.param('id'), body),
    );
  });
  v1.post('/workspaces/:ws/cards/:key/checklist', async (c) => {
    const raw = await readJson(c);
    const body = parseBody(changeChecklistRequestSchema, raw);
    return keyed(c, { raw, check: keptCardByKey(c) }, async (written) =>
      planning.changeChecklistByKey(
        written,
        await openWorkspace(written, c.req.param('ws')),
        c.req.param('key'),
        body,
      ),
    );
  });
  v1.patch('/checklist-items/:id', async (c) => {
    const body = parseBody(updateChecklistItemRequestSchema, await readJson(c));
    return c.json(await planning.updateChecklistItem(ctx(c), c.req.param('id'), body));
  });
  v1.delete('/checklist-items/:id', async (c) =>
    c.json(await planning.deleteChecklistItem(ctx(c), c.req.param('id'))),
  );

  // `list_cards` over REST, for `turnkeel cards`: needs `cards:read`.
  v1.get('/workspaces/:ws/cards', async (c) => {
    const written = ctx(c);
    const workspace = await openWorkspace(written, c.req.param('ws'));
    const query = (name: string) => c.req.query(name);
    // Checked as the tool's input is: a bad `due` or `column` is 400, not ignored.
    const result = listCardsQuerySchema.safeParse({
      project: query('project'),
      turn: query('turn'),
      owner: query('owner'),
      column: query('column'),
      query: query('query'),
      label: c.req.queries('label') ?? undefined,
      milestone: query('milestone'),
      due: query('due'),
      epic: query('epic'),
    });
    if (!result.success) {
      const issue = result.error.issues[0];
      throw new HttpError(
        'bad_request',
        messages.errors.badQuery(issue ? `${issue.path.join('.')}: ${issue.message}` : ''),
      );
    }
    return c.json(await listCards(written, workspace, result.data));
  });
  v1.get('/workspaces/:ws/cards/:key/checklist', async (c) => {
    const written = ctx(c);
    return c.json(
      await planning.readChecklistByKey(
        written,
        await openWorkspace(written, c.req.param('ws')),
        c.req.param('key'),
      ),
    );
  });

  // --- The Board's views ---------------------------------------------------------------
  v1.get('/workspaces/:ws/projects/:p/calendar', async (c) => {
    const query = parseQuery(planViewQuerySchema, c);
    return c.json(await planning.getCalendar(ctx(c), c.req.param('ws'), c.req.param('p'), query));
  });
  v1.get('/workspaces/:ws/projects/:p/timeline', async (c) => {
    const query = parseQuery(planViewQuerySchema, c);
    return c.json(await planning.getTimeline(ctx(c), c.req.param('ws'), c.req.param('p'), query));
  });
  v1.get('/workspaces/:ws/projects/:p/gantt', async (c) => {
    const query = parseQuery(planViewQuerySchema, c);
    return c.json(await planning.getGantt(ctx(c), c.req.param('ws'), c.req.param('p'), query));
  });

  // --- Milestones and labels -----------------------------------------------------------
  v1.get('/workspaces/:ws/projects/:p/plan', async (c) => {
    const query = parseQuery(planQuerySchema, c);
    return c.json(
      await planning.readPlan(ctx(c), c.req.param('ws'), c.req.param('p'), {
        removed: query.removed === 'true',
      }),
    );
  });
  v1.get('/workspaces/:ws/projects/:p/milestones', async (c) =>
    c.json(await planning.listMilestones(ctx(c), c.req.param('ws'), c.req.param('p'))),
  );
  v1.post('/workspaces/:ws/projects/:p/milestones', async (c) => {
    const raw = await readJson(c);
    const body = parseBody(createMilestoneRequestSchema, raw);
    return keyed(
      c,
      { raw, status: 201, check: keptInProject(ctx(c), c.req.param('p'), 'milestone.write') },
      (written) => planning.createMilestone(written, c.req.param('ws'), c.req.param('p'), body),
    );
  });
  v1.put('/workspaces/:ws/projects/:p/milestones/:key', async (c) => {
    const key = c.req.param('key');
    if (!milestoneKeySchema.safeParse(key).success) throw notFound();
    const raw = await readJson(c);
    const body = parseBody(saveMilestoneRequestSchema, raw);
    return keyed(
      c,
      { raw, check: keptInProject(ctx(c), c.req.param('p'), 'milestone.write') },
      (written) => planning.saveMilestone(written, c.req.param('ws'), c.req.param('p'), key, body),
    );
  });
  v1.patch('/milestones/:id', async (c) => {
    const body = parseBody(updateMilestoneRequestSchema, await readJson(c));
    return c.json(await planning.updateMilestone(ctx(c), c.req.param('id'), body));
  });
  v1.delete('/milestones/:id', async (c) =>
    c.json(await planning.removeMilestone(ctx(c), c.req.param('id'))),
  );
  v1.get('/workspaces/:ws/projects/:p/labels', async (c) =>
    c.json(await planning.listLabels(ctx(c), c.req.param('ws'), c.req.param('p'))),
  );
  v1.post('/workspaces/:ws/projects/:p/labels', async (c) => {
    const raw = await readJson(c);
    const body = parseBody(createLabelRequestSchema, raw);
    return keyed(
      c,
      { raw, status: 201, check: keptInProject(ctx(c), c.req.param('p'), 'label.write') },
      (written) => planning.createLabel(written, c.req.param('ws'), c.req.param('p'), body),
    );
  });
  v1.patch('/labels/:id', async (c) => {
    const body = parseBody(updateLabelRequestSchema, await readJson(c));
    return c.json(await planning.updateLabel(ctx(c), c.req.param('id'), body));
  });
  v1.delete('/labels/:id', async (c) =>
    c.json(await planning.removeLabel(ctx(c), c.req.param('id'))),
  );

  v1.put('/builds/:id/milestone', async (c) => {
    const raw = await readJson(c);
    const body = parseBody(buildMilestoneRequestSchema, raw);
    return keyed(
      c,
      { raw, check: keptOnItem(ctx(c), 'build', c.req.param('id'), 'build.post') },
      (written) => setBuildMilestone(written, c.req.param('id'), body),
    );
  });

  // --- Saved views ---------------------------------------------------------------
  v1.get('/workspaces/:ws/projects/:p/views', async (c) => {
    await refuseAgentView(c);
    return c.json(await views.listViews(ctx(c), c.req.param('ws'), c.req.param('p')));
  });
  v1.post('/workspaces/:ws/projects/:p/views', async (c) => {
    await refuseAgentView(c);
    const body = parseBody(createViewRequestSchema, await readJson(c));
    return c.json(await views.createView(ctx(c), c.req.param('ws'), c.req.param('p'), body), 201);
  });
  v1.patch('/views/:id', async (c) => {
    await refuseAgentView(c);
    const body = parseBody(updateViewRequestSchema, await readJson(c));
    return c.json(await views.updateView(ctx(c), c.req.param('id'), body));
  });
  v1.delete('/views/:id', async (c) => {
    await refuseAgentView(c);
    return c.json(await views.deleteView(ctx(c), c.req.param('id')));
  });

  // --- Recurring cards --------------------------------------------------------
  v1.get('/workspaces/:ws/projects/:p/recurring', async (c) =>
    c.json(await recurrence.listRules(ctx(c), c.req.param('ws'), c.req.param('p'))),
  );
  v1.post('/workspaces/:ws/projects/:p/recurring', async (c) => {
    const body = parseBody(createRecurrenceRequestSchema, await readJson(c));
    return c.json(
      await recurrence.createRule(ctx(c), c.req.param('ws'), c.req.param('p'), body),
      201,
    );
  });
  v1.patch('/recurring/:id', async (c) => {
    const body = parseBody(updateRecurrenceRequestSchema, await readJson(c));
    return c.json(await recurrence.updateRule(ctx(c), c.req.param('id'), body));
  });
  v1.delete('/recurring/:id', async (c) =>
    c.json(await recurrence.removeRule(ctx(c), c.req.param('id'))),
  );

  // --- Time ----------------------------------------------------------------
  v1.get('/cards/:id/time', async (c) => {
    await refuseAgentTime(c, 'time.read');
    return c.json(await time.cardTime(ctx(c), c.req.param('id')));
  });
  v1.post('/cards/:id/time', async (c) => {
    await refuseAgentTime(c, 'time.write');
    const raw = await readJson(c);
    const body = parseBody(createTimeEntryRequestSchema, raw);
    return keyed(
      c,
      {
        raw,
        status: 201,
        check: async () => {
          await cards.checkKeptCardWrite(ctx(c), c.req.param('id') ?? '', 'card.update');
        },
      },
      (written) => time.recordTime(written, c.req.param('id'), body),
    );
  });
  v1.patch('/time-entries/:id', async (c) => {
    await refuseAgentTime(c, 'time.write');
    const body = parseBody(updateTimeEntryRequestSchema, await readJson(c));
    return c.json(await time.updateTime(ctx(c), c.req.param('id'), body));
  });
  v1.delete('/time-entries/:id', async (c) => {
    await refuseAgentTime(c, 'time.write');
    return c.json(await time.deleteTime(ctx(c), c.req.param('id')));
  });
  v1.get('/workspaces/:ws/projects/:p/time', async (c) => {
    await refuseAgentTime(c, 'time.read');
    const query = parseQuery(timeTotalsQuerySchema, c);
    return c.json(await time.timeTotals(ctx(c), c.req.param('ws'), c.req.param('p'), query));
  });

  // --- Time zones ------------------------------------------------------------------------
  v1.get('/time-zones', (c) => c.json({ items: offeredTimeZones() }));
}
