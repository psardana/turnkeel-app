import { randomUUID } from 'node:crypto';
import { and, asc, count, desc, eq, inArray, isNull, lt, sql } from 'drizzle-orm';
import type { Executor } from '../database.js';
import {
  created,
  updated,
  type AssetDecisionRow,
  type AssetGroupRow,
  type AssetNoteRow,
  type AssetRow,
  type AssetVariantRow,
  type BuildRow,
  type DecisionRow,
  type FeatureRow,
  type FileRow,
  type GateEvidenceRow,
  type GateRow,
  type Stamp,
  type StepMarkRow,
  type StepNoteRow,
  type StepReplyRow,
  type StepRow,
} from '../rows.js';
import {
  assetDecisions,
  assetGroups,
  assetNotes,
  assetVariants,
  assets,
  builds,
  decisions,
  featureSeen,
  features,
  files,
  gateEvidence,
  gates,
  stepMarks,
  stepNotes,
  stepReplies,
  steps,
} from '../schema/index.js';
import type { WorkspaceScope } from '../scope.js';

/*
 * The repositories of files, builds with their features, steps,
 * notes, marks and replies, gates with their evidence, assets with their groups,
 * variants, decisions and notes, and decisions. Every query carries the scope's
 * workspace id. The services hold the rules; these hold the SQL.
 */

type AuditKeys =
  | 'id'
  | 'workspaceId'
  | 'createdAt'
  | 'createdByKind'
  | 'createdById'
  | 'updatedAt'
  | 'updatedByKind'
  | 'updatedById';

export type NewFile = Omit<typeof files.$inferInsert, AuditKeys>;

export function filesRepository(executor: Executor, scope: WorkspaceScope) {
  const inWorkspace = eq(files.workspaceId, scope.workspaceId);
  return {
    async get(id: string): Promise<FileRow | null> {
      const rows = await executor
        .select()
        .from(files)
        .where(and(inWorkspace, eq(files.id, id)));
      return rows[0] ?? null;
    },
    async getMany(ids: readonly string[]): Promise<FileRow[]> {
      if (ids.length === 0) return [];
      return executor
        .select()
        .from(files)
        .where(and(inWorkspace, inArray(files.id, [...ids])));
    },
    /** Declares an upload. `id` may be given, because the storage key holds it. */
    async create(input: NewFile & { id?: string }, stamp: Stamp): Promise<FileRow> {
      const rows = await executor
        .insert(files)
        .values({ id: randomUUID(), ...input, workspaceId: scope.workspaceId, ...created(stamp) })
        .returning();
      return rows[0]!;
    },
    async markReady(
      id: string,
      fields: { width: number | null; height: number | null; readyAt: Date },
      stamp: Stamp,
    ): Promise<FileRow | null> {
      const rows = await executor
        .update(files)
        .set({ ...fields, ...updated(stamp) })
        .where(and(inWorkspace, eq(files.id, id), isNull(files.readyAt)))
        .returning();
      return rows[0] ?? null;
    },
    /** Removes an upload that never completed. It had no event, and this writes none. */
    async removeUnready(id: string): Promise<void> {
      await executor.delete(files).where(and(inWorkspace, eq(files.id, id), isNull(files.readyAt)));
    },
    /** How many uploads one token declared that are not complete. */
    async countUnreadyOfToken(tokenId: string): Promise<number> {
      const rows = await executor
        .select({ n: count() })
        .from(files)
        .where(and(inWorkspace, isNull(files.readyAt), eq(files.uploadedWithToken, tokenId)));
      return Number(rows[0]?.n ?? 0);
    },
    async listUnreadyBefore(before: Date): Promise<FileRow[]> {
      return executor
        .select()
        .from(files)
        .where(and(inWorkspace, isNull(files.readyAt), lt(files.createdAt, before)));
    },
  };
}

export type NewBuild = Omit<typeof builds.$inferInsert, AuditKeys>;
export type BuildPatch = Partial<NewBuild>;

