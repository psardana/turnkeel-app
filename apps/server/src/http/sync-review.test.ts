import { createHash } from 'node:crypto';
import { queryRows } from '@turnkeel/db';
import { testEngines } from '@turnkeel/db/testing';
import { defineConnector } from '@turnkeel/connector-sdk';
import {
  agentGateListSchema,
  gateListSchema,
  listingListSchema,
  projectSyncResponseSchema,
  type ConnectorInstall,
  type DeclareFileResponse,
  type Gate,
  type GateSyncResponse,
  type ListingSyncResponse,
} from '@turnkeel/protocol';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { asAgent, makeAgent, makeToken, type AgentClient } from '../testing/agents.js';
import {
  bodyOf,
  buildWorld,
  createTestServer,
  errorOf,
  eventsOf,
  type TestServer,
  type World,
} from '../testing/harness.js';

/*
 * Fixes that concern a sync:
 * a sync holds what would take a `pass: check` gate out of its check's hands, a held
 * check waits with its pass, a check runs only on a gate whose pass is `check`, R35's mark,
 * the limits counted as a store counts, which row changes clear a tick, who may sync,
 * `POST .../sync` applying gates and listings together or not at all, and what an agent
 * reads of a check. Each test names the review's finding or the mutation it catches.
 */

/** What the test connector's check answers next, by the gate's `result` param unless set here. */
let answer: 'pass' | 'fail' | null = null;
const ran: string[] = [];
const checker = defineConnector({
  name: 'test-check',
  title: 'Test check',
  description: 'A check whose result the test sets.',
  settings: z.object({}),
  secrets: z.object({}),
  schedule: 'none',
  live: false,
  readme: '# Test check',
  checks: {
    status: (_ctx, params) => {
      ran.push(params.version ?? '');
      const result = answer ?? (params.result === 'fail' ? 'fail' : 'pass');
      return Promise.resolve({ result, evidence: { text: `Version ${params.version ?? '?'}` } });
    },
  },
});

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEUlEQVR4nGP4z8DwnwEIGGAMABMSAf+4eT0AAAAASUVORK5CYII=',
  'base64',
);

