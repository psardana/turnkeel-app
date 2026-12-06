import { randomUUID } from 'node:crypto';
import { and, count, desc, eq, gte, inArray, isNull, lt, notInArray, or, sql } from 'drizzle-orm';
import type { Executor } from '../database.js';
import { created, updated, type AgentSessionRow, type Stamp } from '../rows.js';
import { agentSessions, builds, cards, gates, projects } from '../schema/index.js';
import type { WorkspaceScope } from '../scope.js';

export type NewAgentSession = Omit<
  typeof agentSessions.$inferInsert,
  | 'id'
  | 'workspaceId'
  | 'createdAt'
  | 'createdByKind'
  | 'createdById'
  | 'updatedAt'
  | 'updatedByKind'
  | 'updatedById'
>;

export type AgentSessionPatch = Partial<NewAgentSession>;

/** Agent sessions. A heartbeat writes through `touch`, which moves no `updatedAt`. */
export function agentSessionsRepository(executor: Executor, scope: WorkspaceScope) {
  const inWorkspace = eq(agentSessions.workspaceId, scope.workspaceId);
  return {
    async get(id: string): Promise<AgentSessionRow | null> {
      const rows = await executor
        .select()
        .from(agentSessions)
        .where(and(inWorkspace, eq(agentSessions.id, id)));
      return rows[0] ?? null;
    },

    /** The session of an agent with the tool's own id, locked for the write that reads it. */
    async findByExternal(agentId: string, externalId: string): Promise<AgentSessionRow | null> {
      const rows = await executor
        .select()
        .from(agentSessions)
        .where(
          and(
            inWorkspace,
            eq(agentSessions.agentId, agentId),
            eq(agentSessions.externalId, externalId),
          ),
        )
        .for('update');
      return rows[0] ?? null;
    },

    /** The sessions of the workspace, newest report first. */
    async list(limit = 500): Promise<AgentSessionRow[]> {
      return executor
        .select()
        .from(agentSessions)
        .where(inWorkspace)
        .orderBy(desc(agentSessions.lastEventAt))
        .limit(limit);
    },

    /**
     * A page of the sessions a reader may see, newest report first: those of the
     * projects in `projectIds` (every project when `'all'`), and those with no project
     * when `noProject`. `after` is the last session of the page before.
     */
    async page(input: {
      projectIds: readonly string[] | 'all';
      noProject: boolean;
      after?: { lastEventAt: Date; id: string } | undefined;
      limit: number;
    }): Promise<AgentSessionRow[]> {
      const inProjects =
        input.projectIds === 'all'
          ? sql`${agentSessions.projectId} is not null`
          : input.projectIds.length > 0
            ? inArray(agentSessions.projectId, [...input.projectIds])
            : sql`false`;
      const readable = input.noProject
        ? or(inProjects, isNull(agentSessions.projectId))
        : inProjects;
      const after = input.after
        ? or(
            lt(agentSessions.lastEventAt, input.after.lastEventAt),
            and(
              eq(agentSessions.lastEventAt, input.after.lastEventAt),
              lt(agentSessions.id, input.after.id),
            ),
          )
        : undefined;
      return executor
        .select()
        .from(agentSessions)
        .where(and(inWorkspace, readable, after))
        .orderBy(desc(agentSessions.lastEventAt), desc(agentSessions.id))
        .limit(input.limit);
    },

    /**
     * What each session is linked to, with the key a person reads, in one query: a card's
     * number with its project's key, a gate's or a build's key.
     */
    async links(
      ids: readonly string[],
    ): Promise<{ sessionId: string; kind: 'card' | 'gate' | 'build'; id: string; key: string }[]> {
      if (ids.length === 0) return [];
      const rows = await executor
        .select({
          sessionId: agentSessions.id,
          cardId: cards.id,
          cardNumber: cards.number,
          projectKey: projects.key,
          gateId: gates.id,
          gateKey: gates.key,
          buildId: builds.id,
          buildKey: builds.key,
        })
        .from(agentSessions)
        .leftJoin(
          cards,
          and(eq(cards.id, agentSessions.cardId), eq(cards.workspaceId, scope.workspaceId)),
        )
        .leftJoin(projects, eq(projects.id, cards.projectId))
        .leftJoin(
          gates,
          and(eq(gates.id, agentSessions.gateId), eq(gates.workspaceId, scope.workspaceId)),
        )
        .leftJoin(
          builds,
          and(eq(builds.id, agentSessions.buildId), eq(builds.workspaceId, scope.workspaceId)),
        )
        .where(and(inWorkspace, inArray(agentSessions.id, [...ids])));
      type Link = { sessionId: string; kind: 'card' | 'gate' | 'build'; id: string; key: string };
      return rows.flatMap((row): Link[] => {
        if (row.cardId !== null && row.projectKey !== null)
          return [
            {
              sessionId: row.sessionId,
              kind: 'card' as const,
              id: row.cardId,
              key: `${row.projectKey}-${row.cardNumber}`,
            },
          ];
        if (row.gateId !== null && row.gateKey !== null)
          return [
            { sessionId: row.sessionId, kind: 'gate' as const, id: row.gateId, key: row.gateKey },
          ];
        if (row.buildId !== null && row.buildKey !== null)
          return [
            {
              sessionId: row.sessionId,
              kind: 'build' as const,
              id: row.buildId,
              key: row.buildKey,
            },
          ];
        return [];
      });
    },

    /** How many sessions of an agent are open: neither done nor dismissed. */
    async countOpen(agentId: string): Promise<number> {
      const rows = await executor
        .select({ n: count() })
        .from(agentSessions)
        .where(
          and(
            inWorkspace,
            eq(agentSessions.agentId, agentId),
            notInArray(agentSessions.state, ['done', 'dismissed']),
          ),
        );
      return Number(rows[0]?.n ?? 0);
    },

    /** How many sessions were made by the requests of one token since `since`. */
    async countCreatedByTokenSince(tokenId: string, since: Date): Promise<number> {
      const rows = await executor
        .select({ n: count() })
        .from(agentSessions)
        .where(
          and(
            inWorkspace,
            eq(agentSessions.createdByTokenId, tokenId),
            gte(agentSessions.createdAt, since),
          ),
        );
      return Number(rows[0]?.n ?? 0);
    },

    /** The sessions that may wait on someone: needs you, failed or stale. */
    async listWaiting(): Promise<AgentSessionRow[]> {
      return executor
        .select()
        .from(agentSessions)
        .where(and(inWorkspace, inArray(agentSessions.state, ['needs_you', 'failed', 'stale'])));
    },

    async listOfAgent(agentId: string): Promise<AgentSessionRow[]> {
      return executor
        .select()
        .from(agentSessions)
        .where(and(inWorkspace, eq(agentSessions.agentId, agentId)));
    },

    /** Working sessions with no open tool call, silent since `before`: what the stale job looks at. */
    async listSilentWorking(before: Date): Promise<AgentSessionRow[]> {
      return executor
        .select()
        .from(agentSessions)
        .where(
          and(
            inWorkspace,
            eq(agentSessions.state, 'working'),
            eq(agentSessions.openToolCalls, 0),
            lt(agentSessions.lastEventAt, before),
          ),
        );
    },

    async create(input: NewAgentSession, stamp: Stamp): Promise<AgentSessionRow> {
      const rows = await executor
        .insert(agentSessions)
        .values({ ...input, id: randomUUID(), workspaceId: scope.workspaceId, ...created(stamp) })
        .returning();
      return rows[0]!;
    },

    /** A change a person sees: the state, the line, the title or the link. */
    async update(
      id: string,
      patch: AgentSessionPatch,
      stamp: Stamp,
    ): Promise<AgentSessionRow | null> {
      const rows = await executor
        .update(agentSessions)
        .set({ ...patch, ...updated(stamp) })
        .where(and(inWorkspace, eq(agentSessions.id, id)))
        .returning();
      return rows[0] ?? null;
    },

    /** A heartbeat: the last report and the open tool calls, and nothing a person sees. */
    async touch(id: string, lastEventAt: Date, openToolCalls: number): Promise<void> {
      await executor
        .update(agentSessions)
        .set({ lastEventAt, openToolCalls })
        .where(and(inWorkspace, eq(agentSessions.id, id)));
    },
  };
}
