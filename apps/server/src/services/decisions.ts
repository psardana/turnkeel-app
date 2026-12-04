import {
  can,
  canCreateParty,
  principalRef,
  type Denied,
  type PersonPrincipal,
} from '@turnkeel/core';
import {
  toDecision,
  type DecisionPatch,
  type DecisionRow,
  type Repositories,
  type WorkspaceRow,
} from '@turnkeel/db';
import {
  HUMAN_TEXT_NOTICE,
  NEW_PARTY_PREFIX,
  type AgentDecision,
  type AgentDecisionList,
  type AuthorMarker,
  type DecideRequest,
  type Decision,
  type DecisionList,
  type DecisionListQuery,
  type HolderInput,
  type RecordDecisionRequest,
  type Ref,
  type UpdateDecisionRequest,
} from '@turnkeel/protocol';
import { HttpError, assertAllowed, notFound } from '../http/errors.js';
import { messages } from '../messages.js';
import {
  authorize,
  openProject,
  openWorkspace,
  openWorkspaceById,
  recordDenied,
  reposOf,
} from './access.js';
import { loadDirectory, type Directory } from './directory.js';
import { openPlace } from './places.js';
import { Labels } from './present.js';
import { decisionBodyForAgent, decisionForAgent } from './present-items.js';

/*
 * Decisions: what a person said, recorded word for word. The back end of
 * the Decisions tab. An agent records only a proposal
 * and says where the words came from; only a person who may decide changes a status or
 * says which decision one supersedes.
 */

type DecisionAnswer = Decision | AgentDecision;

function markerAfter(ctx: ServiceContext, current: AuthorMarker | null): AuthorMarker {
  const kind = ctx.caller.principal.kind;
  if (kind === 'user') return current === 'outside' ? 'outside' : 'user';
  if (current === 'user' || current === 'outside') return current;
  return kind === 'agent' ? 'agent' : 'system';
}

/** The 409 of a write whose `rev` is not the stored one: the decision as it is now. */
async function revConflict(
  ctx: ServiceContext,
  executor: Parameters<typeof loadDirectory>[0],
  workspaceId: string,
  current: DecisionRow,
): Promise<HttpError> {
  const now = toDecision(current);
  const extra =
    ctx.caller.principal.kind === 'agent'
      ? {
          current: decisionBodyForAgent(
            now,
            new Labels(await loadDirectory(executor, workspaceId)),
          ),
          notice: HUMAN_TEXT_NOTICE,
        }
      : { current: now };
  return new HttpError('rev_mismatch', messages.items.revMismatch, 'R51', extra);
}

async function answerOf(
  ctx: ServiceContext,
  row: DecisionRow,
  executor = ctx.db,
): Promise<DecisionAnswer> {
  const decision = toDecision(row);
  if (ctx.caller.principal.kind !== 'agent') return decision;
  return decisionForAgent(decision, new Labels(await loadDirectory(executor, row.workspaceId)));
}

/** A new party in `decidedBy` that the caller may not make. */
class PartyRefused extends Error {
  readonly decision: Denied;
  constructor(decision: Denied) {
    super(decision.reason);
    this.decision = decision;
  }
}

/**
 * Who decided, as a request names them: a ref, `@handle`, `agent:name`, a
 * party's name, or `party:Name` for a new party, which an agent token makes only with
 * `workspaceWide`.
 */
