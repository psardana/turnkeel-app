import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { queryRows } from './database.js';
import { defaultMigrationsFolder, runMigrations } from './migrate.js';
import { createTestDatabase, testEngines, type TestDatabase } from './testing/index.js';

/*
 * Migration 0016: the keys and checks that back the services of
 * planning. It is applied to a database that already holds planning's rows from 0015, which
 * it keeps, and afterwards the database itself refuses what only the services refused.
 */

const ws = '00000000-0000-4000-8000-0000000000a1';
const other = '00000000-0000-4000-8000-0000000000a2';
const project = '00000000-0000-4000-8000-0000000000b1';
const project2 = '00000000-0000-4000-8000-0000000000b2';
const person = '00000000-0000-4000-8000-000000000001';
const milestone = '00000000-0000-4000-8000-0000000000c1';
const milestone2 = '00000000-0000-4000-8000-0000000000c2';
const card = (n: number) => `00000000-0000-4000-8000-00000000d00${n}`;
const rule = '00000000-0000-4000-8000-0000000000e1';
const nobody = '00000000-0000-4000-8000-00000000ffff';
const audit = `now(), 'user', '${person}', now(), 'user', '${person}'`;
const auditColumns =
  'created_at, created_by_kind, created_by_id, updated_at, updated_by_kind, updated_by_id';

/** The migrations up to and with `last`, in a folder of their own with their journal. */
function migrationsUpTo(last: string): string {
  const folder = mkdtempSync(path.join(tmpdir(), 'turnkeel-mig-'));
  const files = readdirSync(defaultMigrationsFolder).filter(
    (file) => file.endsWith('.sql') && file.slice(0, 4) <= last,
  );
  for (const file of files)
    cpSync(path.join(defaultMigrationsFolder, file), path.join(folder, file));
  const journal = JSON.parse(
    readFileSync(path.join(defaultMigrationsFolder, 'meta', '_journal.json'), 'utf8'),
  ) as { entries: { tag: string }[] };
  journal.entries = journal.entries.filter((entry) => entry.tag.slice(0, 4) <= last);
  cpSync(path.join(defaultMigrationsFolder, 'meta'), path.join(folder, 'meta'), {
    recursive: true,
  });
  writeFileSync(path.join(folder, 'meta', '_journal.json'), JSON.stringify(journal));
  return folder;
}

