import { canReach, isRead, type Action } from '@turnkeel/core';
import { findItemPlace, type ItemKind, type WorkspaceRow } from '@turnkeel/db';
import { HttpError, notFound } from '../http/errors.js';
import { messages } from '../messages.js';
import { idOr404, recordDenied, reposOf } from './access.js';
import type { ServiceContext } from './context.js';

/**
 * Where an item that a route names by its id alone is (`/builds/:id`, `/gates/:id`…),
 * for a caller who reaches it, to do `action` there. An id nobody has, an item of a
 * deleted workspace and one outside the caller's reach all get the one 404. When an
 * agent's write names an item of its own workspace in a project that is not on its token,
 * `access.denied` naming R11 is appended first. Whether the caller may do the
 * action is asked afterwards, with the resource the action needs.
 */
export async function openPlace(
  ctx: ServiceContext,
  kind: ItemKind,
  idParam: string,
  action: Action,
): Promise<{ id: string; workspace: WorkspaceRow; projectId: string | null }> {
  const id = idOr404(idParam);
  const place = await findItemPlace(ctx.db, kind, id);
  if (!place) throw notFound();
  const { principal } = ctx.caller;
  const reach = canReach(principal, place);
  if (!reach.allowed) {
    const ownWorkspace =
      principal.kind === 'agent' && principal.workspaceId.toLowerCase() === place.workspaceId;
    if (ownWorkspace && !isRead(action)) await recordDenied(ctx, action, reach, place);
    throw notFound();
  }
  const workspace = await reposOf(ctx.db, place.workspaceId).workspace.get();
  if (!workspace || workspace.deletedAt !== null) throw notFound();
  return { id, workspace, projectId: place.projectId };
}

/** Inside a write: refuses a write to an archived project with 409. */
export async function assertLiveProject(
  repos: ReturnType<typeof reposOf>,
  projectId: string | null,
): Promise<void> {
  if (projectId === null) return;
  const project = await repos.projects.get(projectId);
  if (!project) throw notFound();
  if (project.archivedAt !== null) {
    throw new HttpError('project_archived', messages.errors.projectArchived);
  }
}
