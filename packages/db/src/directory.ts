import { randomUUID } from 'node:crypto';
import { NO_SIGN_IN_SUFFIX, type Membership } from '@turnkeel/core';
import { isTransaction, type Executor, type Transaction } from './database.js';
import { ConflictError, NotInTransactionError, uniqueViolation } from './errors.js';
import { manualInstallValues } from './repositories/launch.js';
import {
  created,
  type AgentRow,
  type AgentTokenRow,
  type ConnectorInstallRow,
  type InvitationRow,
  type Stamp,
  type UserRow,
  type WorkspaceRow,
} from './rows.js';
import {
  agentSessions,
  connectorInstalls,
  listingRows,
  listings,
  assistantCalls,
  assistantInstallUsage,
  assetVariants,
  gateEvidence,
  agentTokens,
  agents,
  assetGroups,
  assets,
  builds,
  cards,
  decisions,
  features,
  files,
  gates,
  steps,
  eventCounters,
  invitations,
  members,
  parties,
  projectMembers,
  projects,
  user,
  workspaces,
  checklistItems,
  labels,
  epics,
  milestones,
  recurrenceRules,
  routines,
  routineRuns,
  savedViews,
  timeEntries,
  posts,
  releases,
  inboxItems,
  costLines,
  pricePlans,
  scenarios,
  docs,
  linkGroups,
  links,
} from './schema/index.js';

/**
 * The few queries that run before there is a workspace scope, because they are how a
 * scope is found: which workspace a slug names, what a person holds on the server,
 * which invitation a token belongs to, and the accounts themselves, which belong to
 * no workspace. Everything else goes through `repositories(executor, scope)`.
 */

export interface NewWorkspace {
  name: string;
  slug: string;
  baseCurrency: string;
  /** True only for the demo workspace that local mode seeds. */
  demo?: boolean;
  /** The planning switches it starts with; the column's default, `planningAtStart`, unless given. */
  planning?: PlanningSwitches;
  /** The tabs it starts with off (`tabsOffFor`); none unless given. */
  tabsOff?: SwitchableViewId[];
}

/**
 * Creates a workspace together with the counter row that numbers and orders its events.
 * Throws `ConflictError` when the slug is taken, by a live workspace or a deleted one.
 */
export async function createWorkspace(
  tx: Transaction,
  input: NewWorkspace,
  stamp: Stamp,
): Promise<WorkspaceRow> {
  if (!isTransaction(tx)) throw new NotInTransactionError('createWorkspace');
  const taken = await tx
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(sql`lower(${workspaces.slug}) = ${input.slug.toLowerCase()}`);
  if (taken.length > 0) throw slugTaken(input.slug, null);
  try {
    const rows = await tx
      .insert(workspaces)
      .values({
        id: randomUUID(),
        name: input.name,
        slug: input.slug,
        baseCurrency: input.baseCurrency,
        demo: input.demo ?? false,
        ...(input.planning === undefined ? {} : { planning: input.planning }),
        ...(input.tabsOff === undefined ? {} : { tabsOff: inViewOrder(input.tabsOff) }),
        ...created(stamp),
      })
      .returning();
    const workspace = rows[0]!;
    await tx.insert(eventCounters).values({ workspaceId: workspace.id, lastSeq: 0 });
    // The workspace's own `manual` install, for the Signals that have no project.
    await tx
      .insert(connectorInstalls)
      .values(manualInstallValues(workspace.id, null, stamp.at ?? new Date()));
    return workspace;
  } catch (error) {
    const constraint = uniqueViolation(error);
    if (constraint !== null) throw slugTaken(input.slug, constraint);
    throw error;
  }
}

function slugTaken(slug: string, constraint: string | null): ConflictError {
  return new ConflictError(
    'slug_taken',
    `Another workspace on this server has the slug "${slug}".`,
    constraint,
  );
}

/**
 * The workspace a slug names, without regard to case. A deleted workspace is not
 * found, because it answers every request like one that does not exist.
 */
export async function findWorkspaceBySlug(
  executor: Executor,
  slug: string,
  options: { includeDeleted?: boolean } = {},
): Promise<WorkspaceRow | null> {
  const rows = await executor
    .select()
    .from(workspaces)
    .where(
      and(
        sql`lower(${workspaces.slug}) = ${slug.toLowerCase()}`,
        options.includeDeleted ? undefined : isNull(workspaces.deletedAt),
      ),
    );
  return rows[0] ?? null;
}

