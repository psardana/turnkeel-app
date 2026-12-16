import {
  changedSinceDecision,
  needsPhrases,
  canReach,
  canReadTurn,
  othersGroups,
  pageOfLines,
  serverDay,
  turnCounts,
  turnLines,
  type AssetLineItem,
  type DecisionLineItem,
  type EpicLineItem,
  type InboxLineItem,
  type PostLineItem,
  type BuildLineItem,
  type GateLineItem,
  type LineItem,
  type ListingLineItem,
  type SessionLineItem,
  type RenewalLineItem,
  type ReleaseLineItem,
  type ReceiptLineItem,
  type RoutineLineItem,
  type SpendLineItem,
  type TurnLinesInput,
  renewalDue,
  renewalNoticeFrom,
  can,
  runDueBy,
} from '@turnkeel/core';
import type {
  AgentTurnAnswer,
  AuthorMarker,
  OthersGroup,
  Ref,
  TurnAnswer,
  TurnLine,
  TurnQuery,
} from '@turnkeel/protocol';
import { assertAllowed } from '../http/errors.js';
import { openProject, openWorkspace, reposOf } from './access.js';
import { forTurn } from './cards.js';
import type { ServiceContext } from './context.js';
import { workspaceDay } from './plan-refs.js';
import { loadDirectory, type Directory } from './directory.js';
import { contentHashes } from './assets.js';
import { projectsWithPublisher } from './posts.js';
import { linkedOfSessions } from './sessions.js';
import { openRowsOf } from './listings.js';
import { Labels, turnAnswerForAgent, type LineAuthors } from './present.js';

/**
 * `GET /workspaces/:ws/turn`: the one service behind the Your turn
 * view, the counts in the navigation and the `whose_turn` tool. It loads
 * the open items of the projects asked about, hands them to `core.turnLines`, and pages
 * the result. It works out no turn of its own, so the lines and the counts cannot
 * disagree. It writes nothing and appends no event.
 *
 * - Open to every person who reaches the workspace, a Tester included, and to an agent
 *   token with any read scope (else 403 naming R12). A line is there only when the
 *   caller may read its item; `turnLines` asks `core.can` for each.
 * - `project` names one project, by slug or key: one outside the caller's reach is the
 *   one 404. Without it, every project the caller reaches that is not archived.
 * - A person's answer holds the kinds of the tabs they see, and an agent's the kinds
 *   whose back end it may read.
 * - An agent gets human text wrapped and the closing line in `notice`.
 */
export async function whoseTurn(
  ctx: ServiceContext,
  slug: string,
  query: TurnQuery,
): Promise<TurnAnswer | AgentTurnAnswer> {
  const workspace = await openWorkspace(ctx, slug);
  const { principal } = ctx.caller;
  assertAllowed(canReadTurn(principal, workspace.id));
  const repos = reposOf(ctx.db, workspace.id);

  let projects: ProjectRow[];
  if (query.project !== undefined) {
    projects = [await openProject(ctx, workspace, query.project, 'card.read')];
  } else {
    projects = (await repos.projects.list()).filter(
      (project) =>
        canReach(principal, { workspaceId: workspace.id, projectId: project.id }).allowed,
    );
  }
  const { today, todayEndsAt, lines, unloaded, cards, newest, extra, directory, nameOf } =
    await turnOf(ctx, workspace, projects);
  const counts = turnCounts(lines.mine);
  const listed = query.list === 'mine' ? lines.mine : lines.others;
  const selected =
    query.kind === undefined ? listed : listed.filter((line) => query.kind?.includes(line.kind));
  const page = pageOfLines(selected, query.list, {
    after: query.after,
    limit: query.limit,
    nameOf,
  });

  let total = selected.length;
  const groups = query.list === 'others' ? othersGroups(selected) : undefined;
  // Inbox lines are built for the newest INBOX_LINES_MAX new items; the items past them are
  // counted by the database and placed as their project's line would be.
  const listsInbox = query.kind === undefined || query.kind.includes('inbox');
  for (const { count, mine, group } of unloaded) {
    if (mine) {
      counts.yourTurn += count;
      counts.tabs.inbox += count;
      if (query.list === 'mine' && listsInbox) total += count;
    } else if (group && query.list === 'others' && listsInbox) {
      total += count;
      const found = groups?.find((one) => JSON.stringify(one.group) === JSON.stringify(group));
      if (found) found.count += count;
      else groups?.push({ group, count });
    }
  }

  const answer: TurnAnswer = {
    today,
    now: new Date().toISOString(),
    todayEndsAt,
    counts,
    total,
    lines: page.lines,
    ...(page.nextAfter === undefined ? {} : { nextAfter: page.nextAfter }),
    ...(groups === undefined ? {} : { groups }),
  };
  if (principal.kind !== 'agent') return answer;

  const authors = new Map<string, LineAuthors>([
    ...cards.map((row): [string, LineAuthors] => {
      const line = newest.get(row.id);
      return [row.id, authorsOf(row.titleBy, line)];
    }),
    ...extra.authors,
  ]);
  return turnAnswerForAgent(
    answer,
    (line: TurnLine) => authors.get(line.ref.id) ?? { titleBy: 'user', status: null },
    new Labels(directory),
  );
}

