import { randomUUID } from 'node:crypto';
import {
  applyHookEvent,
  applyReconcile,
  applyReport,
  can,
  cleanSessionTitle,
  defaultSessionTitle,
  dismissed,
  isStale,
  missingFromReconcile,
  needsPhrases,
  reconcileState,
  staleStatus,
  systemPrincipal,
  type HookFields,
  type SessionChange,
  type SessionStatus,
} from '@turnkeel/core';
import {
  toAgentSession,
  workspacesWithSilentSessions,
  type AgentRow,
  type AgentSessionRow,
  type Database,
  type Repositories,
  type WorkspaceRow,
} from '@turnkeel/db';
import {
  NEW_SESSIONS_PER_TOKEN_MINUTE,
  OPEN_SESSIONS_PER_AGENT,
  SESSION_PAGE_SIZE,
  SYSTEM_PRINCIPAL_ID,
  type AgentSession,
  type ReconcileRequest,
  type ReconcileResponse,
  type ReportSessionRequest,
  type ReportSessionResponse,
  type SessionList,
  type SessionListQuery,
  type SessionLinkKind,
  type SessionState,
} from '@turnkeel/protocol';
import { HttpError, notFound } from '../http/errors.js';
import type { Logger } from '../log.js';
import { messages } from '../messages.js';
import { authorize, openProject, openWorkspace, reposOf } from './access.js';
import {
  appendEvent,
  inTransaction,
  keptTransaction,
  stampOf,
  type ServiceContext,
  nowOf,
} from './context.js';
import { findCardByKey } from './keys.js';
import { openPlace } from './places.js';

/*
 * Agent sessions: the hook receiver, `report_session`, reconcile, the
 * Agents tab's list, Dismiss, and the job that marks a session stale. What a report does
 * to a session is decided in `core` (`applyHookEvent`, `applyReport`, `applyReconcile`).
 * A session holds a title, a state and fixed phrases, and never prompts, tool input,
 * tool output or transcript text.
 */

/** How long a refused hook event counts toward the Agents page's warning: an hour. */
const REFUSAL_WINDOW_MS = 60 * 60 * 1000;

/**
 * The hook events refused for a known token, per workspace, in this process's memory:
 * the Agents page says "3 hook events were refused in the last hour".
 */
export interface HookRefusals {
  record(workspaceId: string, at?: number): void;
  count(workspaceId: string, now?: number): number;
}

export function createHookRefusals(): HookRefusals {
  const byWorkspace = new Map<string, number[]>();
  const prune = (list: number[], now: number) => {
    while (list.length > 0 && now - (list[0] ?? 0) > REFUSAL_WINDOW_MS) list.shift();
  };
  return {
    record(workspaceId, at = Date.now()) {
      const key = workspaceId.toLowerCase();
      const list = byWorkspace.get(key) ?? [];
      list.push(at);
      prune(list, at);
      if (list.length > 10_000) list.splice(0, list.length - 10_000);
      byWorkspace.set(key, list);
    },
    count(workspaceId, now = Date.now()) {
      const list = byWorkspace.get(workspaceId.toLowerCase());
      if (!list) return 0;
      prune(list, now);
      return list.length;
    },
  };
}

const statusOf = (row: AgentSessionRow): SessionStatus => ({
  state: row.state,
  line: row.line,
  needsKind: row.needsKind,
  openToolCalls: row.openToolCalls,
});

/** A link the report names: a kind and a key, in a project named by key or slug, or in any on the token. */
interface LinkRequest {
  readonly kind: SessionLinkKind;
  readonly key: string;
  readonly project: string | null;
}