/** How many workspaces the server has that are not deleted. Local mode seeds the demo when there is none at all. */
export async function countWorkspaces(
  executor: Executor,
  options: { includeDeleted?: boolean } = {},
): Promise<number> {
  const rows = await executor
    .select({ count: sql<number>`count(*)::int` })
    .from(workspaces)
    .where(options.includeDeleted ? undefined : isNull(workspaces.deletedAt));
  return rows[0]?.count ?? 0;
}

/**
 * What a person holds in every workspace that is not deleted: the input of the
 * permission check (`personPrincipal` in `@turnkeel/core`). A deleted workspace gives
 * nothing, which is how all access to it stops.
 */
export async function membershipsOf(executor: Executor, userId: string): Promise<Membership[]> {
  const workspaceRoles = await executor
    .select({ workspaceId: members.workspaceId, role: members.role })
    .from(members)
    .innerJoin(workspaces, eq(workspaces.id, members.workspaceId))
    .where(and(eq(members.userId, userId), isNull(workspaces.deletedAt)));
  const projectRoleRows = await executor
    .select({
      workspaceId: projectMembers.workspaceId,
      projectId: projectMembers.projectId,
      role: projectMembers.role,
    })
    .from(projectMembers)
    .innerJoin(workspaces, eq(workspaces.id, projectMembers.workspaceId))
    .where(and(eq(projectMembers.userId, userId), isNull(workspaces.deletedAt)));

  const byWorkspace = new Map<
    string,
    { workspaceId: string; role: Membership['role']; projectRoles: Record<string, ProjectRole> }
  >();
  const entry = (workspaceId: string) => {
    let found = byWorkspace.get(workspaceId);
    if (!found) {
      found = { workspaceId, role: null, projectRoles: {} };
      byWorkspace.set(workspaceId, found);
    }
    return found;
  };
  for (const row of workspaceRoles) entry(row.workspaceId).role = row.role;
  for (const row of projectRoleRows) entry(row.workspaceId).projectRoles[row.projectId] = row.role;
  return [...byWorkspace.values()];
}

