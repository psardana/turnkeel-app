import { randomUUID } from 'node:crypto';
import type { AuthorMarker, BoardView, LabelColour, Ref, ViewQuery } from '@turnkeel/protocol';
import { and, asc, desc, eq, gte, inArray, isNull, lte, or, sql, type SQL } from 'drizzle-orm';
import type { Executor } from '../database.js';
import {
  created,
  updated,
  type ChecklistItemRow,
  type LabelRow,
  type MilestoneRow,
  type RecurrenceRuleRow,
  type SavedViewRow,
  type Stamp,
  type TimeEntryRow,
} from '../rows.js';
import {
  builds,
  checklistItems,
  gates,
  labels,
  milestones,
  recurrenceRules,
  savedViews,
  timeEntries,
  type RecurrenceTemplateValue,
} from '../schema/index.js';
import type { WorkspaceScope } from '../scope.js';

/*
 * The tables of planning. Each repository is scoped to one
 * workspace, as every other is.
 */

export interface NewMilestone {
  projectId: string;
  key: string;
  name: string;
  on: string;
  description: string | null;
}

export type MilestonePatch = Partial<Omit<NewMilestone, 'projectId'>>;

export function milestonesRepository(executor: Executor, scope: WorkspaceScope) {
  const inWorkspace = eq(milestones.workspaceId, scope.workspaceId);
  return {
    async get(id: string): Promise<MilestoneRow | null> {
      const rows = await executor
        .select()
        .from(milestones)
        .where(and(inWorkspace, eq(milestones.id, id)));
      return rows[0] ?? null;
    },
    /** A milestone that is not removed, by its key in a project. */
    async findByKey(projectId: string, key: string): Promise<MilestoneRow | null> {
      const rows = await executor
        .select()
        .from(milestones)
        .where(
          and(
            inWorkspace,
            eq(milestones.projectId, projectId),
            eq(milestones.key, key.toLowerCase()),
            isNull(milestones.removedAt),
          ),
        );
      return rows[0] ?? null;
    },
    /** A milestone that is not removed, by its name without regard to case. */
    async findByName(projectId: string, name: string): Promise<MilestoneRow | null> {
      const rows = await executor
        .select()
        .from(milestones)
        .where(
          and(
            inWorkspace,
            eq(milestones.projectId, projectId),
            sql`lower(${milestones.name}) = ${name.toLowerCase()}`,
            isNull(milestones.removedAt),
          ),
        );
      return rows[0] ?? null;
    },
    /** A project's milestones by date, then key; removed ones only when asked. */
    async list(projectId: string, options: { removed?: boolean } = {}): Promise<MilestoneRow[]> {
      return executor
        .select()
        .from(milestones)
        .where(
          and(
            inWorkspace,
            eq(milestones.projectId, projectId),
            options.removed ? undefined : isNull(milestones.removedAt),
          ),
        )
        .orderBy(asc(milestones.on), asc(milestones.key));
    },
    async getMany(ids: readonly string[]): Promise<MilestoneRow[]> {
      if (ids.length === 0) return [];
      return executor
        .select()
        .from(milestones)
        .where(and(inWorkspace, inArray(milestones.id, [...ids])));
    },
    async create(input: NewMilestone, stamp: Stamp): Promise<MilestoneRow> {
      const rows = await executor
        .insert(milestones)
        .values({ ...input, id: randomUUID(), workspaceId: scope.workspaceId, ...created(stamp) })
        .returning();
      return rows[0]!;
    },
    async update(id: string, patch: MilestonePatch, stamp: Stamp): Promise<MilestoneRow | null> {
      const rows = await executor
        .update(milestones)
        .set({ ...patch, ...updated(stamp) })
        .where(and(inWorkspace, eq(milestones.id, id)))
        .returning();
      return rows[0] ?? null;
    },
    async remove(id: string, stamp: Stamp): Promise<MilestoneRow | null> {
      const rows = await executor
        .update(milestones)
        .set({ removedAt: stamp.at ?? new Date(), ...updated(stamp) })
        .where(and(inWorkspace, eq(milestones.id, id)))
        .returning();
      return rows[0] ?? null;
    },
    /** The gates of its project that name a milestone and are not removed. */
    async gatesNaming(projectId: string, milestoneId: string) {
      return executor
        .select({ id: gates.id, key: gates.key, sourceFile: gates.sourceFile })
        .from(gates)
        .where(
          and(
            eq(gates.workspaceId, scope.workspaceId),
            eq(gates.projectId, projectId),
            eq(gates.milestoneId, milestoneId),
            isNull(gates.removedAt),
          ),
        )
        .orderBy(asc(gates.sourceFile), asc(gates.key));
    },
    /** Takes a milestone off every build of its project that names it. */
    async clearFromBuilds(projectId: string, milestoneId: string): Promise<string[]> {
      const rows = await executor
        .update(builds)
        .set({ milestoneId: null })
        .where(
          and(
            eq(builds.workspaceId, scope.workspaceId),
            eq(builds.projectId, projectId),
            eq(builds.milestoneId, milestoneId),
          ),
        )
        .returning({ id: builds.id });
      return rows.map((row) => row.id);
    },
    /** Takes a removed gate's milestone off it, so that the milestone can go. */
    async clearFromRemovedGates(projectId: string, milestoneId: string): Promise<void> {
      await executor
        .update(gates)
        .set({ milestoneId: null })
        .where(
          and(
            eq(gates.workspaceId, scope.workspaceId),
            eq(gates.projectId, projectId),
            eq(gates.milestoneId, milestoneId),
          ),
        );
    },
  };
}