describe.each(testEngines)('sync fixes on %s', (engine) => {
  let t: TestServer;
  let w: World;
  let syncer: AgentClient;
  let checkerToken: AgentClient;
  let readOnly: AgentClient;
  let other: AgentClient;
  let install: ConnectorInstall;

  beforeAll(async () => {
    t = await createTestServer(engine, { runtime: { connectors: { extra: [checker] } } });
    w = await buildWorld(t);
    const bot = await makeAgent(t, w.owner, 'releaser', 'script');
    syncer = asAgent(
      t,
      await makeToken(t, w.owner, bot.id, ['gates:sync', 'gates:read', 'gates:check'], [w.app.id]),
    );
    checkerToken = asAgent(
      t,
      await makeToken(t, w.owner, bot.id, ['gates:check', 'gates:read'], [w.app.id]),
    );
    readOnly = asAgent(t, await makeToken(t, w.owner, bot.id, ['cards:read'], [w.app.id]));
    const second = await makeAgent(t, w.owner, 'designer', 'script');
    other = asAgent(
      t,
      await makeToken(t, w.owner, second.id, ['gates:sync', 'gates:read'], [w.app.id]),
    );
    const made = await t.post(
      '/api/v1/workspaces/acme/connectors',
      { connector: 'test-check', name: 'main', project: 'APP', settings: {}, secrets: {} },
      w.owner,
    );
    expect(made.status).toBe(201);
    install = await bodyOf<ConnectorInstall>(made);
  }, 120_000);

  afterAll(async () => {
    await t.stop();
  }, 60_000);

  beforeEach(() => {
    answer = null;
    ran.length = 0;
  });

  const base = '/api/v1/workspaces/acme/projects/APP';
  const file = (gates: string) => ({
    path: '.turnkeel/gates/launch.md',
    text: `---\narea: Launch\nwaitsOn: @olive\n---\n\n${gates}`,
  });
  const syncGates = async (gates: string, as: AgentClient = syncer) =>
    as.post(`${base}/gates/sync`, { files: [file(gates)] });
  const synced = async (gates: string) => {
    const response = await syncGates(gates);
    expect(response.status, await response.clone().text()).toBe(200);
    return bodyOf<GateSyncResponse>(response);
  };
  const gate = async (key: string) =>
    gateListSchema
      .parse(await (await t.get(`${base}/gates`, w.owner)).json())
      .items.find((one) => one.key === key) as Gate;
  const runNow = async () => {
    const response = await t.post(`/api/v1/connector-installs/${install.id}/run`, {}, w.owner);
    expect(response.status).toBe(200);
  };
  const confirm = async (key: string) => {
    const response = await t.post(
      `/api/v1/gates/${(await gate(key)).id}/confirm-change`,
      {},
      w.member,
    );
    expect(response.status).toBe(200);
    return bodyOf<Gate>(response);
  };
  const checkGate = (version: string, extra = '') =>
    `- pass: check\n- check: test-check.status\n- params:\n  - version: ${version}\n${extra}`;

  describe('a sync cannot take a check gate out of its check', () => {
    const review = (rest: string) => `## Review ready\n- id: review\n${rest}`;

    it('a pass away from check is held: the gate keeps its check, and an agent’s report sets nothing', async () => {
      await synced(review(checkGate('2.0')));
      await runNow();
      expect((await gate('review')).state).toBe('passed');
      answer = 'fail';
      await runNow();
      expect((await gate('review')).state).toBe('failed');
      // An agent with gates:sync makes the gate its own to pass…
      const held = await synced(review('- pass: agent\n'));
      expect(held.held).toEqual([{ key: 'review', change: 'pass', pass: 'agent', check: null }]);
      const after = await gate('review');
      expect(after.pass).toBe('check');
      expect(after.check).toMatchObject({ connector: 'test-check', params: { version: '2.0' } });
      expect(after.heldChange).toMatchObject({ pass: 'agent', check: null });
      // …and reports it passed: evidence only, the state stays.
      const report = await checkerToken.post(`/api/v1/gates/${after.id}/check`, {
        result: 'pass',
        evidence: { text: 'Looks fine.' },
      });
      expect(report.status).toBe(200);
      expect((await bodyOf<{ needsCheck?: true }>(report)).needsCheck).toBe(true);
      expect((await gate('review')).state).toBe('failed');
      // The check keeps running on the earlier definition.
      answer = 'pass';
      await runNow();
      expect((await gate('review')).state).toBe('passed');
    });

    it('a person’s Confirm applies the pass and drops the check, and marks a passed gate (R35)', async () => {
      const confirmed = await confirm('review');
      expect(confirmed).toMatchObject({ pass: 'agent', check: null, heldChange: null });
      expect(confirmed.changedSincePassedAt).not.toBeNull();
      const event = (await eventsOf(t, 'acme')).findLast(
        (one) => one.type === 'gate.change_confirmed',
      );
      expect(event?.data).toMatchObject({ pass: ['check', 'agent'] });
    });

    it('new params on a check gate are held, the check runs with the earlier ones, and Confirm applies them', async () => {
      await synced(review(checkGate('2.0')));
      // agent → check takes its check at once: an agent could pass the gate before.
      expect((await gate('review')).check?.params).toEqual({ version: '2.0' });
      await setState('review', 'open');
      await runNow();
      expect((await gate('review')).state).toBe('passed');
      const held = await synced(review(checkGate('1.0')));
      expect(held.held).toEqual([{ key: 'review', change: 'check', check: 'test-check.status' }]);
      // R35 is not marked while the change is held: the check is as it was.
      expect(held.changedSincePassed).toEqual([]);
      const after = await gate('review');
      expect(after.check?.params).toEqual({ version: '2.0' });
      expect(after.heldChange?.check?.params).toEqual({ version: '1.0' });
      expect(after.changedSincePassedAt).toBeNull();
      ran.length = 0;
      await runNow();
      expect(ran).toEqual(['2.0']);
      // The same held change again keeps when it was first asked for.
      const again = await synced(review(checkGate('1.0')));
      expect(again.held).toEqual([]);
      expect((await gate('review')).heldChange?.at).toBe(after.heldChange?.at);
      const confirmed = await confirm('review');
      expect(confirmed.check?.params).toEqual({ version: '1.0' });
      expect(confirmed.changedSincePassedAt).not.toBeNull();
      // Mutation 5: the check's next result clears the mark.
      ran.length = 0;
      await runNow();
      expect(ran).toEqual(['1.0']);
      expect((await gate('review')).changedSincePassedAt).toBeNull();
    });

    it('a change of the install alone is held too', async () => {
      const held = await synced(review(checkGate('1.0', '- install: main\n')));
      expect(held.held).toEqual([{ key: 'review', change: 'check', check: 'test-check.status' }]);
      // Back to the check it has: the held change is dropped.
      const back = await synced(review(checkGate('1.0')));
      expect(back.dropped).toEqual(['review']);
      expect((await gate('review')).heldChange).toBeNull();
    });

    it('the removal of a check gate is held, and a confirmed removal marks it removed (mutation 3)', async () => {
      const held = await synced('## Other\n- id: other\n');
      expect(held.held).toEqual([{ key: 'review', change: 'remove' }]);
      expect(held.removed).toEqual([]);
      expect((await gate('review')).removedAt).toBeNull();
      const confirmed = await confirm('review');
      expect(confirmed.removedAt).not.toBeNull();
    });
  });

  describe('a held move from human to check waits with its check', () => {
    it('the check is not written, a passed human gate is not marked, and no check runs on it (mutation 4)', async () => {
      await synced('## Privacy form\n- id: privacy\n');
      await setState('privacy', 'passed');
      const held = await synced(`## Privacy form\n- id: privacy\n${checkGate('3.0')}`);
      expect(held.held).toEqual([
        { key: 'privacy', change: 'pass', pass: 'check', check: 'test-check.status' },
      ]);
      expect(held.changedSincePassed).toEqual([]);
      const after = await gate('privacy');
      expect(after).toMatchObject({ pass: 'human', check: null, changedSincePassedAt: null });
      expect(after.heldChange?.check?.params).toEqual({ version: '3.0' });
      expect(after.checkInstall).toBeNull();
      // No run checks it: the check waits with the pass. A gate whose pass is not `check`
      // cannot hold a check at all (the table's constraint `gates_check_check`), so the
      // guards on `pass` in installForGate and recordCheck back that up (mutation 4).
      await expect(
        queryRows(
          t.test.db,
          sql`update gates set "check" = ${JSON.stringify({ connector: 'test-check', name: 'status', install: null, params: { version: '3.0' } })}::jsonb where id = ${after.id}`,
        ),
      ).rejects.toThrow();
      answer = 'pass';
      ran.length = 0;
      await runNow();
      expect(ran).toEqual([]);
      const still = await gate('privacy');
      expect(still.state).toBe('passed');
      expect(still.evidence.filter((one) => one.by.kind === 'system')).toEqual([]);
    });

    it('Confirm applies the pass and the check together', async () => {
      const confirmed = await confirm('privacy');
      expect(confirmed).toMatchObject({ pass: 'check', heldChange: null });
      expect(confirmed.check?.params).toEqual({ version: '3.0' });
    });
  });

  describe('the mark of a passed gate', () => {
    it('a change of pass alone marks a passed gate (mutation 6)', async () => {
      await synced('## Store page\n- id: page\n- pass: agent\n- waitsOn: agent:releaser\n');
      const page = await gate('page');
      await checkerToken.post(`/api/v1/gates/${page.id}/check`, {
        result: 'pass',
        evidence: { text: 'Done.' },
      });
      expect((await gate('page')).state).toBe('passed');
      // agent → human makes the gate stronger: it applies at once, and is marked.
      const answered = await synced('## Store page\n- id: page\n- waitsOn: agent:releaser\n');
      expect(answered.held).toEqual([]);
      expect(answered.changedSincePassed).toEqual(['page']);
      expect((await gate('page')).changedSincePassedAt).not.toBeNull();
    });

    it('a confirmed pass change marks a passed gate (mutation 7)', async () => {
      await setState('page', 'passed');
      expect((await gate('page')).changedSincePassedAt).toBeNull();
      await synced('## Store page\n- id: page\n- pass: agent\n- waitsOn: agent:releaser\n');
      expect((await gate('page')).changedSincePassedAt).toBeNull();
      const confirmed = await confirm('page');
      expect(confirmed.pass).toBe('agent');
      expect(confirmed.changedSincePassedAt).not.toBeNull();
    });
  });

  describe('what an agent reads of a check', () => {
    it('the params are the file’s text, wrapped, and the system’s evidence is outside text', async () => {
      await synced(`## Review ready\n- id: review\n${checkGate('1.0')}`);
      const body = agentGateListSchema.parse(await (await syncer.get(`${base}/gates`)).json());
      const review = body.items.find((one) => one.key === 'review');
      expect(review?.check?.params.version).toEqual({
        kind: 'human_text',
        by: 'file .turnkeel/gates/launch.md',
        text: '1.0',
      });
      const fromSystem = review?.evidence.find((one) => one.by.kind === 'system');
      expect(fromSystem?.text).toMatchObject({ kind: 'human_text', by: 'outside' });
    });
  });

  async function setState(key: string, state: string) {
    const response = await t.post(
      `/api/v1/gates/${(await gate(key)).id}/state`,
      { state },
      w.member,
    );
    if (response.status !== 200) {
      // A pass: check gate takes its state from its check alone.
      answer = state === 'passed' ? 'pass' : 'fail';
      await runNow();
      answer = null;
    }
  }

  // --- Listings ---------------------------------------------------------------------

  const listing = (rows: string, id = 'store') => ({
    path: `.turnkeel/listings/${id}.md`,
    text: `---\nid: ${id}\ntitle: Store\nstore: other\n---\n\n## Fields\n\n${rows}`,
  });
  const listings = async () =>
    listingListSchema.parse(await (await t.get(`${base}/listings`, w.owner)).json()).items;
  const syncListings = async (files: { path: string; text: string }[], options: object = {}) =>
    syncer.post(`${base}/listings/sync`, { files, ...options });
  async function upload(as: AgentClient, mime = 'image/png', bytes = png): Promise<Response> {
    return as.post(`${base}/files`, {
      name: 'shot.png',
      mime,
      bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      purpose: 'listing_file',
    });
  }
  async function uploaded(as: AgentClient): Promise<string> {
    const declared = await upload(as);
    expect(declared.status).toBe(201);
    const body = await bodyOf<DeclareFileResponse>(declared);
    const url = new URL(body.upload.url);
    await t.runtime.app.request(new URL(`${url.pathname}${url.search}`, t.base).toString(), {
      method: 'PUT',
      headers: body.upload.headers,
      body: png,
    });
    expect((await as.post(`/api/v1/files/${body.fileId}/complete`, {})).status).toBe(200);
    return body.fileId;
  }

  describe('limits and done marks', () => {
    it('a value exactly at its limit is not over it, and an emoji counts once (mutations 8, 9)', async () => {
      const answered = await bodyOf<ListingSyncResponse>(
        await syncListings([
          listing(
            '### Name\n- id: name\n- limit: 5\n\nHello\n\n### Tag\n- id: tag\n- limit: 3\n\nab😀\n\n### Long\n- id: long\n- limit: 3\n\nab😀😀\n',
          ),
        ]),
      );
      expect(answered.overLimit.map((one) => [one.row, one.length])).toEqual([['long', 4]]);
    });

    it('a new note keeps a tick; a new label clears it (mutation 10)', async () => {
      const [store] = await listings();
      for (const row of ['name', 'tag'])
        await t.put(`/api/v1/listings/${store!.id}/rows/${row}/done`, { done: true }, w.member);
      const answered = await bodyOf<ListingSyncResponse>(
        await syncListings([
          listing(
            '### Name\n- id: name\n- limit: 5\n- note: Only the brand.\n\nHello\n\n### Tag line\n- id: tag\n- limit: 3\n\nab😀\n\n### Long\n- id: long\n- limit: 3\n\nab😀😀\n',
          ),
        ]),
      );
      expect(answered.untick).toEqual([{ listing: 'store', row: 'tag' }]);
      const rows = (await listings())[0]!.rows;
      expect(rows.find((row) => row.key === 'name')?.doneAt).not.toBeNull();
      expect(rows.find((row) => row.key === 'tag')?.doneAt).toBeNull();
    });

    it('a new file clears a tick', async () => {
      const [store] = await listings();
      await t.put(`/api/v1/listings/${store!.id}/rows/name/done`, { done: true }, w.member);
      const fileId = await uploaded(syncer);
      const answered = await bodyOf<ListingSyncResponse>(
        await syncListings(
          [
            listing(
              '### Name\n- id: name\n- limit: 5\n- note: Only the brand.\n- file: assets/name.png\n\nHello\n',
            ),
          ],
          { uploads: { 'assets/name.png': fileId } },
        ),
      );
      expect(answered.untick).toEqual([{ listing: 'store', row: 'name' }]);
      expect((await listings())[0]!.rows[0]?.doneAt).toBeNull();
    });
  });

  describe('the files of a listing', () => {
    it('the server takes only an image, a video or a PDF for a listing row', async () => {
      const refused = await upload(syncer, 'text/plain', Buffer.from('SECRET=1'));
      expect(refused.status).toBe(422);
      expect((await upload(syncer, 'application/pdf')).status).toBe(201);
      expect((await upload(syncer, 'video/mp4')).status).toBe(201);
    });

    it('a file another principal uploaded may not be given for a listing it is not attached to (R47)', async () => {
      // `other` uploads a file and attaches it to its own listing.
      const theirs = await uploaded(other);
      const own = await other.post(`${base}/listings/sync`, {
        files: [listing('### Pic\n- id: pic\n- file: a/pic.png\n', 'theirs')],
        uploads: { 'a/pic.png': theirs },
      });
      expect(own.status).toBe(200);
      // `syncer` names the same file for another listing: refused, though it is attached
      // in the project.
      const refused = await syncListings(
        [
          listing('### Pic\n- id: pic\n- file: a/pic.png\n', 'theirs'),
          listing('### Pic\n- id: pic\n- file: b/pic.png\n', 'mine'),
        ],
        { uploads: { 'b/pic.png': theirs } },
      );
      expect((await errorOf(refused)).code).toBe('file_not_usable');
      // For the listing it is attached to, it may be given again.
      const again = await syncListings(
        [listing('### Pic\n- id: pic\n- file: a/pic.png\n', 'theirs')],
        { uploads: { 'a/pic.png': theirs } },
      );
      expect(again.status).toBe(200);
    });
  });

  describe('who may sync', () => {
    it('a Viewer, and a token without gates:sync, are refused on every sync route', async () => {
      const gates = { files: [file('## A\n- id: a\n')] };
      const listingsBody = { files: [listing('### A\n- id: a\n\nx\n')] };
      const both = { gates: gates.files, listings: listingsBody.files };
      for (const [route, body] of [
        ['gates/sync', gates],
        ['listings/sync', listingsBody],
        ['sync', both],
      ] as const) {
        expect((await t.post(`${base}/${route}`, body, w.viewer)).status, route).toBe(403);
        const token = await readOnly.post(`${base}/${route}`, body);
        expect(token.status, route).toBe(403);
      }
    });
  });

  describe('POST .../sync applies the gates and the listings together, or nothing', () => {
    const projectSync = (body: object) => syncer.post(`${base}/sync`, body);

    it('a broken listing file fails the gates too, and nothing is changed', async () => {
      const before = (await gate('review')).title;
      const response = await projectSync({
        gates: [
          file(
            '## Review ready, renamed\n- id: review\n- pass: check\n- check: test-check.status\n- params:\n  - version: 1.0\n',
          ),
        ],
        listings: [listing('### A\n- id: a\n- colour: red\n\nx\n')],
      });
      expect(response.status).toBe(422);
      const message = (await errorOf(response)).message;
      expect(message).toContain('listing files');
      expect(message).toContain('.turnkeel/listings/store.md:11:');
      expect((await gate('review')).title).toBe(before);
    });

    it('a file a row names with no upload fails the gates too, and both kinds of problem come back', async () => {
      const response = await projectSync({
        gates: [file('## Review ready, renamed\n- id: review\n- waitsOn: @nobody\n')],
        listings: [listing('### A\n- id: a\n- file: assets/nope.png\n\nx\n')],
      });
      const message = (await errorOf(response)).message;
      expect(message).toMatch(
        /^The gate and listing files have problems, and nothing was changed:\n/,
      );
      expect(message).toContain('.turnkeel/gates/launch.md:8: waitsOn');
      expect(message).toContain('.turnkeel/listings/store.md:11: file');
      expect((await gate('review')).title).toBe('Review ready');
    });

    it('a dry run answers for both and changes nothing; the call that applies writes both', async () => {
      const files = {
        gates: [
          file(
            '## Review ready, renamed\n- id: review\n- pass: check\n- check: test-check.status\n- params:\n  - version: 1.0\n',
          ),
        ],
        listings: [listing('### A\n- id: a\n\nx\n')],
      };
      const events = (await eventsOf(t, 'acme')).length;
      const dry = projectSyncResponseSchema.parse(
        await (await projectSync({ ...files, dryRun: true })).json(),
      );
      expect(dry.dryRun).toBe(true);
      expect(dry.gates?.updated).toEqual(['review']);
      expect(dry.listings?.updated).toEqual(['store']);
      expect((await eventsOf(t, 'acme')).length).toBe(events);
      const applied = projectSyncResponseSchema.parse(await (await projectSync(files)).json());
      expect(applied.gates?.updated).toEqual(['review']);
      expect((await gate('review')).title).toBe('Review ready, renamed');
      expect(
        (await listings()).find((one) => one.key === 'store')?.rows.map((row) => row.key),
      ).toEqual(['a']);
    });

    it('listings: null leaves the listings as they are', async () => {
      const answered = projectSyncResponseSchema.parse(
        await (
          await projectSync({
            gates: [
              file(
                '## Review ready, renamed\n- id: review\n- pass: check\n- check: test-check.status\n- params:\n  - version: 1.0\n',
              ),
            ],
            listings: null,
          })
        ).json(),
      );
      expect(answered.listings).toBeNull();
      expect((await listings()).map((one) => one.key)).toEqual(['store']);
    });
  });
});
