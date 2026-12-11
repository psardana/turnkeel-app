import { randomUUID } from 'node:crypto';
import type { PrincipalRef } from '@turnkeel/protocol';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { queryRows } from '../database.js';
import { claimDueInstall, dueInstalls, fileAttachments } from '../directory.js';
import type { ProjectRow } from '../rows.js';
import { workspaceScope } from '../scope.js';
import {
  createTestDatabase,
  createTestWorkspace,
  testEngines,
  type TestDatabase,
  type TestWorkspace,
} from '../testing/index.js';
import { repositories } from './index.js';

/*
 * The tables of Launch: an install and a listing row are always in the
 * workspace of their project and listing, a file is found by the listing rows of its
 * own workspace, and the scheduled job claims an install before it runs it.
 */

describe.each(testEngines)('listings and connector installs on %s', (engine) => {
  let test: TestDatabase;
  let home: TestWorkspace;
  let away: TestWorkspace;
  let app: ProjectRow;
  let foreign: ProjectRow;
  let by: { by: PrincipalRef; at: Date };

  const reposOf = (workspace: TestWorkspace, executor = test.db) =>
    repositories(executor, workspaceScope(workspace.workspace.id));

  const listingIn = (workspace: TestWorkspace, project: ProjectRow) =>
    reposOf(workspace).listings.create(
      {
        projectId: project.id,
        key: `l-${randomUUID().slice(0, 8)}`,
        title: 'Listing',
        store: 'chrome',
        intro: null,
        groups: [{ title: 'G', intro: null }],
        sourceFile: '.turnkeel/listings/a.md',
      },
      { by: workspace.by },
    );

  const row = (key: string, fileIds: string[] = []) => ({
    key,
    n: 1,
    groupTitle: 'G',
    label: key,
    value: '',
    files: fileIds.map((fileId) => ({ path: `assets/${key}.png`, fileId })),
    fileIds,
  });

  const install = (workspace: TestWorkspace, project: ProjectRow | null, schedule = 'hourly') =>
    reposOf(workspace).connectorInstalls.create(
      {
        projectId: project?.id ?? null,
        connector: 'app-store-connect',
        name: `i-${randomUUID().slice(0, 8)}`,
        settings: {},
        schedule: schedule as 'hourly',
      },
      { by: workspace.by },
    );

  beforeAll(async () => {
    test = await createTestDatabase(engine);
    home = await createTestWorkspace(test.db);
    away = await createTestWorkspace(test.db);
    by = { by: home.by, at: new Date() };
    const project = (workspace: TestWorkspace, key: string) =>
      test.db.transaction((tx) =>
        reposOf(workspace, tx).projects.create(
          { name: key, key, slug: key.toLowerCase(), kind: 'app' },
          { by: workspace.by },
        ),
      );
    app = await project(home, 'APP');
    foreign = await project(away, 'FOR');
  }, 60_000);

  afterAll(async () => {
    await test.destroy();
  });

  it('refuses an install whose project is in another workspace', async () => {
    await expect(install(away, app)).rejects.toThrow();
    // Its own project, and the workspace's own install with no project, are fine.
    await expect(install(away, foreign)).resolves.toMatchObject({ projectId: foreign.id });
    await expect(install(away, null)).resolves.toMatchObject({ projectId: null });
  });

  it('refuses a listing row whose listing is in another workspace', async () => {
    const listing = await listingIn(home, app);
    await expect(reposOf(away).listings.addRow(listing.id, row('x'))).rejects.toThrow();
    await expect(reposOf(home).listings.addRow(listing.id, row('x'))).resolves.toMatchObject({
      listingId: listing.id,
    });
  });

  it('a file is attached to a listing row of its own workspace only, through an index on file_ids', async () => {
    const file = await reposOf(home).files.create(
      {
        projectId: app.id,
        storageKey: `test/${randomUUID()}`,
        name: 'shot.png',
        mime: 'image/png',
        bytes: 1,
        sha256: '0'.repeat(64),
        purpose: 'listing_file',
        uploadedByKind: 'user',
        uploadedById: home.owner.id,
      },
      by,
    );
    // A row of another workspace that names the file does not attach it.
    const elsewhere = await listingIn(away, foreign);
    await reposOf(away).listings.addRow(elsewhere.id, row('other', [file.id]));
    expect(await fileAttachments(test.db, file.id)).toEqual([]);
    const listing = await listingIn(home, app);
    await reposOf(home).listings.addRow(listing.id, row('shot', [file.id]));
    expect(await fileAttachments(test.db, file.id)).toEqual(['listing_file']);
    const indexes = await queryRows<{ definition: string }>(
      test.db,
      sql`select indexdef::text as definition from pg_indexes where indexname = 'listing_rows_file_ids_idx'`,
    );
    expect(indexes[0]?.definition).toMatch(/USING gin \(file_ids\)/);
  });

  it('a due install is claimed once: the claim stamps when it ran, and a second claim finds it no longer due', async () => {
    const now = new Date();
    const first = await install(home, app);
    const daily = await install(home, app, 'daily');
    const due = (await dueInstalls(test.db, now, ['app-store-connect'])).map((one) => one.id);
    expect(due).toEqual(expect.arrayContaining([first.id, daily.id]));
    expect(await dueInstalls(test.db, now, [])).toEqual([]);
    expect(await dueInstalls(test.db, now, ['manual'])).toEqual([]);

    const claimed = await claimDueInstall(test.db, first.id, now);
    expect(claimed?.lastRunAt?.getTime()).toBe(now.getTime());
    expect(await claimDueInstall(test.db, first.id, now)).toBeNull();
    // Two claims at once: one wins.
    const both = await Promise.all([
      claimDueInstall(test.db, daily.id, now),
      claimDueInstall(test.db, daily.id, now),
    ]);
    expect(both.filter((one) => one !== null)).toHaveLength(1);
    const after = (await dueInstalls(test.db, now, ['app-store-connect'])).map((one) => one.id);
    expect(after).not.toContain(first.id);
    expect(after).not.toContain(daily.id);
    // An hour later the hourly one is due again; the daily one is not.
    const later = new Date(now.getTime() + 61 * 60 * 1000);
    const again = (await dueInstalls(test.db, later, ['app-store-connect'])).map((one) => one.id);
    expect(again).toContain(first.id);
    expect(again).not.toContain(daily.id);
  });

  it('an install that never ran comes first, and a disabled one is never claimed', async () => {
    const now = new Date();
    const old = await install(home, app);
    await reposOf(home).connectorInstalls.recordRun(old.id, {
      lastRunAt: new Date(now.getTime() - 3 * 60 * 60 * 1000),
      lastError: null,
    });
    const fresh = await install(home, app);
    const order = (await dueInstalls(test.db, now, ['app-store-connect'])).map((one) => one.id);
    expect(order.indexOf(fresh.id)).toBeLessThan(order.indexOf(old.id));
    await reposOf(home).connectorInstalls.update(
      fresh.id,
      { disabledAt: now },
      { by: home.by, at: now },
    );
    expect(await claimDueInstall(test.db, fresh.id, now)).toBeNull();
  });
});