async function resolveDecidedBy(
  ctx: ServiceContext,
  repos: Repositories,
  directory: Directory,
  input: HolderInput,
): Promise<{ ref: Ref; made: { id: string; name: string } | null }> {
  if (typeof input !== 'string') {
    const id = input.id.toLowerCase();
    const known =
      (input.kind === 'user' && directory.people.has(id)) ||
      (input.kind === 'agent' && directory.agents.some((agent) => agent.id === id)) ||
      (input.kind === 'party' && directory.parties.has(id));
    if (!known) throw new HttpError('unprocessable', messages.errors.unknownRef);
    return { ref: { kind: input.kind, id }, made: null };
  }
  if (input.startsWith('@')) {
    const handle = input.slice(1).toLowerCase();
    const person = [...directory.people.values()].find(
      (one) => one.handle?.toLowerCase() === handle,
    );
    if (!person) throw new HttpError('unprocessable', messages.errors.unknownHandle);
    return { ref: { kind: 'user', id: person.userId }, made: null };
  }
  if (input.toLowerCase().startsWith('agent:')) {
    const name = input.slice('agent:'.length).toLowerCase();
    const agent = directory.agents.find((one) => one.name.toLowerCase() === name);
    if (!agent) throw new HttpError('unprocessable', messages.errors.unknownAgent);
    return { ref: { kind: 'agent', id: agent.id }, made: null };
  }
  const isNew = input.toLowerCase().startsWith(NEW_PARTY_PREFIX);
  const name = isNew ? input.slice(NEW_PARTY_PREFIX.length).trim() : input;
  const party = await repos.parties.findByName(name);
  if (party) return { ref: { kind: 'party', id: party.id }, made: null };
  if (!isNew) throw new HttpError('unknown_holder', messages.errors.unknownHolder('decidedBy'));
  const decision = canCreateParty(ctx.caller.principal);
  // Thrown inside the transaction and recorded after it (`refusingParty`): the record of the
  // refusal is a transaction of its own, which must not wait for this one's lock.
  if (!decision.allowed) throw new PartyRefused(decision);
  const made = await repos.parties.findOrCreate(name, stampOf(ctx));
  return {
    ref: { kind: 'party', id: made.party.id },
    made: made.created ? { id: made.party.id, name } : null,
  };
}

// --- Reading ------------------------------------------------------------------------

/**
 * `GET /workspaces/:ws/decisions` and `read_decisions`, under `decision.read`: from the
 * projects the caller reaches, and the workspace's own when the caller may read them (an
 * agent token only with `workspaceWide`). With `project`, that project's and the
 * workspace's own. Newest first.
 */
export async function listDecisions(
  ctx: ServiceContext,
  slug: string,
  query: DecisionListQuery,
): Promise<DecisionList | AgentDecisionList> {
  const workspace = await openWorkspace(ctx, slug);
  const { principal } = ctx.caller;
  let projectFilter: string | null = null;
  if (query.project !== undefined) {
    projectFilter = (await openProject(ctx, workspace, query.project, 'decision.read')).id;
  }
  const readable = (projectId: string | null) =>
    can(principal, 'decision.read', { workspaceId: workspace.id, projectId }).allowed;
  if (
    principal.kind === 'agent' &&
    !principal.projectIds.some((id) => readable(id)) &&
    !readable(null)
  ) {
    await authorize(ctx, 'decision.read', {
      workspaceId: workspace.id,
      projectId: principal.projectIds[0] ?? null,
    });
  }
  const text = query.query?.toLowerCase();
  const rows = (await reposOf(ctx.db, workspace.id).decisions.list()).filter(
    (row) =>
      readable(row.projectId) &&
      // A decision of the whole workspace is in every project's log, as it is counted in
      // every project's Decision lines.
      (projectFilter === null || row.projectId === projectFilter || row.projectId === null) &&
      (query.status === undefined || query.status.includes(row.status)) &&
      (query.tags === undefined ||
        query.tags.some((tag) =>
          row.tags.map((one) => one.toLowerCase()).includes(tag.toLowerCase()),
        )) &&
      (text === undefined ||
        [row.title, row.words, row.context ?? '', ...row.tags].some((value) =>
          value.toLowerCase().includes(text),
        )),
  );
  const items = rows.map(toDecision);
  if (principal.kind !== 'agent') return { items };
  const labels = new Labels(await loadDirectory(ctx.db, workspace.id));
  return {
    items: items.map((one) => decisionBodyForAgent(one, labels)),
    notice: HUMAN_TEXT_NOTICE,
  };
}

