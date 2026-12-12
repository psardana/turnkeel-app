import type { PrincipalRef } from '@turnkeel/protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { repositories } from './index.js';
import type { NewCard } from './cards.js';
import type { ProjectRow } from '../rows.js';
import { workspaceScope } from '../scope.js';
import {
  createTestDatabase,
  createTestWorkspace,
  testEngines,
  type TestDatabase,
  type TestWorkspace,
} from '../testing/index.js';

describe.each(testEngines)('planning tables on %s', (engine) => {
  let test: TestDatabase;
  let home: TestWorkspace;
  let app: ProjectRow;
  let web: ProjectRow;
  let by: { by: PrincipalRef };

  const repos = (executor = test.db) => repositories(executor, workspaceScope(home.workspace.id));

  const newCard = (project: ProjectRow, fields: Partial<NewCard> = {}): NewCard => ({
    projectId: project.id,
    title: 'A card',
    body: '',
    owner: null,
    column: 'todo',
    priority: 'normal',
    rank: 'V',
    area: null,
    waitingFor: null,
    blockedBy: [],
    byHand: false,
    links: [],
    titleBy: 'user',
    bodyBy: 'user',
    ...fields,
  });

  beforeAll(async () => {
    test = await createTestDatabase(engine);
    home = await createTestWorkspace(test.db);
    by = { by: home.by };
    const project = (key: string) =>
      test.db.transaction((tx) =>
        repos(tx).projects.create(
          { name: key, key, slug: key.toLowerCase(), kind: 'app' },
          { by: home.by },
        ),
      );
    app = await project('APP');
    web = await project('WEB');
  }, 60_000);

  afterAll(async () => {
    await test.destroy();
  });

  it('starts a new workspace with the Gantt on, the other three switches off and the time zone UTC', async () => {
    const workspace = await repos().workspace.get();
    expect(workspace?.timeZone).toBe('UTC');
    expect(workspace?.planning).toEqual({
      recurring: false,
      timeTracking: false,
      gantt: true,
      savedViews: false,
    });
  });

  it('refuses a card whose milestone is of another project', async () => {
    const other = await test.db.transaction((tx) =>
      repos(tx).milestones.create(
        { projectId: web.id, key: 'beta', name: 'Beta', on: '2026-12-01', description: null },
        by,
      ),
    );
    await expect(
      test.db.transaction((tx) =>
        repos(tx).cards.create(newCard(app, { milestoneId: other.id }), by),
      ),
    ).rejects.toThrow();
  });

  it('a plan moves neither rev nor updatedAt; a start after the due date is kept', async () => {
    const card = await test.db.transaction((tx) => repos(tx).cards.create(newCard(app), by));
    const planned = await repos().cards.setPlan(card.id, {
      dueOn: '2026-11-20',
      startOn: '2026-11-25',
    });
    expect(planned?.rev).toBe(card.rev);
    expect(planned?.updatedAt.getTime()).toBe(card.updatedAt.getTime());
    expect([planned?.dueOn, planned?.startOn]).toEqual(['2026-11-20', '2026-11-25']);
  });

  it('removing a label takes it off every card and every rule in one statement each', async () => {
    const label = await test.db.transaction((tx) =>
      repos(tx).labels.create({ projectId: app.id, name: 'Bug', colour: 'pink' }, by),
    );
    const keep = await test.db.transaction((tx) =>
      repos(tx).labels.create({ projectId: app.id, name: 'Store', colour: 'blue' }, by),
    );
    const a = await test.db.transaction((tx) =>
      repos(tx).cards.create(newCard(app, { labelIds: [label.id, keep.id] }), by),
    );
    const b = await test.db.transaction((tx) =>
      repos(tx).cards.create(newCard(app, { labelIds: [label.id] }), by),
    );
    const rule = await test.db.transaction((tx) =>
      repos(tx).recurrenceRules.create(
        {
          projectId: app.id,
          template: {
            title: 'Weekly update',
            body: '',
            owner: null,
            priority: 'normal',
            area: null,
            labelIds: [label.id, keep.id],
            milestoneId: null,
            checklist: [],
          },
          every: 1,
          unit: 'week',
          weekdays: [1],
          monthDay: null,
          startsOn: '2026-11-16',
          dueAfterDays: 0,
          textBy: 'user',
        },
        by,
      ),
    );
    const touched = await test.db.transaction(async (tx) => {
      const removed = await repos(tx).cards.removeLabel(app.id, label.id);
      await repos(tx).recurrenceRules.removeLabel(app.id, label.id);
      return removed;
    });
    expect(touched.map((one) => one.id).sort()).toEqual([a.id, b.id].sort());
    expect((await repos().cards.get(a.id))?.labelIds).toEqual([keep.id]);
    expect((await repos().cards.get(b.id))?.labelIds).toEqual([]);
    expect((await repos().recurrenceRules.get(rule.id))?.template.labelIds).toEqual([keep.id]);
  });

  it('a ticked item has who and when, and an unticked one neither', async () => {
    const card = await test.db.transaction((tx) => repos(tx).cards.create(newCard(app), by));
    const [item] = await repos().checklist.create(
      [{ cardId: card.id, text: 'Write it', rank: 'V', textBy: 'user' }],
      by,
    );
    const at = new Date('2026-11-12T10:00:00.000Z');
    const ticked = await repos().checklist.update(
      item!.id,
      { done: { by: { kind: 'user', id: home.by.id }, at } },
      by,
    );
    expect(ticked).toMatchObject({ done: true, doneById: home.by.id, doneAt: at });
    const unticked = await repos().checklist.update(item!.id, { done: null }, by);
    expect(unticked).toMatchObject({ done: false, doneById: null, doneAt: null });
    expect(await repos().checklist.countsFor([card.id])).toEqual(
      new Map([[card.id, { done: 0, total: 1 }]]),
    );
  });

  it('refuses a time entry written by anyone but a person', async () => {
    const card = await test.db.transaction((tx) => repos(tx).cards.create(newCard(app), by));
    await expect(
      repos().timeEntries.create(
        {
          projectId: app.id,
          cardId: card.id,
          userId: home.by.id,
          on: '2026-11-12',
          minutes: 30,
          note: null,
        },
        { by: { kind: 'agent', id: home.by.id } },
      ),
    ).rejects.toThrow();
    await expect(
      repos().timeEntries.create(
        {
          projectId: web.id,
          cardId: card.id,
          userId: home.by.id,
          on: '2026-11-12',
          minutes: 30,
          note: null,
        },
        by,
      ),
    ).rejects.toThrow();
  });
});