export function buildsRepository(executor: Executor, scope: WorkspaceScope) {
  const inWorkspace = eq(builds.workspaceId, scope.workspaceId);
  return {
    async get(id: string): Promise<BuildRow | null> {
      const rows = await executor
        .select()
        .from(builds)
        .where(and(inWorkspace, eq(builds.id, id)));
      return rows[0] ?? null;
    },
    async findByKey(projectId: string, key: string): Promise<BuildRow | null> {
      const rows = await executor
        .select()
        .from(builds)
        .where(
          and(
            inWorkspace,
            eq(builds.projectId, projectId),
            sql`lower(${builds.key}) = ${key.toLowerCase()}`,
          ),
        );
      return rows[0] ?? null;
    },
    /** The builds of the projects, newest first; archived ones only when asked. */
    async list(
      projectIds: readonly string[],
      options: { archived?: boolean } = {},
    ): Promise<BuildRow[]> {
      if (projectIds.length === 0) return [];
      return executor
        .select()
        .from(builds)
        .where(
          and(
            inWorkspace,
            inArray(builds.projectId, [...projectIds]),
            options.archived ? undefined : isNull(builds.archivedAt),
          ),
        )
        .orderBy(desc(builds.createdAt), desc(builds.id));
    },
    async create(input: NewBuild, stamp: Stamp): Promise<BuildRow> {
      const rows = await executor
        .insert(builds)
        .values({ ...input, id: randomUUID(), workspaceId: scope.workspaceId, ...created(stamp) })
        .returning();
      return rows[0]!;
    },
    async update(id: string, patch: BuildPatch, stamp: Stamp): Promise<BuildRow | null> {
      const rows = await executor
        .update(builds)
        .set({ ...patch, ...updated(stamp) })
        .where(and(inWorkspace, eq(builds.id, id)))
        .returning();
      return rows[0] ?? null;
    },
    /** Moves `agentReadAt` alone: the read of feedback is no edit of the build. */
    async setAgentReadAt(id: string, at: Date): Promise<void> {
      await executor
        .update(builds)
        .set({ agentReadAt: at })
        .where(and(inWorkspace, eq(builds.id, id)));
    },

    // Features and steps
    async features(buildIds: readonly string[]): Promise<FeatureRow[]> {
      if (buildIds.length === 0) return [];
      return executor
        .select()
        .from(features)
        .where(
          and(
            eq(features.workspaceId, scope.workspaceId),
            inArray(features.buildId, [...buildIds]),
          ),
        )
        .orderBy(asc(features.order));
    },
    async getFeature(id: string): Promise<FeatureRow | null> {
      const rows = await executor
        .select()
        .from(features)
        .where(and(eq(features.workspaceId, scope.workspaceId), eq(features.id, id)));
      return rows[0] ?? null;
    },
    async createFeature(
      input: Omit<typeof features.$inferInsert, 'id' | 'workspaceId'>,
    ): Promise<FeatureRow> {
      const rows = await executor
        .insert(features)
        .values({ ...input, id: randomUUID(), workspaceId: scope.workspaceId })
        .returning();
      return rows[0]!;
    },
    async updateFeature(
      id: string,
      patch: Partial<
        Pick<FeatureRow, 'title' | 'summary' | 'order' | 'addedById' | 'askTesters' | 'platform'>
      >,
    ): Promise<void> {
      await executor
        .update(features)
        .set(patch)
        .where(and(eq(features.workspaceId, scope.workspaceId), eq(features.id, id)));
    },
    async steps(buildIds: readonly string[]): Promise<StepRow[]> {
      if (buildIds.length === 0) return [];
      return executor
        .select()
        .from(steps)
        .where(and(eq(steps.workspaceId, scope.workspaceId), inArray(steps.buildId, [...buildIds])))
        .orderBy(asc(steps.n));
    },
    async getStep(id: string): Promise<StepRow | null> {
      const rows = await executor
        .select()
        .from(steps)
        .where(and(eq(steps.workspaceId, scope.workspaceId), eq(steps.id, id)));
      return rows[0] ?? null;
    },
    async createStep(
      input: Omit<typeof steps.$inferInsert, 'id' | 'workspaceId'>,
    ): Promise<StepRow> {
      const rows = await executor
        .insert(steps)
        .values({ ...input, id: randomUUID(), workspaceId: scope.workspaceId })
        .returning();
      return rows[0]!;
    },
    async updateStep(
      id: string,
      patch: Partial<Omit<StepRow, 'id' | 'workspaceId'>>,
    ): Promise<void> {
      await executor
        .update(steps)
        .set(patch)
        .where(and(eq(steps.workspaceId, scope.workspaceId), eq(steps.id, id)));
    },

    // Notes, marks, replies
    async notes(buildIds: readonly string[]): Promise<StepNoteRow[]> {
      if (buildIds.length === 0) return [];
      return executor
        .select()
        .from(stepNotes)
        .where(
          and(
            eq(stepNotes.workspaceId, scope.workspaceId),
            inArray(stepNotes.buildId, [...buildIds]),
          ),
        );
    },
    async marks(buildIds: readonly string[]): Promise<StepMarkRow[]> {
      if (buildIds.length === 0) return [];
      return executor
        .select()
        .from(stepMarks)
        .where(
          and(
            eq(stepMarks.workspaceId, scope.workspaceId),
            inArray(stepMarks.buildId, [...buildIds]),
          ),
        );
    },
    async replies(buildIds: readonly string[]): Promise<StepReplyRow[]> {
      if (buildIds.length === 0) return [];
      return executor
        .select()
        .from(stepReplies)
        .where(
          and(
            eq(stepReplies.workspaceId, scope.workspaceId),
            inArray(stepReplies.buildId, [...buildIds]),
          ),
        )
        .orderBy(asc(stepReplies.at), asc(stepReplies.id));
    },
    async findNote(stepId: string, userId: string): Promise<StepNoteRow | null> {
      const rows = await executor
        .select()
        .from(stepNotes)
        .where(
          and(
            eq(stepNotes.workspaceId, scope.workspaceId),
            eq(stepNotes.stepId, stepId),
            eq(stepNotes.userId, userId),
          ),
        )
        .for('update');
      return rows[0] ?? null;
    },
    /**
     * Writes a person's note on a step. `agentId` and `quote` say an agent wrote it on that
     * person's word (testing:mark); left out, the person wrote it, and an
     * agent's earlier hand is cleared.
     */
    async putNote(
      input: {
        buildId: string;
        stepId: string;
        userId: string;
        text: string;
        at: Date;
        agentId?: string | null;
        quote?: string | null;
      },
      current: StepNoteRow | null,
    ): Promise<StepNoteRow> {
      const by = { agentId: input.agentId ?? null, quote: input.quote ?? null };
      if (current) {
        const rows = await executor
          .update(stepNotes)
          .set({ text: input.text, at: input.at, rev: current.rev + 1, ...by })
          .where(eq(stepNotes.id, current.id))
          .returning();
        return rows[0]!;
      }
      const rows = await executor
        .insert(stepNotes)
        .values({ ...input, ...by, id: randomUUID(), workspaceId: scope.workspaceId, rev: 1 })
        .returning();
      return rows[0]!;
    },
    /** Deletes a person's note: a note saved as white space alone is no note. */
    async deleteNote(noteId: string): Promise<void> {
      await executor
        .delete(stepNotes)
        .where(and(eq(stepNotes.workspaceId, scope.workspaceId), eq(stepNotes.id, noteId)));
    },
    /**
     * Sets a person's done mark. `agentId` and `quote` say an agent set it on that person's
     * word (testing:mark); left out, the person set it, and an agent's
     * earlier hand is cleared. `beforeAgentId` is the agent of the mark before, if any.
     */
    async putMark(input: {
      buildId: string;
      stepId: string | null;
      featureId: string | null;
      userId: string;
      done: boolean;
      at: Date;
      agentId?: string | null;
      quote?: string | null;
    }): Promise<{ row: StepMarkRow; before: boolean | null; beforeAgentId: string | null }> {
      const by = { agentId: input.agentId ?? null, quote: input.quote ?? null };
      const target =
        input.stepId !== null
          ? eq(stepMarks.stepId, input.stepId)
          : eq(stepMarks.featureId, input.featureId ?? '');
      const found = await executor
        .select()
        .from(stepMarks)
        .where(
          and(
            eq(stepMarks.workspaceId, scope.workspaceId),
            target,
            eq(stepMarks.userId, input.userId),
          ),
        )
        .for('update');
      const current = found[0];
      if (current) {
        const rows = await executor
          .update(stepMarks)
          .set({ done: input.done, at: input.at, ...by })
          .where(eq(stepMarks.id, current.id))
          .returning();
        return { row: rows[0]!, before: current.done, beforeAgentId: current.agentId };
      }
      const rows = await executor
        .insert(stepMarks)
        .values({ ...input, ...by, id: randomUUID(), workspaceId: scope.workspaceId })
        .returning();
      return { row: rows[0]!, before: null, beforeAgentId: null };
    },
    async addReply(
      input: Omit<typeof stepReplies.$inferInsert, 'id' | 'workspaceId'>,
    ): Promise<StepReplyRow> {
      const rows = await executor
        .insert(stepReplies)
        .values({ ...input, id: randomUUID(), workspaceId: scope.workspaceId })
        .returning();
      return rows[0]!;
    },
    /** When one person last opened each feature of the builds (FeatureSeen), by feature id. */
    async seenOf(buildIds: readonly string[], userId: string): Promise<Map<string, Date>> {
      if (buildIds.length === 0) return new Map();
      const rows = await executor
        .select({ featureId: featureSeen.featureId, seenAt: featureSeen.seenAt })
        .from(featureSeen)
        .innerJoin(features, eq(features.id, featureSeen.featureId))
        .where(
          and(
            eq(featureSeen.workspaceId, scope.workspaceId),
            eq(featureSeen.userId, userId.toLowerCase()),
            inArray(features.buildId, [...buildIds]),
          ),
        );
      return new Map(rows.map((row) => [row.featureId, row.seenAt]));
    },
    /** A person's seen mark on a feature: view state, with no event. */
    async markSeen(featureId: string, userId: string, at: Date): Promise<void> {
      await executor
        .insert(featureSeen)
        .values({ workspaceId: scope.workspaceId, featureId, userId, seenAt: at })
        .onConflictDoUpdate({
          target: [featureSeen.featureId, featureSeen.userId],
          set: { seenAt: at },
        });
    },
  };
}