/** What one report brings to a session. */
interface Report {
  readonly agent: AgentRow;
  readonly externalId: string;
  readonly change: (before: SessionStatus | null) => SessionChange;
  /** A title the agent sent, before cleaning. */
  readonly title?: string | undefined;
  /** A title to use only when the session has none of its own (reconcile's `name`). */
  readonly fallbackTitle?: string | undefined;
  readonly link?: LinkRequest | null;
  /** When the session started, for a session this report creates. */
  readonly startedAt?: Date | undefined;
  /** A heartbeat only moves `lastEventAt` when nothing a person sees changes. */
  readonly at: Date;
}

/** The project a session gets from its token: the token's one project, when it lists one. */
function tokenProject(ctx: ServiceContext): string | null {
  const { principal } = ctx.caller;
  return principal.kind === 'agent' && principal.projectIds.length === 1
    ? (principal.projectIds[0] ?? null)
    : null;
}

/**
 * The item a link names, in the token's projects ("Linking a session to its
 * work"): a card by its key, a gate or a build by its key in the project named, or in any
 * project on the token, among the projects where the token may read that kind
 * (`cards:read`, `gates:read` or `testing:read`). Null when there is none, so a key that
 * names nothing and a key the token may not read are the same.
 */
async function findLink(
  ctx: ServiceContext,
  repos: Repositories,
  link: LinkRequest,
): Promise<{ id: string; projectId: string } | null> {
  const { principal } = ctx.caller;
  if (principal.kind !== 'agent') return null;
  const onToken = new Set(principal.projectIds.map((id) => id.toLowerCase()));
  const read = linkReadAction[link.kind];
  const all = (await repos.projects.list()).filter(
    (project) =>
      onToken.has(project.id) &&
      can(principal, read, { workspaceId: principal.workspaceId, projectId: project.id }).allowed,
  );
  const projects =
    link.project === null
      ? all
      : all.filter(
          (project) =>
            project.key.toLowerCase() === link.project?.toLowerCase() ||
            project.slug.toLowerCase() === link.project?.toLowerCase(),
        );
  if (link.kind === 'card') {
    const found = await findCardByKey(repos, projects, link.key);
    return found ? { id: found.card.id, projectId: found.project.id } : null;
  }
  for (const project of projects) {
    const row =
      link.kind === 'gate'
        ? await repos.gates.findByKey(project.id, link.key)
        : await repos.builds.findByKey(project.id, link.key);
    if (row) return { id: row.id, projectId: project.id };
  }
  return null;
}

/** The action that reads each kind a session links to. */
const linkReadAction = {
  card: 'card.read',
  gate: 'gate.read',
  build: 'build.read',
} as const satisfies Record<SessionLinkKind, string>;

/** A state that counts toward an agent's open sessions: neither done nor dismissed. */
const isOpen = (state: SessionState) => state !== 'done' && state !== 'dismissed';

/**
 * Refuses a report that would make a new session or open one again past the limits:
 * at most 200 open sessions per agent, and 60 new sessions per token a minute.
 * The hook receiver still answers 204; reconcile skips the entry; `report_session` is 429.
 */
async function checkSessionLimits(
  ctx: ServiceContext,
  repos: Repositories,
  agentId: string,
  input: { opening: boolean; creating: boolean; at: Date },
): Promise<void> {
  // One writer at a time counts, so two reports cannot both take the last place.
  await repos.workspace.lock();
  if (input.opening && (await repos.sessions.countOpen(agentId)) >= OPEN_SESSIONS_PER_AGENT) {
    throw new HttpError('too_many_requests', messages.items.tooManyOpenSessions);
  }
  const { tokenId } = ctx.caller;
  if (input.creating && tokenId !== null) {
    const since = new Date(input.at.getTime() - 60_000);
    if (
      (await repos.sessions.countCreatedByTokenSince(tokenId, since)) >=
      NEW_SESSIONS_PER_TOKEN_MINUTE
    ) {
      throw new HttpError('too_many_requests', messages.items.tooManyNewSessions);
    }
  }
}

/**
 * Applies one report to the session of an agent and its own id, in a transaction: makes
 * the session on the first report and appends `session.started`, writes a visible change
 * with its event, links it, or only moves `lastEventAt` for a heartbeat.
 */
