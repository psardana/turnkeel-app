import { addDays, can } from '@turnkeel/core';
import { toTimeEntry, type TimeEntryRow } from '@turnkeel/db';
import type {
  CardTime,
  CreateTimeEntryRequest,
  TimeEntry,
  TimeTotals,
  TimeTotalsQuery,
  UpdateTimeEntryRequest,
} from '@turnkeel/protocol';
import { HttpError, notFound } from '../http/errors.js';
import { messages } from '../messages.js';
import { authorize, openProject, openWorkspace, reposOf } from './access.js';
import { liveCard, liveProject, openCard } from './cards.js';
import { appendEvent, requirePerson, stampOf, type ServiceContext } from './context.js';
import { openPlace } from './places.js';
import { requireFeature, workspaceDay } from './plan-refs.js';
import { refuseAgent } from './views.js';
import { liveWorkspace } from './workspaces.js';

/*
 * Time tracking, while the workspace's `timeTracking` switch is on.
 * Entries are people's: a person records time only in their own name, reads their
 * own, and Owners and Admins (`time.read`, `time.manage`) read everyone's and change
 * another person's. No agent token records,
 * changes or reads time: every route refuses one first, with 403 naming R76 and
 * `access.denied`. Hours are never turned into money: nothing here has a rate.
 */

const refuseAgentTime = (ctx: ServiceContext, action: 'time.read' | 'time.write') =>
  refuseAgent(ctx, action, 'R76', messages.planning.timePersonOnly);

/** `GET /cards/:id/time`: the card's entries the caller may read, and their total. */
export async function cardTime(ctx: ServiceContext, idParam: string): Promise<CardTime> {
  await refuseAgentTime(ctx, 'time.read');
  const { principal } = requirePerson(ctx);
  const { workspace, project, card } = await openCard(ctx, idParam, 'card.read');
  requireFeature(workspace, 'timeTracking');
  const everyone = can(principal, 'time.read', {
    workspaceId: workspace.id,
    projectId: project.id,
  }).allowed;
  const rows = await reposOf(ctx.db, workspace.id).timeEntries.listForCard(
    card.id,
    everyone ? undefined : principal.userId,
  );
  return {
    totalMinutes: rows.reduce((sum, row) => sum + row.minutes, 0),
    everyone,
    entries: rows.map(toTimeEntry),
  };
}

const eventData = (row: TimeEntryRow, cardKey: string) => ({
  card: cardKey,
  cardId: row.cardId,
  userId: row.userId,
  on: row.on,
  minutes: row.minutes,
  note: row.note,
});

/**
 * `POST /cards/:id/time`, under `time.write`: an entry in the caller's own name, never
 * another's. `on` is at most one day after the workspace's date. On an archived card
 * 409 `card_archived`. Appends `time_entry.changed`.
 */
export async function recordTime(
  ctx: ServiceContext,
  idParam: string,
  input: CreateTimeEntryRequest,
): Promise<TimeEntry> {
  await refuseAgentTime(ctx, 'time.write');
  const { principal } = requirePerson(ctx);
  const opened = await openCard(ctx, idParam, 'card.read');
  await authorize(ctx, 'time.write', {
    workspaceId: opened.workspace.id,
    projectId: opened.project.id,
  });
  requireFeature(opened.workspace, 'timeTracking');
  if (input.on > addDays(workspaceDay(opened.workspace), 1)) {
    throw new HttpError('unprocessable', messages.planning.timeOnTooLate);
  }
  return ctx.db.transaction(async (tx) => {
    const repos = reposOf(tx, opened.workspace.id);
    await repos.workspace.lock();
    await liveWorkspace(await repos.workspace.get());
    const project = await liveProject(repos, opened.project.id);
    const card = await liveCard(repos, opened.card.id);
    const row = await repos.timeEntries.create(
      {
        projectId: project.id,
        cardId: card.id,
        userId: principal.userId.toLowerCase(),
        on: input.on,
        minutes: input.minutes,
        note: input.note,
      },
      stampOf(ctx),
    );
    await appendEvent(ctx, repos, {
      type: 'time_entry.changed',
      subject: { type: 'time_entry', id: row.id, owner: { kind: 'user', id: row.userId } },
      projectId: project.id,
      data: { change: 'recorded', ...eventData(row, `${project.key}-${card.number}`) },
    });
    const body = toTimeEntry(row);
    await ctx.keyed?.save(tx, opened.workspace.id, body);
    return body;
  });
}

/** The entry `/time-entries/:id` names, with the action its change needs: own or another's. */
async function openEntry(ctx: ServiceContext, idParam: string) {
  await refuseAgentTime(ctx, 'time.write');
  const { principal } = requirePerson(ctx);
  const place = await openPlace(ctx, 'time_entry', idParam, 'time.write');
  const row = await reposOf(ctx.db, place.workspace.id).timeEntries.get(place.id);
  if (!row) throw notFound();
  const where = { workspaceId: place.workspace.id, projectId: row.projectId };
  const own = row.userId === principal.userId.toLowerCase();
  if (!own && !can(principal, 'time.read', where).allowed) {
    // Another person's entry does not exist for someone who may not read it.
    await authorize(ctx, 'card.read', where);
    throw notFound();
  }
  await authorize(ctx, own ? 'time.write' : 'time.manage', where);
  requireFeature(place.workspace, 'timeTracking');
  return { workspace: place.workspace, row };
}

