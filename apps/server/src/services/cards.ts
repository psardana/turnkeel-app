import { randomUUID } from 'node:crypto';
import {
  agentCanHoldCard,
  boardLayout,
  can,
  isCardOverdue,
  canCreateParty,
  canReach,
  cardLookup,
  cardTurn,
  checkBlockedBy,
  compareByRank,
  isRead,
  RANK_MAX_LENGTH,
  rankBetween,
  serverDay,
  spreadRanks,
  type Action,
  type CardForTurn,
  type Denied,
} from '@turnkeel/core';
import {
  findCardPlace,
  toChecklistItem,
  toTimeEntry,
  toCard,
  toCardTile,
  toStatusLine,
  type CardFilter,
  type CardPatch,
  type CardRow,
  type ChecklistItemRow,
  type Stamp,
  type Executor,
  type ProjectRow,
  type Repositories,
  type WaitingForValue,
  type WorkspaceRow,
} from '@turnkeel/db';
import {
  CHECKLIST_ITEMS_MAX,
  HUMAN_TEXT_NOTICE,
  NEW_PARTY_PREFIX,
  agentNameSchema,
  handleSchema,
  partyNameSchema,
  type AddStatusRequest,
  type AgentBoard,
  type AgentCardView,
  type AuthorMarker,
  type Board,
  type BoardCard,
  type BoardQuery,
  type CardBrief,
  type CardTime,
  type CardView,
  type CreateCardRequest,
  type HolderInput,
  type MoveCardRequest,
  type Ref,
  type UpdateCardRequest,
  type WaitingForInput,
  type OnWordInput,
} from '@turnkeel/protocol';
import { HttpError, assertAllowed, notFound } from '../http/errors.js';
import { messages } from '../messages.js';
import {
  authorize,
  idOr404,
  openProject,
  openWorkspace,
  openWorkspaceById,
  recordDenied,
  reposOf,
} from './access.js';
import { assertDraftUsable } from './assistant.js';
import { loadDirectory, type Directory } from './directory.js';
import { boardForAgent, cardForAgent, cardViewForAgent, Labels } from './present.js';
import { liveWorkspace } from './workspaces.js';
import {
  assertCardLabels,
  labelTagsOf,
  milestoneOf,
  planNamesOf,
  epicOf,
  presentCard,
  requireFeature,
  resolveLabels,
  resolveMilestone,
  resolveEpic,
  tilePlanOf,
  workspaceDay,
} from './plan-refs.js';

/**
 * Cards, their status lines and the Board. Every write runs in one
 * transaction under the workspace's lock, appends its event there, and answers
 * with the open card as `GET /cards/:id` shows it. An agent gets every answer with its
 * human text wrapped.
 */

type CardAnswer = CardView | AgentCardView;

// --- Reading ------------------------------------------------------------------------

/** What `turn()` needs of a stored card. */
export function forTurn(row: CardRow): CardForTurn {
  return {
    id: row.id,
    projectId: row.projectId,
    number: row.number,
    rank: row.rank,
    owner:
      row.ownerKind === null || row.ownerId === null
        ? null
        : { kind: row.ownerKind, id: row.ownerId },
    waitingFor:
      row.waitingPartyId === null && row.waitingUntil === null
        ? null
        : { partyId: row.waitingPartyId, until: row.waitingUntil },
    blockedBy: row.blockedBy,
    doneAt: row.doneAt,
    archivedAt: row.archivedAt,
  };
}

/**
 * The open card: the card, its turn, every status line newest first, the
 * cards it waits for and the cards it unblocks. Blockers are in the card's own project,
 * so whoever reads the card reads them.
 */
async function viewOf(
  ctx: ServiceContext,
  repos: Repositories,
  workspace: WorkspaceRow,
  project: ProjectRow,
  row: CardRow,
): Promise<{ view: CardView; titleBy: Map<string, AuthorMarker> }> {
  const now = new Date();
  const { today, todayEndsAt } = serverDay(now);
  const planToday = workspaceDay(workspace, now);
  const [open, lines, blockerRows, unblockRows, items, names, rule, time] = await Promise.all([
    repos.cards.listOpen([project.id]),
    repos.statusLines.listForCard(row.id),
    repos.cards.getMany(row.blockedBy),
    repos.cards.listBlockedBy(row.id, project.id),
    repos.checklist.listForCard(row.id),
    planNamesOf(repos, project.id),
    row.recurrenceId === null ? Promise.resolve(null) : repos.recurrenceRules.get(row.recurrenceId),
    cardTimeOf(ctx, repos, workspace, project, row.id),
  ]);
  const lookup = cardLookup(open.map(forTurn));
  const titleBy = new Map<string, AuthorMarker>();
  const brief = (other: CardRow): CardBrief => {
    titleBy.set(other.id, other.titleBy);
    return {
      id: other.id,
      key: `${project.key}-${other.number}`,
      title: other.title,
      column: other.column,
      doneAt: other.doneAt?.toISOString() ?? null,
      archivedAt: other.archivedAt?.toISOString() ?? null,
      waitingUntil: other.waitingUntil,
      turn: cardTurn(forTurn(other), today, lookup),
    };
  };
  const byRank = (a: CardRow, b: CardRow) => compareByRank(a, b);
  return {
    view: {
      today,
      todayEndsAt,
      card: presentCard(toCard(row, project.key), workspace),
      turn: cardTurn(forTurn(row), today, lookup),
      statusLines: lines.map(toStatusLine),
      blockers: [...blockerRows].sort(byRank).map(brief),
      unblocks: unblockRows.map(brief),
      planToday,
      overdue: isCardOverdue(row, planToday),
      checklist: items.map(toChecklistItem),
      milestone: milestoneOf(row.milestoneId, names),
      labels: labelTagsOf(row.labelIds, names),
      epic: epicOf(row.epicId, names),
      recurrence:
        rule === null
          ? null
          : {
              id: rule.id,
              every: rule.every,
              unit: rule.unit,
              weekdays: rule.weekdays,
              monthDay: rule.monthDay,
              removed: rule.removedAt !== null,
            },
      time,
    },
    titleBy,
  };
}

