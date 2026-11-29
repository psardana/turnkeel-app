import type { PrincipalRef } from '@turnkeel/protocol';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { queryRows } from '../database.js';
import { ConflictError, isAppendOnlyViolation } from '../errors.js';
import { findCardPlace, findPartyWorkspace } from '../directory.js';
import { repositories } from './index.js';
import type { NewCard } from './cards.js';
import { toCard, toStatusLine, type ProjectRow } from '../rows.js';
import { workspaceScope } from '../scope.js';
import {
  createTestDatabase,
  createTestWorkspace,
  testEngines,
  type TestDatabase,
  type TestWorkspace,
} from '../testing/index.js';

describe.each(testEngines)('cards, status lines and parties on %s', (engine) => {
  let test: TestDatabase;
  let home: TestWorkspace;
  let away: TestWorkspace;
  let app: ProjectRow;
  let web: ProjectRow;
  let foreign: ProjectRow;
  let by: { by: PrincipalRef };

  const reposOf = (workspace: TestWorkspace, executor = test.db) =>
    repositories(executor, workspaceScope(workspace.workspace.id));

  function newCard(project: ProjectRow, fields: Partial<NewCard> = {}): NewCard {
    return {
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
    };
  }

  const create = (workspace: TestWorkspace, card: NewCard) =>
    test.db.transaction((tx) => reposOf(workspace, tx).cards.create(card, by));

  beforeAll(async () => {
    test = await createTestDatabase(engine);
    home = await createTestWorkspace(test.db);
    away = await createTestWorkspace(test.db);
    by = { by: home.by };
    const project = (workspace: TestWorkspace, key: string) =>
      test.db.transaction((tx) =>
        reposOf(workspace, tx).projects.create(
          { name: key, key, slug: key.toLowerCase(), kind: 'app' },
          { by: workspace.by },
        ),
      );
    app = await project(home, 'APP');
    web = await project(home, 'WEB');
    foreign = await project(away, 'FOR');
  }, 60_000);

  afterAll(async () => {
    await test.destroy();
  });

  it('numbers the cards of each project from 1, and never twice', async () => {
    const first = await create(home, newCard(app));
    const second = await create(home, newCard(app));
    const other = await create(home, newCard(web));
    expect([first.number, second.number, other.number]).toEqual([1, 2, 1]);
    expect(toCard(second, app.key)).toMatchObject({ key: 'APP-2', rev: 1, owner: null });
    // Two cards made at once still get two numbers.
    const both = await Promise.all([create(home, newCard(app)), create(home, newCard(app))]);
    expect(new Set(both.map((card) => card.number)).size).toBe(2);
  });

  it('refuses a card whose project is in another workspace', async () => {
    await expect(create(home, newCard(foreign))).rejects.toThrow();
  });

  it('keeps a done card in Done, and a waitingFor with a party or a date', async () => {
    await expect(create(home, newCard(app, { column: 'done' }))).rejects.toThrow();
    await expect(
      create(home, newCard(app, { waitingFor: { partyId: null, until: null, note: 'x' } })),
    ).rejects.toThrow();
    const done = await create(home, newCard(app, { column: 'done', doneAt: new Date() }));
    expect(done.doneAt).not.toBeNull();
  });

  it('finds where a card is, from its id alone', async () => {
    const card = await create(home, newCard(web));
    expect(await findCardPlace(test.db, card.id)).toEqual({
      workspaceId: home.workspace.id,
      projectId: web.id,
    });
    expect(await findCardPlace(test.db, '99999999-9999-4999-8999-999999999999')).toBeNull();
  });

  it('changes a card, and moves rev only when asked', async () => {
    const card = await create(home, newCard(app));
    const moved = await reposOf(home).cards.update(card.id, { column: 'doing' }, by);
    expect(moved).toMatchObject({ column: 'doing', rev: 1 });
    const edited = await reposOf(home).cards.update(card.id, { title: 'New' }, by, {
      bumpRev: true,
    });
    expect(edited).toMatchObject({ title: 'New', rev: 2 });
    // Another workspace's repositories do not find it.
    expect(await reposOf(away).cards.update(card.id, { title: 'x' }, by)).toBeNull();
    expect(await reposOf(away).cards.get(card.id)).toBeNull();
  });

  it('orders ranks by character code and finds the neighbours of one', async () => {
    const project = await test.db.transaction((tx) =>
      reposOf(home, tx).projects.create(
        { name: 'Ranks', key: 'RNK', slug: 'ranks', kind: 'app' },
        by,
      ),
    );
    for (const rank of ['a', 'B', '9', 'Z']) await create(home, newCard(project, { rank }));
    const cards = reposOf(home).cards;
    expect(await cards.rankNeighbours(project.id, null)).toEqual({ below: 'a', above: null });
    expect(await cards.rankNeighbours(project.id, 'B')).toEqual({ below: '9', above: 'Z' });
    expect(await cards.rankNeighbours(project.id, 'Z')).toEqual({ below: 'B', above: 'a' });
  });

  it('lists the ranks of a project in order, finds a shared rank, and sets ranks alone', async () => {
    const project = await test.db.transaction((tx) =>
      reposOf(home, tx).projects.create(
        { name: 'Spread', key: 'SPR', slug: 'spread', kind: 'app' },
        by,
      ),
    );
    const one = await create(home, newCard(project, { rank: 'b' }));
    const two = await create(home, newCard(project, { rank: 'a' }));
    const three = await create(home, newCard(project, { rank: 'a' }));
    const cards = reposOf(home).cards;
    expect((await cards.listRanks(project.id)).map((card) => card.id)).toEqual([
      two.id,
      three.id,
      one.id,
    ]);
    expect((await cards.listRanks(project.id, two.id)).map((card) => card.id)).toEqual([
      three.id,
      one.id,
    ]);
    expect(await cards.rankShared(project.id, 'a', [two.id])).toBe(true);
    expect(await cards.rankShared(project.id, 'a', [two.id, three.id])).toBe(false);
    await cards.setRanks([{ id: three.id, rank: 'B' }]);
    const after = await cards.get(three.id);
    expect(after).toMatchObject({ rank: 'B', updatedAt: three.updatedAt, rev: three.rev });
    expect(await cards.rankShared(project.id, 'a', [two.id])).toBe(false);
  });

  it('lists open cards, the newest done ones, and the cards a card blocks', async () => {
    const project = await test.db.transaction((tx) =>
      reposOf(home, tx).projects.create(
        { name: 'Lists', key: 'LST', slug: 'lists', kind: 'app' },
        by,
      ),
    );
    const blocker = await create(home, newCard(project, { title: 'Share sheet' }));
    const blocked = await create(home, newCard(project, { blockedBy: [blocker.id] }));
    const archived = await create(home, newCard(project, { blockedBy: [blocker.id] }));
    await reposOf(home).cards.update(archived.id, { archivedAt: new Date() }, by);
    const older = await create(
      home,
      newCard(project, { column: 'done', doneAt: new Date('2026-11-01T00:00:00Z') }),
    );
    const newer = await create(
      home,
      newCard(project, {
        column: 'done',
        doneAt: new Date('2026-11-05T00:00:00Z'),
        owner: { kind: 'user', id: home.owner.id },
      }),
    );
    const cards = reposOf(home).cards;
    expect((await cards.listOpen([project.id])).map((card) => card.id).sort()).toEqual(
      [blocker.id, blocked.id].sort(),
    );
    expect(await cards.listDone(project.id, {}, 1)).toEqual({ rows: [newer], total: 2 });
    expect((await cards.listDone(project.id, { owner: 'none' }, 6)).rows).toEqual([older]);
    expect((await cards.listBlockedBy(blocker.id, project.id)).map((card) => card.id)).toEqual([
      blocked.id,
    ]);
    expect((await cards.blockingEdges(project.id)).length).toBe(5);
    // The text filter: the title, without regard to case, or the number with or without the key.
    expect(await cards.openIdsMatching(project.id, { query: 'share' })).toEqual(
      new Set([blocker.id]),
    );
    expect(await cards.openIdsMatching(project.id, { query: `LST-${blocked.number}` })).toEqual(
      new Set([blocked.id]),
    );
    expect(await cards.openIdsMatching(project.id, { query: '100%' })).toEqual(new Set());
  });

  it('keeps status lines for good, and finds the newest of each card', async () => {
    const card = await create(home, newCard(app));
    const lines = reposOf(home).statusLines;
    const first = await lines.add({
      cardId: card.id,
      text: 'Started',
      by: home.by as { kind: 'user'; id: string },
      at: new Date('2026-11-10T10:00:00Z'),
    });
    const second = await lines.add({
      cardId: card.id,
      text: 'Sent to Apple',
      by: { kind: 'user', id: home.owner.id },
      at: new Date('2026-11-10T11:00:00Z'),
    });
    expect((await lines.listForCard(card.id)).map((line) => line.id)).toEqual([
      second.id,
      first.id,
    ]);
    expect((await lines.newestFor([card.id])).get(card.id)?.id).toBe(second.id);
    expect(toStatusLine(second)).toMatchObject({ text: 'Sent to Apple', draft: null });

    // The table refuses any change to a line.
    for (const statement of [
      sql`update status_lines set text = 'changed'`,
      sql`delete from status_lines`,
      sql`truncate status_lines`,
    ]) {
      const error = await queryRows(test.db, statement).then(
        () => null,
        (caught: unknown) => caught,
      );
      expect(isAppendOnlyViolation(error)).toBe(true);
    }
  });

  it('a status line belongs to a card of its own workspace', async () => {
    const card = await create(home, newCard(app));
    await expect(
      reposOf(away).statusLines.add({
        cardId: card.id,
        text: 'x',
        by: { kind: 'user', id: away.owner.id },
      }),
    ).rejects.toThrow();
  });

  it('makes a party once per name, without regard to case, and renames it', async () => {
    const parties = reposOf(home).parties;
    const made = await test.db.transaction((tx) =>
      reposOf(home, tx).parties.findOrCreate('Apple', by),
    );
    expect(made.created).toBe(true);
    const again = await test.db.transaction((tx) =>
      reposOf(home, tx).parties.findOrCreate('APPLE', by),
    );
    expect(again).toEqual({ party: made.party, created: false });
    // Another workspace has its own parties.
    const theirs = await reposOf(away).parties.findOrCreate('Apple', { by: away.by });
    expect(theirs.party.id).not.toBe(made.party.id);
    expect(await findPartyWorkspace(test.db, made.party.id)).toBe(home.workspace.id);

    await parties.findOrCreate('Google Play', by);
    await expect(
      test.db.transaction((tx) =>
        reposOf(home, tx).parties.rename(made.party.id, 'google play', by),
      ),
    ).rejects.toBeInstanceOf(ConflictError);
    const renamed = await parties.rename(made.party.id, 'Apple Inc', by);
    expect(renamed?.name).toBe('Apple Inc');
  });

  it('lists the parties the cards of some projects name', async () => {
    const parties = reposOf(home).parties;
    const { party: vendor } = await parties.findOrCreate('Vendor', by);
    const { party: lawyer } = await parties.findOrCreate('Lawyer', by);
    await create(home, newCard(web, { owner: { kind: 'party', id: vendor.id } }));
    await create(
      home,
      newCard(app, { waitingFor: { partyId: lawyer.id, until: null, note: null } }),
    );
    expect((await parties.listNamedIn([web.id])).map((party) => party.name)).toEqual(['Vendor']);
    expect((await parties.listNamedIn([app.id, web.id])).map((party) => party.name)).toEqual([
      'Lawyer',
      'Vendor',
    ]);
    // R1: a waitingFor names a party of the card's own workspace.
    const { party: elsewhere } = await reposOf(away).parties.findOrCreate('Elsewhere', {
      by: away.by,
    });
    await expect(
      create(
        home,
        newCard(app, { waitingFor: { partyId: elsewhere.id, until: null, note: null } }),
      ),
    ).rejects.toThrow();
  });
});
