import { randomUUID } from 'node:crypto';
import {
  agentCanHoldCard,
  can,
  dayIn,
  addDays,
  recurrenceStep,
  systemPrincipal,
  type LastCardOfRule,
  type RuleOfDates,
} from '@turnkeel/core';
import {
  toCard,
  workspacesWithLiveRules,
  type CardRow,
  type Database,
  type ProjectRow,
  type RecurrenceRuleRow,
  type RecurrenceTemplateValue,
  type Repositories,
  type Transaction,
  type WorkspaceRow,
} from '@turnkeel/db';
import {
  HUMAN_TEXT_NOTICE,
  PROJECT_RULES_MAX,
  SYSTEM_PRINCIPAL_ID,
  type CreateRecurrenceRequest,
  type RecurrenceList,
  type RecurrenceRule,
  type RecurrenceRuleFields,
  type RecurrenceTemplateInput,
  type UpdateRecurrenceRequest,
} from '@turnkeel/protocol';
import { HttpError, notFound } from '../http/errors.js';
import type { Logger } from '../log.js';
import { messages } from '../messages.js';
import { authorize, openProject, openWorkspace, reposOf } from './access.js';
import { addChecklistTexts, liveProject, rankAtEnd } from './cards.js';
import { appendEvent, stampOf, type ServiceContext } from './context.js';
import { loadDirectory, type Directory } from './directory.js';
import { openPlace } from './places.js';
import { requireFeature, resolveLabels, workspaceDay } from './plan-refs.js';
import { recurrenceRuleForAgent } from './present-planning.js';
import { liveWorkspace } from './workspaces.js';

/*
 * Recurring cards, while the workspace's `recurring` switch is on.
 * Only a person with `recurrence.write` makes, changes, pauses, resumes and removes a
 * rule; the job `recurrence.make-cards` makes its cards, as the system.
 */

function ruleOfDates(row: RecurrenceRuleRow): RuleOfDates {
  return {
    every: row.every,
    unit: row.unit,
    weekdays: row.weekdays,
    monthDay: row.monthDay,
    startsOn: row.startsOn,
  };
}

/** The card a rule made last, as `recurrenceStep` reads it, by the workspace's days. */
function lastCardOf(row: CardRow | null, timeZone: string): LastCardOfRule | null {
  if (row === null) return null;
  const closedAt = row.doneAt ?? row.archivedAt ?? null;
  return {
    open: row.doneAt === null && row.archivedAt === null,
    closedOn: closedAt === null ? null : dayIn(closedAt, timeZone),
  };
}

/**
 * The date of a rule's next card, as the job will work it out on its next run: the stored
 * `nextOn`, or, while that is empty because the rule is new, was edited or resumed, or its
 * last card was just closed, the same step worked out now. Null
 * while the last card is open, and for a paused or removed rule.
 */
function nextOnOf(row: RecurrenceRuleRow, last: LastCardOfRule | null, today: string) {
  if (row.pausedAt !== null || row.removedAt !== null) return row.nextOn;
  const step = recurrenceStep({ rule: ruleOfDates(row), nextOn: row.nextOn, last, today });
  return step.make ? today : step.nextOn;
}

async function toRule(
  repos: Repositories,
  workspace: WorkspaceRow,
  project: ProjectRow,
  row: RecurrenceRuleRow,
  directory: Directory,
): Promise<RecurrenceRule> {
  const last = row.lastCardId === null ? null : await repos.cards.get(row.lastCardId);
  const owner = row.template.owner;
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    projectId: row.projectId,
    template: row.template,
    every: row.every,
    unit: row.unit,
    weekdays: row.weekdays,
    monthDay: row.monthDay,
    startsOn: row.startsOn,
    dueAfterDays: row.dueAfterDays,
    nextOn: nextOnOf(row, lastCardOf(last, workspace.timeZone), workspaceDay(workspace)),
    lastCardId: row.lastCardId,
    lastCard:
      last === null
        ? null
        : {
            id: last.id,
            key: `${project.key}-${last.number}`,
            open: last.doneAt === null && last.archivedAt === null,
          },
    pausedAt: row.pausedAt?.toISOString() ?? null,
    removedAt: row.removedAt?.toISOString() ?? null,
    textBy: row.textBy,
    ownerGone: owner !== null && !(await canHold(repos, directory, project, owner)),
    createdAt: row.createdAt.toISOString(),
    createdBy: { kind: row.createdByKind, id: row.createdById },
    updatedAt: row.updatedAt.toISOString(),
    updatedBy: { kind: row.updatedByKind, id: row.updatedById },
  };
}

