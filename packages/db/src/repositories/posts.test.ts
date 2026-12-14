import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
 * The post queue's table: what the database itself refuses, so that a bug in a
 * service cannot leave a post approved by no one or by an agent, the guarded change
 * of status, the files of a post and ReviewSeen.
 */

describe.each(testEngines)('posts on %s', (engine) => {
  let test: TestDatabase;
  let home: TestWorkspace;
  let away: TestWorkspace;
  let app: ProjectRow;

  const reposOf = (workspace: TestWorkspace, executor = test.db) =>
    repositories(executor, workspaceScope(workspace.workspace.id));

  const fresh = (fields: Partial<NewPost> = {}): NewPost => ({
    projectId: app.id,
    channel: 'X',
    text: 'Export any note as a PDF.',
    status: 'needs_ok',
    textBy: 'agent',
    ...fields,
  });

  beforeAll(async () => {
    test = await createTestDatabase(engine);
    home = await createTestWorkspace(test.db);
    away = await createTestWorkspace(test.db);
    app = await test.db.transaction((tx) =>
      reposOf(home, tx).projects.create(
        { name: 'App', key: 'APP', slug: 'app', kind: 'app' },
        { by: home.by },
      ),
    );
    // A project whose approved posts wait for Mark posted: it has no outbound webhook.
    byHand = await test.db.transaction((tx) =>
      reposOf(home, tx).projects.create(
        { name: 'Web', key: 'WEB', slug: 'web', kind: 'app' },
        { by: home.by },
      ),
    );
    awayApp = await test.db.transaction((tx) =>
      reposOf(away, tx).projects.create(
        { name: 'App', key: 'APP', slug: 'app', kind: 'app' },
        { by: away.by },
      ),
    );
    for (const [workspace, project] of [
      [home, app],
      [away, awayApp],
    ] as const) {
      await reposOf(workspace).connectorInstalls.create(
        {
          projectId: project.id,
          connector: 'webhook-publisher',
          name: 'scheduler',
          settings: {},
          schedule: 'none',
        },
        { by: workspace.by },
      );
    }
  }, 60_000);

  afterAll(async () => {
    await test.destroy();
  });

  it('makes a post at rev 1 with no approval', async () => {
    const post = await reposOf(home).posts.create(fresh(), { by: home.by });
    expect(post).toMatchObject({ rev: 1, status: 'needs_ok', approvedById: null, fileIds: [] });
  });

  it('refuses an approved post with no approval, and an approval that is not a person’s', async () => {
    await expect(
      reposOf(home).posts.create(fresh({ status: 'approved' }), { by: home.by }),
    ).rejects.toThrow();
    await expect(
      reposOf(home).posts.create(
        fresh({
          status: 'approved',
          approvedByKind: 'agent' as 'user',
          approvedById: randomUUID(),
          approvedAt: new Date(),
        }),
        { by: home.by },
      ),
    ).rejects.toThrow();
    await expect(
      reposOf(home).posts.create(
        fresh({
          status: 'approved',
          approvedByKind: 'user',
          approvedById: home.owner.id,
          approvedAt: new Date(),
        }),
        { by: home.by },
      ),
    ).resolves.toMatchObject({ status: 'approved' });
  });

  it('refuses a post whose project is in another workspace', async () => {
    await expect(reposOf(away).posts.create(fresh(), { by: away.by })).rejects.toThrow();
  });

  it('writes a change only while the post has the status it was read with', async () => {
    const post = await reposOf(home).posts.create(fresh(), { by: home.by });
    const approved = await reposOf(home).posts.update(
      post.id,
      {
        status: 'approved',
        approvedByKind: 'user',
        approvedById: home.owner.id,
        approvedAt: new Date(),
      },
      { by: home.by },
      { status: 'needs_ok' },
    );
    expect(approved?.status).toBe('approved');
    // A second change from the same reading finds the post moved on.
    expect(
      await reposOf(home).posts.update(
        post.id,
        { status: 'skipped' },
        { by: home.by },
        { status: 'needs_ok' },
      ),
    ).toBeNull();
    // And from another rev.
    expect(
      await reposOf(home).posts.update(
        post.id,
        { text: 'Other' },
        { by: home.by },
        { status: 'approved', rev: 7 },
      ),
    ).toBeNull();
  });

  it('the publishing job reads only approved posts of a person that are due and not manual', async () => {
    const now = new Date();
    const approval = {
      approvedByKind: 'user' as const,
      approvedById: home.owner.id,
      approvedAt: now,
    };
    const due = await reposOf(home).posts.create(
      fresh({ status: 'approved', ...approval, scheduledAt: new Date(now.getTime() - 1000) }),
      { by: home.by },
    );
    const later = await reposOf(home).posts.create(
      fresh({ status: 'approved', ...approval, scheduledAt: new Date(now.getTime() + 3600_000) }),
      { by: home.by },
    );
    const manual = await reposOf(home).posts.create(
      fresh({ status: 'approved', ...approval, manual: true }),
      {
        by: home.by,
      },
    );
    const asked = await reposOf(home).posts.create(fresh(), { by: home.by });
    const ids = (await duePosts(test.db, now)).map((one) => one.id);
    expect(ids).toContain(due.id);
    for (const one of [later, manual, asked]) expect(ids).not.toContain(one.id);
  });

  it('a file named by a post of its own workspace is attached as post media', async () => {
    const file = await reposOf(home).files.create(
      {
        projectId: app.id,
        storageKey: `test/${randomUUID()}`,
        name: 'shot.png',
        mime: 'image/png',
        bytes: 1,
        sha256: '0'.repeat(64),
        purpose: 'post_media',
        uploadedByKind: 'user',
        uploadedById: home.owner.id,
      },
      { by: home.by },
    );
    expect(await fileAttachments(test.db, file.id)).toEqual([]);
    await reposOf(home).posts.create(fresh({ fileIds: [file.id] }), { by: home.by });
    expect(await fileAttachments(test.db, file.id)).toEqual(['post_media']);
  });

  it('keeps one ReviewSeen per person and project, moved in place', async () => {
    const first = new Date('2026-11-10T10:00:00Z');
    const second = new Date('2026-11-12T10:00:00Z');
    expect(await reposOf(home).reviewSeen.get(app.id, home.owner.id)).toBeNull();
    await reposOf(home).reviewSeen.mark(app.id, home.owner.id, first);
    await reposOf(home).reviewSeen.mark(app.id, home.owner.id, second);
    expect((await reposOf(home).reviewSeen.get(app.id, home.owner.id))?.seenAt.getTime()).toBe(
      second.getTime(),
    );
  });
});