/**
 * The lines of Your turn of `projects`, mine and others', as `whoseTurn` answers them and
 * as the home page counts them: one load of the open items of the
 * projects, handed to `core.turnLines`, and the inbox items past the lines built. The
 * projects are the ones the caller reaches; nothing here asks again.
 */
export async function turnOf(
  ctx: ServiceContext,
  workspace: WorkspaceRow,
  projects: readonly ProjectRow[],
) {
  const { principal } = ctx.caller;
  const repos = reposOf(ctx.db, workspace.id);
  const keyOf = new Map(projects.map((project) => [project.id, project.key]));

  const [cards, directory] = await Promise.all([
    repos.cards.listOpen(projects.map((project) => project.id)),
    loadDirectory(ctx.db, workspace.id),
  ]);
  const newest = await repos.statusLines.newestFor(cards.map((card) => card.id));
  const items: LineItem[] = cards.map((row) => {
    const card = toCard(row, keyOf.get(row.projectId) ?? '');
    const line = newest.get(row.id);
    return {
      kind: 'card',
      card: {
        ...forTurn(row),
        key: card.key,
        title: card.title,
        column: card.column,
        updatedAt: card.updatedAt,
        updatedBy: card.updatedBy,
        dueOn: card.dueOn,
      },
      newestStatus: line ? { at: line.at.toISOString(), by: refOf(line), text: line.text } : null,
    };
  });

  const { today, todayEndsAt } = serverDay(new Date());
  const nameOf = (ref: Ref) => directory.nameOf(ref);
  const extra = await otherKinds(ctx, workspace.id, projects, directory, workspaceDay(workspace));
  const lines = turnLines({
    viewer: principal,
    workspaceId: workspace.id,
    today,
    // R73: overdue on a Card line is worked out from the workspace's date.
    planToday: workspaceDay(workspace),
    items,
    nameOf,
    ...extra.items,
  });

  const unloaded: UnloadedInbox[] = [];
  if ((extra.items.inbox?.length ?? 0) >= INBOX_LINES_MAX) {
    const loaded = new Map<string, number>();
    for (const item of extra.items.inbox ?? []) {
      loaded.set(item.projectId, (loaded.get(item.projectId) ?? 0) + 1);
    }
    const all = await repos.inbox.newCounts(projects.map((project) => project.id));
    for (const [projectId, count] of all) {
      const rest = count - (loaded.get(projectId) ?? 0);
      if (rest <= 0) continue;
      const probe = turnLines({
        viewer: principal,
        workspaceId: workspace.id,
        today,
        planToday: workspaceDay(workspace),
        items: [],
        nameOf,
        inbox: [inboxProbe(projectId)],
      });
      unloaded.push({
        projectId,
        count: rest,
        mine: probe.mine.length > 0,
        group: probe.others[0]?.group,
      });
    }
  }
  return { today, todayEndsAt, lines, unloaded, cards, newest, extra, directory, nameOf };
}

/**
 * The items of the kinds beside cards, as each principal's answer holds them: a person's
 * answer has Session lines and the lines of the other tabs, and an agent's the steps,
 * assets and gates. No scope reads sessions.
 */
