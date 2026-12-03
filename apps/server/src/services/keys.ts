import { canReach, type Action } from '@turnkeel/core';
import type { CardRow, ProjectRow, Repositories, WorkspaceRow } from '@turnkeel/db';
import { HttpError, notFound } from '../http/errors.js';
import { messages } from '../messages.js';
import { openProject, reposOf } from './access.js';
import type { ServiceContext } from './context.js';

/*
 * Items named by key: a card by its number with its project's key (`APP-12`),
 * and builds, gates and assets by their key in a project. A tool that addresses something
 * by key takes `project`, which is needed when the token lists more than one project.
 */

/** The projects of the workspace the caller reaches and that are not archived. */
export async function reachableProjects(
  ctx: ServiceContext,
  workspace: WorkspaceRow,
): Promise<ProjectRow[]> {
  const projects = await reposOf(ctx.db, workspace.id).projects.list();
  return projects.filter(
    (project) =>
      canReach(ctx.caller.principal, { workspaceId: workspace.id, projectId: project.id }).allowed,
  );
}

/**
 * The project a tool works in: the one named, which must be in
 * reach; else, for a token that lists one project, that project. A call without it by a
 * token that lists several is refused with 422.
 */
export async function projectOfCall(
  ctx: ServiceContext,
  workspace: WorkspaceRow,
  project: string | undefined,
  action: Action,
): Promise<ProjectRow> {
  if (project !== undefined) return openProject(ctx, workspace, project, action);
  const { principal } = ctx.caller;
  if (principal.kind === 'agent' && principal.projectIds.length === 1) {
    const only = await reposOf(ctx.db, workspace.id).projects.get(principal.projectIds[0] ?? '');
    if (only) return only;
  }
  throw new HttpError('project_required', messages.items.projectRequired);
}

const cardKeyPattern = /^([A-Za-z]{2,6})-([1-9][0-9]{0,8})$/;

/** The card a key such as `APP-12` names, in one of the projects given, or null. */
export async function findCardByKey(
  repos: Repositories,
  projects: readonly ProjectRow[],
  key: string,
): Promise<{ card: CardRow; project: ProjectRow } | null> {
  const match = cardKeyPattern.exec(key.trim());
  if (!match) return null;
  const project = projects.find(
    (candidate) => candidate.key.toLowerCase() === (match[1] ?? '').toLowerCase(),
  );
  if (!project) return null;
  const card = await repos.cards.findByNumber(project.id, Number(match[2]));
  return card ? { card, project } : null;
}

/** The card a key names, for a caller who reaches its project; otherwise the one 404. */
export async function cardByKey(
  ctx: ServiceContext,
  workspace: WorkspaceRow,
  key: string,
): Promise<{ card: CardRow; project: ProjectRow }> {
  const found = await findCardByKey(
    reposOf(ctx.db, workspace.id),
    await reachableProjects(ctx, workspace),
    key,
  );
  if (!found) throw notFound();
  return found;
}