/**
 * The answer of a card read or write: the open card, wrapped for an agent. `executor`
 * is the transaction of a write, so the answer shows what the write did.
 */
export async function answerOf(
  ctx: ServiceContext,
  executor: Executor,
  project: ProjectRow,
  row: CardRow,
): Promise<CardAnswer> {
  const repos = reposOf(executor, project.workspaceId);
  const workspace = await repos.workspace.get();
  if (!workspace) throw notFound();
  const { view, titleBy } = await viewOf(ctx, repos, workspace, project, row);
  if (ctx.caller.principal.kind !== 'agent') return view;
  const directory = await loadDirectory(executor, project.workspaceId);
  return cardViewForAgent(view, new Labels(directory), titleBy);
}

/**
 * The time of a card the caller may read, while time tracking is on: every entry with
 * `time.read`, the caller's own otherwise. Null for an agent token and for the system.
 */
async function cardTimeOf(
  ctx: ServiceContext,
  repos: Repositories,
  workspace: WorkspaceRow,
  project: ProjectRow,
  cardId: string,
): Promise<CardTime | null> {
  const { principal } = ctx.caller;
  if (principal.kind !== 'user' || !workspace.planning.timeTracking) return null;
  const everyone = can(principal, 'time.read', {
    workspaceId: workspace.id,
    projectId: project.id,
  }).allowed;
  const rows = await repos.timeEntries.listForCard(cardId, everyone ? undefined : principal.userId);
  return {
    totalMinutes: rows.reduce((sum, entry) => sum + entry.minutes, 0),
    everyone,
    entries: rows.map(toTimeEntry),
  };
}

/** The place of the card `:id` names, for a caller who reaches it, to do `action` there. */
export interface OpenedCard {
  workspace: WorkspaceRow;
  project: ProjectRow;
  card: CardRow;
  /** For `card.archive`: the person whose word an agent acts on, or null. */
  onWord: OnWord | null;
}

/**
 * The card `/cards/:id` names. An id nobody has, a card of a deleted workspace and one
 * outside the caller's reach all get the one 404. When an agent's write names a
 * card of its own workspace in a project that is not on its token, `access.denied`
 * naming R11 is appended first. Then `core.can` is asked for `action`.
 */
export async function openCard(
  ctx: ServiceContext,
  idParam: string,
  action: Action,
  word: OnWordInput = {},
): Promise<OpenedCard> {
  const id = idOr404(idParam);
  const place = await findCardPlace(ctx.db, id);
  if (!place) throw notFound();
  const { principal } = ctx.caller;
  const reach = canReach(principal, place);
  if (!reach.allowed) {
    const ownWorkspace =
      principal.kind === 'agent' && principal.workspaceId.toLowerCase() === place.workspaceId;
    if (ownWorkspace && !isRead(action)) await recordDenied(ctx, action, reach, place);
    throw notFound();
  }
  const repos = reposOf(ctx.db, place.workspaceId);
  const [workspace, project, card] = await Promise.all([
    repos.workspace.get(),
    repos.projects.get(place.projectId),
    repos.cards.get(id),
  ]);
  if (!workspace || workspace.deletedAt !== null || !project || !card) throw notFound();
  // Archiving is a person's, or an agent's with cards:archive on the word of a person
  // who may archive there.
  if (action === 'card.archive') {
    const onWord = await authorizeOnWord(
      ctx,
      action,
      { workspaceId: workspace.id, projectId: project.id },
      word,
    );
    return { workspace, project, card, onWord };
  }
  await authorize(ctx, action, { workspaceId: workspace.id, projectId: project.id });
  return { workspace, project, card, onWord: null };
}

/** `GET /cards/:id`, under `card.read`. */
export async function getCard(ctx: ServiceContext, idParam: string): Promise<CardAnswer> {
  const { project, card } = await openCard(ctx, idParam, 'card.read');
  return answerOf(ctx, ctx.db, project, card);
}

/** The owner filter of the Board as a ref, or `none`. */
function ownerFilterOf(value: BoardQuery['owner']): Ref | 'none' | undefined {
  if (value === undefined || value === 'none') return value;
  const [kind, id] = value.split(':') as [Ref['kind'], string];
  return { kind, id: id.toLowerCase() };
}

/**
 * `GET /workspaces/:ws/projects/:p/cards`, under `card.read`: the Board.
 * Turns are worked out from every open card of the project, because a card's blocker
 * may be one the filters leave out; the filters then choose what is shown. Done shows
 * the newest `done` cards that the filters keep, and says how many there are in all.
 */
export async function getBoard(
  ctx: ServiceContext,
  slug: string,
  address: string,
  query: BoardQuery,
): Promise<Board | AgentBoard> {
  const workspace = await openWorkspace(ctx, slug);
  const project = await openProject(ctx, workspace, address, 'card.read');
  await authorize(ctx, 'card.read', { workspaceId: workspace.id, projectId: project.id });
  const repos = reposOf(ctx.db, workspace.id);
  const now = new Date();
  const planToday = workspaceDay(workspace, now);
  const filter = await boardFilterOf(repos, project, query, planToday);
  const filtering = Object.values(filter).some((value) => value !== undefined);

  const [open, kept, done, directory, names] = await Promise.all([
    repos.cards.listOpen([project.id]),
    filtering ? repos.cards.openIdsMatching(project.id, filter) : Promise.resolve(null),
    repos.cards.listDone(project.id, filter, query.done),
    loadDirectory(ctx.db, workspace.id),
    planNamesOf(repos, project.id),
  ]);
  const { today, todayEndsAt } = serverDay(now);
  const lookup = cardLookup(open.map(forTurn));
  const shown = [...open.filter((row) => kept === null || kept.has(row.id)), ...done.rows];
  const shownIds = shown.map((row) => row.id);
  const [newest, counts] = await Promise.all([
    repos.statusLines.newestFor(shownIds),
    repos.checklist.countsFor(shownIds),
  ]);

  const entries = shown.map((row): BoardCard => {
    const line = newest.get(row.id);
    return {
      card: presentCard(toCardTile(row, project.key), workspace),
      turn: cardTurn(forTurn(row), today, lookup),
      statusLine: line ? toStatusLine(line) : null,
      ...tilePlanOf(row, names, counts, planToday),
    };
  });
  const groups = boardLayout(entries, viewerRef(ctx), (ref) => directory.nameOf(ref));
  const board: Board = {
    today,
    todayEndsAt,
    groups: groups.map((group) => ({
      group: group.group,
      count: group.count,
      rows: group.rows.map((row) => ({
        holder: row.holder,
        count: row.count,
        todo: row.todo,
        doing: row.doing,
        done: row.done,
      })),
    })),
    doneShown: done.rows.length,
    doneTotal: done.total,
    planToday,
  };
  if (ctx.caller.principal.kind !== 'agent') return board;
  return boardForAgent(board, new Labels(directory));
}