async function otherKinds(
  ctx: ServiceContext,
  workspaceId: string,
  projects: readonly ProjectRow[],
  directory: Directory,
  planToday: string,
): Promise<{
  items: Pick<
    TurnLinesInput,
    | 'renewals'
    | 'releases'
    | 'epics'
    | 'receipts'
    | 'routines'
    | 'sessions'
    | 'builds'
    | 'assets'
    | 'posts'
    | 'gates'
    | 'listings'
    | 'decisions'
    | 'inbox'
    | 'spends'
  >;
  authors: [string, LineAuthors][];
}> {
  const repos = reposOf(ctx.db, workspaceId);
  const projectIds = projects.map((project) => project.id);
  const inScope = new Set(projectIds);
  if (ctx.caller.principal.kind !== 'agent') {
    const rows = (await repos.sessions.listWaiting()).filter(
      (row) => row.projectId === null || inScope.has(row.projectId),
    );
    const linked = await linkedOfSessions(repos, rows);
    const owners = new Map(directory.agents.map((agent) => [agent.id, agent.ownerUserId]));
    const sessions: SessionLineItem[] = rows.flatMap((row) => {
      const ownerUserId = owners.get(row.agentId);
      if (ownerUserId === undefined) return [];
      return [
        {
          id: row.id,
          projectId: row.projectId,
          agentId: row.agentId,
          ownerUserId,
          state: row.state,
          title: row.title,
          line: row.line,
          needs: row.needsKind === null ? null : needsPhrases[row.needsKind],
          tool: row.tool,
          lastEventAt: row.lastEventAt.toISOString(),
          startedAt: row.startedAt.toISOString(),
          titleIsDefault: !row.titleSet,
          linked: linked.get(row.id) ?? null,
        },
      ];
    });
    // Steps lines of Testing, Gate and Listing lines of Launch, and Asset and Post lines
    // of Review.
    const { builds } = await buildItems(ctx, workspaceId, projectIds);
    const gates = await gateItems(ctx, workspaceId, projectIds, []);
    const listings = await listingItems(ctx, workspaceId, projectIds, []);
    const assets = await assetItems(ctx, workspaceId, projectIds, []);
    const posts = await postItems(ctx, workspaceId, projectIds, []);
    // Decision and Inbox lines, with their tabs.
    const decisions = await decisionItems(ctx, workspaceId, projectIds, [], directory);
    const inbox = await inboxItems(ctx, workspaceId, projectIds, [], directory);
    // Spend lines: what a token's cap refused, for the workspace's Owners only.
    const spends = await spendItems(ctx, workspaceId, projectIds, directory);
    // Renewal lines: recurring costs that renew within a week, by the workspace's date.
    const renewals = await renewalItems(ctx, workspaceId, projectIds, planToday);
    // Suggested receipt lines: what agents read from mail, waiting for a person.
    const receipts = await receiptItems(ctx, workspaceId, projectIds);
    // Routine lines: runs that wait for their agent, and results nobody saw yet.
    const routines = await routineItems(ctx, workspaceId, projectIds, directory);
    // Release lines: lanes the store approved, waiting to be released there.
    const releases = await releaseItems(ctx, workspaceId, projectIds);
    // Epic lines: proposed epics, for whoever may accept or drop them. An agent's
    // answer has none: a proposed epic waits on people.
    const epics = await epicItems(ctx, workspaceId, projectIds);
    return {
      items: {
        sessions,
        builds,
        gates,
        listings,
        assets,
        posts,
        decisions,
        inbox,
        spends,
        renewals,
        receipts,
        routines,
        releases,
        epics,
      },
      authors: [],
    };
  }

  // Builds and their steps: the agent's lines are feedback to read on what it posted.
  const { builds, authors } = await buildItems(ctx, workspaceId, projectIds);

  // Assets: the agent's lines are the ones that need changes it proposed.
  const assets = await assetItems(ctx, workspaceId, projectIds, authors);
  // Posts: no post waits on an agent, which may neither approve nor mark one
  // posted; with posts:read it sees them under "Anyone who may …".
  const posts = await postItems(ctx, workspaceId, projectIds, authors);

  // Gates: the agent's lines are the open gates that wait on it.
  const gates = await gateItems(ctx, workspaceId, projectIds, authors);
  // Listings: a listing waits on whoever may mark rows, which no agent may, so an
  // agent sees them under "Anyone who may …" only.
  const listings = await listingItems(ctx, workspaceId, projectIds, authors);
  // Decisions and inbox items: none waits on an agent, which may neither decide
  // nor triage; with a read scope it sees them under "Anyone who may …".
  const decisions = await decisionItems(ctx, workspaceId, projectIds, authors, directory);
  const inbox = await inboxItems(ctx, workspaceId, projectIds, authors, directory);
  return { items: { builds, assets, posts, gates, listings, decisions, inbox }, authors };
}

/** The new inbox items of the projects, as Inbox lines need them. */
async function inboxItems(
  ctx: ServiceContext,
  workspaceId: string,
  projectIds: readonly string[],
  authors: [string, LineAuthors][],
  directory: Directory,
): Promise<InboxLineItem[]> {
  const rows = await reposOf(ctx.db, workspaceId).inbox.list(projectIds, ['new'], INBOX_LINES_MAX);
  return rows.map((row) => {
    authors.push([
      row.id,
      {
        titleBy: 'outside',
        status: null,
        wordsBy: inboxLabelOf(
          { source: row.source, createdBy: { kind: row.createdByKind, id: row.createdById } },
          directory,
        ),
      },
    ]);
    return {
      id: row.id,
      projectId: row.projectId,
      source: row.source,
      from: row.from,
      subject: row.subject,
      text: row.text,
      rating: row.rating,
      status: row.status,
      receivedAt: row.receivedAt.toISOString(),
      createdBy: { kind: row.createdByKind, id: row.createdById },
    };
  });
}