async function applyToSession(
  ctx: ServiceContext,
  workspaceId: string,
  report: Report,
): Promise<{ row: AgentSessionRow; changed: boolean; created: boolean }> {
  return ctx.db.transaction(async (tx) => {
    const repos = reposOf(tx, workspaceId);
    const stamp = stampOf(ctx, report.at);
    const before = await repos.sessions.findByExternal(report.agent.id, report.externalId);
    const change = report.change(before ? statusOf(before) : null);
    const opening = (before === null || !isOpen(before.state)) && isOpen(change.next.state);
    if (opening || before === null) {
      await checkSessionLimits(ctx, repos, report.agent.id, {
        opening,
        creating: before === null,
        at: report.at,
      });
    }
    const link = report.link ? await findLink(ctx, repos, report.link) : null;
    const cleaned = report.title === undefined ? '' : cleanSessionTitle(report.title);
    const fallback =
      report.fallbackTitle === undefined ? '' : cleanSessionTitle(report.fallbackTitle);
    const sessionEvent = async (
      row: AgentSessionRow,
      type:
        | 'session.started'
        | 'session.updated'
        | 'session.needs_you'
        | 'session.linked'
        | 'session.ended',
      data: Record<string, unknown>,
    ) =>
      repos.events.append({
        type,
        subject: { type: 'session', id: row.id },
        projectId: row.projectId,
        data,
        actor: ctx.caller.actor,
        via: ctx.caller.via,
        tokenId: ctx.caller.tokenId,
        sessionId: row.id,
        requestId: ctx.requestId,
        at: report.at,
      });

    if (!before) {
      const startedAt = report.startedAt ?? report.at;
      const title = cleaned || fallback || defaultSessionTitle(report.agent.name, startedAt);
      const linkFields = link ? linkColumns(report.link?.kind ?? 'card', link.id) : {};
      const row = await repos.sessions.create(
        {
          agentId: report.agent.id,
          projectId: link?.projectId ?? tokenProject(ctx),
          tool: report.agent.kind,
          externalId: report.externalId,
          title,
          titleSet: cleaned !== '' || fallback !== '',
          createdByTokenId: ctx.caller.tokenId ?? null,
          state: change.next.state,
          line: change.next.line,
          needsKind: change.next.needsKind,
          lastEventAt: report.at,
          startedAt,
          endedAt: change.ended ? report.at : null,
          openToolCalls: change.next.openToolCalls,
          ...linkFields,
        },
        stamp,
      );
      await sessionEvent(row, 'session.started', {
        title: row.title,
        tool: row.tool,
        state: row.state,
        line: row.line,
      });
      if (link) await sessionEvent(row, 'session.linked', { [`${report.link?.kind}Id`]: link.id });
      return { row, changed: true, created: true };
    }

    const patch: Parameters<typeof repos.sessions.update>[1] = {};
    const data: Record<string, unknown> = {};
    if (change.visible) {
      for (const field of ['state', 'line', 'needsKind'] as const) {
        if (before[field] !== change.next[field]) data[field] = [before[field], change.next[field]];
      }
      patch.state = change.next.state;
      patch.line = change.next.line;
      patch.needsKind = change.next.needsKind;
      if (change.ended) patch.endedAt = report.at;
      if (change.next.state !== 'done' && before.endedAt !== null) patch.endedAt = null;
    }
    if (cleaned !== '' && cleaned !== before.title) {
      data.title = [before.title, cleaned];
      patch.title = cleaned;
      patch.titleSet = true;
    } else if (fallback !== '' && !before.titleSet && fallback !== before.title) {
      data.title = [before.title, fallback];
      patch.title = fallback;
      patch.titleSet = true;
    }
    const linkPatch =
      link && report.link
        ? (() => {
            const columns = linkColumns(report.link.kind, link.id);
            const same =
              before.cardId === columns.cardId &&
              before.gateId === columns.gateId &&
              before.buildId === columns.buildId;
            return same ? null : { ...columns, projectId: link.projectId };
          })()
        : null;

    if (Object.keys(patch).length === 0 && linkPatch === null) {
      // A heartbeat: nothing a person sees changes, and no event is appended.
      await repos.sessions.touch(before.id, report.at, change.next.openToolCalls);
      return { row: before, changed: false, created: false };
    }
    let row =
      (await repos.sessions.update(
        before.id,
        {
          ...patch,
          ...(linkPatch ?? {}),
          lastEventAt: report.at,
          openToolCalls: change.next.openToolCalls,
        },
        stamp,
      )) ?? before;
    if (Object.keys(data).length > 0) {
      const type = change.eventType ?? 'session.updated';
      await sessionEvent(row, type, data);
    }
    if (linkPatch && report.link) {
      await sessionEvent(row, 'session.linked', { [`${report.link.kind}Id`]: link?.id ?? null });
      row = (await repos.sessions.get(row.id)) ?? row;
    }
    return { row, changed: true, created: false };
  });
}