export type NewGate = Omit<typeof gates.$inferInsert, AuditKeys>;
export type GatePatch = Partial<NewGate>;

export function gatesRepository(executor: Executor, scope: WorkspaceScope) {
  const inWorkspace = eq(gates.workspaceId, scope.workspaceId);
  return {
    async get(id: string): Promise<GateRow | null> {
      const rows = await executor
        .select()
        .from(gates)
        .where(and(inWorkspace, eq(gates.id, id)));
      return rows[0] ?? null;
    },
    async findByKey(projectId: string, key: string): Promise<GateRow | null> {
      const rows = await executor
        .select()
        .from(gates)
        .where(
          and(
            inWorkspace,
            eq(gates.projectId, projectId),
            sql`lower(${gates.key}) = ${key.toLowerCase()}`,
          ),
        );
      return rows[0] ?? null;
    },
    /** The gates of the projects in file order, removed ones last. */
    async list(projectIds: readonly string[]): Promise<GateRow[]> {
      if (projectIds.length === 0) return [];
      return executor
        .select()
        .from(gates)
        .where(and(inWorkspace, inArray(gates.projectId, [...projectIds])))
        .orderBy(
          sql`${gates.removedAt} is not null`,
          asc(gates.sourceFile),
          asc(gates.order),
          asc(gates.key),
        );
    },
    async create(input: NewGate, stamp: Stamp): Promise<GateRow> {
      const rows = await executor
        .insert(gates)
        .values({ ...input, id: randomUUID(), workspaceId: scope.workspaceId, ...created(stamp) })
        .returning();
      return rows[0]!;
    },
    async update(id: string, patch: GatePatch, stamp: Stamp): Promise<GateRow | null> {
      const rows = await executor
        .update(gates)
        .set({ ...patch, ...updated(stamp) })
        .where(and(inWorkspace, eq(gates.id, id)))
        .returning();
      return rows[0] ?? null;
    },
    async evidence(gateIds: readonly string[]): Promise<GateEvidenceRow[]> {
      if (gateIds.length === 0) return [];
      return executor
        .select()
        .from(gateEvidence)
        .where(
          and(
            eq(gateEvidence.workspaceId, scope.workspaceId),
            inArray(gateEvidence.gateId, [...gateIds]),
          ),
        )
        .orderBy(asc(gateEvidence.at), asc(gateEvidence.id));
    },
    async addEvidence(
      input: Omit<typeof gateEvidence.$inferInsert, 'id' | 'workspaceId'>,
    ): Promise<GateEvidenceRow> {
      const rows = await executor
        .insert(gateEvidence)
        .values({ ...input, id: randomUUID(), workspaceId: scope.workspaceId })
        .returning();
      return rows[0]!;
    },
  };
}