/** `PATCH /time-entries/:id`: one's own under `time.write`, another's under `time.manage`. */
export async function updateTime(
  ctx: ServiceContext,
  idParam: string,
  input: UpdateTimeEntryRequest,
): Promise<TimeEntry> {
  const { workspace, row: opened } = await openEntry(ctx, idParam);
  if (input.on !== undefined && input.on > addDays(workspaceDay(workspace), 1)) {
    throw new HttpError('unprocessable', messages.planning.timeOnTooLate);
  }
  return ctx.db.transaction(async (tx) => {
    const repos = reposOf(tx, workspace.id);
    await repos.workspace.lock();
    await liveWorkspace(await repos.workspace.get());
    const project = await liveProject(repos, opened.projectId);
    const current = await repos.timeEntries.get(opened.id);
    if (!current) throw notFound();
    // An archived card is read-only, its hours included.
    const card = await liveCard(repos, current.cardId);
    const changes: Record<string, [unknown, unknown]> = {};
    for (const field of ['on', 'minutes', 'note'] as const) {
      const after = input[field];
      if (after !== undefined && after !== current[field]) changes[field] = [current[field], after];
    }
    if (Object.keys(changes).length === 0) return toTimeEntry(current);
    const row = await repos.timeEntries.update(
      current.id,
      Object.fromEntries(Object.entries(changes).map(([field, [, value]]) => [field, value])),
      stampOf(ctx),
    );
    if (!row) throw notFound();
    await appendEvent(ctx, repos, {
      type: 'time_entry.changed',
      subject: { type: 'time_entry', id: row.id, owner: { kind: 'user', id: row.userId } },
      projectId: project.id,
      data: {
        change: 'changed',
        ...eventData(row, `${project.key}-${card.number}`),
        changes,
      },
    });
    return toTimeEntry(row);
  });
}

/** `DELETE /time-entries/:id`: removes its row; its event keeps what it said. */
export async function deleteTime(ctx: ServiceContext, idParam: string): Promise<TimeEntry> {
  const { workspace, row: opened } = await openEntry(ctx, idParam);
  return ctx.db.transaction(async (tx) => {
    const repos = reposOf(tx, workspace.id);
    await repos.workspace.lock();
    await liveWorkspace(await repos.workspace.get());
    const project = await liveProject(repos, opened.projectId);
    const current = await repos.timeEntries.get(opened.id);
    if (!current) throw notFound();
    const card = await liveCard(repos, current.cardId);
    await repos.timeEntries.delete(current.id);
    await appendEvent(ctx, repos, {
      type: 'time_entry.changed',
      subject: { type: 'time_entry', id: current.id, owner: { kind: 'user', id: current.userId } },
      projectId: project.id,
      data: {
        change: 'removed',
        ...eventData(current, `${project.key}-${card.number}`),
      },
    });
    return toTimeEntry(current);
  });
}

/**
 * `GET .../projects/:p/time`: totals by person, area (the card's area as it is now, without
 * regard to case, null for none) or card, by month. Everyone's with `time.read`, the
 * caller's own otherwise. Minutes only: no amount.
 */
export async function timeTotals(
  ctx: ServiceContext,
  slug: string,
  address: string,
  query: TimeTotalsQuery,
): Promise<TimeTotals> {
  await refuseAgentTime(ctx, 'time.read');
  const { principal } = requirePerson(ctx);
  const workspace = await openWorkspace(ctx, slug);
  const project = await openProject(ctx, workspace, address, 'card.read');
  const where = { workspaceId: workspace.id, projectId: project.id };
  await authorize(ctx, 'card.read', where);
  requireFeature(workspace, 'timeTracking');
  const everyone = can(principal, 'time.read', where).allowed;
  const repos = reposOf(ctx.db, workspace.id);
  const rows = await repos.timeEntries.listForProject(project.id, {
    ...(query.from === undefined ? {} : { from: query.from }),
    ...(query.to === undefined ? {} : { to: query.to }),
    ...(everyone ? {} : { userId: principal.userId.toLowerCase() }),
  });
  const cards = new Map(
    (await repos.cards.getMany([...new Set(rows.map((row) => row.cardId))])).map((card) => [
      card.id,
      card,
    ]),
  );
  const totals = new Map<string, { key: string | null; month: string; minutes: number }>();
  for (const row of rows) {
    let key: string | null;
    if (query.by === 'person') key = row.userId;
    else if (query.by === 'card') key = row.cardId;
    else key = cards.get(row.cardId)?.area?.trim().toLowerCase() || null;
    const month = row.on.slice(0, 7);
    const id = `${key ?? ''}\u0000${month}`;
    const total = totals.get(id) ?? { key, month, minutes: 0 };
    total.minutes += row.minutes;
    totals.set(id, total);
  }
  return {
    by: query.by,
    everyone,
    rows: [...totals.values()].sort((a, b) =>
      a.month === b.month ? String(a.key).localeCompare(String(b.key)) : a.month < b.month ? -1 : 1,
    ),
  };
}
