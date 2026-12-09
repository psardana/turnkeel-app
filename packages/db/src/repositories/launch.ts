import { randomUUID } from 'node:crypto';
import { SYSTEM_PRINCIPAL_ID } from '@turnkeel/protocol';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Executor } from '../database.js';
import {
  created,
  updated,
  type ConnectorInstallRow,
  type ListingRow,
  type ListingRowRow,
  type Stamp,
} from '../rows.js';
import { connectorInstalls, listingRows, listings } from '../schema/index.js';
import type { WorkspaceScope } from '../scope.js';

/*
 * The repositories of Launch: listings with their rows, and connector installs. Every
 * query carries the scope's workspace id. The services hold the rules; these hold the SQL.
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

export type NewListing = Omit<typeof listings.$inferInsert, AuditKeys>;
export type ListingPatch = Partial<NewListing>;
export type NewListingRow = Omit<
  typeof listingRows.$inferInsert,
  'id' | 'workspaceId' | 'listingId'
>;
export type ListingRowPatch = Partial<NewListingRow>;

export function listingsRepository(executor: Executor, scope: WorkspaceScope) {
  const inWorkspace = eq(listings.workspaceId, scope.workspaceId);
  const rowsInWorkspace = eq(listingRows.workspaceId, scope.workspaceId);
  return {
    async get(id: string): Promise<ListingRow | null> {
      const rows = await executor
        .select()
        .from(listings)
        .where(and(inWorkspace, eq(listings.id, id)));
      return rows[0] ?? null;
    },
    /** The listings of the projects in file order, removed ones last. */
    async list(projectIds: readonly string[]): Promise<ListingRow[]> {
      if (projectIds.length === 0) return [];
      return executor
        .select()
        .from(listings)
        .where(and(inWorkspace, inArray(listings.projectId, [...projectIds])))
        .orderBy(
          sql`${listings.removedAt} is not null`,
          asc(listings.sourceFile),
          asc(listings.key),
        );
    },
    async create(input: NewListing, stamp: Stamp): Promise<ListingRow> {
      const rows = await executor
        .insert(listings)
        .values({ ...input, id: randomUUID(), workspaceId: scope.workspaceId, ...created(stamp) })
        .returning();
      return rows[0]!;
    },
    async update(id: string, patch: ListingPatch, stamp: Stamp): Promise<ListingRow | null> {
      const rows = await executor
        .update(listings)
        .set({ ...patch, ...updated(stamp) })
        .where(and(inWorkspace, eq(listings.id, id)))
        .returning();
      return rows[0] ?? null;
    },
    /** Moves `updatedAt` and `updatedBy`: a row was ticked, which the Listing line names. */
    async touch(id: string, stamp: Stamp): Promise<void> {
      await executor
        .update(listings)
        .set(updated(stamp))
        .where(and(inWorkspace, eq(listings.id, id)));
    },
    /** The rows of the listings, in file order. */
    async rows(listingIds: readonly string[]): Promise<ListingRowRow[]> {
      if (listingIds.length === 0) return [];
      return executor
        .select()
        .from(listingRows)
        .where(and(rowsInWorkspace, inArray(listingRows.listingId, [...listingIds])))
        .orderBy(asc(listingRows.listingId), asc(listingRows.n));
    },
    async addRow(listingId: string, input: NewListingRow): Promise<ListingRowRow> {
      const rows = await executor
        .insert(listingRows)
        .values({ ...input, id: randomUUID(), workspaceId: scope.workspaceId, listingId })
        .returning();
      return rows[0]!;
    },
    async updateRow(id: string, patch: ListingRowPatch): Promise<ListingRowRow | null> {
      const rows = await executor
        .update(listingRows)
        .set(patch)
        .where(and(rowsInWorkspace, eq(listingRows.id, id)))
        .returning();
      return rows[0] ?? null;
    },
    async removeRow(id: string): Promise<void> {
      await executor.delete(listingRows).where(and(rowsInWorkspace, eq(listingRows.id, id)));
    },
  };
}

export type NewConnectorInstall = Omit<typeof connectorInstalls.$inferInsert, AuditKeys>;
export type ConnectorInstallPatch = Partial<NewConnectorInstall>;

/** The `manual` install of a project, or of the workspace when `projectId` is null. */
export function manualInstallValues(workspaceId: string, projectId: string | null, at: Date) {
  return {
    id: randomUUID(),
    workspaceId,
    projectId,
    connector: 'manual',
    name: 'manual',
    settings: {},
    schedule: 'none' as const,
    ...created({ by: { kind: 'system', id: SYSTEM_PRINCIPAL_ID }, at }),
  };
}