/**
 * The Board's filters as the database applies them. A milestone key the project
 * does not have keeps no card, as a filter that names nothing.
 */
export async function boardFilterOf(
  repos: Repositories,
  project: ProjectRow,
  query: Pick<BoardQuery, 'owner' | 'q' | 'label' | 'milestone' | 'due' | 'epic'>,
  planToday: string,
): Promise<CardFilter> {
  const filter: CardFilter = {};
  const owner = ownerFilterOf(query.owner);
  if (owner !== undefined) filter.owner = owner;
  if (query.q !== undefined) filter.query = query.q;
  if (query.label !== undefined) {
    filter.labelIds = query.label.split(',').map((id) => id.toLowerCase());
  }
  if (query.milestone !== undefined) {
    const milestone = await repos.milestones.findByKey(project.id, query.milestone);
    filter.milestoneId = milestone?.id ?? NO_ID;
  }
  if (query.due !== undefined) filter.due = { filter: query.due, today: planToday };
  if (query.epic === 'none') filter.epicId = 'none';
  else if (query.epic !== undefined) {
    const epic = await repos.epics.findByKey(project.id, query.epic);
    filter.epicId = epic?.id ?? NO_ID;
  }
  return filter;
}

/** An id no row has, for a filter that names nothing. */
const NO_ID = '00000000-0000-0000-0000-000000000000';

/** The caller as a ref: a person or an agent. The system calls no route. */
export function viewerRef(ctx: ServiceContext): Ref {
  const { principal } = ctx.caller;
  if (principal.kind === 'agent') return { kind: 'agent', id: principal.agentId };
  if (principal.kind === 'user') return { kind: 'user', id: principal.userId };
  throw notFound();
}

// --- Writing ------------------------------------------------------------------------

/**
 * Who wrote a text, as its author marker. A marker is sticky: once a person or an
 * outside source wrote a field, an agent's edit leaves the marker as it was.
 */
export function markerAfter(ctx: ServiceContext, current: AuthorMarker | null): AuthorMarker {
  const kind = ctx.caller.principal.kind;
  if (kind === 'user') return 'user';
  if (current === 'user' || current === 'outside') return current;
  return kind === 'agent' ? 'agent' : 'system';
}

/** The parties a write made, for its event: a party has no event of its own. */
type MadeParties = { id: string; name: string }[];

/**
 * A party an agent token without `workspaceWide` would have made. It is thrown
 * inside the write's transaction and turned into the 403 after it, by `refusingParty`,
 * so that its `access.denied` is not written while the write holds the workspace's lock.
 */
class PartyRefused extends Error {
  readonly decision: Denied;
  constructor(decision: Denied) {
    super(decision.reason);
    this.decision = decision;
  }
}

/** Runs a write that may name a new party, and records a refused one as R25 says. */
async function refusingParty<T>(
  ctx: ServiceContext,
  action: 'card.create' | 'card.move',
  projectId: string,
  write: () => Promise<T>,
): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (!(error instanceof PartyRefused)) throw error;
    await recordDenied(ctx, action, error.decision, { projectId });
    assertAllowed(error.decision);
    throw error;
  }
}

/**
 * True when a person's name or handle, or an agent's name, is `name`, without regard to
 * case: a party of that name would read as that person or agent wherever it is shown.
 */
export function nameOfSomeone(directory: Directory, name: string): boolean {
  const wanted = name.toLowerCase();
  for (const person of directory.people.values()) {
    if (person.name.toLowerCase() === wanted || person.handle?.toLowerCase() === wanted) {
      return true;
    }
  }
  return directory.agents.some((agent) => agent.name.toLowerCase() === wanted);
}

/** Refuses a name for a new party, or for a renamed one, that a person or an agent has. */
export function assertPartyName(directory: Directory, name: string): void {
  if (nameOfSomeone(directory, name)) {
    throw new HttpError('unprocessable', messages.errors.partyNameOfPerson);
  }
}

/**
 * A party named by its name. Only `party:<Name>` makes a new one (`create`); a plain
 * name must be a party's the workspace has. A new party may not take a person's or an
 * agent's name, and an agent token
 * makes one only with `workspaceWide`.
 */
async function partyNamed(
  ctx: ServiceContext,
  repos: Repositories,
  directory: Directory,
  text: string,
  create: boolean,
  made: MadeParties,
): Promise<Ref> {
  const existing = await repos.parties.findByName(text);
  if (existing) return { kind: 'party', id: existing.id };
  if (!create) throw new HttpError('unknown_holder', messages.errors.unknownHolder('The party'));
  const parsed = partyNameSchema.safeParse(text);
  if (!parsed.success) {
    throw new HttpError(
      'unprocessable',
      parsed.error.issues[0]?.message ?? messages.errors.unknownRef,
    );
  }
  assertPartyName(directory, parsed.data);
  const decision = canCreateParty(ctx.caller.principal);
  if (!decision.allowed) throw new PartyRefused(decision);
  const { party, created } = await repos.parties.findOrCreate(parsed.data, stampOf(ctx));
  if (created) made.push({ id: party.id, name: party.name });
  return { kind: 'party', id: party.id };
}