/** Whether a template's owner can still hold a card of the project. */
async function canHold(
  repos: Repositories,
  directory: Directory,
  project: ProjectRow,
  owner: { kind: string; id: string },
): Promise<boolean> {
  switch (owner.kind) {
    case 'user':
      return directory.people.has(owner.id) && directory.readsCards(owner.id, project.id);
    case 'agent': {
      const agent = directory.agents.find((one) => one.id === owner.id);
      if (!agent || agent.disabledAt !== null) return false;
      const tokens = await repos.agentTokens.list();
      return agentCanHoldCard(
        agent,
        tokens,
        { workspaceId: project.workspaceId, projectId: project.id },
        new Date(),
      );
    }
    case 'party':
      return (await repos.parties.get(owner.id)) !== null;
    default:
      return false;
  }
}

/** `GET .../projects/:p/recurring`, under `card.read`, while recurring cards are on. */
export async function listRules(ctx: ServiceContext, slug: string, address: string) {
  const workspace = await openWorkspace(ctx, slug);
  const project = await openProject(ctx, workspace, address, 'card.read');
  await authorize(ctx, 'card.read', { workspaceId: workspace.id, projectId: project.id });
  requireFeature(workspace, 'recurring');
  const repos = reposOf(ctx.db, workspace.id);
  const directory = await loadDirectory(ctx.db, workspace.id);
  const rows = await repos.recurrenceRules.list(project.id);
  const items = await Promise.all(
    rows.map((row) => toRule(repos, workspace, project, row, directory)),
  );
  if (ctx.caller.principal.kind !== 'agent') return { items } satisfies RecurrenceList;
  return { items: items.map(recurrenceRuleForAgent), notice: HUMAN_TEXT_NOTICE };
}

function ruleColumns(rule: RecurrenceRuleFields) {
  return {
    every: rule.every,
    unit: rule.unit,
    weekdays: rule.unit === 'week' ? [...new Set(rule.weekdays ?? [])].sort() : [],
    monthDay: rule.unit === 'month' ? (rule.monthDay ?? null) : null,
    startsOn: rule.startsOn,
    dueAfterDays: rule.dueAfterDays,
  };
}

async function templateOf(
  repos: Repositories,
  project: ProjectRow,
  input: RecurrenceTemplateInput,
): Promise<RecurrenceTemplateValue> {
  const labels = await resolveLabels(repos, project, input.labelIds);
  let milestoneId: string | null = null;
  if (input.milestoneId !== null) {
    const milestone = await repos.milestones.get(input.milestoneId.toLowerCase());
    if (!milestone || milestone.projectId !== project.id || milestone.removedAt !== null) {
      throw new HttpError(
        'unknown_milestone',
        messages.planning.unknownMilestone(input.milestoneId),
        'R74',
      );
    }
    milestoneId = milestone.id;
  }
  return {
    title: input.title,
    body: input.body,
    owner:
      input.owner === null ? null : { kind: input.owner.kind, id: input.owner.id.toLowerCase() },
    priority: input.priority,
    area: input.area,
    labelIds: labels.map((label) => label.id),
    milestoneId,
    checklist: input.checklist,
  };
}

