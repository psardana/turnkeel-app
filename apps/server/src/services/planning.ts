import {
  addDays,
  can,
  cardLookup,
  cardTurn,
  daysBetween,
  gateDueMatches,
  gateTurn,
  isCardOverdue,
  isGateOverdue,
  milestoneProgress,
  pastItsDate,
  RANK_MAX_LENGTH,
  rankBetween,
  serverDay,
  postTurn,
} from '@turnkeel/core';
import {
  toChecklistItem,
  toLabel,
  toMilestone,
  type CardRow,
  type ChecklistItemRow,
  type Executor,
  type GateRow,
  type LabelRow,
  type MilestoneRow,
  type ProjectRow,
  type Repositories,
  type WorkspaceRow,
} from '@turnkeel/db';
import {
  CALENDAR_DAYS_MAX,
  GANTT_DAYS_MAX,
  HUMAN_TEXT_NOTICE,
  PROJECT_LABELS_MAX,
  PROJECT_MILESTONES_MAX,
  type AddChecklistRequest,
  type Calendar,
  type ChangeChecklistRequest,
  type Checklist,
  type CreateLabelRequest,
  type CreateMilestoneRequest,
  type Gantt,
  type Plan,
  type PlanCard,
  type PlanCardRequest,
  type PlanGate,
  type PlanViewQuery,
  type SaveLabelRequest,
  type SaveMilestoneRequest,
  type Timeline,
  type UpdateChecklistItemRequest,
  type UpdateLabelRequest,
  type UpdateMilestoneRequest,
} from '@turnkeel/protocol';
import { HttpError, notFound } from '../http/errors.js';
import { messages } from '../messages.js';
import { authorize, openProject, openWorkspace, reposOf } from './access.js';
import {
  addChecklistTexts,
  answerOf,
  boardFilterOf,
  forTurn,
  liveCard,
  liveProject,
  markerAfter,
  openCard,
  spreadChecklist,
} from './cards.js';
import { appendEvent, stampOf, type ServiceContext } from './context.js';
import { cardIdOf } from './by-key.js';
import { openPlace } from './places.js';
import {
  assertCardLabels,
  labelTagsOf,
  planNamesOf,
  requireFeature,
  resolveLabels,
  resolveEpic,
  resolveMilestone,
  workspaceDay,
} from './plan-refs.js';
import {
  calendarForAgent,
  checklistItemForAgent,
  ganttForAgent,
  labelForAgent,
  milestoneForAgent,
  planForAgent,
  timelineForAgent,
} from './present-planning.js';
import { liveWorkspace } from './workspaces.js';
import { projectOfCall } from './keys.js';
import { publisherOf } from './posts.js';

/*
 * Planning: a card's plan and checklist, milestones and labels, and
 * the reads of the Board's Calendar, Timeline and Gantt. Every write runs in one
 * transaction under the workspace's lock and appends its event there. A plan and a
 * checklist change write neither the card's `rev` nor its `updatedAt`.
 */

const isAgent = (ctx: ServiceContext) => ctx.caller.principal.kind === 'agent';

// --- A card's plan ---------------------------------------------------------------

/**
 * `POST /cards/:id/plan`, under `card.update`. It changes `dueOn`, `startOn`, `milestoneId`,
 * `labelIds` and `epicId` and nothing else, never `rev` or `updatedAt`. `startOn` while the
 * Gantt is off is 409 `feature_off`; a label or milestone of another project, or a
 * removed one, is 422. A plan that changes nothing writes nothing. Appends
 * `card.planned`.
 */
export async function planCard(ctx: ServiceContext, idParam: string, input: PlanCardRequest) {
  const opened = await openCard(ctx, idParam, 'card.update');
  if (input.startOn !== undefined) requireFeature(opened.workspace, 'gantt');
  return ctx.db.transaction(async (tx) => {
    const repos = reposOf(tx, opened.workspace.id);
    await repos.workspace.lock();
    await liveWorkspace(await repos.workspace.get());
    const project = await liveProject(repos, opened.project.id);
    const card = await liveCard(repos, opened.card.id);
    const patch: {
      dueOn?: string | null;
      startOn?: string | null;
      milestoneId?: string | null;
      epicId?: string | null;
    } = {};
    const changes: Record<string, unknown> = {};
    if (input.dueOn !== undefined && input.dueOn !== card.dueOn) {
      patch.dueOn = input.dueOn;
      changes.dueOn = [card.dueOn, input.dueOn];
    }
    if (input.startOn !== undefined && input.startOn !== card.startOn) {
      patch.startOn = input.startOn;
      changes.startOn = [card.startOn, input.startOn];
    }
    if (input.milestone !== undefined) {
      const next =
        input.milestone === null
          ? null
          : (await resolveMilestone(repos, project, input.milestone)).id;
      if (next !== card.milestoneId) {
        patch.milestoneId = next;
        changes.milestoneId = [card.milestoneId, next];
      }
    }
    if (input.epic !== undefined) {
      // A card names at most one epic, of its own project and not removed.
      const next = input.epic === null ? null : (await resolveEpic(repos, project, input.epic)).id;
      if (next !== card.epicId) {
        patch.epicId = next;
        changes.epicId = [card.epicId, next];
      }
    }
    let labelIds: string[] | undefined;
    if (input.addLabels !== undefined || input.removeLabels !== undefined) {
      const added = await resolveLabels(repos, project, input.addLabels ?? []);
      const removed = await resolveLabels(repos, project, input.removeLabels ?? []);
      const removedIds = new Set(removed.map((label) => label.id));
      const next = card.labelIds.filter((id) => !removedIds.has(id));
      for (const label of added) {
        if (!next.includes(label.id) && !removedIds.has(label.id)) next.push(label.id);
      }
      assertCardLabels(next);
      const gained = next.filter((id) => !card.labelIds.includes(id));
      const lost = card.labelIds.filter((id) => !next.includes(id));
      if (gained.length > 0 || lost.length > 0) {
        labelIds = next;
        changes.labels = { added: gained, removed: lost };
      }
    }
    let row: CardRow = card;
    if (Object.keys(changes).length > 0) {
      row =
        (await repos.cards.setPlan(card.id, { ...patch, ...(labelIds ? { labelIds } : {}) })) ??
        card;
      await appendEvent(ctx, repos, {
        type: 'card.planned',
        subject: { type: 'card', id: card.id },
        projectId: project.id,
        data: { key: `${project.key}-${card.number}`, ...changes },
      });
    }
    const body = await answerOf(ctx, tx, project, row);
    await ctx.keyed?.save(tx, opened.workspace.id, body);
    return body;
  });
}