function linkColumns(kind: SessionLinkKind, id: string) {
  return {
    cardId: kind === 'card' ? id : null,
    gateId: kind === 'gate' ? id : null,
    buildId: kind === 'build' ? id : null,
  };
}

/** The agent of the token that makes the request, or a 403 for anyone else. */
async function agentOfCaller(ctx: ServiceContext, workspace: WorkspaceRow): Promise<AgentRow> {
  const { principal } = ctx.caller;
  if (principal.kind !== 'agent') throw new HttpError('forbidden', messages.items.personReports);
  await authorize(ctx, 'session.write', {
    workspaceId: workspace.id,
    projectId: null,
    agentId: principal.agentId,
  });
  const agent = await reposOf(ctx.db, workspace.id).agents.get(principal.agentId);
  if (!agent) throw notFound();
  return agent;
}

// --- Hooks ----------------------------------------------------------------------------

/** What the hook receiver read from one event: the fields it uses and nothing else. */
export interface HookEvent {
  readonly sessionId: string;
  readonly fields: HookFields;
  readonly sessionTitle?: string | undefined;
  readonly link?: LinkRequest | null;
}

/**
 * One hook event from Claude Code, for the agent of the token that sent it.
 * The caller is the token's; `session.write` is checked against its agent.
 */
export async function receiveHookEvent(ctx: ServiceContext, event: HookEvent): Promise<void> {
  const { principal } = ctx.caller;
  if (principal.kind !== 'agent') return;
  const workspace = await reposOf(ctx.db, principal.workspaceId).workspace.get();
  if (!workspace || workspace.deletedAt !== null) throw notFound();
  const agent = await agentOfCaller(ctx, workspace);
  await applyToSession(ctx, workspace.id, {
    agent,
    externalId: event.sessionId,
    change: (before) => applyHookEvent(before, event.fields),
    title: event.fields.event === 'UserPromptSubmit' ? event.sessionTitle : undefined,
    link: event.link ?? null,
    at: nowOf(ctx),
  });
}

// --- report_session ---------------------------------------------------------------

/**
 * `POST /workspaces/:ws/sessions/report` and `report_session`: for agents that
 * have no hooks. Repeating the same report changes nothing and appends no event.
 */