/**
 * `POST .../projects/:p/recurring`, under `recurrence.write`, a person's. `fromCard`
 * makes the template from the card: its title, body, owner, priority, area, labels,
 * milestone and the texts of its checklist. Appends `recurrence.changed`.
 */
export async function createRule(
  ctx: ServiceContext,
  slug: string,
  address: string,
  input: CreateRecurrenceRequest,
) {
  const workspace = await openWorkspace(ctx, slug);
  const opened = await openProject(ctx, workspace, address, 'recurrence.write');
  await authorize(ctx, 'recurrence.write', { workspaceId: workspace.id, projectId: opened.id });
  requireFeature(workspace, 'recurring');
  return ctx.db.transaction(async (tx) => {
    const repos = reposOf(tx, workspace.id);
    await repos.workspace.lock();
    await liveWorkspace(await repos.workspace.get());
    const project = await liveProject(repos, opened.id);
    if ((await repos.recurrenceRules.list(project.id)).length >= PROJECT_RULES_MAX) {
      throw new HttpError('unprocessable', messages.planning.tooManyRules(PROJECT_RULES_MAX));
    }
    let template: RecurrenceTemplateValue;
    let textBy: 'user' | 'outside' = 'user';
    if (input.fromCard !== undefined) {
      const card = await repos.cards.get(input.fromCard.toLowerCase());
      if (!card || card.projectId !== project.id) throw notFound();
      if (card.archivedAt !== null) {
        throw new HttpError('card_archived', messages.planning.ruleCardArchived);
      }
      const items = await repos.checklist.listForCard(card.id);
      template = {
        title: card.title,
        body: card.body,
        owner:
          card.ownerKind === null || card.ownerId === null
            ? null
            : { kind: card.ownerKind, id: card.ownerId },
        priority: card.priority,
        area: card.area,
        labelIds: card.labelIds,
        milestoneId: card.milestoneId,
        checklist: items.map((item) => item.text),
      };
      // R78: the text keeps `outside` when any of the card's text came from outside, an
      // item of its checklist included; never agent.
      if (
        card.titleBy === 'outside' ||
        card.bodyBy === 'outside' ||
        items.some((item) => item.textBy === 'outside')
      ) {
        textBy = 'outside';
      }
    } else {
      template = await templateOf(repos, project, input.template!);
    }
    const row = await repos.recurrenceRules.create(
      { projectId: project.id, template, ...ruleColumns(input.rule), textBy },
      stampOf(ctx),
    );
    await appendEvent(ctx, repos, {
      type: 'recurrence.changed',
      subject: { type: 'recurrence_rule', id: row.id },
      projectId: project.id,
      data: {
        change: 'created',
        title: template.title,
        ...ruleColumns(input.rule),
        ...(input.fromCard === undefined ? {} : { fromCard: input.fromCard.toLowerCase() }),
      },
    });
    return toRule(repos, workspace, project, row, await loadDirectory(tx, workspace.id));
  });
}

async function openRule(ctx: ServiceContext, idParam: string) {
  const place = await openPlace(ctx, 'recurrence_rule', idParam, 'recurrence.write');
  await authorize(ctx, 'recurrence.write', {
    workspaceId: place.workspace.id,
    projectId: place.projectId ?? '',
  });
  requireFeature(place.workspace, 'recurring');
  return place;
}

/**
 * `PATCH /recurring/:id`: the rule, the template, or `paused`. An edit, and a resume,
 * empty the next date, so that the job works it out again from the rule as it is now.
 */