/**
 * The person, agent or party a request names: a ref, `@handle`, `agent:<name>`,
 * `party:<Name>` or the name of a party the workspace has. Anything the workspace does
 * not have is refused with 422. A card is given only to a person who reads cards in its
 * project and to an agent that reads cards there.
 */
async function resolveHolder(
  ctx: ServiceContext,
  repos: Repositories,
  directory: Directory,
  project: ProjectRow,
  input: HolderInput,
  made: MadeParties,
): Promise<Ref> {
  let ref: Ref;
  if (typeof input === 'string') {
    if (input.startsWith('@')) {
      const handle = input.slice(1).toLowerCase();
      if (!handleSchema.safeParse(handle).success) {
        throw new HttpError('unprocessable', messages.errors.unknownHandle);
      }
      const person = [...directory.people.values()].find(
        (candidate) => candidate.handle?.toLowerCase() === handle,
      );
      if (!person) throw new HttpError('unprocessable', messages.errors.unknownHandle);
      ref = { kind: 'user', id: person.userId };
    } else if (input.toLowerCase().startsWith('agent:')) {
      const name = input.slice('agent:'.length).toLowerCase();
      const agent = agentNameSchema.safeParse(name).success
        ? directory.agents.find((candidate) => candidate.name.toLowerCase() === name)
        : undefined;
      if (!agent) throw new HttpError('unprocessable', messages.errors.unknownAgent);
      ref = { kind: 'agent', id: agent.id };
    } else if (input.toLowerCase().startsWith(NEW_PARTY_PREFIX)) {
      return partyNamed(
        ctx,
        repos,
        directory,
        input.slice(NEW_PARTY_PREFIX.length).trim(),
        true,
        made,
      );
    } else {
      return partyNamed(ctx, repos, directory, input, false, made);
    }
  } else {
    ref = { kind: input.kind, id: input.id.toLowerCase() };
  }

  switch (ref.kind) {
    case 'user':
      if (!directory.people.has(ref.id)) {
        throw new HttpError('unprocessable', messages.errors.unknownRef);
      }
      if (!directory.readsCards(ref.id, project.id)) {
        throw new HttpError('unprocessable', messages.errors.ownerNotReader);
      }
      return ref;
    case 'agent': {
      const agent = directory.agents.find((candidate) => candidate.id === ref.id);
      if (!agent) throw new HttpError('unprocessable', messages.errors.unknownRef);
      if (agent.disabledAt !== null) {
        throw new HttpError('unprocessable', messages.errors.ownerAgentDisabled);
      }
      // As a person who does not read cards in the project is refused, so is an agent
      // with no working token that reads them there.
      const tokens = await repos.agentTokens.list();
      const place = { workspaceId: project.workspaceId, projectId: project.id };
      if (!agentCanHoldCard(agent, tokens, place, new Date())) {
        throw new HttpError('unprocessable', messages.errors.ownerAgentNotReader);
      }
      return ref;
    }
    case 'party':
      if (!(await repos.parties.get(ref.id))) {
        throw new HttpError('unprocessable', messages.errors.unknownRef);
      }
      return ref;
  }
}

/** A waitingFor of a request as it is stored: a party, a date or both, and a note. */
async function resolveWaiting(
  ctx: ServiceContext,
  repos: Repositories,
  directory: Directory,
  project: ProjectRow,
  input: WaitingForInput,
  made: MadeParties,
): Promise<WaitingForValue> {
  let partyId: string | null = null;
  const named =
    input.partyId === undefined ? input.party : { kind: 'party' as const, id: input.partyId };
  if (named !== undefined) {
    if (
      typeof named === 'string' &&
      (named.startsWith('@') || named.toLowerCase().startsWith('agent:'))
    ) {
      throw new HttpError('unprocessable', messages.errors.waitingNeedsParty);
    }
    if (typeof named !== 'string' && named.kind !== 'party') {
      throw new HttpError('unprocessable', messages.errors.waitingNeedsParty);
    }
    partyId = (await resolveHolder(ctx, repos, directory, project, named, made)).id;
  }
  return { partyId, until: input.until ?? null, note: input.note ?? null };
}

/**
 * R41: a `blockedBy` that would make a cycle, that names a card of another project or a
 * card the workspace does not have, is refused with 422, on every channel.
 */
async function assertBlockedBy(
  repos: Repositories,
  project: ProjectRow,
  card: { id: string; projectId: string },
  blockedBy: readonly string[],
): Promise<void> {
  if (blockedBy.length === 0) return;
  const edges = new Map(
    (await repos.cards.blockingEdges(project.id)).map((edge) => [edge.id, edge]),
  );
  for (const other of await repos.cards.getMany(blockedBy.filter((id) => !edges.has(id)))) {
    edges.set(other.id, other);
  }
  const problem = checkBlockedBy(card, blockedBy, (id) => edges.get(id.toLowerCase()));
  if (problem === null) return;
  const named = edges.get(problem.cardId.toLowerCase());
  const key = named ? `${project.key}-${named.number}` : project.key;
  switch (problem.code) {
    case 'blocked_cycle':
      throw new HttpError('blocked_cycle', messages.errors.blockedCycle(key), 'R41');
    case 'blocked_other_project':
      throw new HttpError(
        'blocked_other_project',
        messages.errors.blockedOtherProject('That card'),
        'R41',
      );
    case 'blocked_unknown':
      throw new HttpError('unprocessable', messages.errors.blockedUnknown, 'R41');
  }
}

/** Inside a write: the project, unless it was archived since the request began. */
export async function liveProject(repos: Repositories, projectId: string): Promise<ProjectRow> {
  const project = await repos.projects.get(projectId);
  if (!project) throw notFound();
  if (project.archivedAt !== null) {
    throw new HttpError('project_archived', messages.errors.projectArchived);
  }
  return project;
}