export async function reportSession(
  ctx: ServiceContext,
  slug: string,
  input: ReportSessionRequest,
): Promise<ReportSessionResponse> {
  const workspace = await openWorkspace(ctx, slug);
  const agent = await agentOfCaller(ctx, workspace);
  if (input.project !== undefined)
    await openProject(ctx, workspace, input.project, 'session.write');
  const kind: SessionLinkKind | null =
    input.card !== undefined
      ? 'card'
      : input.gate !== undefined
        ? 'gate'
        : input.build !== undefined
          ? 'build'
          : null;
  const key = input.card ?? input.gate ?? input.build;
  const link =
    kind === null || key === undefined ? null : { kind, key, project: input.project ?? null };
  if (link) {
    const found = await findLink(ctx, reposOf(ctx.db, workspace.id), link);
    if (!found) throw new HttpError('unprocessable', messages.items.linkNotFound(link.kind));
  }
  return keptTransaction(ctx, workspace.id, async (tx) => {
    const result = await applyToSession(inTransaction(ctx, tx), workspace.id, {
      agent,
      externalId: input.session,
      change: (before) => applyReport(before, input.state, input.needs),
      title: input.title,
      link,
      at: nowOf(ctx),
    });
    return { sessionId: result.row.id, state: result.row.state, changed: result.changed };
  });
}

// --- Reconcile ----------------------------------------------------------------------

/**
 * `POST /workspaces/:ws/sessions/reconcile`: the reduced entries
 * of `claude agents --json`, matched to the sessions of the token's agent by `sessionId`.
 */
export async function reconcileSessions(
  ctx: ServiceContext,
  slug: string,
  input: ReconcileRequest,
): Promise<ReconcileResponse> {
  const workspace = await openWorkspace(ctx, slug);
  const agent = await agentOfCaller(ctx, workspace);
  // One transaction for the whole reconcile, so its answer is kept with it.
  return keptTransaction(ctx, workspace.id, async (tx) => {
    const ctxIn = inTransaction(ctx, tx);
    const now = nowOf(ctx);
    let created = 0;
    let changed = 0;
    let unchanged = 0;
    let skipped = 0;
    const seen = new Set<string>();
    for (const entry of input.entries) {
      seen.add(entry.sessionId);
      const target = reconcileState(entry);
      const result = await applyToSession(ctxIn, workspace.id, {
        agent,
        externalId: entry.sessionId,
        change: (before) => {
          if (target !== null) return applyReconcile(before, target);
          // No row fits: the state stays and open tool calls go back to 0. A
          // session not seen before is made idle.
          if (before === null) return applyReconcile(null, { state: 'idle' });
          return {
            next: { ...before, openToolCalls: 0 },
            visible: false,
            eventType: null,
            ended: false,
          };
        },
        fallbackTitle: entry.name,
        startedAt: entry.startedAt === undefined ? undefined : new Date(entry.startedAt),
        at: now,
      }).catch((error: unknown) => {
        // Past the limits the entry is skipped, and the answer says how many were.
        if (error instanceof HttpError && error.code === 'too_many_requests') return null;
        throw error;
      });
      if (result === null) skipped += 1;
      else if (result.created) created += 1;
      else if (result.changed) changed += 1;
      else unchanged += 1;
    }
    // A session of this agent that the output does not hold, held as working, needing you
    // or stale, and silent for 10 minutes, is done.
    const sessions = await reposOf(tx, workspace.id).sessions.listOfAgent(agent.id);
    for (const session of sessions) {
      if (seen.has(session.externalId) || !missingFromReconcile(session, now)) continue;
      await applyToSession(ctxIn, workspace.id, {
        agent,
        externalId: session.externalId,
        change: (before) => applyReconcile(before, { state: 'done' }),
        at: now,
      });
      changed += 1;
    }
    return { created, changed, unchanged, skipped };
  });
}

// --- The Agents tab -----------------------------------------------------------------

/** `after` of a page of sessions: the last session's report time and id. A bad one is the 400 of a query. */
function cursorOf(after: string): { lastEventAt: Date; id: string } {
  const match = /^(\d{4}-\d{2}-\d{2}T[\d:.]+Z)_([0-9a-f-]{36})$/i.exec(after);
  const lastEventAt = match ? new Date(match[1] ?? '') : null;
  if (!match || lastEventAt === null || Number.isNaN(lastEventAt.getTime())) {
    throw new HttpError('bad_request', messages.items.badSessionCursor);
  }
  return { lastEventAt, id: (match[2] ?? '').toLowerCase() };
}