export function connectorInstallsRepository(executor: Executor, scope: WorkspaceScope) {
  const inWorkspace = eq(connectorInstalls.workspaceId, scope.workspaceId);
  return {
    async get(id: string): Promise<ConnectorInstallRow | null> {
      const rows = await executor
        .select()
        .from(connectorInstalls)
        .where(and(inWorkspace, eq(connectorInstalls.id, id)));
      return rows[0] ?? null;
    },
    /** Every install of the workspace: the workspace's own first, then by project, connector and name. */
    async list(): Promise<ConnectorInstallRow[]> {
      return executor
        .select()
        .from(connectorInstalls)
        .where(inWorkspace)
        .orderBy(
          sql`${connectorInstalls.projectId} is not null`,
          asc(connectorInstalls.projectId),
          asc(connectorInstalls.connector),
          asc(connectorInstalls.name),
        );
    },
    /** The installs of the projects, of one connector when it is named. */
    async ofProjects(
      projectIds: readonly string[],
      connector?: string,
    ): Promise<ConnectorInstallRow[]> {
      if (projectIds.length === 0) return [];
      return executor
        .select()
        .from(connectorInstalls)
        .where(
          and(
            inWorkspace,
            inArray(connectorInstalls.projectId, [...projectIds]),
            connector === undefined ? undefined : eq(connectorInstalls.connector, connector),
          ),
        )
        .orderBy(asc(connectorInstalls.connector), asc(connectorInstalls.name));
    },
    /** The workspace's own installs, of no project. */
    async ofWorkspace(): Promise<ConnectorInstallRow[]> {
      return executor
        .select()
        .from(connectorInstalls)
        .where(and(inWorkspace, isNull(connectorInstalls.projectId)));
    },
    async create(input: NewConnectorInstall, stamp: Stamp): Promise<ConnectorInstallRow> {
      const rows = await executor
        .insert(connectorInstalls)
        .values({ ...input, id: randomUUID(), workspaceId: scope.workspaceId, ...created(stamp) })
        .returning();
      return rows[0]!;
    },
    async update(
      id: string,
      patch: ConnectorInstallPatch,
      stamp: Stamp,
    ): Promise<ConnectorInstallRow | null> {
      const rows = await executor
        .update(connectorInstalls)
        .set({ ...patch, ...updated(stamp) })
        .where(and(inWorkspace, eq(connectorInstalls.id, id)))
        .returning();
      return rows[0] ?? null;
    },
    /**
     * What a run leaves on the install: when it ran, when it last ran without an error, the
     * error, the state. Run bookkeeping, like a session's heartbeat: it does not move
     * `updatedAt`, which says when a person last changed the install.
     */
    async recordRun(
      id: string,
      run: { lastRunAt: Date; lastOkAt?: Date; lastError: string | null; state?: unknown },
    ): Promise<ConnectorInstallRow | null> {
      const rows = await executor
        .update(connectorInstalls)
        .set({
          lastRunAt: run.lastRunAt,
          lastError: run.lastError,
          ...(run.lastOkAt === undefined ? {} : { lastOkAt: run.lastOkAt }),
          ...(run.state === undefined ? {} : { state: run.state }),
        })
        .where(and(inWorkspace, eq(connectorInstalls.id, id)))
        .returning();
      return rows[0] ?? null;
    },
    /**
     * Secrets that a run or Test connection got from the vendor, such as a refreshed token,
     * sealed by the server. Written only while the stored secrets are still
     * `expect`, the ones the run opened, so a person's newer secrets are never overwritten.
     * Run bookkeeping: it does not move `updatedAt` and appends no event. Answers whether it
     * wrote.
     */
    async storeSecrets(
      id: string,
      next: { sealed: string; names: string[] },
      expect: string | null,
    ): Promise<boolean> {
      const rows = await executor
        .update(connectorInstalls)
        .set({ secrets: next.sealed, secretNames: next.names })
        .where(
          and(
            inWorkspace,
            eq(connectorInstalls.id, id),
            expect === null
              ? isNull(connectorInstalls.secrets)
              : eq(connectorInstalls.secrets, expect),
          ),
        )
        .returning({ id: connectorInstalls.id });
      return rows.length > 0;
    },
    async remove(id: string): Promise<void> {
      await executor
        .delete(connectorInstalls)
        .where(and(inWorkspace, eq(connectorInstalls.id, id)));
    },
    /** Makes the `manual` install of a project, with the project. */
    async createManual(projectId: string, at: Date): Promise<void> {
      await executor
        .insert(connectorInstalls)
        .values(manualInstallValues(scope.workspaceId, projectId, at));
    },
  };
}
