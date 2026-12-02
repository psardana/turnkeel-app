import { can, canReach, roleTable } from '@turnkeel/core';
import { findPartyWorkspace, toParty, type PartyRow, type ProjectRow } from '@turnkeel/db';
import type {
  AgentParty,
  AgentPartyList,
  AgentPeople,
  Party,
  PartyList,
  People,
  PeopleQuery,
  RenamePartyRequest,
  Role,
} from '@turnkeel/protocol';
import { HUMAN_TEXT_NOTICE } from '@turnkeel/protocol';
import { assertAllowed, notFound } from '../http/errors.js';
import { authorize, idOr404, openProject, openWorkspace, reposOf } from './access.js';
import { assertPartyName } from './cards.js';
import { appendEvent, stampOf, type ServiceContext } from './context.js';
import { loadDirectory } from './directory.js';
import { partyForAgent, peopleForAgent } from './present.js';
import { liveWorkspace } from './workspaces.js';

/**
 * The names a caller may read under `people.read`: of the workspace, for a
 * person who reads it by a workspace role; else of the projects asked for, or of every
 * project where the caller reads names. An agent token reads the names of its own
 * projects, and of the workspace only with `workspaceWide`.
 */
interface NameScope {
  /** True when the whole workspace's names may be read. */
  readonly workspace: boolean;
  /** The projects whose names may be read. */
  readonly projects: readonly ProjectRow[];
}

async function nameScope(
  ctx: ServiceContext,
  slug: string,
  query: PeopleQuery,
): Promise<{ workspaceId: string; scope: NameScope }> {
  const workspace = await openWorkspace(ctx, slug);
  const { principal } = ctx.caller;
  const workspaceId = workspace.id;
  if (query.project !== undefined) {
    const project = await openProject(ctx, workspace, query.project, 'people.read');
    await authorize(ctx, 'people.read', { workspaceId, projectId: project.id });
    return { workspaceId, scope: { workspace: false, projects: [project] } };
  }
  const reached = (await reposOf(ctx.db, workspaceId).projects.list()).filter(
    (project) => canReach(principal, { workspaceId, projectId: project.id }).allowed,
  );
  const projects = reached.filter(
    (project) => can(principal, 'people.read', { workspaceId, projectId: project.id }).allowed,
  );
  const whole = can(principal, 'people.read', { workspaceId, projectId: null });
  if (whole.allowed) return { workspaceId, scope: { workspace: true, projects } };
  if (projects.length > 0) return { workspaceId, scope: { workspace: false, projects } };
  // Nothing to read: the answer of the check in a project the caller reaches, such as
  // R3 for a Tester or R12 for a token with no read scope.
  const first = reached[0];
  if (first) await authorize(ctx, 'people.read', { workspaceId, projectId: first.id });
  assertAllowed(whole);
  return { workspaceId, scope: { workspace: false, projects: [] } };
}

async function partiesIn(
  ctx: ServiceContext,
  workspaceId: string,
  scope: NameScope,
): Promise<PartyRow[]> {
  const repos = reposOf(ctx.db, workspaceId);
  return scope.workspace
    ? repos.parties.list()
    : repos.parties.listNamedIn(scope.projects.map((project) => project.id));
}

/** Whether a role in a project may write notes on steps there (`step.note`). */
function notesIn(role: Role | null): boolean {
  return role !== null && roleTable['step.note'].roles.includes(role);
}

/**
 * `GET /workspaces/:ws/people`, under `people.read`: the names and
 * handles of the people who may be named, and the names of agents and parties, with no
 * email address. Roles go only to a caller with `member.read`, and an agent's owner
 * and whether it is disabled only to one with `agent.read`. `?project=` names one project: its people, with their role there, and
 * the parties its cards name. Without it the answer covers what the caller may read:
 * the whole workspace for a workspace role, or the caller's own projects. An agent gets
 * names and handles wrapped.
 */