export type NewAsset = Omit<typeof assets.$inferInsert, AuditKeys>;
export type AssetPatch = Partial<NewAsset>;

export function assetsRepository(executor: Executor, scope: WorkspaceScope) {
  const inWorkspace = eq(assets.workspaceId, scope.workspaceId);
  return {
    async get(id: string): Promise<AssetRow | null> {
      const rows = await executor
        .select()
        .from(assets)
        .where(and(inWorkspace, eq(assets.id, id)));
      return rows[0] ?? null;
    },
    async findByKey(projectId: string, key: string): Promise<AssetRow | null> {
      const rows = await executor
        .select()
        .from(assets)
        .where(
          and(
            inWorkspace,
            eq(assets.projectId, projectId),
            sql`lower(${assets.key}) = ${key.toLowerCase()}`,
          ),
        );
      return rows[0] ?? null;
    },
    async list(
      projectIds: readonly string[],
      options: { archived?: boolean } = {},
    ): Promise<AssetRow[]> {
      if (projectIds.length === 0) return [];
      return executor
        .select()
        .from(assets)
        .where(
          and(
            inWorkspace,
            inArray(assets.projectId, [...projectIds]),
            options.archived ? undefined : isNull(assets.archivedAt),
          ),
        )
        .orderBy(asc(assets.order), asc(assets.key));
    },
    async create(input: NewAsset, stamp: Stamp): Promise<AssetRow> {
      const rows = await executor
        .insert(assets)
        .values({ ...input, id: randomUUID(), workspaceId: scope.workspaceId, ...created(stamp) })
        .returning();
      return rows[0]!;
    },
    async update(id: string, patch: AssetPatch, stamp: Stamp): Promise<AssetRow | null> {
      const rows = await executor
        .update(assets)
        .set({ ...patch, ...updated(stamp) })
        .where(and(inWorkspace, eq(assets.id, id)))
        .returning();
      return rows[0] ?? null;
    },

    // Groups
    async groups(projectIds: readonly string[]): Promise<AssetGroupRow[]> {
      if (projectIds.length === 0) return [];
      return executor
        .select()
        .from(assetGroups)
        .where(
          and(
            eq(assetGroups.workspaceId, scope.workspaceId),
            inArray(assetGroups.projectId, [...projectIds]),
          ),
        )
        .orderBy(asc(assetGroups.order), asc(assetGroups.key));
    },
    async getGroup(id: string): Promise<AssetGroupRow | null> {
      const rows = await executor
        .select()
        .from(assetGroups)
        .where(and(eq(assetGroups.workspaceId, scope.workspaceId), eq(assetGroups.id, id)));
      return rows[0] ?? null;
    },
    async findGroup(projectId: string, key: string): Promise<AssetGroupRow | null> {
      const rows = await executor
        .select()
        .from(assetGroups)
        .where(
          and(
            eq(assetGroups.workspaceId, scope.workspaceId),
            eq(assetGroups.projectId, projectId),
            sql`lower(${assetGroups.key}) = ${key.toLowerCase()}`,
          ),
        );
      return rows[0] ?? null;
    },
    async createGroup(
      input: Omit<typeof assetGroups.$inferInsert, AuditKeys>,
      stamp: Stamp,
    ): Promise<AssetGroupRow> {
      const rows = await executor
        .insert(assetGroups)
        .values({ ...input, id: randomUUID(), workspaceId: scope.workspaceId, ...created(stamp) })
        .returning();
      return rows[0]!;
    },
    async updateGroup(
      id: string,
      patch: Partial<Pick<AssetGroupRow, 'title' | 'intro' | 'order' | 'hidden'>>,
      stamp: Stamp,
    ): Promise<AssetGroupRow | null> {
      const rows = await executor
        .update(assetGroups)
        .set({ ...patch, ...updated(stamp) })
        .where(and(eq(assetGroups.workspaceId, scope.workspaceId), eq(assetGroups.id, id)))
        .returning();
      return rows[0] ?? null;
    },

    // Variants, decisions, notes
    async variants(assetIds: readonly string[]): Promise<AssetVariantRow[]> {
      if (assetIds.length === 0) return [];
      return executor
        .select()
        .from(assetVariants)
        .where(
          and(
            eq(assetVariants.workspaceId, scope.workspaceId),
            inArray(assetVariants.assetId, [...assetIds]),
          ),
        )
        .orderBy(asc(assetVariants.locale));
    },
    async createVariant(
      input: Omit<typeof assetVariants.$inferInsert, 'id' | 'workspaceId'>,
    ): Promise<AssetVariantRow> {
      const rows = await executor
        .insert(assetVariants)
        .values({ ...input, id: randomUUID(), workspaceId: scope.workspaceId })
        .returning();
      return rows[0]!;
    },
    async updateVariant(
      id: string,
      patch: Partial<Omit<AssetVariantRow, 'id' | 'workspaceId' | 'assetId'>>,
    ): Promise<void> {
      await executor
        .update(assetVariants)
        .set(patch)
        .where(and(eq(assetVariants.workspaceId, scope.workspaceId), eq(assetVariants.id, id)));
    },
    async removeVariant(id: string): Promise<void> {
      await executor
        .delete(assetVariants)
        .where(and(eq(assetVariants.workspaceId, scope.workspaceId), eq(assetVariants.id, id)));
    },
    async decisions(assetIds: readonly string[]): Promise<AssetDecisionRow[]> {
      if (assetIds.length === 0) return [];
      return executor
        .select()
        .from(assetDecisions)
        .where(
          and(
            eq(assetDecisions.workspaceId, scope.workspaceId),
            inArray(assetDecisions.assetId, [...assetIds]),
          ),
        );
    },
    /**
     * Sets the asset's decision. `agentId` and `quote` say an agent decided on the word of
     * the person in `by`; left out, the person decided themselves.
     */
    async setDecision(
      input: Omit<AssetDecisionRow, 'workspaceId' | 'agentId' | 'quote'> &
        Partial<Pick<AssetDecisionRow, 'agentId' | 'quote'>>,
    ): Promise<void> {
      const values = { ...input, agentId: input.agentId ?? null, quote: input.quote ?? null };
      await executor
        .insert(assetDecisions)
        .values({ ...values, workspaceId: scope.workspaceId })
        .onConflictDoUpdate({
          target: assetDecisions.assetId,
          set: {
            status: values.status,
            byKind: values.byKind,
            byId: values.byId,
            at: values.at,
            versions: values.versions,
            hashes: values.hashes,
            agentId: values.agentId,
            quote: values.quote,
          },
        });
    },
    async clearDecision(assetId: string): Promise<boolean> {
      const rows = await executor
        .delete(assetDecisions)
        .where(
          and(
            eq(assetDecisions.workspaceId, scope.workspaceId),
            eq(assetDecisions.assetId, assetId),
          ),
        )
        .returning();
      return rows.length > 0;
    },
    async notes(assetIds: readonly string[]): Promise<AssetNoteRow[]> {
      if (assetIds.length === 0) return [];
      return executor
        .select()
        .from(assetNotes)
        .where(
          and(
            eq(assetNotes.workspaceId, scope.workspaceId),
            inArray(assetNotes.assetId, [...assetIds]),
          ),
        )
        .orderBy(asc(assetNotes.at));
    },
    async findNote(assetId: string, userId: string): Promise<AssetNoteRow | null> {
      const rows = await executor
        .select()
        .from(assetNotes)
        .where(
          and(
            eq(assetNotes.workspaceId, scope.workspaceId),
            eq(assetNotes.assetId, assetId),
            eq(assetNotes.userId, userId),
          ),
        )
        .for('update');
      return rows[0] ?? null;
    },
    /**
     * Saves a person's note. `agentId` and `quote` say an agent wrote it on that person's
     * word; left out, the person wrote it, and an earlier agent's mark goes.
     */
    async putNote(
      input: {
        assetId: string;
        userId: string;
        text: string;
        at: Date;
        agentId?: string | null;
        quote?: string | null;
      },
      current: AssetNoteRow | null,
    ): Promise<AssetNoteRow> {
      const by = { agentId: input.agentId ?? null, quote: input.quote ?? null };
      if (current) {
        const rows = await executor
          .update(assetNotes)
          .set({ text: input.text, at: input.at, rev: current.rev + 1, ...by })
          .where(eq(assetNotes.id, current.id))
          .returning();
        return rows[0]!;
      }
      const rows = await executor
        .insert(assetNotes)
        .values({ ...input, ...by, id: randomUUID(), workspaceId: scope.workspaceId, rev: 1 })
        .returning();
      return rows[0]!;
    },
  };
}