/** What each session is linked to, by its key: a card's number, a gate's or a build's key. */
export async function linkedOfSessions(
  repos: Repositories,
  rows: readonly AgentSessionRow[],
): Promise<Map<string, NonNullable<AgentSession['linked']>>> {
  const links = await repos.sessions.links(rows.map((row) => row.id));
  return new Map(links.map(({ sessionId, ...link }) => [sessionId, link]));
}

/** A session as a person reads it: its fixed phrase of need, and the key of what it is linked to. */
async function presentSessions(
  repos: Repositories,
  rows: readonly AgentSessionRow[],
): Promise<AgentSession[]> {
  const linked = await linkedOfSessions(repos, rows);
  const prs = await pullRequestsOf(repos, [...linked.values()]);
  return rows.map((row) => {
    const link = linked.get(row.id) ?? null;
    const session = toAgentSession(
      row,
      row.needsKind === null ? null : needsPhrases[row.needsKind],
      link,
    );
    const pr = link?.kind === 'card' ? prs.get(link.id) : undefined;
    return pr === undefined ? session : { ...session, pr };
  });
}

/**
 * A session's pull request: of the Changes the `github` connector
 * brought into the linked card's project, the newest whose title or branch names the
 * card's key (`APP-12`), as a word. By card id.
 */
async function pullRequestsOf(
  repos: Repositories,
  links: readonly NonNullable<AgentSession['linked']>[],
): Promise<Map<string, NonNullable<AgentSession['pr']>>> {
  const out = new Map<string, NonNullable<AgentSession['pr']>>();
  const cardLinks = links.filter((link) => link.kind === 'card');
  if (cardLinks.length === 0) return out;
  const cards = (await Promise.all(cardLinks.map((link) => repos.cards.get(link.id)))).filter(
    (card) => card !== null,
  );
  const projectIds = [...new Set(cards.map((card) => card.projectId))];
  const changes = await repos.changes.list(projectIds);
  for (const link of cardLinks) {
    const card = cards.find((one) => one.id === link.id);
    if (!card) continue;
    const key = link.key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const names = new RegExp(`(^|[^A-Za-z0-9])${key}(?![0-9])`, 'i');
    const match = changes
      .filter(
        (change) =>
          change.projectId === card.projectId &&
          (names.test(change.title) || names.test(change.branch)),
      )
      .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())[0];
    if (match) {
      out.set(link.id, {
        url: match.url,
        number: match.number,
        ...(match.ci === null ? {} : { ci: match.ci }),
      });
    }
  }
  return out;
}

/**
 * `GET /workspaces/:ws/sessions`, under `session.read`. No agent token reads
 * sessions. A session with no project is read by the workspace role; a
 * person with only project roles sees those of their projects.
 */
export async function listSessions(
  ctx: ServiceContext,
  slug: string,
  refusals: HookRefusals,
  query: SessionListQuery = {},
): Promise<SessionList> {
  const workspace = await openWorkspace(ctx, slug);
  const { principal } = ctx.caller;
  const readable = (projectId: string | null) =>
    can(principal, 'session.read', { workspaceId: workspace.id, projectId }).allowed;
  const after = query.after === undefined ? undefined : cursorOf(query.after);
  if (principal.kind === 'agent') {
    // No scope reads sessions: asked in a project of the token, the answer is R12.
    await authorize(ctx, 'session.read', {
      workspaceId: workspace.id,
      projectId: principal.projectIds[0] ?? null,
    });
  }
  const repos = reposOf(ctx.db, workspace.id);
  // Who reads what is decided per project, then the page is read in one query.
  const projects = await repos.projects.list({ includeArchived: true });
  const readableProjects = projects.filter((project) => readable(project.id));
  const limit = query.limit ?? SESSION_PAGE_SIZE;
  const rows = await repos.sessions.page({
    projectIds:
      readableProjects.length === projects.length
        ? 'all'
        : readableProjects.map((project) => project.id),
    noProject: readable(null),
    after,
    limit: limit + 1,
  });
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  const items = await presentSessions(repos, page);
  const newest = page[0]?.lastEventAt ?? null;
  return {
    items,
    now: new Date().toISOString(),
    nextAfter: rows.length > limit && last ? `${last.lastEventAt.toISOString()}_${last.id}` : null,
    lastEventAt: newest?.toISOString() ?? null,
    refusedLastHour: can(principal, 'agent.read', { workspaceId: workspace.id }).allowed
      ? refusals.count(workspace.id)
      : 0,
  };
}