describe.each(testEngines)('migration 0016 on %s', (engine) => {
  let test: TestDatabase;
  let folder: string;
  const run = (text: string) => test.db.execute(sql.raw(text));

  beforeAll(async () => {
    test = await createTestDatabase(engine, { migrate: false });
    folder = migrationsUpTo('0015');
    await runMigrations(test.handle, { migrationsFolder: folder });
    // What 0015 holds after some use of planning, each row as the services write it.
    await run(
      `insert into "user" (id, name, email, email_verified, created_at, updated_at) values ('${person}', 'P', 'p@example.com', true, now(), now())`,
    );
    for (const [id, slug] of [
      [ws, 'a'],
      [other, 'b'],
    ] as const) {
      await run(
        `insert into workspaces (id, name, slug, base_currency, ${auditColumns}) values ('${id}', 'W', '${slug}', 'EUR', ${audit})`,
      );
    }
    for (const [id, key] of [
      [project, 'PP'],
      [project2, 'QQ'],
    ] as const) {
      await run(
        `insert into projects (id, workspace_id, name, key, slug, kind, launch_date, ${auditColumns}) values ('${id}', '${ws}', '${key}', '${key}', '${key.toLowerCase()}', 'app', '2027-01-01', ${audit})`,
      );
    }
    for (const [id, owner, key] of [
      [milestone, project, 'beta'],
      [milestone2, project2, 'beta'],
    ] as const) {
      await run(
        `insert into milestones (id, workspace_id, project_id, key, name, "on", description, ${auditColumns}) values ('${id}', '${ws}', '${owner}', '${key}', 'Beta', '2027-01-01', 'Text', ${audit})`,
      );
    }
    await run(`update projects set launch_milestone_id = '${milestone}' where id = '${project}'`);
    for (const n of [1, 2]) {
      await run(
        `insert into cards (id, workspace_id, project_id, number, title, "column", priority, rank, title_by, body_by, ${auditColumns}) values ('${card(n)}', '${ws}', '${project}', ${n}, 't', 'todo', 'normal', 'V${n}', 'user', 'user', ${audit})`,
      );
    }
    await run(
      `insert into recurrence_rules (id, workspace_id, project_id, template, every, unit, weekdays, starts_on, text_by, last_card_id, ${auditColumns}) values ('${rule}', '${ws}', '${project}', '{}'::jsonb, 1, 'week', '{1,5}', '2027-01-01', 'user', '${card(1)}', ${audit})`,
    );
    await run(
      `insert into time_entries (id, workspace_id, project_id, card_id, user_id, "on", minutes, note, ${auditColumns}) values (gen_random_uuid(), '${ws}', '${project}', '${card(1)}', '${person}', '2026-11-01', 30, 'n', ${audit})`,
    );
    await run(
      `insert into saved_views (id, workspace_id, project_id, owner_user_id, name, view, query, ${auditColumns}) values (gen_random_uuid(), '${ws}', '${project}', '${person}', 'Mine', 'lanes', '{}'::jsonb, ${audit})`,
    );
    await run(
      `insert into checklist_items (id, workspace_id, card_id, text, rank, text_by, done, done_by_kind, done_by_id, done_at, ${auditColumns}) values (gen_random_uuid(), '${ws}', '${card(1)}', 'Item', 'V', 'user', true, 'user', '${person}', now(), ${audit})`,
    );
    await runMigrations(test.handle);
  }, 120_000);

  afterAll(async () => {
    rmSync(folder, { recursive: true, force: true });
    await test.destroy();
  });

  it('applies to a database that holds planning, and keeps every row', async () => {
    const [project1] = await queryRows<{ id: string | null }>(
      test.db,
      sql`select launch_milestone_id::text as id from projects where id = ${project}::uuid`,
    );
    expect(project1?.id).toBe(milestone);
    const counts = await queryRows<{ n: string }>(
      test.db,
      sql`select (select count(*) from recurrence_rules) + (select count(*) from time_entries) + (select count(*) from saved_views) + (select count(*) from checklist_items) as n`,
    );
    expect(Number(counts[0]?.n)).toBe(4);
  });

  const refused = async (text: string) => {
    await expect(run(text)).rejects.toThrow();
  };

  it('refuses a launch milestone that is no milestone, or one of another project', async () => {
    await refused(`update projects set launch_milestone_id = '${nobody}' where id = '${project}'`);
    await refused(
      `update projects set launch_milestone_id = '${milestone2}' where id = '${project}'`,
    );
  });

  it('refuses a last card that is no card of the rule’s project', async () => {
    await refused(`update recurrence_rules set last_card_id = '${nobody}' where id = '${rule}'`);
  });

  it('refuses a month day and weekdays out of range', async () => {
    await refused(`update recurrence_rules set month_day = 99 where id = '${rule}'`);
    await refused(`update recurrence_rules set month_day = 0 where id = '${rule}'`);
    await refused(`update recurrence_rules set weekdays = '{0,9}' where id = '${rule}'`);
    await run(`update recurrence_rules set month_day = 31, weekdays = '{7}' where id = '${rule}'`);
  });

  it('refuses a time entry or a saved view of someone who is no user', async () => {
    await refused(`update time_entries set user_id = '${nobody}'`);
    await refused(`update saved_views set owner_user_id = '${nobody}'`);
  });

  it('refuses a tick by anyone but a person or an agent, and texts over their limits', async () => {
    await refused(`update checklist_items set done_by_kind = 'bogus'`);
    await refused(`update checklist_items set text = repeat('x', 201)`);
    await run(`update checklist_items set text = repeat('x', 200)`);
    await refused(`update milestones set name = repeat('x', 81) where id = '${milestone}'`);
    await refused(
      `update milestones set description = repeat('x', 2001) where id = '${milestone}'`,
    );
    await refused(`update time_entries set note = repeat('x', 201)`);
    await refused(`update saved_views set name = repeat('x', 61)`);
  });
});