/** The assets of the projects as Asset lines need them. */
async function assetItems(
  ctx: ServiceContext,
  workspaceId: string,
  projectIds: readonly string[],
  authors: [string, LineAuthors][],
): Promise<AssetLineItem[]> {
  const repos = reposOf(ctx.db, workspaceId);
  const assetRows = await repos.assets.list(projectIds);
  const assetIds = assetRows.map((row) => row.id);
  const [variants, decisions] = await Promise.all([
    repos.assets.variants(assetIds),
    repos.assets.decisions(assetIds),
  ]);
  return assetRows.map((row) => {
    authors.push([row.id, { titleBy: row.textBy, status: null }]);
    const own = variants.filter((variant) => variant.assetId === row.id);
    const decision = decisions.find((one) => one.assetId === row.id) ?? null;
    const changedAt = own.reduce(
      (newest, variant) => (variant.changedAt > newest ? variant.changedAt : newest),
      row.createdAt,
    );
    return {
      id: row.id,
      projectId: row.projectId,
      key: row.key,
      title: row.title,
      note: row.note,
      archivedAt: row.archivedAt,
      proposedBy: { kind: row.proposedByKind, id: row.proposedById },
      decision: decision ? { status: decision.status } : null,
      changed: decision ? changedSinceDecision(decision.hashes, contentHashes(own)) : false,
      changedAt: changedAt.toISOString(),
      decisionBy: decision ? { kind: decision.byKind, id: decision.byId } : null,
      decisionAt: decision?.at.toISOString() ?? null,
      decisionAgentId: decision?.agentId ?? null,
    };
  });
}

/** The posts of the projects that may wait on someone, as Post lines need them. */
async function postItems(
  ctx: ServiceContext,
  workspaceId: string,
  projectIds: readonly string[],
  authors: [string, LineAuthors][],
): Promise<PostLineItem[]> {
  const repos = reposOf(ctx.db, workspaceId);
  const [rows, publishers] = await Promise.all([
    repos.posts.listOpen(projectIds),
    projectsWithPublisher(repos, projectIds),
  ]);
  return rows.map((row) => {
    authors.push([row.id, { titleBy: row.textBy, status: null, untitled: row.title === null }]);
    return {
      id: row.id,
      projectId: row.projectId,
      title: row.title,
      channel: row.channel,
      status: row.status,
      manual: row.manual,
      publisher: publishers.has(row.projectId),
      scheduledAt: row.scheduledAt?.toISOString() ?? null,
      plannedAt: row.plannedAt,
      plannedNote: row.plannedNote,
      updatedBy: { kind: row.updatedByKind, id: row.updatedById },
      updatedAt: row.updatedAt.toISOString(),
      approvedBy: row.approvedById === null ? null : { kind: 'user', id: row.approvedById },
      approvedAt: row.approvedAt?.toISOString() ?? null,
      approvedAgentId: row.approvedAgentId,
    };
  });
}

/** The gates of the projects as Gate lines need them. Their texts are from files. */
async function gateItems(
  ctx: ServiceContext,
  workspaceId: string,
  projectIds: readonly string[],
  authors: [string, LineAuthors][],
): Promise<GateLineItem[]> {
  const repos = reposOf(ctx.db, workspaceId);
  return (await repos.gates.list(projectIds)).map((row) => {
    authors.push([row.id, { titleBy: 'outside', file: row.sourceFile, status: null }]);
    return {
      id: row.id,
      projectId: row.projectId,
      key: row.key,
      title: row.title,
      area: row.area,
      pass: row.pass,
      due: row.due,
      byHand: row.byHand,
      state: row.state,
      removedAt: row.removedAt,
      waitsOn: { kind: row.waitsOnKind, id: row.waitsOnId },
      heldChange: row.heldChange !== null,
      held:
        row.heldChange === null
          ? null
          : {
              ...(row.heldChange.pass === undefined ? {} : { pass: row.heldChange.pass }),
              remove: row.heldChange.remove === true,
              by: row.heldChange.by,
              at: row.heldChange.at,
            },
      // Who last set its state: the agent that set it on a person's word is who pressed it,
      // as a Listing line names whoever last ticked.
      stateBy:
        row.stateAgentId !== null
          ? { kind: 'agent', id: row.stateAgentId }
          : row.stateByKind === null || row.stateById === null
            ? null
            : { kind: row.stateByKind, id: row.stateById },
      stateAt: row.stateAt?.toISOString() ?? null,
      sourceFile: row.sourceFile,
      createdAt: row.createdAt.toISOString(),
    };
  });
}