/** `plan_card` and `POST /workspaces/:ws/cards/:key/plan`: the card by key. */
export async function planCardByKey(
  ctx: ServiceContext,
  workspace: WorkspaceRow,
  key: string,
  input: PlanCardRequest,
) {
  return planCard(ctx, await cardIdOf(ctx, workspace, key), input);
}

// --- Checklists --------------------------------------------------------------------

type ItemChange =
  | { change: 'added'; id: string; text: string }
  | { change: 'ticked' | 'unticked' | 'moved'; id: string; text: string }
  | { change: 'edited'; id: string; text: [string, string] }
  | { change: 'removed'; id: string; text: string };

/** One checklist write: the card, open, and its items, under the workspace's lock. */
async function checklistWrite<T>(
  ctx: ServiceContext,
  cardId: string,
  write: (
    repos: Repositories,
    project: ProjectRow,
    card: CardRow,
    changes: ItemChange[],
  ) => Promise<void>,
  answer: (tx: Executor, project: ProjectRow, card: CardRow) => Promise<T>,
): Promise<T> {
  const opened = await openCard(ctx, cardId, 'card.update');
  return ctx.db.transaction(async (tx) => {
    const repos = reposOf(tx, opened.workspace.id);
    await repos.workspace.lock();
    await liveWorkspace(await repos.workspace.get());
    const project = await liveProject(repos, opened.project.id);
    const card = await liveCard(repos, opened.card.id);
    const changes: ItemChange[] = [];
    await write(repos, project, card, changes);
    if (changes.length > 0) {
      await appendEvent(ctx, repos, {
        type: 'checklist.changed',
        subject: { type: 'card', id: card.id },
        projectId: project.id,
        data: { key: `${project.key}-${card.number}`, items: changes },
      });
    }
    const body = await answer(tx, project, card);
    await ctx.keyed?.save(tx, opened.workspace.id, body);
    return body;
  });
}

/** The card's checklist as `update_checklist` answers it, wrapped for an agent. */
async function checklistOf(ctx: ServiceContext, tx: Executor, project: ProjectRow, card: CardRow) {
  const items = (await reposOf(tx, project.workspaceId).checklist.listForCard(card.id)).map(
    toChecklistItem,
  );
  const key = `${project.key}-${card.number}`;
  if (!isAgent(ctx)) return { cardId: card.id, key, items } satisfies Checklist;
  return {
    cardId: card.id,
    key,
    items: items.map(checklistItemForAgent),
    notice: HUMAN_TEXT_NOTICE,
  };
}

/** `GET /workspaces/:ws/cards/:key/checklist`, under `card.read`: what `turnkeel card checklist` prints. */
export async function readChecklistByKey(
  ctx: ServiceContext,
  workspace: WorkspaceRow,
  key: string,
) {
  const opened = await openCard(ctx, await cardIdOf(ctx, workspace, key), 'card.read');
  return checklistOf(ctx, ctx.db, opened.project, opened.card);
}

/** Who ticked an item: the principal, as a ref. */
function tickBy(ctx: ServiceContext) {
  const { principal } = ctx.caller;
  if (principal.kind === 'user') return { kind: 'user' as const, id: principal.userId };
  if (principal.kind === 'agent') return { kind: 'agent' as const, id: principal.agentId };
  throw notFound();
}

/**
 * `POST /cards/:id/checklist`, under `card.update`: items added at the end, or after an
 * item. A 51st item is refused with 422. Appends `checklist.changed`.
 */
export async function addChecklistItems(
  ctx: ServiceContext,
  idParam: string,
  input: AddChecklistRequest,
) {
  return checklistWrite(
    ctx,
    idParam,
    async (repos, _project, card, changes) => {
      const items = await addChecklistTexts(
        repos,
        card.id,
        input.texts,
        markerAfter(ctx, null),
        stampOf(ctx),
        input.after,
      );
      for (const item of items) changes.push({ change: 'added', id: item.id, text: item.text });
    },
    (tx, project, card) => answerOf(ctx, tx, project, card),
  );
}

/** The card an item is on, for a caller who may edit it. */
async function itemPlace(ctx: ServiceContext, idParam: string) {
  const place = await openPlace(ctx, 'checklist_item', idParam, 'card.update');
  const item = await reposOf(ctx.db, place.workspace.id).checklist.get(place.id);
  if (!item) throw notFound();
  return item;
}

/**
 * `PATCH /checklist-items/:id`, under `card.update`: its text, its tick or its place.
 * Ticking sets `doneBy` and `doneAt` from the principal and the server's clock.
 */
export async function updateChecklistItem(
  ctx: ServiceContext,
  idParam: string,
  input: UpdateChecklistItemRequest,
) {
  const item = await itemPlace(ctx, idParam);
  return checklistWrite(
    ctx,
    item.cardId,
    async (repos, _project, card, changes) => {
      await changeItems(ctx, repos, card, changes, {
        ...(input.text === undefined ? {} : { edit: [{ item: item.id, text: input.text }] }),
        ...(input.done === true ? { done: [item.id] } : {}),
        ...(input.done === false ? { notDone: [item.id] } : {}),
      });
      if (input.before !== undefined || input.after !== undefined) {
        await moveItem(repos, card, item.id, input, changes, ctx);
      }
    },
    (tx, project, card) => answerOf(ctx, tx, project, card),
  );
}

/** `DELETE /checklist-items/:id`: removes its row; its event keeps its text. */
export async function deleteChecklistItem(ctx: ServiceContext, idParam: string) {
  const item = await itemPlace(ctx, idParam);
  return checklistWrite(
    ctx,
    item.cardId,
    (repos, _project, card, changes) =>
      changeItems(ctx, repos, card, changes, { remove: [item.id] }),
    (tx, project, card) => answerOf(ctx, tx, project, card),
  );
}

