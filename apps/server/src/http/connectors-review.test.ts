import { randomUUID } from 'node:crypto';
import { testEngines } from '@turnkeel/db/testing';
import { queryRows } from '@turnkeel/db';
import { defineConnector, signBody, verifySignature } from '@turnkeel/connector-sdk';
import { gateListSchema, type ConnectorInstall, type RunInstallResponse } from '@turnkeel/protocol';
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { messages } from '../messages.js';
import { INSTALLS_PER_WORKSPACE, runDueInstalls } from '../services/connectors.js';
import { asAgent, makeAgent, makeToken, type AgentClient } from '../testing/agents.js';
import {
  bodyOf,
  buildWorld,
  createTestServer,
  errorOf,
  type TestServer,
  type World,
} from '../testing/harness.js';

/*
 * The connector runtime: the scheduled job runs each install
 * on its own, claims it first and keeps to its limits, secrets that no longer open
 * are replaced all together, a field named like a prototype's is no field, the
 * webhook route's limit and raw bytes, a run that outlives its install stores
 * nothing, and the webhooks of an archived project or a `verify()` that throws get
 * the 404. No request leaves the machine: these connectors fetch nothing.
 */

const quiet = { info() {}, warn() {}, error() {} };
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** How often each test connector's poll ran, by its name. */
const polled = new Map<string, number>();
const count = (name: string) => polled.set(name, (polled.get(name) ?? 0) + 1);

/** A connector that polls and counts, slowly when asked. */
function poller(name: string, poll: () => Promise<{ state?: never }> = () => Promise.resolve({})) {
  return defineConnector({
    name,
    title: name,
    description: 'Polls in the tests.',
    settings: z.object({}),
    secrets: z.object({}),
    schedule: 'hourly',
    live: false,
    readme: `# ${name}`,
    poll: async () => {
      count(name);
      return poll();
    },
  });
}

let t: TestServer;
/** What the claim had stamped when the poll of `test-claim` ran. */
const seenAtPoll: (Date | null)[] = [];

const counting = poller('test-count');
// Its state holds a NUL, which a jsonb value cannot store: writing the run throws.
const poison = poller('test-poison', () =>
  Promise.resolve({ state: { text: 'a\u0000b' } as never }),
);
const slow = poller('test-slow', () => sleep(150).then(() => ({})));
const claim = poller('test-claim', async () => {
  const rows = await queryRows<{ at: Date | null }>(
    t.test.db,
    sql`select last_run_at as at from connector_installs where connector = 'test-claim'`,
  );
  seenAtPoll.push(rows[0]?.at ? new Date(rows[0].at) : null);
  await sleep(50);
  return {};
});

/** A check that, while it runs, has its install disabled or removed. */
let duringCheck: ((installId: string) => Promise<void>) | null = null;
let checkInstallId = '';
const checked = defineConnector({
  name: 'test-check',
  title: 'Test check',
  description: 'A check in the tests.',
  settings: z.object({}),
  secrets: z.object({}),
  schedule: 'none',
  live: false,
  readme: '# Test check',
  checks: {
    ready: async () => {
      if (duringCheck) await duringCheck(checkInstallId);
      return { result: 'pass', evidence: { text: 'Ready.' } };
    },
  },
});

/** Takes webhooks signed over the raw bytes; `x-throw` makes verify() throw. */
const hooked = defineConnector({
  name: 'test-raw-webhook',
  title: 'Test raw webhook',
  description: 'Takes signed webhooks in the tests.',
  settings: z.object({ label: z.string().optional() }),
  secrets: z.object({ signingSecret: z.string().min(1), other: z.string().optional() }),
  schedule: 'none',
  live: false,
  readme: '# Test raw webhook',
  verify: (request, secrets) => {
    if (request.headers['x-throw'] !== undefined) throw new Error('verify broke');
    return verifySignature(secrets.signingSecret, request.rawBody, request.headers['x-sig']);
  },
  webhook: () => Promise.resolve({}),
});