export function labelsRepository(executor: Executor, scope: WorkspaceScope) {
  const inWorkspace = eq(labels.workspaceId, scope.workspaceId);
  return {
    async get(id: string): Promise<LabelRow | null> {
      const rows = await executor
        .select()
        .from(labels)
        .where(and(inWorkspace, eq(labels.id, id)));
      return rows[0] ?? null;
    },
    async findByName(projectId: string, name: string): Promise<LabelRow | null> {
      const rows = await executor
        .select()
        .from(labels)
        .where(
          and(
            inWorkspace,
            eq(labels.projectId, projectId),
            sql`lower(${labels.name}) = ${name.toLowerCase()}`,
            isNull(labels.removedAt),
          ),
        );
      return rows[0] ?? null;
    },
    /** A project's labels by name; removed ones only when asked. */
    async list(projectId: string, options: { removed?: boolean } = {}): Promise<LabelRow[]> {
      return executor
        .select()
        .from(labels)
        .where(
          and(
            inWorkspace,
            eq(labels.projectId, projectId),
            options.removed ? undefined : isNull(labels.removedAt),
          ),
        )
        .orderBy(sql`lower(${labels.name})`, asc(labels.id));
    },
    async getMany(ids: readonly string[]): Promise<LabelRow[]> {
      if (ids.length === 0) return [];
      return executor
        .select()
        .from(labels)
        .where(and(inWorkspace, inArray(labels.id, [...ids])));
    },
    async create(
      input: { projectId: string; name: string; colour: LabelColour },
      stamp: Stamp,
    ): Promise<LabelRow> {
      const rows = await executor
        .insert(labels)
        .values({ ...input, id: randomUUID(), workspaceId: scope.workspaceId, ...created(stamp) })
        .returning();
      return rows[0]!;
    },
    async update(
      id: string,
      patch: { name?: string; colour?: LabelColour },
      stamp: Stamp,
    ): Promise<LabelRow | null> {
      const rows = await executor
        .update(labels)
        .set({ ...patch, ...updated(stamp) })
        .where(and(inWorkspace, eq(labels.id, id)))
        .returning();
      return rows[0] ?? null;
    },
    async remove(id: string, stamp: Stamp): Promise<LabelRow | null> {
      const rows = await executor
        .update(labels)
        .set({ removedAt: stamp.at ?? new Date(), ...updated(stamp) })
        .where(and(inWorkspace, eq(labels.id, id)))
        .returning();
      return rows[0] ?? null;
    },
  };
}

export interface NewChecklistItem {
  cardId: string;
  text: string;
  rank: string;
  textBy: AuthorMarker;
}

export interface ChecklistItemPatch {
  text?: string;
  textBy?: AuthorMarker;
  rank?: string;
  done?: { by: Ref; at: Date } | null;
}