/** Inside a write: the card, unless it is archived, which makes it read-only. */
export async function liveCard(repos: Repositories, id: string): Promise<CardRow> {
  const card = await repos.cards.get(id);
  if (!card) throw notFound();
  if (card.archivedAt !== null) throw new HttpError('card_archived', messages.errors.cardArchived);
  return card;
}

const lower = (ids: readonly string[]) => ids.map((id) => id.toLowerCase());

/** A ref as an event holds it. */
const refValue = (ref: Ref | null) => (ref === null ? null : { kind: ref.kind, id: ref.id });

function ownerOf(row: CardRow): Ref | null {
  return row.ownerKind === null || row.ownerId === null
    ? null
    : { kind: row.ownerKind, id: row.ownerId };
}

function waitingOf(row: CardRow): WaitingForValue | null {
  return row.waitingPartyId === null && row.waitingUntil === null
    ? null
    : { partyId: row.waitingPartyId, until: row.waitingUntil, note: row.waitingNote };
}

/**
 * `POST /workspaces/:ws/projects/:p/cards`, under `card.create`. The card goes to the
 * end of the project's order, and gets the next number of the project. Appends
 * `card.created`.
 */
export async function createCard(
  ctx: ServiceContext,
  slug: string,
  address: string,
  input: CreateCardRequest,
): Promise<CardAnswer> {
  const workspace = await openWorkspace(ctx, slug);
  const opened = await openProject(ctx, workspace, address, 'card.create');
  await authorize(ctx, 'card.create', { workspaceId: workspace.id, projectId: opened.id });
  return refusingParty(ctx, 'card.create', opened.id, () =>
    ctx.db.transaction(async (tx) => {
      const repos = reposOf(tx, workspace.id);
      await repos.workspace.lock();
      await liveWorkspace(await repos.workspace.get());
      const project = await liveProject(repos, opened.id);
      const directory = await loadDirectory(tx, workspace.id);
      const made: MadeParties = [];
      const owner =
        input.owner === null
          ? null
          : await resolveHolder(ctx, repos, directory, project, input.owner, made);
      const waitingFor =
        input.waitingFor === null
          ? null
          : await resolveWaiting(ctx, repos, directory, project, input.waitingFor, made);
      const blockedBy = lower(input.blockedBy);
      // A new card blocks nothing yet, so its blockers can make no cycle.
      await assertBlockedBy(repos, project, { id: randomUUID(), projectId: project.id }, blockedBy);
      // Its plan, checked as a plan is: `startOn`, null included, is
      // refused while the Gantt is off, as `POST /cards/:id/plan` refuses it.
      const live = await repos.workspace.get();
      if (input.startOn !== undefined && live) requireFeature(live, 'gantt');
      const milestone =
        input.milestone === undefined || input.milestone === null
          ? null
          : await resolveMilestone(repos, project, input.milestone);
      const labelRows = await resolveLabels(repos, project, input.labels ?? []);
      assertCardLabels(labelRows.map((label) => label.id));
      const epic =
        input.epic === undefined || input.epic === null
          ? null
          : await resolveEpic(repos, project, input.epic);
      const rank = await rankAtEnd(repos, project.id);
      const stamp = stampOf(ctx);
      const marker = markerAfter(ctx, null);
      const row = await repos.cards.create(
        {
          projectId: project.id,
          title: input.title,
          body: input.body,
          owner,
          column: input.column,
          priority: input.priority,
          rank,
          area: input.area,
          waitingFor,
          blockedBy,
          byHand: input.byHand,
          links: input.links,
          titleBy: marker,
          bodyBy: marker,
          doneAt: input.column === 'done' ? (stamp.at ?? new Date()) : null,
          dueOn: input.dueOn ?? null,
          startOn: input.startOn ?? null,
          milestoneId: milestone?.id ?? null,
          labelIds: labelRows.map((label) => label.id),
          epicId: epic?.id ?? null,
        },
        stamp,
      );
      const items = await addChecklistTexts(repos, row.id, input.checklist ?? [], marker, stamp);
      const card = toCard(row, project.key);
      await appendEvent(ctx, repos, {
        type: 'card.created',
        subject: { type: 'card', id: row.id },
        projectId: project.id,
        data: {
          number: card.number,
          key: card.key,
          title: card.title,
          body: card.body,
          owner: card.owner,
          column: card.column,
          priority: card.priority,
          rank: card.rank,
          area: card.area,
          waitingFor: card.waitingFor,
          blockedBy: card.blockedBy,
          byHand: card.byHand,
          links: card.links,
          ...(card.dueOn === null ? {} : { dueOn: card.dueOn }),
          ...(card.startOn === null ? {} : { startOn: card.startOn }),
          ...(card.milestoneId === null ? {} : { milestoneId: card.milestoneId }),
          ...(card.labelIds.length === 0 ? {} : { labelIds: card.labelIds }),
          ...(card.epicId === null ? {} : { epicId: card.epicId }),
          ...(items.length === 0 ? {} : { checklist: items.map((item) => item.text) }),
          ...(made.length > 0 ? { partiesCreated: made } : {}),
        },
      });
      const body = await answerOf(ctx, tx, project, row);
      await ctx.keyed?.save(tx, workspace.id, body);
      return body;
    }),
  );
}

/** The 409 of R51: the card as it is now, for the caller to show beside their text. */
function revConflict(ctx: ServiceContext, project: ProjectRow, row: CardRow): HttpError {
  const current = toCard(row, project.key);
  const extra =
    ctx.caller.principal.kind === 'agent'
      ? { current: cardForAgent(current), notice: HUMAN_TEXT_NOTICE }
      : { current };
  return new HttpError('rev_mismatch', messages.errors.revMismatch, 'R51', extra);
}