/** The workspaces a person can open: where they hold a workspace role or a project role. By name. */
export async function listWorkspacesFor(
  executor: Executor,
  userId: string,
): Promise<WorkspaceRow[]> {
  const rows = await executor
    .selectDistinct({ workspace: workspaces })
    .from(workspaces)
    .leftJoin(members, and(eq(members.workspaceId, workspaces.id), eq(members.userId, userId)))
    .leftJoin(
      projectMembers,
      and(eq(projectMembers.workspaceId, workspaces.id), eq(projectMembers.userId, userId)),
    )
    .where(
      and(
        isNull(workspaces.deletedAt),
        or(sql`${members.id} is not null`, sql`${projectMembers.id} is not null`),
      ),
    );
  return rows
    .map((row) => row.workspace)
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

/**
 * The invitation a token's hash belongs to, with its workspace. Null when no
 * invitation has that hash or its workspace is deleted. Whether it can still be
 * accepted is for `canAcceptInvitation` in `@turnkeel/core` to say.
 */
export async function findInvitationByTokenHash(
  executor: Executor,
  tokenHash: string,
): Promise<{ invitation: InvitationRow; workspace: WorkspaceRow } | null> {
  const rows = await executor
    .select({ invitation: invitations, workspace: workspaces })
    .from(invitations)
    .innerJoin(workspaces, eq(workspaces.id, invitations.workspaceId))
    .where(and(eq(invitations.tokenHash, tokenHash), isNull(workspaces.deletedAt)));
  return rows[0] ?? null;
}

/**
 * The agent token a hash belongs to, with its agent and its workspace: how a bearer
 * request finds its principal. Null when no token has that hash or its workspace is
 * deleted. Whether the token still works is for `tokenUsable` in `@turnkeel/core` to
 * say.
 */
export async function findAgentTokenByHash(
  executor: Executor,
  hash: string,
): Promise<{ token: AgentTokenRow; agent: AgentRow; workspace: WorkspaceRow } | null> {
  const rows = await executor
    .select({ token: agentTokens, agent: agents, workspace: workspaces })
    .from(agentTokens)
    .innerJoin(agents, eq(agents.id, agentTokens.agentId))
    .innerJoin(workspaces, eq(workspaces.id, agentTokens.workspaceId))
    .where(and(eq(agentTokens.hash, hash), isNull(workspaces.deletedAt)));
  return rows[0] ?? null;
}

/**
 * The agent token with this id, with its agent, wherever it is. An open stream asks it
 * once a minute whether its token still works.
 */
export async function findAgentTokenById(
  executor: Executor,
  id: string,
): Promise<{ token: AgentTokenRow; agent: AgentRow; workspace: WorkspaceRow } | null> {
  const rows = await executor
    .select({ token: agentTokens, agent: agents, workspace: workspaces })
    .from(agentTokens)
    .innerJoin(agents, eq(agents.id, agentTokens.agentId))
    .innerJoin(workspaces, eq(workspaces.id, agentTokens.workspaceId))
    .where(and(eq(agentTokens.id, id), isNull(workspaces.deletedAt)));
  return rows[0] ?? null;
}

/**
 * The tokens that follow a preset and are not revoked, with their
 * agents, in the workspaces that are not deleted: what the server looks at when it
 * starts, to give each the scopes its preset gained in a release.
 */
export async function tokensFollowingPresets(
  executor: Executor,
): Promise<{ token: AgentTokenRow; agent: AgentRow }[]> {
  return executor
    .select({ token: agentTokens, agent: agents })
    .from(agentTokens)
    .innerJoin(agents, eq(agents.id, agentTokens.agentId))
    .innerJoin(workspaces, eq(workspaces.id, agentTokens.workspaceId))
    .where(
      and(
        isNotNull(agentTokens.preset),
        isNull(agentTokens.revokedAt),
        isNull(agents.disabledAt),
        isNull(workspaces.deletedAt),
      ),
    )
    .orderBy(asc(agentTokens.createdAt), asc(agentTokens.id));
}

/**
 * Where the card with this id is: its workspace and its project, or null when no card
 * of a workspace that is not deleted has the id. A route that names a card by id
 * (`/cards/:id`) asks this first, and then whether the caller reaches that place.
 */
export async function findCardPlace(
  executor: Executor,
  id: string,
): Promise<{ workspaceId: string; projectId: string } | null> {
  const rows = await executor
    .select({ workspaceId: cards.workspaceId, projectId: cards.projectId })
    .from(cards)
    .innerJoin(workspaces, eq(workspaces.id, cards.workspaceId))
    .where(and(eq(cards.id, id), isNull(workspaces.deletedAt)));
  return rows[0] ?? null;
}

/** The kinds of item a route names by id alone, as `findItemPlace` looks them up. */
export type ItemKind =
  | 'build'
  | 'feature'
  | 'step'
  | 'gate'
  | 'listing'
  | 'connector_install'
  | 'asset'
  | 'asset_group'
  | 'decision'
  | 'session'
  | 'file'
  | 'milestone'
  | 'label'
  | 'epic'
  | 'saved_view'
  | 'recurrence_rule'
  | 'time_entry'
  | 'checklist_item'
  | 'post'
  | 'release'
  | 'inbox_item'
  | 'price_plan'
  | 'cost_line'
  | 'scenario'
  | 'doc'
  | 'link_group'
  | 'link'
  | 'routine'
  | 'routine_run';

/**
 * Where the item of a kind with this id is: its workspace and its project (null for a
 * decision or a session with no project), or null when no item of a workspace that is
 * not deleted has the id. Like `findCardPlace`, a route asks this before it asks whether
 * the caller reaches the place.
 */
export async function findItemPlace(
  executor: Executor,
  kind: ItemKind,
  id: string,
): Promise<{ workspaceId: string; projectId: string | null } | null> {
  const alive = isNull(workspaces.deletedAt);
  let rows: { workspaceId: string; projectId: string | null }[];
  switch (kind) {
    case 'build':
    case 'gate':
    case 'listing':
    case 'connector_install':
    case 'asset':
    case 'asset_group':
    case 'decision':
    case 'session':
    case 'file':
    case 'milestone':
    case 'label':
    case 'epic':
    case 'saved_view':
    case 'recurrence_rule':
    case 'time_entry':
    case 'post':
    case 'release':
    case 'inbox_item':
    case 'price_plan':
    case 'cost_line':
    case 'scenario':
    case 'routine':
    case 'routine_run': {
      const table = {
        build: builds,
        gate: gates,
        listing: listings,
        connector_install: connectorInstalls,
        asset: assets,
        asset_group: assetGroups,
        decision: decisions,
        session: agentSessions,
        file: files,
        milestone: milestones,
        label: labels,
        epic: epics,
        saved_view: savedViews,
        recurrence_rule: recurrenceRules,
        time_entry: timeEntries,
        post: posts,
        release: releases,
        inbox_item: inboxItems,
        price_plan: pricePlans,
        cost_line: costLines,
        scenario: scenarios,
        routine: routines,
        routine_run: routineRuns,
      }[kind];
      rows = await executor
        .select({ workspaceId: table.workspaceId, projectId: table.projectId })
        .from(table)
        .innerJoin(workspaces, eq(workspaces.id, table.workspaceId))
        .where(and(eq(table.id, id), alive));
      break;
    }
    case 'doc': {
      rows = await executor
        .select({ workspaceId: docs.workspaceId, projectId: docs.projectId })
        .from(docs)
        .innerJoin(workspaces, eq(workspaces.id, docs.workspaceId))
        .where(and(eq(docs.id, id), alive));
      break;
    }
    case 'link_group': {
      rows = await executor
        .select({ workspaceId: linkGroups.workspaceId, projectId: linkGroups.projectId })
        .from(linkGroups)
        .innerJoin(workspaces, eq(workspaces.id, linkGroups.workspaceId))
        .where(and(eq(linkGroups.id, id), alive));
      break;
    }
    case 'link': {
      rows = await executor
        .select({ workspaceId: linkGroups.workspaceId, projectId: linkGroups.projectId })
        .from(links)
        .innerJoin(linkGroups, eq(linkGroups.id, links.groupId))
        .innerJoin(workspaces, eq(workspaces.id, linkGroups.workspaceId))
        .where(and(eq(links.id, id), alive));
      break;
    }
    case 'checklist_item': {
      rows = await executor
        .select({ workspaceId: cards.workspaceId, projectId: cards.projectId })
        .from(checklistItems)
        .innerJoin(cards, eq(cards.id, checklistItems.cardId))
        .innerJoin(workspaces, eq(workspaces.id, cards.workspaceId))
        .where(and(eq(checklistItems.id, id), alive));
      break;
    }
    case 'feature':
    case 'step': {
      const table = kind === 'feature' ? features : steps;
      rows = await executor
        .select({ workspaceId: builds.workspaceId, projectId: builds.projectId })
        .from(table)
        .innerJoin(builds, eq(builds.id, table.buildId))
        .innerJoin(workspaces, eq(workspaces.id, builds.workspaceId))
        .where(and(eq(table.id, id), alive));
      break;
    }
  }
  return rows[0] ?? null;
}

/** Uploads that were declared before `before` and never completed, in every workspace. */
export async function unfinishedUploads(
  executor: Executor,
  before: Date,
): Promise<{ id: string; workspaceId: string; storageKey: string }[]> {
  return executor
    .select({ id: files.id, workspaceId: files.workspaceId, storageKey: files.storageKey })
    .from(files)
    .where(and(isNull(files.readyAt), lt(files.createdAt, before)));
}

/**
 * The purposes of the items a file is attached to: a step's run, an asset variant (its
 * file or its poster) or a gate's evidence. Empty when it is attached to nothing yet.
 */
export async function fileAttachments(
  executor: Executor,
  fileId: string,
  options: {
    /**
     * Whether a suggested receipt that holds the file counts: for a
     * person, who confirms it on seeing it; never for an agent, which reads no more of a
     * mail than before.
     */
    readonly suggestions?: boolean;
  } = {},
): Promise<string[]> {
  const found: string[] = [];
  const stepRows = await executor
    .select({ id: steps.id })
    .from(steps)
    .where(sql`${steps.agentRun} -> 'fileIds' ? ${fileId}`)
    .limit(1);
  if (stepRows.length > 0) found.push('step_run');
  const variantRows = await executor
    .select({ id: assetVariants.id })
    .from(assetVariants)
    .where(or(eq(assetVariants.fileId, fileId), eq(assetVariants.posterFileId, fileId)))
    .limit(1);
  if (variantRows.length > 0) found.push('asset_variant');
  const evidenceRows = await executor
    .select({ id: gateEvidence.id })
    .from(gateEvidence)
    .where(eq(gateEvidence.fileId, fileId))
    .limit(1);
  if (evidenceRows.length > 0) found.push('gate_evidence');
  // Only the rows of the file's own workspace, through the GIN index on file_ids.
  const listingFileRows = await executor
    .select({ id: listingRows.id })
    .from(listingRows)
    .where(
      and(
        sql`${listingRows.workspaceId} = (select ${files.workspaceId} from ${files} where ${files.id} = ${fileId}::uuid)`,
        sql`${listingRows.fileIds} @> array[${fileId}::uuid]`,
      ),
    )
    .limit(1);
  if (listingFileRows.length > 0) found.push('listing_file');
  // A post's media, its own uploads or files of its asset's variants.
  const postRows = await executor
    .select({ id: posts.id })
    .from(posts)
    .where(
      and(
        sql`${posts.workspaceId} = (select ${files.workspaceId} from ${files} where ${files.id} = ${fileId}::uuid)`,
        sql`${posts.fileIds} @> array[${fileId}::uuid]`,
      ),
    )
    .limit(1);
  if (postRows.length > 0) found.push('post_media');
  // A receipt, the file of a cost line.
  const receiptRows = await executor
    .select({ id: costLines.id })
    .from(costLines)
    .where(
      and(
        eq(costLines.fileId, fileId),
        options.suggestions === true ? undefined : eq(costLines.suggested, false),
      ),
    )
    .limit(1);
  if (receiptRows.length > 0) found.push('receipt');
  // An image of a doc, through the GIN index on image_file_ids.
  const docRows = await executor
    .select({ id: docs.id })
    .from(docs)
    .where(
      and(
        sql`${docs.workspaceId} = (select ${files.workspaceId} from ${files} where ${files.id} = ${fileId}::uuid)`,
        sql`${docs.imageFileIds} @> array[${fileId}::uuid]`,
      ),
    )
    .limit(1);
  if (docRows.length > 0) found.push('doc_image');
  return found;
}

/**
 * An install by its id alone, with whether its workspace is deleted, for the webhook
 * route, which names no workspace. An install id is not a secret; the
 * connector's `verify()` is what protects the route.
 */
export async function installForWebhook(
  executor: Executor,
  installId: string,
): Promise<ConnectorInstallRow | null> {
  const rows = await executor
    .select({ install: connectorInstalls })
    .from(connectorInstalls)
    .innerJoin(workspaces, eq(workspaces.id, connectorInstalls.workspaceId))
    .where(and(eq(connectorInstalls.id, installId), isNull(workspaces.deletedAt)))
    .limit(1);
  return rows[0]?.install ?? null;
}

/** Whether an install's schedule says it is due at `now`: hourly after an hour, daily after a day. */
function dueAt(now: Date) {
  const hour = new Date(now.getTime() - 60 * 60 * 1000);
  const day = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  return or(
    and(
      eq(connectorInstalls.schedule, 'hourly'),
      or(isNull(connectorInstalls.lastRunAt), lt(connectorInstalls.lastRunAt, hour)),
    ),
    and(
      eq(connectorInstalls.schedule, 'daily'),
      or(isNull(connectorInstalls.lastRunAt), lt(connectorInstalls.lastRunAt, day)),
    ),
  );
}

/**
 * The installs whose schedule says they are due: hourly ones that have not run
 * for an hour, daily ones that have not run for a day, never a disabled one, one of a
 * deleted workspace or one of an archived project. With `connectors`, only the installs
 * of those connectors. The longest waiting first.
 */
export async function dueInstalls(
  executor: Executor,
  now: Date,
  connectors?: readonly string[],
): Promise<ConnectorInstallRow[]> {
  if (connectors !== undefined && connectors.length === 0) return [];
  const rows = await executor
    .select({ install: connectorInstalls })
    .from(connectorInstalls)
    .innerJoin(workspaces, eq(workspaces.id, connectorInstalls.workspaceId))
    .leftJoin(projects, eq(projects.id, connectorInstalls.projectId))
    .where(
      and(
        isNull(workspaces.deletedAt),
        isNull(connectorInstalls.disabledAt),
        isNull(projects.archivedAt),
        connectors === undefined
          ? undefined
          : inArray(connectorInstalls.connector, [...connectors]),
        dueAt(now),
      ),
    )
    .orderBy(sql`${connectorInstalls.lastRunAt} asc nulls first`, asc(connectorInstalls.id));
  return rows.map((row) => row.install);
}

/**
 * Claims a due install for one run of the scheduled job: sets its `last_run_at` to
 * `now` if it is still due and enabled, and answers it, or null when it is not due any
 * more, as when an overlapping run claimed it first. The update locks the row, and a
 * second claim waits for it and then finds it no longer due, so an install never runs
 * twice at once; and one whose run then fails is not first in line again.
 */
export async function claimDueInstall(
  executor: Executor,
  installId: string,
  now: Date,
): Promise<ConnectorInstallRow | null> {
  const rows = await executor
    .update(connectorInstalls)
    .set({ lastRunAt: now })
    .where(
      and(eq(connectorInstalls.id, installId), isNull(connectorInstalls.disabledAt), dueAt(now)),
    )
    .returning();
  return rows[0] ?? null;
}

/** Every workspace that has a working session with no open tool call, silent since `before`
 * (the stale job). */
export async function workspacesWithSilentSessions(
  executor: Executor,
  before: Date,
): Promise<string[]> {
  const rows = await executor
    .selectDistinct({ workspaceId: agentSessions.workspaceId })
    .from(agentSessions)
    .innerJoin(workspaces, eq(workspaces.id, agentSessions.workspaceId))
    .where(
      and(
        eq(agentSessions.state, 'working'),
        eq(agentSessions.openToolCalls, 0),
        lt(agentSessions.lastEventAt, before),
        isNull(workspaces.deletedAt),
      ),
    );
  return rows.map((row) => row.workspaceId);
}

/** The workspace of the party with this id, or null, as `findCardPlace` does for a card. */
export async function findPartyWorkspace(executor: Executor, id: string): Promise<string | null> {
  const rows = await executor
    .select({ workspaceId: parties.workspaceId })
    .from(parties)
    .innerJoin(workspaces, eq(workspaces.id, parties.workspaceId))
    .where(and(eq(parties.id, id), isNull(workspaces.deletedAt)));
  return rows[0]?.workspaceId ?? null;
}

/**
 * True when an invitation to this address can still be accepted somewhere on the
 * server. A sign-in for an address without an account is let through only then.
 */
export async function hasOpenInvitation(
  executor: Executor,
  email: string,
  now: Date = new Date(),
): Promise<boolean> {
  const rows = await executor
    .select({ id: invitations.id })
    .from(invitations)
    .innerJoin(workspaces, eq(workspaces.id, invitations.workspaceId))
    .where(
      and(
        sql`lower(${invitations.email}) = ${email.trim().toLowerCase()}`,
        isNull(invitations.acceptedAt),
        isNull(invitations.revokedAt),
        gt(invitations.expiresAt, now),
        isNull(workspaces.deletedAt),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/** How many accounts the server has. The first sign-in on an install with none becomes Owner. */
export async function countUsers(executor: Executor): Promise<number> {
  const rows = await executor.select({ count: sql<number>`count(*)::int` }).from(user);
  return rows[0]?.count ?? 0;
}

/**
 * How many accounts someone can sign in to. This is the count of R44. It leaves out
 * the accounts the server makes for itself, whose address is under `.invalid`: the
 * local owner, and the people the demo seeds (`canSignInWith` in `core`).
 */
export async function countSignInAccounts(executor: Executor): Promise<number> {
  const rows = await executor
    .select({ count: sql<number>`count(*)::int` })
    .from(user)
    .where(sql`lower(${user.email}) not like ${`%${NO_SIGN_IN_SUFFIX}`}`);
  return rows[0]?.count ?? 0;
}

export async function findUserById(executor: Executor, id: string): Promise<UserRow | null> {
  const rows = await executor.select().from(user).where(eq(user.id, id));
  return rows[0] ?? null;
}

/** The account with this email address, without regard to case. */
export async function findUserByEmail(executor: Executor, email: string): Promise<UserRow | null> {
  const rows = await executor
    .select()
    .from(user)
    .where(sql`lower(${user.email}) = ${email.trim().toLowerCase()}`)
    .orderBy(asc(user.createdAt))
    .limit(1);
  return rows[0] ?? null;
}

/**
 * Makes an account row with no way to sign in. Accounts that people sign in to are
 * made by Better Auth. This is for the local owner of local mode and for the people
 * the demo seeds.
 */
export async function createUser(
  executor: Executor,
  input: { name: string; email: string; emailVerified?: boolean; at?: Date },
): Promise<UserRow> {
  const now = input.at ?? new Date();
  const rows = await executor
    .insert(user)
    .values({
      id: randomUUID(),
      name: input.name,
      email: input.email.trim().toLowerCase(),
      emailVerified: input.emailVerified ?? false,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  return rows[0]!;
}

/**
 * R70: takes one call of the install's daily limit for `day`, under the lock of that
 * day's row, so the workspaces that use the default make, all together, no more calls a
 * day than `limit`. False, and nothing taken, when the limit is reached. Run it in the
 * transaction that records the call: a refusal later in it gives the call back.
 */
export async function takeInstallCall(
  executor: Executor,
  day: string,
  limit: number,
): Promise<boolean> {
  if (limit < 1) return false;
  const rows = await executor
    .insert(assistantInstallUsage)
    .values({ day, calls: 1 })
    .onConflictDoUpdate({
      target: assistantInstallUsage.day,
      set: { calls: sql`${assistantInstallUsage.calls} + 1` },
      setWhere: sql`${assistantInstallUsage.calls} < ${limit}`,
    })
    .returning({ calls: assistantInstallUsage.calls });
  return rows.length > 0;
}

/** How many calls the install's default made on `day`, for all workspaces together. */
export async function installCallsOn(executor: Executor, day: string): Promise<number> {
  const rows = await executor
    .select({ calls: assistantInstallUsage.calls })
    .from(assistantInstallUsage)
    .where(eq(assistantInstallUsage.day, day));
  return rows[0]?.calls ?? 0;
}

/**
 * The assistant calls still `running` that started before `before`, in every workspace:
 * what a stopped server left open, which the job closes.
 */
export async function runningAssistantCalls(
  executor: Executor,
  before: Date,
): Promise<{ id: string; workspaceId: string }[]> {
  return executor
    .select({ id: assistantCalls.id, workspaceId: assistantCalls.workspaceId })
    .from(assistantCalls)
    .where(and(eq(assistantCalls.outcome, 'running'), lt(assistantCalls.startedAt, before)));
}

/**
 * The workspaces that are not deleted and have a routine that is neither paused nor removed,
 * or a run that waits for its agent: what the routines job looks at.
 */
export async function workspacesWithRoutines(executor: Executor): Promise<string[]> {
  const live = await executor
    .selectDistinct({ workspaceId: routines.workspaceId })
    .from(routines)
    .innerJoin(workspaces, eq(workspaces.id, routines.workspaceId))
    .where(
      and(
        isNull(workspaces.deletedAt),
        isNull(routines.removedAt),
        isNull(routines.pausedAt),
        isNull(routines.endedAt),
      ),
    );
  const open = await executor
    .selectDistinct({ workspaceId: routineRuns.workspaceId })
    .from(routineRuns)
    .innerJoin(workspaces, eq(workspaces.id, routineRuns.workspaceId))
    .where(and(isNull(workspaces.deletedAt), inArray(routineRuns.state, ['waiting', 'running'])));
  return [...new Set([...live, ...open].map((row) => row.workspaceId))];
}

/**
 * The workspaces that are not deleted and have a recurrence rule that is neither paused
 * nor removed: what the recurrence job looks at.
 */
export async function workspacesWithLiveRules(executor: Executor): Promise<string[]> {
  const rows = await executor
    .selectDistinct({ workspaceId: recurrenceRules.workspaceId })
    .from(recurrenceRules)
    .innerJoin(workspaces, eq(workspaces.id, recurrenceRules.workspaceId))
    .where(
      and(
        isNull(workspaces.deletedAt),
        isNull(recurrenceRules.removedAt),
        isNull(recurrenceRules.pausedAt),
      ),
    );
  return rows.map((row) => row.workspaceId);
}
