import { roleTable } from '@turnkeel/core';
import type { AgentRow, Executor, PartyRow } from '@turnkeel/db';
import type { ProjectRole, Ref, Role, WorkspaceRole } from '@turnkeel/protocol';
import { reposOf } from './access.js';

/** A person of the workspace: their account's name, and their handle when they have a workspace role. */
export interface DirectoryPerson {
  readonly userId: string;
  readonly name: string;
  readonly handle: string | null;
  readonly role: WorkspaceRole | null;
  /** Project id to the role held there. */
  readonly projectRoles: ReadonlyMap<string, ProjectRole>;
}

/**
 * Who is in a workspace, for one request: the people with their roles, the agents and
 * the parties. It names holders (`nameOf`, which orders the groups of the Board and of
 * Your turn), resolves `@handle` and `agent:<name>` in requests, and builds the `by`
 * label of human text for agents. It is read once and holds no secret and no
 * email address.
 */
export interface Directory {
  readonly people: ReadonlyMap<string, DirectoryPerson>;
  readonly agents: readonly AgentRow[];
  readonly parties: ReadonlyMap<string, PartyRow>;
  /** A holder's name, for ordering. Its id when the directory does not know it. */
  nameOf(ref: Ref): string;
  /** The role that counts for a person in a project, or null when they hold none there. */
  roleIn(userId: string, projectId: string | null): Role | null;
  /** True when the person reads cards in the project, so a card can be given to them. */
  readsCards(userId: string, projectId: string): boolean;
}

export async function loadDirectory(executor: Executor, workspaceId: string): Promise<Directory> {
  const repos = reposOf(executor, workspaceId);
  const [members, projectMembers, agents, parties] = await Promise.all([
    repos.members.list(),
    repos.projectMembers.list(),
    repos.agents.list(),
    repos.parties.list(),
  ]);

  const people = new Map<string, DirectoryPerson & { projectRoles: Map<string, ProjectRole> }>();
  for (const { member, user } of members) {
    people.set(user.id, {
      userId: user.id,
      name: user.name,
      handle: member.handle,
      role: member.role,
      projectRoles: new Map(),
    });
  }
  for (const { projectMember, user } of projectMembers) {
    let person = people.get(user.id);
    if (!person) {
      person = {
        userId: user.id,
        name: user.name,
        handle: null,
        role: null,
        projectRoles: new Map(),
      };
      people.set(user.id, person);
    }
    person.projectRoles.set(projectMember.projectId, projectMember.role);
  }
  const partiesById = new Map(parties.map((party) => [party.id, party]));
  const agentsById = new Map(agents.map((agent) => [agent.id, agent]));

  const roleIn = (userId: string, projectId: string | null): Role | null => {
    const person = people.get(userId.toLowerCase());
    if (!person) return null;
    if (person.role === 'owner' || projectId === null) return person.role;
    return person.projectRoles.get(projectId.toLowerCase()) ?? person.role;
  };

  return {
    people,
    agents,
    parties: partiesById,
    nameOf(ref) {
      const id = ref.id.toLowerCase();
      if (ref.kind === 'user') return people.get(id)?.name ?? ref.id;
      if (ref.kind === 'agent') return agentsById.get(id)?.name ?? ref.id;
      return partiesById.get(id)?.name ?? ref.id;
    },
    roleIn,
    readsCards(userId, projectId) {
      const role = roleIn(userId, projectId);
      return role !== null && roleTable['card.read'].roles.includes(role);
    },
  };
}