describe.each(testEngines)('the connector runtime after its review on %s', (engine) => {
  let w: World;
  let syncer: AgentClient;

  beforeAll(async () => {
    t = await createTestServer(engine, {
      env: { TURNKEEL_SECRETS_KEY: 'a-secrets-key-for-the-review-of-connectors' },
      runtime: {
        connectors: { extra: [counting, poison, slow, claim, checked, hooked], timeoutMs: 5000 },
      },
    });
    w = await buildWorld(t);
    const bot = await makeAgent(t, w.owner, 'releaser', 'script');
    syncer = asAgent(t, await makeToken(t, w.owner, bot.id, ['gates:sync'], [w.app.id]));
  }, 120_000);

  afterAll(async () => {
    await t.stop();
  }, 60_000);

  /** Each test starts with no install due: every install of a test connector is disabled. */
  afterEach(async () => {
    await t.test.db.execute(
      sql`update connector_installs set disabled_at = now() where connector like 'test-%'`,
    );
    polled.clear();
  });

  const install = async (connector: string, body: Record<string, unknown> = {}) => {
    const response = await t.post(
      '/api/v1/workspaces/acme/connectors',
      {
        connector,
        name: `${connector.slice(5)}-${randomUUID().slice(0, 6)}`,
        project: 'APP',
        settings: {},
        secrets: {},
        ...body,
      },
      w.owner,
    );
    expect(response.status).toBe(201);
    return bodyOf<ConnectorInstall>(response);
  };
  const lastErrorOf = async (id: string) =>
    (
      await queryRows<{ error: string | null }>(
        t.test.db,
        sql`select last_error as error from connector_installs where id = ${id}`,
      )
    )[0]?.error;
  /** The installs of these tests never ran, so they are due now. */
  const now = () => new Date();

  describe('the scheduled job', () => {
    it('an install whose run throws is recorded with an error, and the others still run', async () => {
      const bad = await install('test-poison');
      await install('test-count');
      const ran = await runDueInstalls(t.test.db, t.runtime.connectors, quiet, now());
      expect(ran).toBe(2);
      expect(polled.get('test-count')).toBe(1);
      expect(await lastErrorOf(bad.id)).toBe(messages.connectors.runCrashed);
      // It ran, as far as the schedule knows, so it is not first in line again.
      const stamped = await queryRows<{ at: Date | null }>(
        t.test.db,
        sql`select last_run_at as at from connector_installs where id = ${bad.id}`,
      );
      expect(stamped[0]?.at).not.toBeNull();
      expect(await runDueInstalls(t.test.db, t.runtime.connectors, quiet, now())).toBe(0);
    });

    it('claims an install before it runs it, so two runs at once run it once', async () => {
      const at = now();
      await install('test-claim');
      seenAtPoll.length = 0;
      const [first, second] = await Promise.all([
        runDueInstalls(t.test.db, t.runtime.connectors, quiet, at),
        runDueInstalls(t.test.db, t.runtime.connectors, quiet, at),
      ]);
      expect(first + second).toBe(1);
      expect(polled.get('test-claim')).toBe(1);
      expect(seenAtPoll[0]?.getTime()).toBe(at.getTime());
    });

    it('keeps to the most installs of a run, and of one workspace in a run; the rest stay due', async () => {
      await install('test-count');
      await install('test-count');
      await install('test-count');
      expect(
        await runDueInstalls(t.test.db, t.runtime.connectors, quiet, now(), { installs: 2 }),
      ).toBe(2);
      expect(
        await runDueInstalls(t.test.db, t.runtime.connectors, quiet, now(), {
          installsPerWorkspace: 1,
        }),
      ).toBe(1);
      expect(polled.get('test-count')).toBe(3);
    });

    it('stops at its time limit and at the job’s signal; a stopped run says so, and the rest stay due', async () => {
      const first = await install('test-slow');
      const second = await install('test-slow');
      const ran = await runDueInstalls(t.test.db, t.runtime.connectors, quiet, now(), {
        runMs: 40,
      });
      expect(ran).toBe(1);
      const errors = [await lastErrorOf(first.id), await lastErrorOf(second.id)];
      expect(errors).toContain(messages.connectors.runStopped);
      const aborted = new AbortController();
      aborted.abort();
      expect(
        await runDueInstalls(t.test.db, t.runtime.connectors, quiet, now(), {
          signal: aborted.signal,
        }),
      ).toBe(0);
      // The one that did not run is still due.
      expect(await runDueInstalls(t.test.db, t.runtime.connectors, quiet, now())).toBe(1);
    });

    it('starts no install once the checks of the run are used up', async () => {
      await install('test-count');
      expect(
        await runDueInstalls(t.test.db, t.runtime.connectors, quiet, now(), { checks: 0 }),
      ).toBe(0);
      expect(polled.get('test-count')).toBeUndefined();
    });

    it(`a workspace has at most ${INSTALLS_PER_WORKSPACE} installs besides its manual ones`, async () => {
      const have = await queryRows<{ n: number }>(
        t.test.db,
        sql`select count(*)::int as n from connector_installs where workspace_id = ${w.app.workspaceId} and connector <> 'manual'`,
      );
      const missing = INSTALLS_PER_WORKSPACE - (have[0]?.n ?? 0);
      for (let index = 0; index < missing; index += 1) {
        await t.test.db.execute(sql`
          insert into connector_installs (id, workspace_id, project_id, connector, name, settings, schedule,
            disabled_at, created_at, created_by_kind, created_by_id, updated_at, updated_by_kind, updated_by_id)
          values (${randomUUID()}, ${w.app.workspaceId}, null, 'test-count', ${`filler-${index}`}, '{}'::jsonb, 'none',
            now(), now(), 'user', ${w.ids.owner}, now(), 'user', ${w.ids.owner})`);
      }
      const response = await t.post(
        '/api/v1/workspaces/acme/connectors',
        {
          connector: 'test-count',
          name: 'one-too-many',
          project: 'APP',
          settings: {},
          secrets: {},
        },
        w.owner,
      );
      expect(response.status).toBe(409);
      expect((await errorOf(response)).message).toBe(
        messages.connectors.tooManyInstalls(INSTALLS_PER_WORKSPACE),
      );
      await t.test.db.execute(sql`delete from connector_installs where name like 'filler-%'`);
      // A project made now still gets its manual install: it does not count.
      const made = await t.post(
        '/api/v1/workspaces/acme/projects',
        { name: 'More', key: 'MORE', slug: 'more' },
        w.owner,
      );
      expect(made.status).toBe(201);
    });
  });

  describe('secrets and field names', () => {
    it('replaces secrets that no longer open only all together, with 409 for a part of them', async () => {
      const one = await install('test-raw-webhook', { secrets: { signingSecret: 'first' } });
      const two = await install('test-raw-webhook', {
        secrets: { signingSecret: 'second', other: 'x' },
      });
      // The value sealed for another install does not open for this one.
      await t.test.db.execute(
        sql`update connector_installs set secrets = (select secrets from connector_installs where id = ${two.id}) where id = ${one.id}`,
      );
      const part = await t.patch(
        `/api/v1/connector-installs/${one.id}`,
        { secrets: { signingSecret: 'new' } },
        w.owner,
      );
      expect(part.status).toBe(409);
      expect((await errorOf(part)).message).toBe(messages.connectors.secretsUnreadable);
      const all = await t.patch(
        `/api/v1/connector-installs/${one.id}`,
        { secrets: { signingSecret: 'new', other: 'y' } },
        w.owner,
      );
      expect(all.status).toBe(200);
      expect((await bodyOf<ConnectorInstall>(all)).secretsSet).toEqual(['other', 'signingSecret']);
      // And it opens again: a webhook signed with the new secret is taken.
      await t.patch(`/api/v1/connector-installs/${one.id}`, { disabled: false }, w.owner);
      const body = '{"ok":true}';
      const answer = await t.request('POST', `/webhooks/${one.id}`, {
        rawBody: body,
        headers: { 'x-sig': signBody('new', body) },
      });
      expect(answer.status).toBe(204);
    });

    it('refuses a setting or a secret named like a property every object has', async () => {
      for (const body of [
        { settings: { toString: 'x' }, secrets: { signingSecret: 's' } },
        { settings: { constructor: 'x' }, secrets: { signingSecret: 's' } },
        { settings: {}, secrets: { signingSecret: 's', toString: 'x' } },
        { settings: {}, secrets: { signingSecret: 's', constructor: 'x' } },
      ]) {
        const response = await t.post(
          '/api/v1/workspaces/acme/connectors',
          {
            connector: 'test-raw-webhook',
            name: 'proto',
            project: 'APP',
            ...body,
          },
          w.owner,
        );
        expect(response.status).toBe(422);
      }
    });
  });

  describe('webhooks (R57)', () => {
    const send = (installId: string, body: Uint8Array | string, headers: Record<string, string>) =>
      t.runtime.app.request(new URL(`/webhooks/${installId}`, t.base).toString(), {
        method: 'POST',
        headers,
        body,
      });

    it('verify() gets the raw bytes, so a signature over a body that is not UTF-8 holds', async () => {
      const hook = await install('test-raw-webhook', { secrets: { signingSecret: 'raw' } });
      const raw = new Uint8Array([0x7b, 0xff, 0xfe, 0x7d]);
      expect((await send(hook.id, raw, { 'x-sig': signBody('raw', raw) })).status).toBe(204);
      // Signed over the text it decodes to, it is refused.
      const decoded = new TextDecoder().decode(raw);
      expect((await send(hook.id, raw, { 'x-sig': signBody('raw', decoded) })).status).toBe(404);
    });

    it('a verify() that throws is the same 404, and webhook() is not called', async () => {
      const hook = await install('test-raw-webhook', { secrets: { signingSecret: 'raw' } });
      const body = '{"a":1}';
      const answer = await send(hook.id, body, {
        'x-sig': signBody('raw', body),
        'x-throw': '1',
      });
      expect(answer.status).toBe(404);
      expect(await answer.text()).toBe('');
      expect(await lastErrorOf(hook.id)).toBeNull();
      const ran = await queryRows<{ at: Date | null }>(
        t.test.db,
        sql`select last_run_at as at from connector_installs where id = ${hook.id}`,
      );
      expect(ran[0]?.at).toBeNull();
    });

    it('a webhook for an install of an archived project is the same 404', async () => {
      const made = await t.post(
        '/api/v1/workspaces/acme/projects',
        { name: 'Old', key: 'OLD', slug: 'old' },
        w.owner,
      );
      expect(made.status).toBe(201);
      const hook = await install('test-raw-webhook', {
        project: 'OLD',
        secrets: { signingSecret: 'raw' },
      });
      const body = '{"a":2}';
      expect((await send(hook.id, body, { 'x-sig': signBody('raw', body) })).status).toBe(204);
      expect(
        (await t.post('/api/v1/workspaces/acme/projects/OLD/archive', {}, w.owner)).status,
      ).toBe(200);
      const answer = await send(hook.id, body, { 'x-sig': signBody('raw', body) });
      expect(answer.status).toBe(404);
      expect(await answer.text()).toBe('');
    });

    it('takes at most 60 requests of one install in a minute; the rest get the same 404', async () => {
      const hook = await install('test-raw-webhook', { secrets: { signingSecret: 'raw' } });
      const body = '{}';
      const headers = { 'x-sig': signBody('raw', body) };
      const answers: number[] = [];
      for (let index = 0; index < 61; index += 1) {
        answers.push((await send(hook.id, body, headers)).status);
      }
      expect(answers.slice(0, 60).every((status) => status === 204)).toBe(true);
      expect(answers[60]).toBe(404);
    });
  });

  describe('a run that outlives its install', () => {
    const gateFile = {
      path: '.turnkeel/gates/check.md',
      text: '---\narea: Test\nwaitsOn: @olive\n---\n\n## Ready\n- id: test-ready\n- pass: check\n- check: test-check.ready\n',
    };
    const gate = async () =>
      gateListSchema
        .parse(await (await t.get('/api/v1/workspaces/acme/projects/APP/gates', w.owner)).json())
        .items.find((one) => one.key === 'test-ready');

    afterEach(() => {
      duringCheck = null;
    });

    it('stores no result when the install is disabled while its check runs', async () => {
      const own = await install('test-check');
      checkInstallId = own.id;
      expect(
        (
          await syncer.post('/api/v1/workspaces/acme/projects/APP/gates/sync', {
            files: [gateFile],
          })
        ).status,
      ).toBe(200);
      duringCheck = async (id) => {
        await t.test.db.execute(
          sql`update connector_installs set disabled_at = now() where id = ${id}`,
        );
      };
      const run = await bodyOf<RunInstallResponse>(
        await t.post(`/api/v1/connector-installs/${own.id}/run`, {}, w.owner),
      );
      expect(run).toMatchObject({ checks: 1, statesSet: 0 });
      expect((await gate())?.state).toBe('open');
      expect((await gate())?.evidence).toEqual([]);
    });

    it('stores no result and writes no run when the install is removed while its check runs', async () => {
      // The gate names no install, so it runs on the project's one install of test-check.
      await t.test.db.execute(sql`delete from connector_installs where connector = 'test-check'`);
      const own = await install('test-check');
      checkInstallId = own.id;
      duringCheck = async (id) => {
        await t.test.db.execute(sql`delete from connector_installs where id = ${id}`);
      };
      const response = await t.post(`/api/v1/connector-installs/${own.id}/run`, {}, w.owner);
      // The run itself answers, then finds no install to read back.
      expect([200, 404]).toContain(response.status);
      expect((await gate())?.state).toBe('open');
      expect((await gate())?.evidence).toEqual([]);
      const rows = await queryRows<{ n: number }>(
        t.test.db,
        sql`select count(*)::int as n from connector_installs where id = ${own.id}`,
      );
      expect(rows[0]?.n).toBe(0);
    });
  });
});