/**
 * `POST /sessions/:id/dismiss`, under `session.dismiss`, a person only: a
 * session that needs attention and will get none moves to Idle and finished.
 */
export async function dismissSession(ctx: ServiceContext, idParam: string): Promise<AgentSession> {
  const place = await openPlace(ctx, 'session', idParam, 'session.dismiss');
  await authorize(ctx, 'session.dismiss', {
    workspaceId: place.workspace.id,
    projectId: place.projectId,
  });
  return keptTransaction(ctx, place.workspace.id, async (tx) => {
    const repos = reposOf(tx, place.workspace.id);
    await repos.workspace.lock();
    const row = await repos.sessions.get(place.id);
    if (!row) throw notFound();
    if (row.state !== 'needs_you' && row.state !== 'failed' && row.state !== 'stale') {
      throw new HttpError('conflict', messages.items.sessionNotWaiting);
    }
    const next = dismissed(statusOf(row));
    const updated = await repos.sessions.update(
      row.id,
      { state: next.state, needsKind: null },
      stampOf(ctx),
    );
    if (!updated) throw notFound();
    await appendEvent(ctx, repos, {
      type: 'session.dismissed',
      subject: { type: 'session', id: row.id },
      projectId: row.projectId,
      data: { state: [row.state, 'dismissed'] },
    });
    return (await presentSessions(repos, [updated]))[0]!;
  });
}

// --- The stale job ------------------------------------------------------------------

/**
 * Marks sessions stale: working, no open tool call, and silent for 10 minutes.
 * Each appends `session.updated` with the system as actor and `via: job`.
 */
export async function markStaleSessions(
  db: Database,
  logger: Logger,
  now: Date = new Date(),
): Promise<number> {
  if (!can(systemPrincipal, 'session.write', { workspaceId: SYSTEM_PRINCIPAL_ID }).allowed)
    return 0;
  const before = new Date(now.getTime() - 10 * 60 * 1000 + 1);
  let marked = 0;
  for (const workspaceId of await workspacesWithSilentSessions(db, before)) {
    await db.transaction(async (tx) => {
      const repos = reposOf(tx, workspaceId);
      for (const row of await repos.sessions.listSilentWorking(before)) {
        if (!isStale(row, now)) continue;
        const next = staleStatus(statusOf(row));
        const updated = await repos.sessions.update(
          row.id,
          { state: next.state, line: next.line, needsKind: null },
          { by: { kind: 'system', id: SYSTEM_PRINCIPAL_ID }, at: now },
        );
        if (!updated) continue;
        await repos.events.append({
          type: 'session.updated',
          subject: { type: 'session', id: row.id },
          projectId: row.projectId,
          data: { state: [row.state, next.state], line: [row.line, next.line] },
          actor: { kind: 'system', id: SYSTEM_PRINCIPAL_ID, name: 'System' },
          via: 'job',
          sessionId: row.id,
          requestId: randomUUID(),
          at: now,
        });
        marked += 1;
      }
    });
  }
  if (marked > 0) logger.info(messages.log.markedStale(marked));
  return marked;
}