export async function updateRule(
  ctx: ServiceContext,
  idParam: string,
  input: UpdateRecurrenceRequest,
) {
  const place = await openRule(ctx, idParam);
  return ctx.db.transaction(async (tx) => {
    const repos = reposOf(tx, place.workspace.id);
    await repos.workspace.lock();
    await liveWorkspace(await repos.workspace.get());
    const project = await liveProject(repos, place.projectId ?? '');
    const current = await repos.recurrenceRules.get(place.id);
    if (!current || current.removedAt !== null) throw notFound();
    const patch: Record<string, unknown> = {};
    const changes: Record<string, unknown> = {};
    if (input.rule !== undefined) {
      const columns = ruleColumns(input.rule);
      for (const [field, value] of Object.entries(columns)) {
        const before = current[field as keyof typeof columns];
        if (JSON.stringify(before) !== JSON.stringify(value)) {
          patch[field] = value;
          changes[field] = [before, value];
        }
      }
    }
    if (input.template !== undefined) {
      const template = await templateOf(repos, project, input.template);
      if (JSON.stringify(template) !== JSON.stringify(current.template)) {
        patch.template = template;
        patch.textBy = 'user';
        changes.template = true;
      }
    }
    let resumed = false;
    if (input.paused !== undefined && input.paused !== (current.pausedAt !== null)) {
      patch.pausedAt = input.paused ? new Date() : null;
      changes.change = input.paused ? 'paused' : 'resumed';
      resumed = !input.paused;
    }
    if (Object.keys(patch).length === 0) {
      return toRule(
        repos,
        place.workspace,
        project,
        current,
        await loadDirectory(tx, place.workspace.id),
      );
    }
    if (changes.change === undefined) changes.change = 'changed';
    if (input.rule !== undefined || resumed) patch.nextOn = null;
    const row = await repos.recurrenceRules.update(current.id, patch, stampOf(ctx));
    if (!row) throw notFound();
    await appendEvent(ctx, repos, {
      type: 'recurrence.changed',
      subject: { type: 'recurrence_rule', id: row.id },
      projectId: project.id,
      data: { title: row.template.title, ...changes },
    });
    return toRule(
      repos,
      place.workspace,
      project,
      row,
      await loadDirectory(tx, place.workspace.id),
    );
  });
}

/** `DELETE /recurring/:id`: sets `removedAt`; the cards it made stay. */
export async function removeRule(ctx: ServiceContext, idParam: string) {
  const place = await openRule(ctx, idParam);
  return ctx.db.transaction(async (tx) => {
    const repos = reposOf(tx, place.workspace.id);
    await repos.workspace.lock();
    await liveWorkspace(await repos.workspace.get());
    const project = await liveProject(repos, place.projectId ?? '');
    const current = await repos.recurrenceRules.get(place.id);
    if (!current || current.removedAt !== null) throw notFound();
    const row = await repos.recurrenceRules.update(
      current.id,
      { removedAt: new Date() },
      stampOf(ctx),
    );
    if (!row) throw notFound();
    await appendEvent(ctx, repos, {
      type: 'recurrence.changed',
      subject: { type: 'recurrence_rule', id: row.id },
      projectId: project.id,
      data: { change: 'removed', title: row.template.title },
    });
    return toRule(
      repos,
      place.workspace,
      project,
      row,
      await loadDirectory(tx, place.workspace.id),
    );
  });
}

// --- The job ------------------------------------------------------------------------------

const systemActor = { kind: 'system' as const, id: SYSTEM_PRINCIPAL_ID, name: 'System' };

/**
 * `recurrence.make-cards`: for each rule that is
 * neither paused nor removed, in a project that is not archived and a workspace whose
 * `recurring` switch is on, one run of `recurrenceStep` in the workspace's time zone. A card
 * is made by the system through the checks of `card.create` on shape and holder, with
 * `recurrenceId`, `dueOn` and the template's checklist, keeping the template's author
 * marker. Each rule is one transaction under the workspace's lock, with the rule's row
 * locked, so two runs at once make one card. It calls no outside service.
 */