export function checklistRepository(executor: Executor, scope: WorkspaceScope) {
  const inWorkspace = eq(checklistItems.workspaceId, scope.workspaceId);
  return {
    async get(id: string): Promise<ChecklistItemRow | null> {
      const rows = await executor
        .select()
        .from(checklistItems)
        .where(and(inWorkspace, eq(checklistItems.id, id)));
      return rows[0] ?? null;
    },
    /** A card's items in order. Ranks compare by character code, as a card's do. */
    async listForCard(cardId: string): Promise<ChecklistItemRow[]> {
      return executor
        .select()
        .from(checklistItems)
        .where(and(inWorkspace, eq(checklistItems.cardId, cardId)))
        .orderBy(sql`${checklistItems.rank} collate "C"`, asc(checklistItems.id));
    },
    /** How many items each card has, and how many are ticked. */
    async countsFor(
      cardIds: readonly string[],
    ): Promise<Map<string, { done: number; total: number }>> {
      if (cardIds.length === 0) return new Map();
      const rows = await executor
        .select({
          cardId: checklistItems.cardId,
          total: sql<number>`count(*)::int`,
          done: sql<number>`count(*) filter (where ${checklistItems.done})::int`,
        })
        .from(checklistItems)
        .where(and(inWorkspace, inArray(checklistItems.cardId, [...cardIds])))
        .groupBy(checklistItems.cardId);
      return new Map(rows.map((row) => [row.cardId, { done: row.done, total: row.total }]));
    },
    async create(items: readonly NewChecklistItem[], stamp: Stamp): Promise<ChecklistItemRow[]> {
      if (items.length === 0) return [];
      return executor
        .insert(checklistItems)
        .values(
          items.map((item) => ({
            ...item,
            id: randomUUID(),
            workspaceId: scope.workspaceId,
            ...created(stamp),
          })),
        )
        .returning();
    },
    async update(
      id: string,
      patch: ChecklistItemPatch,
      stamp: Stamp,
    ): Promise<ChecklistItemRow | null> {
      const values: Partial<typeof checklistItems.$inferInsert> = {};
      if (patch.text !== undefined) values.text = patch.text;
      if (patch.textBy !== undefined) values.textBy = patch.textBy;
      if (patch.rank !== undefined) values.rank = patch.rank;
      if (patch.done !== undefined) {
        values.done = patch.done !== null;
        values.doneByKind = patch.done?.by.kind ?? null;
        values.doneById = patch.done?.by.id ?? null;
        values.doneAt = patch.done?.at ?? null;
      }
      const rows = await executor
        .update(checklistItems)
        .set({ ...values, ...updated(stamp) })
        .where(and(inWorkspace, eq(checklistItems.id, id)))
        .returning();
      return rows[0] ?? null;
    },
    async delete(id: string): Promise<void> {
      await executor.delete(checklistItems).where(and(inWorkspace, eq(checklistItems.id, id)));
    },
  };
}

export interface NewSavedView {
  projectId: string;
  ownerUserId: string;
  name: string;
  shared: boolean;
  view: BoardView;
  query: ViewQuery;
}