export type NewDecision = Omit<typeof decisions.$inferInsert, AuditKeys>;
export type DecisionPatch = Partial<NewDecision>;

export function decisionsRepository(executor: Executor, scope: WorkspaceScope) {
  const inWorkspace = eq(decisions.workspaceId, scope.workspaceId);
  return {
    async get(id: string): Promise<DecisionRow | null> {
      const rows = await executor
        .select()
        .from(decisions)
        .where(and(inWorkspace, eq(decisions.id, id)));
      return rows[0] ?? null;
    },
    /** The decisions of the workspace, newest first. The service keeps what the caller may read. */
    async list(): Promise<DecisionRow[]> {
      return executor
        .select()
        .from(decisions)
        .where(inWorkspace)
        .orderBy(desc(decisions.createdAt), desc(decisions.id));
    },
    async create(input: NewDecision, stamp: Stamp): Promise<DecisionRow> {
      const rows = await executor
        .insert(decisions)
        .values({ ...input, id: randomUUID(), workspaceId: scope.workspaceId, ...created(stamp) })
        .returning();
      return rows[0]!;
    },
    async update(id: string, patch: DecisionPatch, stamp: Stamp): Promise<DecisionRow | null> {
      const rows = await executor
        .update(decisions)
        .set({ ...patch, ...updated(stamp) })
        .where(and(inWorkspace, eq(decisions.id, id)))
        .returning();
      return rows[0] ?? null;
    },
  };
}