export async function makeRecurringCards(
  db: Database,
  logger: Logger,
  now: Date = new Date(),
): Promise<number> {
  if (
    !can(systemPrincipal, 'card.create', {
      workspaceId: SYSTEM_PRINCIPAL_ID,
      projectId: SYSTEM_PRINCIPAL_ID,
    }).allowed
  ) {
    return 0;
  }
  let made = 0;
  for (const workspaceId of await workspacesWithLiveRules(db)) {
    const rules = await reposOf(db, workspaceId).recurrenceRules.listLive();
    for (const rule of rules) {
      try {
        const card = await db.transaction(async (tx) => {
          const repos = reposOf(tx, workspaceId);
          await repos.workspace.lock();
          const workspace = await repos.workspace.get();
          if (!workspace || workspace.deletedAt !== null || !workspace.planning.recurring) return 0;
          const current = await repos.recurrenceRules.lock(rule.id);
          if (!current || current.removedAt !== null || current.pausedAt !== null) return 0;
          const project = await repos.projects.get(current.projectId);
          if (!project || project.archivedAt !== null) return 0;
          return runRule(tx, repos, workspace, project, current, now);
        });
        made += card;
      } catch (error) {
        logger.error(messages.log.recurrenceFailed(rule.id), error);
      }
    }
  }
  if (made > 0) logger.info(messages.log.recurrenceMade(made));
  return made;
}

async function runRule(
  tx: Transaction,
  repos: Repositories,
  workspace: WorkspaceRow,
  project: ProjectRow,
  rule: RecurrenceRuleRow,
  now: Date,
): Promise<number> {
  const today = dayIn(now, workspace.timeZone);
  const lastRow = rule.lastCardId === null ? null : await repos.cards.get(rule.lastCardId);
  const last = lastCardOf(lastRow, workspace.timeZone);
  const step = recurrenceStep({ rule: ruleOfDates(rule), nextOn: rule.nextOn, last, today });
  if (!step.make) {
    if (step.nextOn !== rule.nextOn) {
      await repos.recurrenceRules.update(rule.id, { nextOn: step.nextOn }, null);
    }
    return 0;
  }
  const stamp = { by: { kind: 'system' as const, id: SYSTEM_PRINCIPAL_ID }, at: now };
  const { template } = rule;
  // A template's owner who can no longer hold a card gives an unassigned card.
  const holderDirectory = await loadDirectory(tx, workspace.id);
  const owner =
    template.owner !== null && (await canHold(repos, holderDirectory, project, template.owner))
      ? template.owner
      : null;
  const labels = (await repos.labels.getMany(template.labelIds)).filter(
    (label) => label.projectId === project.id && label.removedAt === null,
  );
  const milestone =
    template.milestoneId === null ? null : await repos.milestones.get(template.milestoneId);
  const row = await repos.cards.create(
    {
      projectId: project.id,
      title: template.title,
      body: template.body,
      owner: owner === null ? null : { kind: owner.kind, id: owner.id },
      column: 'todo',
      priority: template.priority,
      rank: await rankAtEnd(repos, project.id),
      area: template.area,
      waitingFor: null,
      blockedBy: [],
      byHand: false,
      links: [],
      titleBy: rule.textBy,
      bodyBy: rule.textBy,
      dueOn: addDays(today, rule.dueAfterDays),
      milestoneId: milestone && milestone.removedAt === null ? milestone.id : null,
      labelIds: labels.map((label) => label.id),
      recurrenceId: rule.id,
    },
    stamp,
  );
  await addChecklistTexts(repos, row.id, template.checklist, rule.textBy, stamp);
  await repos.recurrenceRules.update(rule.id, { lastCardId: row.id, nextOn: null }, null);
  const card = toCard(row, project.key);
  await repos.events.append({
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
      dueOn: card.dueOn,
      labelIds: card.labelIds,
      milestoneId: card.milestoneId,
      checklist: template.checklist,
      recurrenceId: rule.id,
    },
    actor: systemActor,
    via: 'job',
    requestId: randomUUID(),
    at: now,
  });
  return 1;
}
