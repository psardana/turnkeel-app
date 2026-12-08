import { randomUUID } from 'node:crypto';
import type { AssistantOutcome } from '@turnkeel/protocol';
import { and, count, eq, gte, inArray, isNull, sql } from 'drizzle-orm';
import type { Executor } from '../database.js';
import {
  created,
  updated,
  type AssistantCallRow,
  type AssistantSettingsRow,
  type Stamp,
} from '../rows.js';
import { assistantCalls, assistantSettings } from '../schema/index.js';
import type { WorkspaceScope } from '../scope.js';

/** The fields of the settings a save may change. */
export interface AssistantSettingsValues {
  source: AssistantSettingsRow['source'];
  provider: AssistantSettingsRow['provider'];
  baseUrl: string | null;
  model: string | null;
  /** The sealed key, never the key itself. */
  apiKey: string | null;
  onForHost: string | null;
  dailyCap: number;
}

/** The assistant's settings of one workspace: one row, or none. */
export function assistantSettingsRepository(executor: Executor, scope: WorkspaceScope) {
  const self = eq(assistantSettings.workspaceId, scope.workspaceId);
  return {
    async get(): Promise<AssistantSettingsRow | null> {
      const rows = await executor.select().from(assistantSettings).where(self);
      return rows[0] ?? null;
    },

    /** Writes the row: makes it the first time, changes it after that. */
    async save(values: AssistantSettingsValues, stamp: Stamp): Promise<AssistantSettingsRow> {
      const rows = await executor
        .insert(assistantSettings)
        .values({ workspaceId: scope.workspaceId, ...values, ...created(stamp) })
        .onConflictDoUpdate({
          target: assistantSettings.workspaceId,
          set: { ...values, ...updated(stamp) },
        })
        .returning();
      return rows[0]!;
    },
  };
}

/** What a call is when it starts. */
export type NewAssistantCall = Omit<
  typeof assistantCalls.$inferInsert,
  | 'id'
  | 'workspaceId'
  | 'outcome'
  | 'endedAt'
  | 'inputTokens'
  | 'outputTokens'
  | 'truncated'
  | 'textReturned'
  | 'markedAt'
>;

/** How a call ended. */
export interface AssistantCallEnd {
  outcome: Exclude<AssistantOutcome, 'running'>;
  endedAt: Date;
  inputTokens: number | null;
  outputTokens: number | null;
  truncated: boolean;
  /** Some text of the answer reached the page. */
  textReturned: boolean;
}

/** The assistant calls of one workspace. None holds a prompt or an answer. */
export function assistantCallsRepository(executor: Executor, scope: WorkspaceScope) {
  const inWorkspace = eq(assistantCalls.workspaceId, scope.workspaceId);
  const running = eq(assistantCalls.outcome, 'running');
  return {
    async get(id: string): Promise<AssistantCallRow | null> {
      const rows = await executor
        .select()
        .from(assistantCalls)
        .where(and(inWorkspace, eq(assistantCalls.id, id)));
      return rows[0] ?? null;
    },

    /** Records a call as `running`. */
    async start(input: NewAssistantCall): Promise<AssistantCallRow> {
      const rows = await executor
        .insert(assistantCalls)
        .values({ id: randomUUID(), workspaceId: scope.workspaceId, ...input, outcome: 'running' })
        .returning();
      return rows[0]!;
    },

    /**
     * Completes a call that is still running. Null when it has ended already, so a call
     * ends once, and has one `assistant.called` event.
     */
    async finish(id: string, end: AssistantCallEnd): Promise<AssistantCallRow | null> {
      const rows = await executor
        .update(assistantCalls)
        .set(end)
        .where(and(inWorkspace, eq(assistantCalls.id, id), running))
        .returning();
      return rows[0] ?? null;
    },

    /**
     * Takes a call for the draft mark of one save: the call is the person's, for
     * this item and feature, ended with text (`ok`, `stopped` or `timed_out`) at or after
     * `endedSince`, and has marked no save yet. True when it was taken; it then marks no
     * other save.
     */
    async takeForMark(
      id: string,
      expected: {
        userId: string;
        subjectId: string;
        feature: AssistantCallRow['feature'];
        /** For a variant: the locale the call was for. */
        locale?: string;
        endedSince: Date;
        at: Date;
      },
    ): Promise<boolean> {
      const rows = await executor
        .update(assistantCalls)
        .set({ markedAt: expected.at })
        .where(
          and(
            inWorkspace,
            eq(assistantCalls.id, id),
            eq(assistantCalls.startedBy, expected.userId),
            eq(assistantCalls.subjectId, expected.subjectId),
            eq(assistantCalls.feature, expected.feature),
            expected.locale === undefined
              ? undefined
              : sql`lower(${assistantCalls.locale}) = ${expected.locale.toLowerCase()}`,
            inArray(assistantCalls.outcome, ['ok', 'stopped', 'timed_out']),
            eq(assistantCalls.textReturned, true),
            gte(assistantCalls.endedAt, expected.endedSince),
            isNull(assistantCalls.markedAt),
          ),
        )
        .returning({ id: assistantCalls.id });
      return rows.length === 1;
    },

    /** How many calls were started since `since`, however they ended. */
    async countSince(since: Date): Promise<number> {
      const rows = await executor
        .select({ n: count() })
        .from(assistantCalls)
        .where(and(inWorkspace, gte(assistantCalls.startedAt, since)));
      return rows[0]?.n ?? 0;
    },

    /** The calls running now: all of the workspace's, and those of one person. */
    async runningNow(userId: string): Promise<{ workspace: number; person: number }> {
      const rows = await executor
        .select({
          workspace: count(),
          person: sql<number>`count(*) filter (where ${assistantCalls.startedBy} = ${userId})`,
        })
        .from(assistantCalls)
        .where(and(inWorkspace, running));
      return { workspace: rows[0]?.workspace ?? 0, person: Number(rows[0]?.person ?? 0) };
    },
  };
}
