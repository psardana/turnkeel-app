import type { Action } from '@turnkeel/core';
import type { ItemKind } from '@turnkeel/db';
import { notFound } from '../http/errors.js';
import { authorize, openWorkspaceById } from './access.js';
import type { ServiceContext } from './context.js';
import { projectOfCall } from './keys.js';
import { openPlace } from './places.js';

/*
 * The checks asked before the kept answer of a keyed write is given again: the
 * caller must still reach the place and still hold the action there, so a person removed
 * since, or a token revoked or narrowed, learns nothing from the record, not even that
 * the key was used. Each throws what the write itself would throw now.
 */

/** A write to one item named by its id: `/gates/:id/check`, `/assets/:id/decision`… */
export function keptOnItem(ctx: ServiceContext, kind: ItemKind, idParam: string, action: Action) {
  return async (workspaceId: string): Promise<void> => {
    const place = await openPlace(ctx, kind, idParam, action);
    if (place.workspace.id !== workspaceId) throw notFound();
    await authorize(ctx, action, {
      workspaceId: place.workspace.id,
      projectId: place.projectId,
    });
  };
}

/** A write in a project named by key or slug, or the token's one project when `project` is left out. */
export function keptInProject(ctx: ServiceContext, project: string | undefined, action: Action) {
  return async (workspaceId: string): Promise<void> => {
    const workspace = await openWorkspaceById(ctx, workspaceId);
    const opened = await projectOfCall(ctx, workspace, project, action);
    await authorize(ctx, action, {
      workspaceId: workspace.id,
      projectId: opened.id,
    });
  };
}

/** A write in the workspace that names no project, such as a session report of an agent. */
export function keptInWorkspace(ctx: ServiceContext, action: Action) {
  return async (workspaceId: string): Promise<void> => {
    const workspace = await openWorkspaceById(ctx, workspaceId);
    const { principal } = ctx.caller;
    await authorize(ctx, action, {
      workspaceId: workspace.id,
      projectId: null,
      ...(principal.kind === 'agent' ? { agentId: principal.agentId } : {}),
    });
  };
}