/**
 * `update_checklist` and `POST /workspaces/:ws/cards/:key/checklist`: adds, ticks,
 * unticks, edits and removes in one write, and returns the checklist.
 */
export async function changeChecklistByKey(
  ctx: ServiceContext,
  workspace: WorkspaceRow,
  key: string,
  input: ChangeChecklistRequest,
) {
  const cardId = await cardIdOf(ctx, workspace, key);
  return checklistWrite(
    ctx,
    cardId,
    async (repos, _project, card, changes) => {
      await changeItems(ctx, repos, card, changes, input);
      if (input.add !== undefined && input.add.length > 0) {
        const items = await addChecklistTexts(
          repos,
          card.id,
          input.add,
          markerAfter(ctx, null),
          stampOf(ctx),
        );
        for (const item of items) changes.push({ change: 'added', id: item.id, text: item.text });
      }
    },
    (tx, project, card) => checklistOf(ctx, tx, project, card),
  );
}

async function changeItems(
  ctx: ServiceContext,
  repos: Repositories,
  card: CardRow,
  changes: ItemChange[],
  input: Omit<ChangeChecklistRequest, 'add'>,
): Promise<void> {
  const items = await repos.checklist.listForCard(card.id);
  const byId = new Map(items.map((item) => [item.id, item]));
  const find = (id: string) => {
    const item = byId.get(id.toLowerCase());
    if (!item) throw new HttpError('unprocessable', messages.planning.itemOfOtherCard, 'R74');
    return item;
  };
  const stamp = stampOf(ctx);
  for (const id of input.remove ?? []) {
    const item = find(id);
    await repos.checklist.delete(item.id);
    byId.delete(item.id);
    changes.push({ change: 'removed', id: item.id, text: item.text });
  }
  for (const edit of input.edit ?? []) {
    const item = find(edit.item);
    if (item.text === edit.text) continue;
    await repos.checklist.update(
      item.id,
      { text: edit.text, textBy: markerAfter(ctx, item.textBy) },
      stamp,
    );
    changes.push({ change: 'edited', id: item.id, text: [item.text, edit.text] });
  }
  const at = stamp.at ?? new Date();
  for (const id of input.done ?? []) {
    const item = find(id);
    if (item.done) continue;
    await repos.checklist.update(item.id, { done: { by: tickBy(ctx), at } }, stamp);
    changes.push({ change: 'ticked', id: item.id, text: item.text });
  }
  for (const id of input.notDone ?? []) {
    const item = find(id);
    if (!item.done) continue;
    await repos.checklist.update(item.id, { done: null }, stamp);
    changes.push({ change: 'unticked', id: item.id, text: item.text });
  }
}

async function moveItem(
  repos: Repositories,
  card: CardRow,
  itemId: string,
  input: { before?: string | undefined; after?: string | undefined },
  changes: ItemChange[],
  ctx: ServiceContext,
): Promise<void> {
  const others = (await repos.checklist.listForCard(card.id)).filter((item) => item.id !== itemId);
  const place = (items: readonly ChecklistItemRow[]): string | null => {
    const index = (id: string) => items.findIndex((item) => item.id === id.toLowerCase());
    let low: string | null = null;
    let high: string | null = null;
    if (input.after !== undefined) {
      const at = index(input.after);
      if (at < 0) throw new HttpError('unprocessable', messages.planning.itemOfOtherCard);
      low = items[at]!.rank;
      high = items[at + 1]?.rank ?? null;
    } else if (input.before !== undefined) {
      const at = index(input.before);
      if (at < 0) throw new HttpError('unprocessable', messages.planning.itemOfOtherCard);
      high = items[at]!.rank;
      low = items[at - 1]?.rank ?? null;
    }
    if (low !== null && low === high) return null;
    const rank = rankBetween(low, high);
    return rank.length > RANK_MAX_LENGTH ? null : rank;
  };
  // Two items that share a rank, or a place longer than a rank may be: the other items are
  // spread again first, and the item placed among them.
  const rank = place(others) ?? place(await spreadChecklist(repos, others, stampOf(ctx)));
  if (rank === null) throw new Error('The checklist was spread and still has no room.');
  const moved = await repos.checklist.update(itemId, { rank }, stampOf(ctx));
  if (moved) changes.push({ change: 'moved', id: moved.id, text: moved.text });
}

// --- Milestones ---------------------------------------------------------------

/** A project's milestones with their progress, and its labels: `read_plan` and the settings. */
export async function readPlan(
  ctx: ServiceContext,
  slug: string,
  projectAddress: string | undefined,
  options: { removed?: boolean } = {},
) {
  const workspace = await openWorkspace(ctx, slug);
  const project =
    projectAddress === undefined || isAgent(ctx)
      ? await projectOfCall(ctx, workspace, projectAddress, 'card.read')
      : await openProject(ctx, workspace, projectAddress, 'card.read');
  await authorize(ctx, 'card.read', { workspaceId: workspace.id, projectId: project.id });
  const repos = reposOf(ctx.db, workspace.id);
  const plan = await planOf(ctx, repos, workspace, project, options);
  return isAgent(ctx) ? planForAgent(plan) : plan;
}

async function planOf(
  ctx: ServiceContext,
  repos: Repositories,
  workspace: WorkspaceRow,
  project: ProjectRow,
  options: { removed?: boolean } = {},
): Promise<Plan> {
  const [milestones, labels, cards, gates] = await Promise.all([
    repos.milestones.list(project.id, options),
    repos.labels.list(project.id, options),
    repos.cards.listLive(project.id),
    readsGates(ctx, workspace, project) ? repos.gates.list([project.id]) : Promise.resolve([]),
  ]);
  return {
    milestones: milestones.map((row) => ({
      ...toMilestone(row, project.launchMilestoneId === row.id),
      progress: milestoneProgress(
        cards.filter((card) => card.milestoneId === row.id),
        gates.filter((gate) => gate.milestoneId === row.id),
      ),
    })),
    labels: labels.map(toLabel),
  };
}

