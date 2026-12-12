import type { Action, Denied } from '@turnkeel/core';
import { toSavedView, type SavedViewRow } from '@turnkeel/db';
import {
  VIEWS_PER_PERSON_MAX,
  type CreateViewRequest,
  type RuleId,
  type SavedView,
  type SavedViewList,
  type UpdateViewRequest,
} from '@turnkeel/protocol';
import { HttpError, assertAllowed, notFound } from '../http/errors.js';
import { messages } from '../messages.js';
import { authorize, openProject, openWorkspace, recordDenied, reposOf } from './access.js';
import { liveProject } from './cards.js';
import { appendEvent, requirePerson, stampOf, type ServiceContext } from './context.js';
import { openPlace } from './places.js';
import { liveWorkspace } from './workspaces.js';

/*
 * Saved views of the Board. A view that is not shared is its
 * owner's view state, like a seen mark: only its owner reads and writes it, any person who
 * reads the Board may save one, a Reviewer and a Viewer included, and it appends no event.
 * A shared view is read by whoever reads the project's cards and changed under
 * `view.share`, with `view.changed`. No agent token reads or writes a view. While the
 * workspace's `savedViews` switch is off, every route of views answers 409 `feature_off`
 * after the checks of reach and role, and the rows are kept.
 */

/**
 * Refuses an agent token before anything of the request is read: 403 naming the rule,
 * and `access.denied` for the refusal. The routes of views and of time
 * call it first.
 */
export async function refuseAgent(
  ctx: ServiceContext,
  action: Action,
  rule: RuleId,
  reason: string,
): Promise<void> {
  if (ctx.caller.principal.kind !== 'agent') return;
  const decision: Denied = { allowed: false, kind: 'forbidden', reason, rule };
  await recordDenied(ctx, action, decision, {
    projectId: ctx.caller.principal.projectIds[0] ?? null,
  });
  assertAllowed(decision);
}

const refuseAgentView = (ctx: ServiceContext, action: Action) =>
  refuseAgent(ctx, action, 'R80', messages.planning.viewsPersonOnly);

/** `GET .../projects/:p/views`: the caller's own views and the project's shared ones. */
export async function listViews(
  ctx: ServiceContext,
  slug: string,
  address: string,
): Promise<SavedViewList> {
  await refuseAgentView(ctx, 'card.read');
  const { principal } = requirePerson(ctx);
  const workspace = await openWorkspace(ctx, slug);
  const project = await openProject(ctx, workspace, address, 'card.read');
  await authorize(ctx, 'card.read', { workspaceId: workspace.id, projectId: project.id });
  requireFeature(workspace, 'savedViews');
  const rows = await reposOf(ctx.db, workspace.id).savedViews.listFor(project.id, principal.userId);
  return { items: rows.map(toSavedView) };
}

/**
 * `POST .../projects/:p/views`: saves the view the person is on. A shared one needs
 * `view.share` and appends `view.changed`; one that is not shared appends nothing.
 */
export async function createView(
  ctx: ServiceContext,
  slug: string,
  address: string,
  input: CreateViewRequest,
): Promise<SavedView> {
  await refuseAgentView(ctx, 'view.share');
  const { principal } = requirePerson(ctx);
  const workspace = await openWorkspace(ctx, slug);
  const opened = await openProject(ctx, workspace, address, 'card.read');
  const place = { workspaceId: workspace.id, projectId: opened.id };
  await authorize(ctx, 'card.read', place);
  if (input.shared) await authorize(ctx, 'view.share', place);
  requireFeature(workspace, 'savedViews');
  return ctx.db.transaction(async (tx) => {
    const repos = reposOf(tx, workspace.id);
    await repos.workspace.lock();
    requireFeature(await liveWorkspace(await repos.workspace.get()), 'savedViews');
    const project = await liveProject(repos, opened.id);
    if (await repos.savedViews.findByName(project.id, principal.userId, input.name)) {
      throw new HttpError('name_taken', messages.planning.viewNameTaken);
    }
    if ((await repos.savedViews.countOwn(project.id, principal.userId)) >= VIEWS_PER_PERSON_MAX) {
      throw new HttpError('unprocessable', messages.planning.tooManyViews(VIEWS_PER_PERSON_MAX));
    }
    const row = await repos.savedViews.create(
      {
        projectId: project.id,
        ownerUserId: principal.userId,
        name: input.name,
        shared: input.shared,
        view: input.view,
        query: input.query,
      },
      stampOf(ctx),
    );
    if (row.shared) {
      await appendEvent(ctx, repos, {
        type: 'view.changed',
        subject: { type: 'saved_view', id: row.id },
        projectId: project.id,
        data: { change: 'created', name: row.name, view: row.view, shared: [false, true] },
      });
    }
    return toSavedView(row);
  });
}