/**
 * `PATCH /cards/:id`, under `card.update`. It carries the `rev` it was based on; another
 * `rev` is refused with 409 and the current card, and nothing is written. A
 * change moves `rev` up by one and appends `card.updated` with what changed. A patch
 * that changes nothing writes nothing. The title's and the body's author markers are
 * sticky. `blockedBy` changes only through the move (`addBlockedBy`,
 * `removeBlockedBy`), never as a whole list here.
 */
export async function updateCard(
  ctx: ServiceContext,
  idParam: string,
  input: UpdateCardRequest,
): Promise<CardAnswer> {
  const opened = await openCard(ctx, idParam, 'card.update');
  return ctx.db.transaction(async (tx) => {
    const repos = reposOf(tx, opened.workspace.id);
    await repos.workspace.lock();
    await liveWorkspace(await repos.workspace.get());
    const project = await liveProject(repos, opened.project.id);
    const current = await liveCard(repos, opened.card.id);
    if (current.rev !== input.rev) throw revConflict(ctx, project, current);

    const patch: CardPatch = {};
    const changes: Record<string, [unknown, unknown]> = {};
    const note = <K extends keyof CardPatch>(field: K, before: unknown, after: CardPatch[K]) => {
      if (after === undefined || JSON.stringify(before) === JSON.stringify(after)) return;
      patch[field] = after;
      changes[field] = [before, after];
    };
    note('title', current.title, input.title);
    note('body', current.body, input.body);
    note('priority', current.priority, input.priority);
    note('area', current.area, input.area);
    note('byHand', current.byHand, input.byHand);
    // jsonb keeps an object's keys in an order of its own, so the stored links are rebuilt
    // in the order a request writes them before they are compared.
    note(
      'links',
      current.links.map((link) => ({ label: link.label, url: link.url })),
      input.links,
    );
    if (Object.keys(changes).length === 0) return answerOf(ctx, tx, project, current);
    if (patch.title !== undefined) patch.titleBy = markerAfter(ctx, current.titleBy);
    if (patch.body !== undefined) patch.bodyBy = markerAfter(ctx, current.bodyBy);

    const row = await repos.cards.update(current.id, patch, stampOf(ctx), { bumpRev: true });
    if (!row) throw notFound();
    await appendEvent(ctx, repos, {
      type: 'card.updated',
      subject: { type: 'card', id: row.id },
      projectId: project.id,
      data: { ...changes, rev: [current.rev, row.rev] },
    });
    return answerOf(ctx, tx, project, row);
  });
}

/**
 * Spreads the ranks of the project's cards that are not archived evenly again, in the
 * order they have, with short keys (`spreadRanks`), leaving out `exceptId`, the card
 * being placed. It runs inside the write that needed the room, under the workspace's
 * lock, and changes no other field.
 */
async function spreadOrder(
  repos: Repositories,
  projectId: string,
  exceptId: string | null,
): Promise<void> {
  const order = await repos.cards.listRanks(projectId, exceptId);
  const spread = spreadRanks(order.length);
  await repos.cards.setRanks(
    order
      .map((card, index) => ({ id: card.id, rank: spread[index]! }))
      .filter((card, index) => card.rank !== order[index]!.rank),
  );
}

/** The rank of a new card at the end of the project's order. */
export async function rankAtEnd(repos: Repositories, projectId: string): Promise<string> {
  const { below } = await repos.cards.rankNeighbours(projectId, null);
  const rank = rankBetween(below, null);
  if (rank.length <= RANK_MAX_LENGTH) return rank;
  await spreadOrder(repos, projectId, null);
  return rankBetween((await repos.cards.rankNeighbours(projectId, null)).below, null);
}

/**
 * The rank of a card put right after `after`, right before `before`, or between both.
 * Both name other cards of the project that are not
 * archived. Ranks are one order per project, so the neighbours in the project's order
 * are the neighbours in every row and column too.
 *
 * Between two cards it goes right after `after`, before whichever comes first of
 * `before` and the card that now follows `after`: two drops between the same two cards
 * at once then take two places, and the second does not land on the first one's rank.
 * When a named card shares its rank with another, or the place found would be longer
 * than `RANK_MAX_LENGTH`, the project's order is spread again and the card is placed
 * from the new ranks.
 */
async function rankFor(
  repos: Repositories,
  card: CardRow,
  input: { before?: string | undefined; after?: string | undefined },
  spread = false,
): Promise<string> {
  const ids = [input.after, input.before].filter((id): id is string => id !== undefined);
  const named = await repos.cards.getMany(ids);
  const find = (id: string | undefined) =>
    id === undefined ? undefined : named.find((row) => row.id === id.toLowerCase());
  const after = find(input.after);
  const before = find(input.before);
  for (const [id, row] of [
    [input.after, after],
    [input.before, before],
  ] as const) {
    if (id === undefined) continue;
    if (!row || row.projectId !== card.projectId || row.archivedAt !== null || row.id === card.id) {
      throw new HttpError('unprocessable', messages.errors.placeUnknown);
    }
  }
  if (after && before && after.rank > before.rank) {
    throw new HttpError('unprocessable', messages.errors.placeOrder);
  }

  const shared = async (row: CardRow | undefined) =>
    row !== undefined &&
    (await repos.cards.rankShared(card.projectId, row.rank, [card.id, row.id]));
  let rank: string | null = null;
  if (!(await shared(after)) && !(await shared(before))) {
    if (after) {
      const { above } = await repos.cards.rankNeighbours(card.projectId, after.rank, card.id);
      const high = before && (above === null || before.rank < above) ? before.rank : above;
      rank = rankBetween(after.rank, high);
    } else {
      const { below } = await repos.cards.rankNeighbours(card.projectId, before!.rank, card.id);
      rank = rankBetween(below, before!.rank);
    }
  }
  if (rank !== null && rank.length <= RANK_MAX_LENGTH) return rank;
  if (spread) throw new Error('The order was spread and still has no room.');
  await spreadOrder(repos, card.projectId, card.id);
  return rankFor(repos, card, input, true);
}