export async function listPeople(
  ctx: ServiceContext,
  slug: string,
  query: PeopleQuery,
): Promise<People | AgentPeople> {
  const { workspaceId, scope } = await nameScope(ctx, slug, query);
  const directory = await loadDirectory(ctx.db, workspaceId);
  const projectIds = new Set(scope.projects.map((project) => project.id));
  const single = query.project !== undefined ? (scope.projects[0] ?? null) : null;

  // Roles and the owners and state of agents are what the Members and Agents pages
  // show, so they go only to a caller who may read those pages.
  const { principal } = ctx.caller;
  const seesRoles = can(principal, 'member.read', { workspaceId }).allowed;
  const seesAgents = can(principal, 'agent.read', { workspaceId }).allowed;
  // Who may be asked to test a build of the project: whoever may write notes there. It
  // goes only to a caller who may change who tests (`build.testers`), for that control.
  const seesTesters =
    single !== null &&
    principal.kind === 'user' &&
    can(principal, 'build.testers', { workspaceId, projectId: single.id }).allowed;

  const people = [...directory.people.values()]
    .filter(
      (person) =>
        person.role !== null || [...person.projectRoles.keys()].some((id) => projectIds.has(id)),
    )
    .filter((person) => single === null || directory.roleIn(person.userId, single.id) !== null)
    .map((person) => ({
      userId: person.userId,
      name: person.name,
      handle: person.handle,
      ...(seesRoles ? { role: directory.roleIn(person.userId, single?.id ?? null) } : {}),
      ...(seesTesters && single !== null
        ? { tests: notesIn(directory.roleIn(person.userId, single.id)) }
        : {}),
    }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.userId.localeCompare(b.userId));

  const tokens = scope.workspace ? [] : await reposOf(ctx.db, workspaceId).agentTokens.list();
  const agents = directory.agents
    .filter(
      (agent) =>
        scope.workspace ||
        tokens.some(
          (token) =>
            token.agentId === agent.id && token.projectIds.some((id) => projectIds.has(id)),
        ),
    )
    .map((agent) => ({
      id: agent.id,
      name: agent.name,
      kind: agent.kind,
      ...(seesAgents
        ? { ownerUserId: agent.ownerUserId, disabled: agent.disabledAt !== null }
        : {}),
    }));

  const parties = (await partiesIn(ctx, workspaceId, scope)).map((party) => ({
    id: party.id,
    name: party.name,
  }));
  const answer: People = { people, agents, parties };
  return ctx.caller.principal.kind === 'agent' ? peopleForAgent(answer) : answer;
}

/**
 * `GET /workspaces/:ws/parties`, under `people.read`: the parties, by name, scoped as
 * the people are. It is what the dialog "Waiting on whom, or until when?" offers.
 */
export async function listParties(
  ctx: ServiceContext,
  slug: string,
  query: PeopleQuery,
): Promise<PartyList | AgentPartyList> {
  const { workspaceId, scope } = await nameScope(ctx, slug, query);
  const items = (await partiesIn(ctx, workspaceId, scope)).map(toParty);
  if (ctx.caller.principal.kind !== 'agent') return { items };
  return { items: items.map(partyForAgent), notice: HUMAN_TEXT_NOTICE };
}

/**
 * `PATCH /parties/:id`, under `card.update` judged by the workspace role: a party
 * belongs to the workspace (notes). An agent needs `cards:write` and
 * `workspaceWide`. A name another party has, without regard to case, is refused with
 * 409 `name_taken`; a person's name or handle, or an agent's name, with 422.
 * Appends `party.renamed` with the earlier and the new name.
 */
export async function renameParty(
  ctx: ServiceContext,
  idParam: string,
  input: RenamePartyRequest,
): Promise<Party | (AgentParty & { notice: string })> {
  const id = idOr404(idParam);
  const workspaceId = await findPartyWorkspace(ctx.db, id);
  if (workspaceId === null) throw notFound();
  if (!canReach(ctx.caller.principal, { workspaceId }).allowed) throw notFound();
  await authorize(ctx, 'card.update', { workspaceId, projectId: null, party: true });
  const party = await ctx.db.transaction(async (tx) => {
    const repos = reposOf(tx, workspaceId);
    await repos.workspace.lock();
    await liveWorkspace(await repos.workspace.get());
    const current = await repos.parties.get(id);
    if (!current) throw notFound();
    if (current.name === input.name) return current;
    if (current.name.toLowerCase() !== input.name.toLowerCase()) {
      assertPartyName(await loadDirectory(tx, workspaceId), input.name);
    }
    const renamed = await repos.parties.rename(id, input.name, stampOf(ctx));
    if (!renamed) throw notFound();
    await appendEvent(ctx, repos, {
      type: 'party.renamed',
      subject: { type: 'party', id },
      data: { name: [current.name, renamed.name] },
    });
    return renamed;
  });
  const body = toParty(party);
  if (ctx.caller.principal.kind !== 'agent') return body;
  return { ...partyForAgent(body), notice: HUMAN_TEXT_NOTICE };
}