/** The view `/views/:id` names, for its owner, or a shared one for whoever reads the cards. */
async function openView(ctx: ServiceContext, idParam: string, action: Action) {
  await refuseAgentView(ctx, action);
  const { principal } = requirePerson(ctx);
  const place = await openPlace(ctx, 'saved_view', idParam, 'card.read');
  const row = await reposOf(ctx.db, place.workspace.id).savedViews.get(place.id);
  if (!row) throw notFound();
  const where = { workspaceId: place.workspace.id, projectId: row.projectId };
  const own = row.ownerUserId === principal.userId.toLowerCase();
  // R80: someone else's view that is not shared does not exist for the caller, whatever
  // their role: asked before the role, so a 403 does not tell that it exists.
  if (!own && !row.shared) throw notFound();
  await authorize(ctx, 'card.read', where);
  return { workspace: place.workspace, row, own, where };
}

/**
 * `PATCH /views/:id`. The owner changes a view that is not shared; a shared one, and
 * sharing or unsharing one, needs `view.share`.
 */
export async function updateView(
  ctx: ServiceContext,
  idParam: string,
  input: UpdateViewRequest,
): Promise<SavedView> {
  const { workspace, row: opened, own, where } = await openView(ctx, idParam, 'view.share');
  const sharing = input.shared !== undefined && input.shared !== opened.shared;
  if (opened.shared || sharing) await authorize(ctx, 'view.share', where);
  else if (!own) throw new HttpError('forbidden', messages.planning.viewNotYours, 'R80');
  requireFeature(workspace, 'savedViews');
  return ctx.db.transaction(async (tx) => {
    const repos = reposOf(tx, workspace.id);
    await repos.workspace.lock();
    requireFeature(await liveWorkspace(await repos.workspace.get()), 'savedViews');
    await liveProject(repos, opened.projectId);
    const current = await repos.savedViews.get(opened.id);
    if (!current) throw notFound();
    if (input.name !== undefined && input.name.toLowerCase() !== current.name.toLowerCase()) {
      const same = await repos.savedViews.findByName(
        current.projectId,
        current.ownerUserId,
        input.name,
      );
      if (same && same.id !== current.id) {
        throw new HttpError('name_taken', messages.planning.viewNameTaken);
      }
    }
    const changes: Record<string, [unknown, unknown]> = {};
    for (const field of ['name', 'shared', 'view', 'query'] as const) {
      const after = input[field];
      if (after !== undefined && JSON.stringify(after) !== JSON.stringify(current[field])) {
        changes[field] = [current[field], after];
      }
    }
    if (Object.keys(changes).length === 0) return toSavedView(current);
    const row = (await repos.savedViews.update(
      current.id,
      Object.fromEntries(Object.entries(changes).map(([field, [, value]]) => [field, value])),
      stampOf(ctx),
    )) as SavedViewRow;
    if (current.shared || row.shared) {
      await appendEvent(ctx, repos, {
        type: 'view.changed',
        subject: { type: 'saved_view', id: row.id },
        projectId: row.projectId,
        data: { change: 'changed', ...changes },
      });
    }
    return toSavedView(row);
  });
}

/** `DELETE /views/:id`: the owner's own view, or a shared one under `view.share`. */
export async function deleteView(ctx: ServiceContext, idParam: string): Promise<SavedView> {
  const { workspace, row: opened, own, where } = await openView(ctx, idParam, 'view.share');
  if (opened.shared) await authorize(ctx, 'view.share', where);
  else if (!own) throw new HttpError('forbidden', messages.planning.viewNotYours, 'R80');
  requireFeature(workspace, 'savedViews');
  return ctx.db.transaction(async (tx) => {
    const repos = reposOf(tx, workspace.id);
    await repos.workspace.lock();
    requireFeature(await liveWorkspace(await repos.workspace.get()), 'savedViews');
    const current = await repos.savedViews.get(opened.id);
    if (!current) throw notFound();
    await repos.savedViews.delete(current.id);
    if (current.shared) {
      await appendEvent(ctx, repos, {
        type: 'view.changed',
        subject: { type: 'saved_view', id: current.id },
        projectId: current.projectId,
        data: { change: 'removed', name: current.name },
      });
    }
    return toSavedView(current);
  });
}