export function savedViewsRepository(executor: Executor, scope: WorkspaceScope) {
  const inWorkspace = eq(savedViews.workspaceId, scope.workspaceId);
  return {
    async get(id: string): Promise<SavedViewRow | null> {
      const rows = await executor
        .select()
        .from(savedViews)
        .where(and(inWorkspace, eq(savedViews.id, id)));
      return rows[0] ?? null;
    },
    /** A person's own views of a project and the project's shared ones, by name. */
    async listFor(projectId: string, userId: string): Promise<SavedViewRow[]> {
      return executor
        .select()
        .from(savedViews)
        .where(
          and(
            inWorkspace,
            eq(savedViews.projectId, projectId),
            or(eq(savedViews.ownerUserId, userId), eq(savedViews.shared, true)),
          ),
        )
        .orderBy(sql`lower(${savedViews.name})`, asc(savedViews.id));
    },
    async countOwn(projectId: string, userId: string): Promise<number> {
      const rows = await executor
        .select({ count: sql<number>`count(*)::int` })
        .from(savedViews)
        .where(
          and(inWorkspace, eq(savedViews.projectId, projectId), eq(savedViews.ownerUserId, userId)),
        );
      return rows[0]?.count ?? 0;
    },
    async findByName(
      projectId: string,
      userId: string,
      name: string,
    ): Promise<SavedViewRow | null> {
      const rows = await executor
        .select()
        .from(savedViews)
        .where(
          and(
            inWorkspace,
            eq(savedViews.projectId, projectId),
            eq(savedViews.ownerUserId, userId),
            sql`lower(${savedViews.name}) = ${name.toLowerCase()}`,
          ),
        );
      return rows[0] ?? null;
    },
    async create(input: NewSavedView, stamp: Stamp): Promise<SavedViewRow> {
      const rows = await executor
        .insert(savedViews)
        .values({ ...input, id: randomUUID(), workspaceId: scope.workspaceId, ...created(stamp) })
        .returning();
      return rows[0]!;
    },
    async update(
      id: string,
      patch: Partial<Omit<NewSavedView, 'projectId' | 'ownerUserId'>>,
      stamp: Stamp,
    ): Promise<SavedViewRow | null> {
      const rows = await executor
        .update(savedViews)
        .set({ ...patch, ...updated(stamp) })
        .where(and(inWorkspace, eq(savedViews.id, id)))
        .returning();
      return rows[0] ?? null;
    },
    async delete(id: string): Promise<void> {
      await executor.delete(savedViews).where(and(inWorkspace, eq(savedViews.id, id)));
    },
  };
}

export interface NewRecurrenceRule {
  projectId: string;
  template: RecurrenceTemplateValue;
  every: number;
  unit: 'day' | 'week' | 'month';
  weekdays: number[];
  monthDay: number | null;
  startsOn: string;
  dueAfterDays: number;
  textBy: 'user' | 'outside';
}

export type RecurrenceRulePatch = Partial<Omit<NewRecurrenceRule, 'projectId'>> & {
  nextOn?: string | null;
  lastCardId?: string | null;
  pausedAt?: Date | null;
  removedAt?: Date | null;
};

export function recurrenceRulesRepository(executor: Executor, scope: WorkspaceScope) {
  const inWorkspace = eq(recurrenceRules.workspaceId, scope.workspaceId);
  return {
    async get(id: string): Promise<RecurrenceRuleRow | null> {
      const rows = await executor
        .select()
        .from(recurrenceRules)
        .where(and(inWorkspace, eq(recurrenceRules.id, id)));
      return rows[0] ?? null;
    },
    /** A project's rules that are not removed, oldest first. */
    async list(projectId: string): Promise<RecurrenceRuleRow[]> {
      return executor
        .select()
        .from(recurrenceRules)
        .where(
          and(
            inWorkspace,
            eq(recurrenceRules.projectId, projectId),
            isNull(recurrenceRules.removedAt),
          ),
        )
        .orderBy(asc(recurrenceRules.createdAt), asc(recurrenceRules.id));
    },
    /** The rules the job looks at: neither paused nor removed, in every project of the workspace. */
    async listLive(): Promise<RecurrenceRuleRow[]> {
      return executor
        .select()
        .from(recurrenceRules)
        .where(
          and(inWorkspace, isNull(recurrenceRules.removedAt), isNull(recurrenceRules.pausedAt)),
        )
        .orderBy(asc(recurrenceRules.createdAt), asc(recurrenceRules.id));
    },
    /** The rule again, its row locked until the transaction ends, so that two runs make one card. */
    async lock(id: string): Promise<RecurrenceRuleRow | null> {
      const rows = await executor
        .select()
        .from(recurrenceRules)
        .where(and(inWorkspace, eq(recurrenceRules.id, id)))
        .for('update');
      return rows[0] ?? null;
    },
    async create(input: NewRecurrenceRule, stamp: Stamp): Promise<RecurrenceRuleRow> {
      const rows = await executor
        .insert(recurrenceRules)
        .values({ ...input, id: randomUUID(), workspaceId: scope.workspaceId, ...created(stamp) })
        .returning();
      return rows[0]!;
    },
    async update(
      id: string,
      patch: RecurrenceRulePatch,
      stamp: Stamp | null,
    ): Promise<RecurrenceRuleRow | null> {
      const rows = await executor
        .update(recurrenceRules)
        .set({ ...patch, ...(stamp === null ? {} : updated(stamp)) })
        .where(and(inWorkspace, eq(recurrenceRules.id, id)))
        .returning();
      return rows[0] ?? null;
    },
    /** Takes a label off the templates of a project's rules. */
    async removeLabel(projectId: string, labelId: string): Promise<void> {
      await executor
        .update(recurrenceRules)
        .set({
          template: sql`jsonb_set(${recurrenceRules.template}, '{labelIds}', coalesce((select jsonb_agg(value) from jsonb_array_elements(${recurrenceRules.template}->'labelIds') as value where value <> to_jsonb(${labelId}::text)), '[]'::jsonb))`,
        })
        .where(
          and(
            inWorkspace,
            eq(recurrenceRules.projectId, projectId),
            sql`${recurrenceRules.template}->'labelIds' ? ${labelId}`,
          ),
        );
    },
    /** Takes a milestone off the templates of a project's rules. */
    async clearMilestone(projectId: string, milestoneId: string): Promise<void> {
      await executor
        .update(recurrenceRules)
        .set({
          template: sql`jsonb_set(${recurrenceRules.template}, '{milestoneId}', 'null'::jsonb)`,
        })
        .where(
          and(
            inWorkspace,
            eq(recurrenceRules.projectId, projectId),
            sql`${recurrenceRules.template}->>'milestoneId' = ${milestoneId}`,
          ),
        );
    },
  };
}