const readsGates = (ctx: ServiceContext, workspace: WorkspaceRow, project: ProjectRow) =>
  can(ctx.caller.principal, 'gate.read', { workspaceId: workspace.id, projectId: project.id })
    .allowed;

/** The project `:p` names, open and live, for a write of planning. */
async function openPlanProject(
  ctx: ServiceContext,
  slug: string,
  address: string | undefined,
  action: 'milestone.write' | 'label.write',
) {
  const workspace = await openWorkspace(ctx, slug);
  const project =
    address === undefined || isAgent(ctx)
      ? await projectOfCall(ctx, workspace, address, action)
      : await openProject(ctx, workspace, address, action);
  await authorize(ctx, action, { workspaceId: workspace.id, projectId: project.id });
  return { workspace, project };
}

function milestoneAnswer(ctx: ServiceContext, row: MilestoneRow, project: ProjectRow) {
  const milestone = toMilestone(row, project.launchMilestoneId === row.id);
  return isAgent(ctx) ? { ...milestoneForAgent(milestone), notice: HUMAN_TEXT_NOTICE } : milestone;
}

async function assertMilestoneFree(
  repos: Repositories,
  projectId: string,
  fields: { key?: string; name?: string },
  except: string | null,
): Promise<void> {
  if (fields.key !== undefined) {
    const same = await repos.milestones.findByKey(projectId, fields.key);
    if (same && same.id !== except) {
      throw new HttpError('name_taken', messages.planning.milestoneKeyTaken);
    }
  }
  if (fields.name !== undefined) {
    const same = await repos.milestones.findByName(projectId, fields.name);
    if (same && same.id !== except) {
      throw new HttpError('name_taken', messages.planning.milestoneNameTaken);
    }
  }
}

/** `POST .../projects/:p/milestones`, under `milestone.write`. Appends `milestone.changed`. */
export async function createMilestone(
  ctx: ServiceContext,
  slug: string,
  address: string | undefined,
  input: CreateMilestoneRequest,
) {
  const { workspace, project: opened } = await openPlanProject(
    ctx,
    slug,
    address,
    'milestone.write',
  );
  return ctx.db.transaction(async (tx) => {
    const repos = reposOf(tx, workspace.id);
    await repos.workspace.lock();
    await liveWorkspace(await repos.workspace.get());
    const project = await liveProject(repos, opened.id);
    await assertMilestoneFree(repos, project.id, input, null);
    if ((await repos.milestones.list(project.id)).length >= PROJECT_MILESTONES_MAX) {
      throw new HttpError(
        'unprocessable',
        messages.planning.tooManyMilestones(PROJECT_MILESTONES_MAX),
      );
    }
    const row = await repos.milestones.create(
      {
        projectId: project.id,
        key: input.key,
        name: input.name,
        on: input.on,
        description: input.description,
      },
      stampOf(ctx),
    );
    await appendEvent(ctx, repos, {
      type: 'milestone.changed',
      subject: { type: 'milestone', id: row.id },
      projectId: project.id,
      data: { change: 'created', key: row.key, name: row.name, on: row.on },
    });
    const body = milestoneAnswer(ctx, row, project);
    await ctx.keyed?.save(tx, workspace.id, body);
    return body;
  });
}

/**
 * A change of a milestone, by id or by key. Any change of the launch milestone needs
 * `project.update` as well, and a change of its date moves the project's launch date in
 * the same write.
 */
async function changeMilestone(
  ctx: ServiceContext,
  workspace: WorkspaceRow,
  projectId: string,
  milestoneId: string,
  input: UpdateMilestoneRequest,
) {
  return ctx.db.transaction(async (tx) => {
    const repos = reposOf(tx, workspace.id);
    await repos.workspace.lock();
    await liveWorkspace(await repos.workspace.get());
    const project = await liveProject(repos, projectId);
    const current = await repos.milestones.get(milestoneId);
    if (!current || current.removedAt !== null) throw notFound();
    const launch = project.launchMilestoneId === current.id;
    const changes: Record<string, [unknown, unknown]> = {};
    for (const field of ['key', 'name', 'on', 'description'] as const) {
      const after = input[field];
      if (after !== undefined && after !== current[field]) changes[field] = [current[field], after];
    }
    if (Object.keys(changes).length === 0) {
      const body = milestoneAnswer(ctx, current, project);
      await ctx.keyed?.save(tx, workspace.id, body);
      return body;
    }
    if (launch) {
      // R75: any change of the launch milestone needs `project.update`. Asked before the
      // write too, where a refusal is recorded; here it holds against a launch link
      // made since, without opening a second transaction.
      const decision = can(ctx.caller.principal, 'milestone.write', {
        workspaceId: workspace.id,
        projectId: project.id,
        launch: true,
      });
      if (!decision.allowed) throw new HttpError('forbidden', decision.reason, 'R75');
    }
    await assertMilestoneFree(
      repos,
      project.id,
      {
        ...(changes.key ? { key: input.key } : {}),
        ...(changes.name ? { name: input.name } : {}),
      },
      current.id,
    );
    const stamp = stampOf(ctx);
    const after = Object.fromEntries(
      Object.entries(changes).map(([field, [, value]]) => [field, value]),
    );
    const row = await repos.milestones.update(current.id, after, stamp);
    if (!row) throw notFound();
    await appendEvent(ctx, repos, {
      type: 'milestone.changed',
      subject: { type: 'milestone', id: row.id },
      projectId: project.id,
      data: { change: 'changed', key: row.key, ...changes },
    });
    if (launch && changes.on !== undefined && project.launchDate !== row.on) {
      await repos.projects.update(project.id, { launchDate: row.on }, stamp);
      await appendEvent(ctx, repos, {
        type: 'project.updated',
        subject: { type: 'project', id: project.id },
        projectId: project.id,
        data: { launchDate: [project.launchDate, row.on] },
      });
    }
    const body = milestoneAnswer(ctx, row, project);
    await ctx.keyed?.save(tx, workspace.id, body);
    return body;
  });
}

/**
 * R75: a change of the launch milestone, its date, key, name or description, needs
 * `project.update` as well. Asked before the write's transaction, so that a refusal is
 * recorded.
 */