async function openDecision(
  ctx: ServiceContext,
  idParam: string,
  action: 'decision.read' | 'decision.propose' | 'decision.decide' | 'decision.relay',
): Promise<{ workspace: WorkspaceRow; decision: DecisionRow }> {
  const place = await openPlace(ctx, 'decision', idParam, action);
  const decision = await reposOf(ctx.db, place.workspace.id).decisions.get(place.id);
  if (!decision) throw notFound();
  // An item with no project is out of sight of a token without workspaceWide and of
  // a person with only project roles: the read is the one 404.
  if (
    !can(ctx.caller.principal, 'decision.read', {
      workspaceId: place.workspace.id,
      projectId: decision.projectId,
    }).allowed
  ) {
    throw notFound();
  }
  return { workspace: place.workspace, decision };
}

/**
 * The decision a write names in `supersedesId`: one the caller may read, in the same
 * project as the decision that supersedes it or workspace-wide. Anything else, an id that
 * names nothing included, is the one 404, so an id cannot be probed.
 */
async function supersedable(
  ctx: ServiceContext,
  repos: Repositories,
  workspaceId: string,
  projectId: string | null,
  id: string,
): Promise<DecisionRow> {
  const target = await repos.decisions.get(id.toLowerCase());
  if (
    !target ||
    (target.projectId !== null && target.projectId !== projectId) ||
    !can(ctx.caller.principal, 'decision.read', { workspaceId, projectId: target.projectId })
      .allowed
  ) {
    throw notFound();
  }
  return target;
}

/** `GET /decisions/:id`, under `decision.read`. */
export async function getDecision(ctx: ServiceContext, idParam: string): Promise<DecisionAnswer> {
  const { decision } = await openDecision(ctx, idParam, 'decision.read');
  return answerOf(ctx, decision);
}

// --- Writing ------------------------------------------------------------------------

/** Before the kept answer of a recorded decision is given again: `decision.propose` there now. */
export async function checkKeptDecision(
  ctx: ServiceContext,
  workspaceId: string,
  project: string | undefined,
): Promise<void> {
  const workspace = await openWorkspaceById(ctx, workspaceId);
  const opened =
    project === undefined ? null : await openProject(ctx, workspace, project, 'decision.propose');
  await authorize(ctx, 'decision.propose', {
    workspaceId: workspace.id,
    projectId: opened?.id ?? null,
  });
}

/**
 * `POST /workspaces/:ws/decisions` and `record_decision`, under `decision.propose`. An
 * agent's decision is `proposed`, says where its words came from, and supersedes nothing.
 * A person who may decide may record one as `accepted` and name what it supersedes;
 * that writes `decision.proposed` and `decision.decided` together.
 */