/**
 * `POST /cards/:id/move`, under `card.move`: whose turn it is, the column or the order.
 * It does not change `rev`. Done sets `doneAt` and leaving Done clears
 * it. In Done the order is by `doneAt`, so `before` and `after` change nothing there.
 * A `blockedBy` change is checked as R41 says. Appends `card.moved` with what changed;
 * a move that changes nothing writes nothing. With an `Idempotency-Key` the answer is
 * kept in the same transaction, whether or not the move changed anything.
 */
export async function moveCard(
  ctx: ServiceContext,
  idParam: string,
  input: MoveCardRequest,
): Promise<CardAnswer> {
  const opened = await openCard(ctx, idParam, 'card.move');
  return refusingParty(ctx, 'card.move', opened.project.id, () =>
    ctx.db.transaction(async (tx) => {
      const repos = reposOf(tx, opened.workspace.id);
      await repos.workspace.lock();
      await liveWorkspace(await repos.workspace.get());
      const project = await liveProject(repos, opened.project.id);
      const current = await liveCard(repos, opened.card.id);
      const directory = await loadDirectory(tx, project.workspaceId);
      const made: MadeParties = [];
      const stamp = stampOf(ctx);

      const patch: CardPatch = {};
      const changes: Record<string, [unknown, unknown]> = {};
      const note = <K extends keyof CardPatch>(
        field: K,
        before: unknown,
        after: CardPatch[K],
        shown: unknown = after,
      ) => {
        if (after === undefined || JSON.stringify(before) === JSON.stringify(shown)) return;
        patch[field] = after;
        changes[field] = [before, shown];
      };

      if (input.owner !== undefined) {
        const owner =
          input.owner === null
            ? null
            : await resolveHolder(ctx, repos, directory, project, input.owner, made);
        note('owner', refValue(ownerOf(current)), owner, refValue(owner));
      }
      if (input.column !== undefined && input.column !== current.column) {
        note('column', current.column, input.column);
        const doneAt = input.column === 'done' ? (stamp.at ?? new Date()) : null;
        patch.doneAt = doneAt;
        changes.doneAt = [current.doneAt?.toISOString() ?? null, doneAt?.toISOString() ?? null];
      }
      if (input.waitingFor !== undefined) {
        const waitingFor =
          input.waitingFor === null
            ? null
            : await resolveWaiting(ctx, repos, directory, project, input.waitingFor, made);
        note('waitingFor', waitingOf(current), waitingFor);
      }
      if (input.addBlockedBy !== undefined || input.removeBlockedBy !== undefined) {
        const removed = new Set(lower(input.removeBlockedBy ?? []));
        const blockedBy = [...current.blockedBy.filter((id) => !removed.has(id))];
        for (const id of lower(input.addBlockedBy ?? [])) {
          if (!blockedBy.includes(id) && !removed.has(id)) blockedBy.push(id);
        }
        await assertBlockedBy(repos, project, current, blockedBy);
        note('blockedBy', current.blockedBy, blockedBy);
      }
      const column = patch.column ?? current.column;
      if ((input.before !== undefined || input.after !== undefined) && column !== 'done') {
        note('rank', current.rank, await rankFor(repos, current, input));
      }

      // The answer is kept on both paths, so that a retry with the key moves nothing,
      // even when the card was moved on since.
      if (Object.keys(changes).length === 0) {
        const body = await answerOf(ctx, tx, project, current);
        await ctx.keyed?.save(tx, opened.workspace.id, body);
        return body;
      }
      const row = await repos.cards.update(current.id, patch, stamp);
      if (!row) throw notFound();
      await appendEvent(ctx, repos, {
        type: 'card.moved',
        subject: { type: 'card', id: row.id },
        projectId: project.id,
        data: { ...changes, ...(made.length > 0 ? { partiesCreated: made } : {}) },
      });
      const body = await answerOf(ctx, tx, project, row);
      await ctx.keyed?.save(tx, opened.workspace.id, body);
      return body;
    }),
  );
}

/**
 * `POST /cards/:id/status`, under `card.status.add`: a dated line, by the caller, at the
 * server's time. Lines are never changed. It does not change `rev` or the
 * card's `updatedAt`, so who wrote the newest line stays who handed the card over.
 * Appends `card.status_added`. With an `Idempotency-Key` a retry adds no
 * second line.
 */
export async function addStatusLine(
  ctx: ServiceContext,
  idParam: string,
  input: AddStatusRequest,
): Promise<CardAnswer> {
  const opened = await openCard(ctx, idParam, 'card.status.add');
  const by = viewerRef(ctx);
  // R67: only a person's save names an assistant call; an agent token cannot cause a mark.
  if (input.draft !== undefined && ctx.caller.principal.kind === 'agent') {
    const decision: Denied = {
      allowed: false,
      kind: 'forbidden',
      reason: messages.assistant.draftByAgent,
      rule: 'R67',
    };
    await recordDenied(ctx, 'card.status.add', decision, { projectId: opened.project.id });
    assertAllowed(decision);
  }
  return ctx.db.transaction(async (tx) => {
    const repos = reposOf(tx, opened.workspace.id);
    await repos.workspace.lock();
    await liveWorkspace(await repos.workspace.get());
    const project = await liveProject(repos, opened.project.id);
    const card = await liveCard(repos, opened.card.id);
    if (input.draft !== undefined) {
      await assertDraftUsable(repos, input.draft, {
        userId: ctx.caller.principal.kind === 'user' ? ctx.caller.principal.userId : '',
        subjectId: card.id,
        feature: 'catch_up',
      });
    }
    const line = await repos.statusLines.add({
      cardId: card.id,
      text: input.text,
      by,
      at: nowOf(ctx),
      ...(input.draft === undefined ? {} : { draft: 'assistant' as const }),
    });
    await appendEvent(ctx, repos, {
      type: 'card.status_added',
      subject: { type: 'card', id: card.id },
      projectId: project.id,
      at: line.at,
      data: {
        statusLineId: line.id,
        text: line.text,
        // The link from the saved text back to the call it came from.
        ...(input.draft === undefined ? {} : { draft: input.draft.toLowerCase() }),
      },
    });
    const body = await answerOf(ctx, tx, project, card);
    await ctx.keyed?.save(tx, opened.workspace.id, body);
    return body;
  });
}