async function authorizeLaunchChange(
  ctx: ServiceContext,
  workspace: WorkspaceRow,
  milestoneId: string,
  input: UpdateMilestoneRequest,
): Promise<void> {
  const repos = reposOf(ctx.db, workspace.id);
  const milestone = await repos.milestones.get(milestoneId);
  if (!milestone) return;
  const changes = (['key', 'name', 'on', 'description'] as const).some(
    (field) => input[field] !== undefined && input[field] !== milestone[field],
  );
  if (!changes) return;
  const project = await repos.projects.get(milestone.projectId);
  if (project?.launchMilestoneId !== milestone.id) return;
  await authorize(ctx, 'milestone.write', {
    workspaceId: workspace.id,
    projectId: milestone.projectId,
    launch: true,
  });
}

/** `PATCH /milestones/:id`, under `milestone.write`. */
export async function updateMilestone(
  ctx: ServiceContext,
  idParam: string,
  input: UpdateMilestoneRequest,
) {
  const place = await openPlace(ctx, 'milestone', idParam, 'milestone.write');
  await authorize(ctx, 'milestone.write', {
    workspaceId: place.workspace.id,
    projectId: place.projectId ?? '',
  });
  await authorizeLaunchChange(ctx, place.workspace, place.id, input);
  return changeMilestone(ctx, place.workspace, place.projectId ?? '', place.id, input);
}

/**
 * `save_milestone` and `PUT .../projects/:p/milestones/:key`: makes the milestone with
 * `name` and `on`, or changes it. It removes none.
 */
export async function saveMilestone(
  ctx: ServiceContext,
  slug: string,
  address: string | undefined,
  key: string,
  input: SaveMilestoneRequest,
) {
  const { workspace, project } = await openPlanProject(ctx, slug, address, 'milestone.write');
  const existing = await reposOf(ctx.db, workspace.id).milestones.findByKey(project.id, key);
  if (existing) {
    await authorizeLaunchChange(ctx, workspace, existing.id, input);
    return changeMilestone(ctx, workspace, project.id, existing.id, input);
  }
  if (input.name === undefined || input.on === undefined) {
    throw new HttpError('unprocessable', messages.planning.milestoneMissing);
  }
  return createMilestone(ctx, slug, project.key, {
    key,
    name: input.name,
    on: input.on,
    description: input.description ?? null,
  });
}

/**
 * `DELETE /milestones/:id`, under `planning.remove`, a person's; the launch milestone
 * needs `project.update` as well. A milestone that a gate names, unless the gate is
 * removed, is refused with 409 `milestone_in_use` naming the gate files. It takes the
 * milestone off every card, build and rule in the same write; the launch milestone is
 * unlinked and the launch date kept.
 */
export async function removeMilestone(ctx: ServiceContext, idParam: string) {
  const place = await openPlace(ctx, 'milestone', idParam, 'planning.remove');
  const projectId = place.projectId ?? '';
  const project = await reposOf(ctx.db, place.workspace.id).projects.get(projectId);
  if (!project) throw notFound();
  await authorize(ctx, 'planning.remove', {
    workspaceId: place.workspace.id,
    projectId,
    launch: project.launchMilestoneId === place.id,
  });
  return ctx.db.transaction(async (tx) => {
    const repos = reposOf(tx, place.workspace.id);
    await repos.workspace.lock();
    await liveWorkspace(await repos.workspace.get());
    // The project's row is locked, and the launch link read again under it: a link made
    // since the check above needs `project.update` here too.
    await repos.projects.lock(projectId);
    const live = await liveProject(repos, projectId);
    const current = await repos.milestones.get(place.id);
    if (!current || current.removedAt !== null) throw notFound();
    if (live.launchMilestoneId === current.id) {
      const decision = can(ctx.caller.principal, 'planning.remove', {
        workspaceId: place.workspace.id,
        projectId,
        launch: true,
      });
      if (!decision.allowed) throw new HttpError('forbidden', decision.reason, 'R75');
    }
    const gates = await repos.milestones.gatesNaming(projectId, current.id);
    if (gates.length > 0) {
      const files = [...new Set(gates.map((gate) => gate.sourceFile))];
      throw new HttpError('milestone_in_use', messages.planning.milestoneInUse(files), 'R74');
    }
    const stamp = stampOf(ctx);
    const cards = await repos.cards.clearMilestone(projectId, current.id);
    const builds = await repos.milestones.clearFromBuilds(projectId, current.id);
    await repos.milestones.clearFromRemovedGates(projectId, current.id);
    await repos.recurrenceRules.clearMilestone(projectId, current.id);
    await repos.epics.clearMilestone(projectId, current.id);
    const removed = await repos.milestones.remove(current.id, stamp);
    if (!removed) throw notFound();
    if (live.launchMilestoneId === current.id) {
      await repos.projects.update(projectId, { launchMilestoneId: null }, stamp);
    }
    await appendEvent(ctx, repos, {
      type: 'milestone.changed',
      subject: { type: 'milestone', id: current.id },
      projectId,
      data: {
        change: 'removed',
        key: current.key,
        name: current.name,
        cards: cards.map((card) => `${live.key}-${card.number}`),
        builds,
        ...(live.launchMilestoneId === current.id ? { launchMilestoneId: [current.id, null] } : {}),
      },
    });
    return milestoneAnswer(ctx, removed, { ...live, launchMilestoneId: null });
  });
}

// --- Labels -------------------------------------------------------------------

function labelAnswer(ctx: ServiceContext, row: LabelRow) {
  const label = toLabel(row);
  return isAgent(ctx) ? { ...labelForAgent(label), notice: HUMAN_TEXT_NOTICE } : label;
}