export async function recordDecision(
  ctx: ServiceContext,
  slug: string,
  input: RecordDecisionRequest,
): Promise<DecisionAnswer> {
  const workspace = await openWorkspace(ctx, slug);
  const project =
    input.project === undefined
      ? null
      : await openProject(ctx, workspace, input.project, 'decision.propose');
  const status = input.status ?? 'proposed';
  if (input.quote !== undefined && input.onWordOf === undefined) {
    throw new HttpError('unprocessable', messages.items.quoteNeedsOnWordOf);
  }
  if (input.onWordOf !== undefined && ctx.caller.principal.kind !== 'agent') {
    throw new HttpError('unprocessable', messages.items.onWordOfAgentsOnly);
  }
  if (input.onWordOf !== undefined && status !== 'accepted') {
    throw new HttpError('unprocessable', messages.items.onWordOfNeedsAccepted);
  }
  // An agent's record and accept is a proposal and a status change on a person's word,
  // each under its own action.
  await authorize(ctx, 'decision.propose', {
    workspaceId: workspace.id,
    projectId: project?.id ?? null,
    status: input.onWordOf === undefined ? status : 'proposed',
    supersedes: input.supersedesId !== undefined,
  });
  if (ctx.caller.principal.kind === 'agent' && input.source === undefined) {
    throw new HttpError('unprocessable', messages.items.decisionNeedsSource);
  }
  const onWord =
    input.onWordOf === undefined
      ? null
      : await authorizeRelay(ctx, workspace.id, project?.id ?? null, {
          status,
          onWordOf: input.onWordOf,
          supersedes: input.supersedesId !== undefined,
        });
  return refusingParty(ctx, () =>
    ctx.db.transaction(async (tx) => {
      const repos = reposOf(tx, workspace.id);
      await repos.workspace.lock();
      if (project) {
        const live = await repos.projects.get(project.id);
        if (live?.archivedAt)
          throw new HttpError('project_archived', messages.errors.projectArchived);
      }
      const directory = await loadDirectory(tx, workspace.id);
      const decidedBy =
        input.decidedBy === undefined
          ? null
          : await resolveDecidedBy(ctx, repos, directory, input.decidedBy);
      if (input.supersedesId !== undefined) {
        await supersedable(ctx, repos, workspace.id, project?.id ?? null, input.supersedesId);
      }
      const now = nowOf(ctx);
      const stamp = stampOf(ctx, now);
      const by = principalRef(ctx.caller.principal);
      const row = await repos.decisions.create(
        {
          projectId: project?.id ?? null,
          title: input.title,
          words: input.words,
          decidedByKind: decidedBy?.ref.kind ?? null,
          decidedById: decidedBy?.ref.id ?? null,
          decidedOn: input.decidedOn ?? null,
          status,
          statusByKind: status === 'proposed' ? null : by.kind,
          statusById: status === 'proposed' ? null : by.id,
          statusAt: status === 'proposed' ? null : now,
          statusOnWordOfId: onWord?.userId ?? null,
          statusQuote: onWord === null ? null : (input.quote ?? null),
          context: input.context ?? null,
          source: input.source
            ? {
                kind: input.source.kind,
                ref: input.source.ref ?? null,
                note: input.source.note ?? null,
              }
            : null,
          supersedesId: input.supersedesId?.toLowerCase() ?? null,
          replacedById: null,
          tags: input.tags ?? [],
          recordedByKind: by.kind,
          recordedById: by.id,
          textBy: markerAfter(ctx, null),
          rev: 1,
        },
        stamp,
      );
      await appendEvent(ctx, repos, {
        type: 'decision.proposed',
        subject: { type: 'decision', id: row.id },
        projectId: row.projectId,
        data: {
          title: row.title,
          words: row.words,
          source: row.source,
          tags: row.tags,
          ...(decidedBy?.made ? { partiesCreated: [decidedBy.made] } : {}),
        },
      });
      if (status === 'accepted') await decided(ctx, repos, row, null, row.supersedesId);
      const body = await answerOf(ctx, (await repos.decisions.get(row.id)) ?? row, tx);
      await ctx.keyed?.save(tx, workspace.id, body);
      return body;
    }),
  );
}

/** The status change of `row` to its status now: `decision.decided`, and the decision it replaces. */
async function decided(
  ctx: ServiceContext,
  repos: Repositories,
  row: DecisionRow,
  before: string | null,
  supersedesId: string | null,
): Promise<void> {
  if (row.status === 'accepted' && supersedesId !== null) {
    await repos.decisions.update(supersedesId, { replacedById: row.id }, stampOf(ctx));
  }
  await appendEvent(ctx, repos, {
    type: 'decision.decided',
    subject: { type: 'decision', id: row.id },
    projectId: row.projectId,
    data: {
      status: [before, row.status],
      statusBy: principalRef(ctx.caller.principal),
      // R83: an agent's change names the person whose word it acted on, and their words.
      ...(row.statusOnWordOfId === null
        ? {}
        : {
            onWordOf: { kind: 'user', id: row.statusOnWordOfId },
            ...(row.statusQuote === null ? {} : { quote: row.statusQuote }),
          }),
      ...(supersedesId === null ? {} : { supersedes: supersedesId }),
    },
  });
}