/**
 * `POST /cards/:id/archive`, under `card.archive`: a person, or an agent with
 * cards:archive on the word of a person who may archive. An
 * archived card has no turn and is read-only; it leaves the Board and Your turn, and
 * stays readable by its id. Archiving it again is refused with 409. Appends
 * `card.archived`, with the person and their quote when an agent archived it.
 */
export async function archiveCard(
  ctx: ServiceContext,
  idParam: string,
  word: OnWordInput = {},
): Promise<CardAnswer | MinimalArchiveAnswer> {
  const opened = await openCard(ctx, idParam, 'card.archive', word);
  return ctx.db.transaction(async (tx) => {
    const repos = reposOf(tx, opened.workspace.id);
    await repos.workspace.lock();
    await liveWorkspace(await repos.workspace.get());
    const project = await liveProject(repos, opened.project.id);
    const card = await liveCard(repos, opened.card.id);
    const stamp = stampOf(ctx);
    const row = await repos.cards.update(card.id, { archivedAt: stamp.at ?? new Date() }, stamp);
    if (!row) throw notFound();
    await appendEvent(ctx, repos, {
      type: 'card.archived',
      subject: { type: 'card', id: row.id },
      projectId: project.id,
      data: {
        archivedAt: [null, row.archivedAt?.toISOString() ?? null],
        ...onWordEvent(opened.onWord),
      },
    });
    // An agent without cards:read learns what changed and none of the card's text.
    const body: CardAnswer | MinimalArchiveAnswer = callerReads(ctx, 'card.read', {
      workspaceId: opened.workspace.id,
      projectId: project.id,
    })
      ? await answerOf(ctx, tx, project, row)
      : {
          card: {
            id: row.id,
            key: toCard(row, project.key).key,
            archivedAt: row.archivedAt?.toISOString() ?? null,
          },
          changed: 'archived',
        };
    await ctx.keyed?.save(tx, opened.workspace.id, body);
    return body;
  });
}

/** What an agent without cards:read learns of its archive. */
export interface MinimalArchiveAnswer {
  card: { id: string; key: string; archivedAt: string | null };
  changed: 'archived';
}

/**
 * Adds checklist items with these texts at the end of a card's checklist, in their order,
 * refusing a 51st item. The texts keep the author marker given.
 */
export async function addChecklistTexts(
  repos: Repositories,
  cardId: string,
  texts: readonly string[],
  marker: AuthorMarker,
  stamp: Stamp,
  after?: string,
): Promise<ChecklistItemRow[]> {
  if (texts.length === 0) return [];
  const current = await repos.checklist.listForCard(cardId);
  if (current.length + texts.length > CHECKLIST_ITEMS_MAX) {
    throw new HttpError(
      'unprocessable',
      messages.planning.tooManyItems(CHECKLIST_ITEMS_MAX),
      'R82',
    );
  }
  const place = (items: readonly ChecklistItemRow[]) => {
    let low: string | null = items.at(-1)?.rank ?? null;
    let high: string | null = null;
    if (after !== undefined) {
      const index = items.findIndex((item) => item.id === after.toLowerCase());
      if (index < 0) throw new HttpError('unprocessable', messages.planning.itemOfOtherCard);
      low = items[index]!.rank;
      high = items[index + 1]?.rank ?? null;
    }
    const ranks: string[] = [];
    for (let index = 0; index < texts.length; index += 1) {
      const rank = low !== null && low === high ? null : rankBetween(low, high);
      if (rank === null || rank.length > RANK_MAX_LENGTH) return null;
      ranks.push(rank);
      low = rank;
    }
    return ranks;
  };
  // No room, or two items share a rank: the card's items are spread again first, as a
  // project's cards are.
  const ranks = place(current) ?? place(await spreadChecklist(repos, current, stamp));
  if (ranks === null) throw new Error('The checklist was spread and still has no room.');
  return repos.checklist.create(
    texts.map((text, index) => ({ cardId, text, rank: ranks[index]!, textBy: marker })),
    stamp,
  );
}

/**
 * Gives a card's checklist items short ranks again, evenly spread in the order they have
 * (`spreadRanks`), and returns them so. A checklist holds at most 50 items, so this is a
 * few writes at most, inside the write that needed the room.
 */
export async function spreadChecklist(
  repos: Repositories,
  items: readonly ChecklistItemRow[],
  stamp: Stamp,
): Promise<ChecklistItemRow[]> {
  const spread = spreadRanks(items.length);
  const result: ChecklistItemRow[] = [];
  for (const [index, item] of items.entries()) {
    const rank = spread[index]!;
    result.push(
      rank === item.rank
        ? item
        : ((await repos.checklist.update(item.id, { rank }, stamp)) ?? { ...item, rank }),
    );
  }
  return result;
}

/** Before the kept answer of `POST .../projects/:p/cards` is given again: `card.create` now. */
export async function checkKeptCreateCard(
  ctx: ServiceContext,
  workspaceId: string,
  address: string,
): Promise<void> {
  const workspace = await openWorkspaceById(ctx, workspaceId);
  const project = await openProject(ctx, workspace, address, 'card.create');
  await authorize(ctx, 'card.create', { workspaceId: workspace.id, projectId: project.id });
}

/** Before the kept answer of a write to one card is given again: the action on that card now. */
export async function checkKeptCardWrite(
  ctx: ServiceContext,
  idParam: string,
  action: 'card.status.add' | 'card.move' | 'card.archive' | 'card.update',
  word: OnWordInput = {},
): Promise<void> {
  await openCard(ctx, idParam, action, word);
}