/** `POST .../projects/:p/labels`, under `label.write`. A 51st label is 422. Appends `label.changed`. */
export async function createLabel(
  ctx: ServiceContext,
  slug: string,
  address: string | undefined,
  input: CreateLabelRequest,
) {
  const { workspace, project: opened } = await openPlanProject(ctx, slug, address, 'label.write');
  return ctx.db.transaction(async (tx) => {
    const repos = reposOf(tx, workspace.id);
    await repos.workspace.lock();
    await liveWorkspace(await repos.workspace.get());
    const project = await liveProject(repos, opened.id);
    if (await repos.labels.findByName(project.id, input.name)) {
      throw new HttpError('name_taken', messages.planning.labelNameTaken);
    }
    if ((await repos.labels.list(project.id)).length >= PROJECT_LABELS_MAX) {
      throw new HttpError(
        'unprocessable',
        messages.planning.tooManyProjectLabels(PROJECT_LABELS_MAX),
      );
    }
    const row = await repos.labels.create(
      { projectId: project.id, name: input.name, colour: input.colour },
      stampOf(ctx),
    );
    await appendEvent(ctx, repos, {
      type: 'label.changed',
      subject: { type: 'label', id: row.id },
      projectId: project.id,
      data: { change: 'created', name: row.name, colour: row.colour },
    });
    const body = labelAnswer(ctx, row);
    await ctx.keyed?.save(tx, workspace.id, body);
    return body;
  });
}

async function changeLabel(
  ctx: ServiceContext,
  workspace: WorkspaceRow,
  labelId: string,
  input: UpdateLabelRequest,
) {
  return ctx.db.transaction(async (tx) => {
    const repos = reposOf(tx, workspace.id);
    await repos.workspace.lock();
    await liveWorkspace(await repos.workspace.get());
    const current = await repos.labels.get(labelId);
    if (!current || current.removedAt !== null) throw notFound();
    await liveProject(repos, current.projectId);
    const changes: Record<string, [unknown, unknown]> = {};
    if (input.name !== undefined && input.name !== current.name) {
      const same = await repos.labels.findByName(current.projectId, input.name);
      if (same && same.id !== current.id) {
        throw new HttpError('name_taken', messages.planning.labelNameTaken);
      }
      changes.name = [current.name, input.name];
    }
    if (input.colour !== undefined && input.colour !== current.colour) {
      changes.colour = [current.colour, input.colour];
    }
    let row = current;
    if (Object.keys(changes).length > 0) {
      row =
        (await repos.labels.update(
          current.id,
          {
            ...(changes.name ? { name: input.name } : {}),
            ...(changes.colour ? { colour: input.colour } : {}),
          },
          stampOf(ctx),
        )) ?? current;
      await appendEvent(ctx, repos, {
        type: 'label.changed',
        subject: { type: 'label', id: row.id },
        projectId: row.projectId,
        data: { change: 'changed', ...changes },
      });
    }
    const body = labelAnswer(ctx, row);
    await ctx.keyed?.save(tx, workspace.id, body);
    return body;
  });
}

/** `PATCH /labels/:id`, under `label.write`: rename or recolour. */
export async function updateLabel(ctx: ServiceContext, idParam: string, input: UpdateLabelRequest) {
  const place = await openPlace(ctx, 'label', idParam, 'label.write');
  await authorize(ctx, 'label.write', {
    workspaceId: place.workspace.id,
    projectId: place.projectId ?? '',
  });
  return changeLabel(ctx, place.workspace, place.id, input);
}

/** `save_label`: makes a label by its name with a colour, or renames or recolours it. It
 * removes none. */
export async function saveLabel(
  ctx: ServiceContext,
  slug: string,
  address: string | undefined,
  input: SaveLabelRequest,
) {
  const { workspace, project } = await openPlanProject(ctx, slug, address, 'label.write');
  const existing = await reposOf(ctx.db, workspace.id).labels.findByName(project.id, input.name);
  if (existing) {
    return changeLabel(ctx, workspace, existing.id, {
      ...(input.rename === undefined ? {} : { name: input.rename }),
      ...(input.colour === undefined ? {} : { colour: input.colour }),
    });
  }
  if (input.colour === undefined)
    throw new HttpError('unprocessable', messages.planning.labelMissing);
  return createLabel(ctx, slug, project.key, {
    name: input.rename ?? input.name,
    colour: input.colour,
  });
}

/**
 * `DELETE /labels/:id`, under `planning.remove`, a person's. It takes the label off
 * every card and rule in the same write. Appends `label.changed` naming the cards.
 */
export async function removeLabel(ctx: ServiceContext, idParam: string) {
  const place = await openPlace(ctx, 'label', idParam, 'planning.remove');
  const projectId = place.projectId ?? '';
  await authorize(ctx, 'planning.remove', { workspaceId: place.workspace.id, projectId });
  return ctx.db.transaction(async (tx) => {
    const repos = reposOf(tx, place.workspace.id);
    await repos.workspace.lock();
    await liveWorkspace(await repos.workspace.get());
    const project = await liveProject(repos, projectId);
    const current = await repos.labels.get(place.id);
    if (!current || current.removedAt !== null) throw notFound();
    const cards = await repos.cards.removeLabel(projectId, current.id);
    await repos.recurrenceRules.removeLabel(projectId, current.id);
    const removed = await repos.labels.remove(current.id, stampOf(ctx));
    if (!removed) throw notFound();
    await appendEvent(ctx, repos, {
      type: 'label.changed',
      subject: { type: 'label', id: current.id },
      projectId,
      data: {
        change: 'removed',
        name: current.name,
        cards: cards.map((card) => `${project.key}-${card.number}`),
      },
    });
    return labelAnswer(ctx, removed);
  });
}

/** `GET .../projects/:p/labels`: the project's labels. */
export async function listLabels(ctx: ServiceContext, slug: string, address: string) {
  const plan = (await readPlan(ctx, slug, address)) as Plan;
  return { items: plan.labels, ...(isAgent(ctx) ? { notice: HUMAN_TEXT_NOTICE } : {}) };
}

/** `GET .../projects/:p/milestones`: the project's milestones with their progress. */
export async function listMilestones(ctx: ServiceContext, slug: string, address: string) {
  const plan = (await readPlan(ctx, slug, address)) as Plan;
  return { items: plan.milestones, ...(isAgent(ctx) ? { notice: HUMAN_TEXT_NOTICE } : {}) };
}

// --- The Board's views ----------------------------------------------------------

interface ViewRead {
  workspace: WorkspaceRow;
  project: ProjectRow;
  repos: Repositories;
  today: string;
}