/**
 * `PATCH /decisions/:id`: `decision.propose` for whoever recorded it, `decision.decide`
 * for anyone else, and only while `proposed`. It carries the `rev` it was based
 * on; another is refused with 409 and the decision as it is now.
 */
export async function updateDecision(
  ctx: ServiceContext,
  idParam: string,
  input: UpdateDecisionRequest,
): Promise<DecisionAnswer> {
  const { workspace, decision: opened } = await openDecision(ctx, idParam, 'decision.propose');
  const recordedBy = { kind: opened.recordedByKind, id: opened.recordedById };
  const self = principalRef(ctx.caller.principal);
  const own = self.kind === recordedBy.kind && self.id.toLowerCase() === recordedBy.id;
  await authorize(ctx, own ? 'decision.propose' : 'decision.decide', {
    workspaceId: workspace.id,
    projectId: opened.projectId,
    ...(own ? { edit: { recordedBy, status: opened.status } } : {}),
    supersedes: input.supersedesId !== undefined,
  });
  if (!own && input.supersedesId !== undefined && ctx.caller.principal.kind === 'agent') {
    throw new HttpError('forbidden', messages.items.decisionNotProposed, 'R15');
  }
  return refusingParty(ctx, () =>
    keptTransaction(ctx, workspace.id, async (tx) => {
      const repos = reposOf(tx, workspace.id);
      await repos.workspace.lock();
      const current = await repos.decisions.get(opened.id);
      if (!current) throw notFound();
      if (current.status !== 'proposed')
        throw new HttpError('forbidden', messages.items.decisionNotProposed, 'R38');
      if (current.rev !== input.rev) {
        const now = toDecision(current);
        const extra =
          ctx.caller.principal.kind === 'agent'
            ? {
                current: decisionBodyForAgent(
                  now,
                  new Labels(await loadDirectory(tx, workspace.id)),
                ),
                notice: HUMAN_TEXT_NOTICE,
              }
            : { current: now };
        throw new HttpError('rev_mismatch', messages.items.revMismatch, 'R51', extra);
      }
      const directory = await loadDirectory(tx, workspace.id);
      const patch: DecisionPatch = {};
      if (input.title !== undefined) patch.title = input.title;
      if (input.words !== undefined) patch.words = input.words;
      if (input.context !== undefined) patch.context = input.context;
      if (input.tags !== undefined) patch.tags = input.tags;
      if (input.decidedOn !== undefined) patch.decidedOn = input.decidedOn;
      if (input.source !== undefined) {
        patch.source =
          input.source === null
            ? null
            : {
                kind: input.source.kind,
                ref: input.source.ref ?? null,
                note: input.source.note ?? null,
              };
      }
      if (input.decidedBy !== undefined) {
        const resolved =
          input.decidedBy === null
            ? null
            : await resolveDecidedBy(ctx, repos, directory, input.decidedBy);
        patch.decidedByKind = resolved?.ref.kind ?? null;
        patch.decidedById = resolved?.ref.id ?? null;
      }
      if (input.supersedesId !== undefined) {
        const target = input.supersedesId?.toLowerCase() ?? null;
        if (target === current.id)
          throw new HttpError('unprocessable', messages.items.supersedesSelf);
        if (target !== null)
          await supersedable(ctx, repos, workspace.id, current.projectId, target);
        patch.supersedesId = target;
      }
      const changes: Record<string, [unknown, unknown]> = {};
      for (const [field, after] of Object.entries(patch)) {
        const before = (current as Record<string, unknown>)[field];
        if (JSON.stringify(before ?? null) !== JSON.stringify(after ?? null))
          changes[field] = [before ?? null, after ?? null];
      }
      if (Object.keys(changes).length === 0) return answerOf(ctx, current, tx);
      const row =
        (await repos.decisions.update(
          current.id,
          { ...patch, rev: current.rev + 1, textBy: markerAfter(ctx, current.textBy) },
          stampOf(ctx),
        )) ?? current;
      await appendEvent(ctx, repos, {
        type: 'decision.updated',
        subject: { type: 'decision', id: row.id },
        projectId: row.projectId,
        data: { ...changes, rev: [current.rev, row.rev] },
      });
      return answerOf(ctx, row, tx);
    }),
  );
}