export interface NewTimeEntry {
  projectId: string;
  cardId: string;
  userId: string;
  on: string;
  minutes: number;
  note: string | null;
}

export function timeEntriesRepository(executor: Executor, scope: WorkspaceScope) {
  const inWorkspace = eq(timeEntries.workspaceId, scope.workspaceId);
  return {
    async get(id: string): Promise<TimeEntryRow | null> {
      const rows = await executor
        .select()
        .from(timeEntries)
        .where(and(inWorkspace, eq(timeEntries.id, id)));
      return rows[0] ?? null;
    },
    /** A card's entries, newest first: everyone's, or one person's. */
    async listForCard(cardId: string, userId?: string): Promise<TimeEntryRow[]> {
      return executor
        .select()
        .from(timeEntries)
        .where(
          and(
            inWorkspace,
            eq(timeEntries.cardId, cardId),
            userId === undefined ? undefined : eq(timeEntries.userId, userId),
          ),
        )
        .orderBy(desc(timeEntries.on), desc(timeEntries.createdAt), desc(timeEntries.id));
    },
    /** A project's entries between two dates, everyone's or one person's: what the totals add up. */
    async listForProject(
      projectId: string,
      options: { from?: string; to?: string; userId?: string },
    ): Promise<TimeEntryRow[]> {
      const conditions: (SQL | undefined)[] = [inWorkspace, eq(timeEntries.projectId, projectId)];
      if (options.from !== undefined) conditions.push(gte(timeEntries.on, options.from));
      if (options.to !== undefined) conditions.push(lte(timeEntries.on, options.to));
      if (options.userId !== undefined) conditions.push(eq(timeEntries.userId, options.userId));
      return executor
        .select()
        .from(timeEntries)
        .where(and(...conditions))
        .orderBy(asc(timeEntries.on), asc(timeEntries.id));
    },
    async create(input: NewTimeEntry, stamp: Stamp): Promise<TimeEntryRow> {
      const rows = await executor
        .insert(timeEntries)
        .values({ ...input, id: randomUUID(), workspaceId: scope.workspaceId, ...created(stamp) })
        .returning();
      return rows[0]!;
    },
    async update(
      id: string,
      patch: { on?: string; minutes?: number; note?: string | null },
      stamp: Stamp,
    ): Promise<TimeEntryRow | null> {
      const rows = await executor
        .update(timeEntries)
        .set({ ...patch, ...updated(stamp) })
        .where(and(inWorkspace, eq(timeEntries.id, id)))
        .returning();
      return rows[0] ?? null;
    },
    async delete(id: string): Promise<void> {
      await executor.delete(timeEntries).where(and(inWorkspace, eq(timeEntries.id, id)));
    },
  };
}