async function openView(ctx: ServiceContext, slug: string, address: string): Promise<ViewRead> {
  const workspace = await openWorkspace(ctx, slug);
  const project = await openProject(ctx, workspace, address, 'card.read');
  await authorize(ctx, 'card.read', { workspaceId: workspace.id, projectId: project.id });
  return {
    workspace,
    project,
    repos: reposOf(ctx.db, workspace.id),
    today: workspaceDay(workspace),
  };
}

/** Cards as the views list them, with their turns worked out from every open card. */
async function planCardsOf(
  view: ViewRead,
  rows: readonly CardRow[],
): Promise<{ cards: PlanCard[]; titleBy: Map<string, string> }> {
  const open = await view.repos.cards.listOpen([view.project.id]);
  const names = await planNamesOf(view.repos, view.project.id);
  const lookup = cardLookup(open.map(forTurn));
  const serverToday = serverDay(new Date()).today;
  const gantt = view.workspace.planning.gantt;
  const titleBy = new Map<string, string>();
  const cards = rows.map((row): PlanCard => {
    titleBy.set(row.id, row.titleBy);
    return {
      id: row.id,
      key: `${view.project.key}-${row.number}`,
      title: row.title,
      column: row.column,
      doneAt: row.doneAt?.toISOString() ?? null,
      dueOn: row.dueOn,
      startOn: gantt ? row.startOn : null,
      milestoneId: row.milestoneId,
      labels: labelTagsOf(row.labelIds, names),
      blockedBy: row.blockedBy,
      turn: cardTurn(forTurn(row), serverToday, lookup),
      overdue: isCardOverdue(row, view.today),
    };
  });
  return { cards, titleBy };
}

function planGatesOf(view: ViewRead, rows: readonly GateRow[]): PlanGate[] {
  return rows.map((row) => ({
    id: row.id,
    key: row.key,
    title: row.title,
    area: row.area,
    state: row.state,
    due: row.due,
    milestoneId: row.milestoneId,
    turn: gateTurn({
      state: row.state,
      removedAt: row.removedAt,
      waitsOn: { kind: row.waitsOnKind, id: row.waitsOnId },
      heldChange: row.heldChange !== null,
    }),
    overdue: isGateOverdue(row, view.today),
  }));
}

function rangeOf(query: PlanViewQuery, today: string, defaultDays: number, max: number) {
  const from = query.from ?? today;
  const to = query.to ?? addDays(from, defaultDays - 1);
  if (to < from) throw new HttpError('unprocessable', messages.planning.rangeOrder);
  if (daysBetween(from, to) + 1 > max) {
    throw new HttpError('unprocessable', messages.planning.rangeTooLong(max));
  }
  return { from, to };
}

/**
 * `GET .../projects/:p/calendar`, under `card.read`: the cards due in
 * the range, the gates due in it for a caller with `gate.read`, the milestones of those days
 * and the launch date. At most 92 days.
 */
export async function getCalendar(
  ctx: ServiceContext,
  slug: string,
  address: string,
  query: PlanViewQuery,
) {
  const view = await openView(ctx, slug, address);
  const { from, to } = rangeOf(query, view.today, 31, CALENDAR_DAYS_MAX);
  const filter = await boardFilterOf(view.repos, view.project, query, view.today);
  const readsPosts = can(ctx.caller.principal, 'post.read', {
    workspaceId: view.workspace.id,
    projectId: view.project.id,
  }).allowed;
  // Posts by `scheduledAt`, a day either side so the page can put each on its day
  // in the viewer's time zone, or by `plannedAt`. Left out while a card filter is set.
  const postsWanted =
    readsPosts &&
    query.label === undefined &&
    query.owner === undefined &&
    query.q === undefined &&
    query.milestone === undefined &&
    query.due === undefined;
  const [rows, gateRows, milestones, postRows, publisher] = await Promise.all([
    view.repos.cards.listDueBetween(view.project.id, from, to, filter),
    readsGates(ctx, view.workspace, view.project)
      ? view.repos.gates.list([view.project.id])
      : Promise.resolve([] as GateRow[]),
    view.repos.milestones.list(view.project.id),
    postsWanted
      ? view.repos.posts.onDates(view.project.id, {
          from: new Date(`${addDays(from, -1)}T00:00:00.000Z`),
          to: new Date(`${addDays(to, 2)}T00:00:00.000Z`),
          fromDate: from,
          toDate: to,
        })
      : Promise.resolve([]),
    publisherOf(view.repos, view.project.id),
  ]);
  const { cards, titleBy } = await planCardsOf(view, rows);
  const shown = gateShown(query, milestones, view.today);
  const gates = gateRows.filter(
    (gate) => gate.due !== null && gate.due >= from && gate.due <= to && shown(gate),
  );
  const calendar: Calendar = {
    today: view.today,
    from,
    to,
    cards,
    gates: planGatesOf(view, gates),
    milestones: milestones
      .filter((one) => one.on >= from && one.on <= to)
      .map((one) => ({
        id: one.id,
        key: one.key,
        name: one.name,
        on: one.on,
        description: one.description,
        launch: view.project.launchMilestoneId === one.id,
      })),
    launchDate:
      view.project.launchDate !== null &&
      view.project.launchDate >= from &&
      view.project.launchDate <= to
        ? view.project.launchDate
        : null,
    posts: postRows.map((row) => ({
      id: row.id,
      title: row.title,
      channel: row.channel,
      status: row.status,
      scheduledAt: row.scheduledAt?.toISOString() ?? null,
      plannedAt: row.plannedAt,
      turn: postTurn({
        status: row.status,
        manual: row.manual,
        publisher: publisher !== null,
        scheduledAt: row.scheduledAt,
      }),
    })),
  };
  if (!isAgent(ctx)) return calendar;
  return calendarForAgent(calendar, { titleBy, gateFiles: gateFilesOf(gates) });
}

/**
 * Which gates a view shows under its filters: none that is removed; none
 * while a label, owner, epic or text filter is set, as a gate has none of those (an epic
 * holds cards only); those of the
 * Milestone filter's milestone; and those whose `due` fits the Due filter, as a card's does.
 */