/** The listings of the projects with their rows not marked done, as Listing lines need them. */
async function listingItems(
  ctx: ServiceContext,
  workspaceId: string,
  projectIds: readonly string[],
  authors: [string, LineAuthors][],
): Promise<ListingLineItem[]> {
  return (await openRowsOf(ctx.db, workspaceId, projectIds)).map(({ listing, left }) => {
    authors.push([listing.id, { titleBy: 'outside', file: listing.sourceFile, status: null }]);
    return {
      id: listing.id,
      projectId: listing.projectId,
      key: listing.key,
      title: listing.title,
      store: listing.store,
      left,
      removedAt: listing.removedAt,
      updatedBy: { kind: listing.updatedByKind, id: listing.updatedById },
      updatedAt: listing.updatedAt.toISOString(),
    };
  });
}

/**
 * The builds of the projects as Steps lines need them: their steps, notes and
 * marks, and for a person the replies and their own seen marks, which say what is New
 * for them.
 */
async function buildItems(
  ctx: ServiceContext,
  workspaceId: string,
  projectIds: readonly string[],
): Promise<{ builds: BuildLineItem[]; authors: [string, LineAuthors][] }> {
  const repos = reposOf(ctx.db, workspaceId);
  const { principal } = ctx.caller;
  const person = principal.kind === 'user' ? principal.userId : null;
  const buildRows = await repos.builds.list(projectIds);
  const buildIds = buildRows.map((row) => row.id);
  const [features, steps, notes, marks, replies, seen] = await Promise.all([
    repos.builds.features(buildIds),
    repos.builds.steps(buildIds),
    repos.builds.notes(buildIds),
    repos.builds.marks(buildIds),
    person === null ? Promise.resolve([]) : repos.builds.replies(buildIds),
    person === null
      ? Promise.resolve(new Map<string, Date>())
      : repos.builds.seenOf(buildIds, person),
  ]);
  // A scenario a person added for themselves waits on them alone.
  const askOnlyOf = (featureId: string): string[] | null => {
    const feature = features.find((one) => one.id === featureId);
    return feature && !feature.askTesters && feature.addedById !== null
      ? [feature.addedById]
      : null;
  };
  const authors: [string, LineAuthors][] = [];
  const builds: BuildLineItem[] = buildRows.map((row) => {
    authors.push([row.id, { titleBy: row.textBy, file: row.sourceFile, status: null }]);
    const own = steps.filter((step) => step.buildId === row.id);
    const featureIds = new Set(own.map((step) => step.featureId));
    return {
      id: row.id,
      projectId: row.projectId,
      key: row.key,
      title: row.title,
      build: {
        testers: row.testers,
        postedBy: { kind: row.postedByKind, id: row.postedById },
        agentReadAt: row.agentReadAt,
        archivedAt: row.archivedAt,
      },
      steps: own.map((step) => ({
        id: step.id,
        featureId: step.featureId,
        removedAt: step.removedAt,
        askOnly: askOnlyOf(step.featureId),
        changedAt: (step.changedAt ?? step.createdAt).toISOString(),
        createdAt: step.createdAt.toISOString(),
      })),
      feedback: {
        notes: notes.filter((note) => note.buildId === row.id),
        marks: marks.filter((mark) => mark.buildId === row.id),
      },
      ...(person === null
        ? {}
        : {
            replies: replies
              .filter((reply) => reply.buildId === row.id)
              .map((reply) => ({ id: reply.id, stepId: reply.stepId, at: reply.at.toISOString() })),
            seen: Object.fromEntries(
              [...seen.entries()]
                .filter(([featureId]) => featureIds.has(featureId))
                .map(([featureId, at]) => [featureId, at.toISOString()]),
            ),
          }),
    };
  });
  return { builds, authors };
}

function refOf(line: StatusLineRow): Ref {
  return { kind: line.byKind, id: line.byId };
}

function authorsOf(titleBy: AuthorMarker, line: StatusLineRow | undefined): LineAuthors {
  return {
    titleBy,
    status: line
      ? { by: refOf(line), at: line.at.toISOString(), drafted: line.draft === 'assistant' }
      : null,
  };
}