/** Before the kept answer of a status change is given again: the same checks now. */
export async function checkKeptDecide(
  ctx: ServiceContext,
  idParam: string,
  input: DecideRequest,
  workspaceId: string,
): Promise<void> {
  const action = input.onWordOf === undefined ? 'decision.decide' : 'decision.relay';
  const { workspace, decision } = await openDecision(ctx, idParam, action);
  if (workspace.id !== workspaceId) throw notFound();
  await authorizeDecide(
    ctx,
    workspace.id,
    decision.projectId,
    input,
    decision.supersedesId !== null,
  );
}

/**
 * `POST /decisions/:id/decide`: every status change, `done` included, which only an
 * accepted decision takes. A person needs `decision.decide`. An agent needs
 * `decisions:decide` and names the person whose word it acts on, who must have
 * `decision.decide` there; it sets only accepted, rejected or parked. With
 * `supersedesId` while the decision is `proposed`; on `accepted` the earlier decision is
 * marked replaced. With `rev`, only while the stored `rev` is that one. Every
 * status change raises `rev`, so a list read before it is told it is stale.
 */
export async function decideDecision(
  ctx: ServiceContext,
  idParam: string,
  input: DecideRequest,
): Promise<DecisionAnswer> {
  const action = input.onWordOf === undefined ? 'decision.decide' : 'decision.relay';
  const { workspace, decision: opened } = await openDecision(ctx, idParam, action);
  const onWord = await authorizeDecide(
    ctx,
    workspace.id,
    opened.projectId,
    input,
    opened.supersedesId !== null,
  );
  return keptTransaction(ctx, workspace.id, async (tx) => {
    const repos = reposOf(tx, workspace.id);
    await repos.workspace.lock();
    const current = await repos.decisions.get(opened.id);
    if (!current) throw notFound();
    if (input.rev !== undefined && current.rev !== input.rev) {
      throw await revConflict(ctx, tx, workspace.id, current);
    }
    // R15: a person said which decision this replaces after it was read; an agent's change
    // on someone's word would replace it.
    if (onWord !== null && current.supersedesId !== null) {
      throw new HttpError('conflict', messages.items.relayReplaces, 'R15');
    }
    if (current.status === input.status) {
      throw new HttpError('conflict', messages.items.decisionStatusSame(input.status));
    }
    if (input.status === 'done' && current.status !== 'accepted') {
      throw new HttpError('conflict', messages.items.decisionDoneNeedsAccepted);
    }
    let supersedesId = current.supersedesId;
    if (input.supersedesId !== undefined) {
      if (current.status !== 'proposed')
        throw new HttpError('forbidden', messages.items.decisionNotProposed, 'R38');
      const target = input.supersedesId.toLowerCase();
      if (target === current.id)
        throw new HttpError('unprocessable', messages.items.supersedesSelf);
      await supersedable(ctx, repos, workspace.id, current.projectId, target);
      supersedesId = target;
    }
    const now = nowOf(ctx);
    const by = principalRef(ctx.caller.principal);
    const row =
      (await repos.decisions.update(
        current.id,
        {
          status: input.status,
          statusByKind: by.kind,
          statusById: by.id,
          statusAt: now,
          statusOnWordOfId: onWord?.userId ?? null,
          statusQuote: onWord === null ? null : (input.quote ?? null),
          supersedesId,
          rev: current.rev + 1,
        },
        stampOf(ctx, now),
      )) ?? current;
    await decided(
      ctx,
      repos,
      row,
      current.status,
      input.status === 'accepted' ? supersedesId : null,
    );
    return answerOf(ctx, (await repos.decisions.get(row.id)) ?? row, tx);
  });
}