function gateShown(
  query: PlanViewQuery,
  milestones: readonly MilestoneRow[],
  today: string,
): (gate: GateRow) => boolean {
  const milestoneId =
    query.milestone === undefined
      ? undefined
      : (milestones.find((one) => one.key === query.milestone)?.id ?? 'none');
  return (gate) =>
    gate.removedAt === null &&
    query.label === undefined &&
    query.owner === undefined &&
    query.q === undefined &&
    query.epic === undefined &&
    (milestoneId === undefined || gate.milestoneId === milestoneId) &&
    (query.due === undefined || gateDueMatches(query.due, gate, today));
}

const gateFilesOf = (gates: readonly GateRow[]) =>
  new Map(gates.map((gate) => [gate.id, gate.sourceFile]));

/**
 * `GET .../projects/:p/timeline`, under `card.read`: the milestones in date
 * order with their progress, and what belongs to each and to none.
 */
export async function getTimeline(
  ctx: ServiceContext,
  slug: string,
  address: string,
  query: PlanViewQuery,
) {
  const view = await openView(ctx, slug, address);
  const filter = await boardFilterOf(view.repos, view.project, query, view.today);
  const readsBuilds = can(ctx.caller.principal, 'build.read', {
    workspaceId: view.workspace.id,
    projectId: view.project.id,
  }).allowed;
  const [rows, allCards, gateRows, buildRows, milestones] = await Promise.all([
    view.repos.cards.listLive(view.project.id, filter),
    view.repos.cards.listLive(view.project.id),
    readsGates(ctx, view.workspace, view.project)
      ? view.repos.gates.list([view.project.id])
      : Promise.resolve([] as GateRow[]),
    readsBuilds ? view.repos.builds.list([view.project.id], {}) : Promise.resolve([]),
    view.repos.milestones.list(view.project.id),
  ]);
  const { cards, titleBy } = await planCardsOf(view, rows);
  // Gates only for a caller who reads them, their files included. The progress
  // and the files count every live gate; the lists show those the filters keep.
  const liveGates = gateRows.filter((gate) => gate.removedAt === null);
  const gates = planGatesOf(view, liveGates.filter(gateShown(query, milestones, view.today)));
  const timeline: Timeline = {
    today: view.today,
    launchDate: view.project.launchDate,
    milestones: milestones
      .filter((one) => query.milestone === undefined || one.key === query.milestone)
      .map((one) => {
        const naming = liveGates.filter((gate) => gate.milestoneId === one.id);
        const progress = milestoneProgress(
          allCards.filter((card) => card.milestoneId === one.id),
          naming,
        );
        return {
          id: one.id,
          key: one.key,
          name: one.name,
          on: one.on,
          description: one.description,
          launch: view.project.launchMilestoneId === one.id,
          progress,
          pastItsDate: pastItsDate(one.on, progress, view.today),
          cards: cards.filter((card) => card.milestoneId === one.id),
          gates: gates.filter((gate) => gate.milestoneId === one.id),
          builds: buildRows
            .filter((build) => build.milestoneId === one.id)
            .map((build) => ({
              id: build.id,
              key: build.key,
              title: build.title,
              milestoneId: build.milestoneId,
              archivedAt: build.archivedAt?.toISOString() ?? null,
            })),
          gateFiles: [...new Set(naming.map((gate) => gate.sourceFile))].sort(),
        };
      }),
    none: {
      cards: cards.filter((card) => card.milestoneId === null),
      gates: gates.filter((gate) => gate.milestoneId === null),
    },
  };
  if (!isAgent(ctx)) return timeline;
  return timelineForAgent(timeline, { titleBy, gateFiles: gateFilesOf(liveGates) });
}

/**
 * `GET .../projects/:p/gantt`, under `card.read`, while the Gantt is on: the cards
 * with both dates and the start not after the due date, by start then rank, with which
 * open blockers each starts before; and the open cards that are not on the chart.
 */
export async function getGantt(
  ctx: ServiceContext,
  slug: string,
  address: string,
  query: PlanViewQuery,
) {
  const view = await openView(ctx, slug, address);
  requireFeature(view.workspace, 'gantt');
  const { from, to } = rangeOf(query, addDays(view.today, -7), 56, GANTT_DAYS_MAX);
  const filter = await boardFilterOf(view.repos, view.project, query, view.today);
  const [rows, all] = await Promise.all([
    view.repos.cards.listLive(view.project.id, filter),
    view.repos.cards.listLive(view.project.id),
  ]);
  const { cards, titleBy } = await planCardsOf(view, rows);
  const byId = new Map(rows.map((row) => [row.id, row]));
  // Blockers are looked up among every live card: a filter that hides a blocker does not
  // hide that the card starts before it is due.
  const everyCard = new Map(all.map((row) => [row.id, row]));
  const keyOf = (id: string) => {
    const row = everyCard.get(id);
    return row ? `${view.project.key}-${row.number}` : null;
  };
  const charted: Gantt['rows'] = [];
  const notOnChart: PlanCard[] = [];
  for (const card of cards) {
    const row = byId.get(card.id)!;
    const dated = card.startOn !== null && card.dueOn !== null && card.startOn <= card.dueOn;
    if (!dated) {
      if (row.doneAt === null) notOnChart.push(card);
      continue;
    }
    if (card.dueOn! < from || card.startOn! > to) continue;
    // On the blocker's due day itself counts: the blocker may take all of that day.
    const startsBeforeDue = card.blockedBy
      .map((id) => everyCard.get(id))
      .filter(
        (blocker): blocker is CardRow =>
          blocker !== undefined &&
          blocker.doneAt === null &&
          blocker.dueOn !== null &&
          card.startOn! <= blocker.dueOn,
      )
      .map((blocker) => keyOf(blocker.id) ?? '');
    charted.push({ ...card, startsBeforeDue });
  }
  charted.sort((a, b) => {
    if (a.startOn !== b.startOn) return a.startOn! < b.startOn! ? -1 : 1;
    const ra = byId.get(a.id)!.rank;
    const rb = byId.get(b.id)!.rank;
    return ra < rb ? -1 : ra > rb ? 1 : 0;
  });
  const gantt: Gantt = { today: view.today, from, to, rows: charted, notOnChart };
  if (!isAgent(ctx)) return gantt;
  return ganttForAgent(gantt, { titleBy, gateFiles: new Map() });
}
