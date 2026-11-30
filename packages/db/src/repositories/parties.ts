import { randomUUID } from 'node:crypto';
import { and, asc, eq, inArray, or, sql } from 'drizzle-orm';
import type { Executor } from '../database.js';
import { ConflictError, uniqueViolation } from '../errors.js';
import { created, updated, type PartyRow, type Stamp } from '../rows.js';
import { cards, parties } from '../schema/index.js';
import type { WorkspaceScope } from '../scope.js';

function nameTaken(name: string, constraint: string | null): ConflictError {
  return new ConflictError(
    'name_taken',
    `Another party in this workspace is already called "${name}".`,
    constraint,
  );
}

export function partiesRepository(executor: Executor, scope: WorkspaceScope) {
  const inWorkspace = eq(parties.workspaceId, scope.workspaceId);

  return {
    /** Every party of the workspace, by name. */
    async list(): Promise<PartyRow[]> {
      return executor
        .select()
        .from(parties)
        .where(inWorkspace)
        .orderBy(asc(sql`lower(${parties.name})`), asc(parties.id));
    },

    /**
     * The parties the cards of these projects name, as owner or in `waitingFor`, archived
     * cards included. This is what a reader who sees only those projects may know of.
     */
    async listNamedIn(projectIds: readonly string[]): Promise<PartyRow[]> {
      if (projectIds.length === 0) return [];
      const named = executor
        .select({ id: cards.ownerId })
        .from(cards)
        .where(
          and(
            eq(cards.workspaceId, scope.workspaceId),
            inArray(cards.projectId, [...projectIds]),
            eq(cards.ownerKind, 'party'),
          ),
        );
      const waited = executor
        .select({ id: cards.waitingPartyId })
        .from(cards)
        .where(
          and(
            eq(cards.workspaceId, scope.workspaceId),
            inArray(cards.projectId, [...projectIds]),
            sql`${cards.waitingPartyId} is not null`,
          ),
        );
      return executor
        .select()
        .from(parties)
        .where(and(inWorkspace, or(inArray(parties.id, named), inArray(parties.id, waited))))
        .orderBy(asc(sql`lower(${parties.name})`), asc(parties.id));
    },

    async get(id: string): Promise<PartyRow | null> {
      const rows = await executor
        .select()
        .from(parties)
        .where(and(inWorkspace, eq(parties.id, id)));
      return rows[0] ?? null;
    },

    async getMany(ids: readonly string[]): Promise<PartyRow[]> {
      if (ids.length === 0) return [];
      return executor
        .select()
        .from(parties)
        .where(and(inWorkspace, inArray(parties.id, [...ids])));
    },

    /** The party with this name, without regard to case. */
    async findByName(name: string): Promise<PartyRow | null> {
      const rows = await executor
        .select()
        .from(parties)
        .where(and(inWorkspace, sql`lower(${parties.name}) = ${name.toLowerCase()}`));
      return rows[0] ?? null;
    },

    /**
     * The party with this name, made when there is none: a party is created by the action
     * that first names it. `created` says which.
     */
    async findOrCreate(name: string, stamp: Stamp): Promise<{ party: PartyRow; created: boolean }> {
      const rows = await executor
        .insert(parties)
        .values({ id: randomUUID(), workspaceId: scope.workspaceId, name, ...created(stamp) })
        .onConflictDoNothing()
        .returning();
      if (rows[0]) return { party: rows[0], created: true };
      const existing = await this.findByName(name);
      if (!existing) throw nameTaken(name, null);
      return { party: existing, created: false };
    },

    /** Renames a party. Throws `ConflictError` when another party has the name. */
    async rename(id: string, name: string, stamp: Stamp): Promise<PartyRow | null> {
      try {
        const rows = await executor
          .update(parties)
          .set({ name, ...updated(stamp) })
          .where(and(inWorkspace, eq(parties.id, id)))
          .returning();
        return rows[0] ?? null;
      } catch (error) {
        const constraint = uniqueViolation(error);
        if (constraint !== null) throw nameTaken(name, constraint);
        throw error;
      }
    },
  };
}
