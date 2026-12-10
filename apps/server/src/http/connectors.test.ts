import { generateKeyPairSync, randomUUID, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { testEngines } from '@turnkeel/db/testing';
import { queryRows } from '@turnkeel/db';
import {
  defineConnector,
  fixtureFetch,
  signBody,
  verifySignature,
  type FixtureRoute,
} from '@turnkeel/connector-sdk';
import {
  connectorInstallListSchema,
  connectorInstallSchema,
  gateListSchema,
  type ConnectorInstall,
  type ConnectorList,
  type RunInstallResponse,
} from '@turnkeel/protocol';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { runDueInstalls } from '../services/connectors.js';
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
 * The connector runtime through the API: installs and their secrets,
 * Run now and the scheduled job with the `app-store-connect` check against a stub of the
 * App Store Connect API, the webhook route, and who may do any of it.
 * No request leaves the machine: the runtime's `fetch` is the stub, and the stub refuses
 * any request it has no answer for.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtures = path.join(
  here,
  '..',
  '..',
  '..',
  '..',
  'packages',
  'connectors',
  'app-store-connect',
  'fixtures',
);
const fixture = (name: string) =>
  JSON.parse(readFileSync(path.join(fixtures, name), 'utf8')) as object;

/** A signing key made for this test; the stub checks every token against its public half. */
const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const privateKey = keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const ascSecrets = {
  issuerId: '57246542-96fe-1a63-e053-0824d011072a',
  keyId: '2X9R4HXF34',
  privateKey,
};
const appId = '1234567890';

/** The answer the stub gives for the app's versions, which a test changes. */
let versions: object = fixture('versions-ready.json');
/** Whether the stub accepts the token at all. */
let refuse = false;
const tokens: {
  header: Record<string, unknown>;
  payload: Record<string, unknown>;
  valid: boolean;
}[] = [];

function checkToken(authorization: string | null): boolean {
  const token = (authorization ?? '').replace(/^Bearer /, '');
  const [header = '', payload = '', signature = ''] = token.split('.');
  const valid = verify(
    'sha256',
    Buffer.from(`${header}.${payload}`),
    { key: keys.publicKey, dsaEncoding: 'ieee-p1363' },
    Buffer.from(signature, 'base64url'),
  );
  tokens.push({
    header: JSON.parse(Buffer.from(header, 'base64url').toString()) as Record<string, unknown>,
    payload: JSON.parse(Buffer.from(payload, 'base64url').toString()) as Record<string, unknown>,
    valid,
  });
  return valid;
}

const routes: FixtureRoute[] = [];
const stub = fixtureFetch(routes);
/** The fetch the runtime gets: checks the token, then answers from the stub. */
const stubFetch = async (input: string, init: RequestInit = {}) => {
  const url = new URL(input);
  if (url.hostname !== 'api.appstoreconnect.apple.com')
    throw new Error('Only the stub of App Store Connect answers here.');
  const authorized = checkToken(new Headers(init.headers).get('authorization'));
  routes.length = 0;
  routes.push({
    match: (candidate) => candidate.pathname === `/v1/apps/${appId}/appStoreVersions`,
    status: refuse || !authorized ? 401 : 200,
    body: (refuse || !authorized ? fixture('error-401.json') : versions) as never,
  });
  return stub.fetch(input, init);
};

/** A connector of the test that takes webhooks, signed with a shared secret. */
const received: string[] = [];
const hooked = defineConnector({
  name: 'test-webhook',
  title: 'Test webhook',
  description: 'Takes signed webhooks in the tests.',
  settings: z.object({}),
  secrets: z.object({ signingSecret: z.string().min(1) }),
  schedule: 'none',
  live: false,
  readme: '# Test webhook',
  verify: (request, secrets) =>
    verifySignature(secrets.signingSecret, request.rawBody, request.headers['x-test-signature']),
  webhook: (_ctx, request) => {
    received.push(request.body);
    return Promise.resolve(
      request.body.includes('fail')
        ? { error: { message: 'The payload said fail.' } }
        : { state: { last: request.body } },
    );
  },
});

/** A connector of the test with no verify(), which can never take a webhook. */
const unverified = defineConnector({
  name: 'test-poll',
  title: 'Test poll',
  description: 'Polls nothing.',
  settings: z.object({}),
  secrets: z.object({}),
  schedule: 'hourly',
  live: false,
  readme: '# Test poll',
  poll: () => Promise.resolve({ state: { polled: true } }),
});

describe.each(testEngines)('the connector runtime on %s', (engine) => {
  let t: TestServer;
  let w: World;
  let syncer: AgentClient;
  let manager: AgentClient;

  beforeAll(async () => {
    t = await createTestServer(engine, {
      env: { TURNKEEL_SECRETS_KEY: 'a-secrets-key-for-the-tests-of-connectors' },
      runtime: { connectors: { extra: [hooked, unverified], fetch: stubFetch, timeoutMs: 5000 } },
    });
    w = await buildWorld(t);
    const bot = await makeAgent(t, w.owner, 'releaser', 'script');
    syncer = asAgent(
      t,
      await makeToken(t, w.owner, bot.id, ['gates:sync', 'gates:read', 'gates:check'], [w.app.id]),
    );
    // Every scope there is that an Owner may give: none of them reads or manages connectors.
    manager = asAgent(
      t,
      await makeToken(
        t,
        w.owner,
        bot.id,
        ['cards:read', 'cards:write', 'gates:read', 'gates:sync', 'gates:check', 'signals:write'],
        [w.app.id],
        { workspaceWide: true },
      ),
    );
  }, 120_000);

  afterAll(async () => {
    await t.stop();
  }, 60_000);

  beforeEach(() => {
    versions = fixture('versions-ready.json');
    refuse = false;
  });

  const installs = async () =>
    connectorInstallListSchema.parse(
      await (await t.get('/api/v1/workspaces/acme/connectors', w.owner)).json(),
    );
  const install = async (body: Record<string, unknown>) =>
    t.post(
      '/api/v1/workspaces/acme/connectors',
      { project: 'APP', settings: {}, secrets: {}, ...body },
      w.owner,
    );
  const gates = async () =>
    gateListSchema.parse(
      await (await t.get('/api/v1/workspaces/acme/projects/app/gates', w.owner)).json(),
    ).items;

  it('GET /connectors lists the connectors of the server, with their fields and whether they ran against a live account', async () => {
    const list = await bodyOf<ConnectorList>(await t.get('/api/v1/connectors', w.member));
    const asc = list.items.find((one) => one.name === 'app-store-connect');
    expect(asc?.title).toBe('App Store Connect');
    expect(asc).toMatchObject({
      schedule: 'hourly',
      checks: ['build-processed', 'review-status'],
      webhooks: false,
      live: false,
      builtIn: false,
    });
    expect(asc?.secrets.map((field) => field.name)).toEqual(['issuerId', 'keyId', 'privateKey']);
    expect(asc?.readme).toMatch(/has not been run against a live account/);
    expect(list.items.find((one) => one.name === 'manual')).toMatchObject({
      builtIn: true,
      live: false,
    });
    expect(list.items.find((one) => one.name === 'test-webhook')?.webhooks).toBe(true);
  });

  it('every project and the workspace have a manual install, which cannot be added, renamed, disabled or removed', async () => {
    const list = await installs();
    const manual = list.items.filter((one) => one.connector === 'manual');
    expect(manual.map((one) => one.projectId).sort()).toEqual([null, w.app.id, w.web.id].sort());
    expect(manual.every((one) => one.builtIn && one.schedule === 'none')).toBe(true);
    const first = manual[0]!;
    expect((await t.delete(`/api/v1/connector-installs/${first.id}`, w.owner)).status).toBe(409);
    expect(
      (await t.patch(`/api/v1/connector-installs/${first.id}`, { name: 'other' }, w.owner)).status,
    ).toBe(409);
    expect(
      (await t.patch(`/api/v1/connector-installs/${first.id}`, { disabled: true }, w.owner)).status,
    ).toBe(409);
    expect((await install({ connector: 'manual', name: 'second' })).status).toBe(409);
    // A project made now gets its own, by the system and with no event of its own.
    const made = await t.post(
      '/api/v1/workspaces/acme/projects',
      { name: 'Ext', key: 'EXT', slug: 'ext' },
      w.owner,
    );
    const project = await bodyOf<{ id: string }>(made);
    expect(
      (await installs()).items.some(
        (one) => one.projectId === project.id && one.connector === 'manual',
      ),
    ).toBe(true);
  });

  it('installs a connector with sealed secrets: no read returns them, and the events name fields only (R48)', async () => {
    const response = await install({
      connector: 'app-store-connect',
      name: 'main',
      settings: { appId },
      secrets: ascSecrets,
    });
    expect(response.status).toBe(201);
    const made = connectorInstallSchema.parse(await response.json());
    expect(made).toMatchObject({
      connector: 'app-store-connect',
      name: 'main',
      schedule: 'hourly',
      settings: { appId },
    });
    expect(made.secretsSet).toEqual(['issuerId', 'keyId', 'privateKey']);
    const text = JSON.stringify(await installs());
    expect(text).not.toContain(ascSecrets.keyId);
    expect(text).not.toContain('PRIVATE KEY');
    // What is stored is sealed, never the text.
    const stored = await queryRows<{ secrets: string }>(
      t.test.db,
      sql`select secrets from connector_installs where id = ${made.id}`,
    );
    expect(stored[0]?.secrets).toMatch(/^v1\./);
    expect(stored[0]?.secrets).not.toContain(ascSecrets.keyId);
    const events = (await eventsOf(t, 'acme')).filter(
      (event) => event.type === 'connector.installed',
    );
    expect(events.at(-1)?.data).toMatchObject({
      secretsSet: ['issuerId', 'keyId', 'privateKey'],
      settingsSet: ['appId'],
    });
    expect(JSON.stringify(events)).not.toContain(ascSecrets.issuerId);
    expect(JSON.stringify(events)).not.toContain(appId);
  });

  it('refuses settings or secrets that do not fit the manifest, a name taken, and a connector the server lacks', async () => {
    expect(
      (
        await errorOf(
          await install({
            connector: 'app-store-connect',
            name: 'bad',
            settings: { appId: 'abc' },
            secrets: ascSecrets,
          }),
        )
      ).code,
    ).toBe('settings_invalid');
    expect(
      (
        await errorOf(
          await install({
            connector: 'app-store-connect',
            name: 'bad',
            settings: { appId },
            secrets: { keyId: 'x' },
          }),
        )
      ).code,
    ).toBe('secrets_invalid');
    expect(
      (
        await errorOf(
          await install({
            connector: 'app-store-connect',
            name: 'main',
            settings: { appId },
            secrets: ascSecrets,
          }),
        )
      ).code,
    ).toBe('name_taken');
    expect((await install({ connector: 'nope', name: 'x' })).status).toBe(422);
  });

  it('edits an install: a secret is replaced without being shown, and the event names it with no value (R48)', async () => {
    const asc = (await installs()).items.find((one) => one.name === 'main')!;
    const response = await t.patch(
      `/api/v1/connector-installs/${asc.id}`,
      { schedule: 'daily', secrets: { keyId: 'NEWKEY1234' } },
      w.owner,
    );
    expect(response.status).toBe(200);
    expect(await bodyOf<ConnectorInstall>(response)).toMatchObject({
      schedule: 'daily',
      secretsSet: ['issuerId', 'keyId', 'privateKey'],
    });
    const updated = (await eventsOf(t, 'acme'))
      .filter((event) => event.type === 'connector.updated')
      .at(-1);
    expect(updated?.data).toMatchObject({ changed: ['schedule', 'secrets.keyId'] });
    expect(JSON.stringify(updated)).not.toContain('NEWKEY1234');
    // A secret the manifest needs cannot be removed.
    expect(
      (await t.patch(`/api/v1/connector-installs/${asc.id}`, { secrets: { keyId: null } }, w.owner))
        .status,
    ).toBe(422);
    await t.patch(
      `/api/v1/connector-installs/${asc.id}`,
      { schedule: 'hourly', secrets: { keyId: ascSecrets.keyId } },
      w.owner,
    );
  });

  it('Run now runs the check a gate points at, against the stub, and only its result sets the state', async () => {
    const synced = await syncer.post('/api/v1/workspaces/acme/projects/APP/gates/sync', {
      files: [
        {
          path: '.turnkeel/gates/store.md',
          text: '---\narea: App Store\nwaitsOn: @olive\n---\n\n## Review status is "Ready for distribution"\n- id: asc-review\n- pass: check\n- check: app-store-connect.review-status\n- params:\n  - platform: ios\n',
        },
      ],
    });
    expect(synced.status).toBe(200);
    const before = (await gates()).find((one) => one.key === 'asc-review')!;
    expect(before.state).toBe('open');
    expect(before.checkInstall).toMatchObject({ name: 'main', lastRunAt: null });

    // A person cannot set it, and an agent's check is evidence only.
    const person = await t.post(`/api/v1/gates/${before.id}/state`, { state: 'passed' }, w.owner);
    expect(person.status).toBe(409);
    expect((await errorOf(person)).rule).toBe('R16');
    const agentCheck = await syncer.post(
      '/api/v1/workspaces/acme/projects/APP/gates/asc-review/check',
      {
        result: 'pass',
        evidence: { text: 'Looks ready to me' },
      },
    );
    expect(await agentCheck.json()).toMatchObject({ stateChanged: false, needsCheck: true });

    const asc = (await installs()).items.find((one) => one.name === 'main')!;
    tokens.length = 0;
    const run = await bodyOf<RunInstallResponse>(
      await t.post(`/api/v1/connector-installs/${asc.id}/run`, {}, w.owner),
    );
    expect(run).toMatchObject({ ok: true, checks: 1, statesSet: 1 });
    expect(run.install.lastError).toBeNull();
    expect(run.install.lastOkAt).not.toBeNull();
    // The request was signed with the install's key: ES256, its key id, its issuer, 20 minutes.
    expect(tokens[0]).toMatchObject({
      valid: true,
      header: { alg: 'ES256', kid: ascSecrets.keyId, typ: 'JWT' },
    });
    expect(tokens[0]?.payload).toMatchObject({
      iss: ascSecrets.issuerId,
      aud: 'appstoreconnect-v1',
    });
    expect(Number(tokens[0]?.payload.exp) - Number(tokens[0]?.payload.iat)).toBe(1200);

    const after = (await gates()).find((one) => one.key === 'asc-review')!;
    expect(after.state).toBe('passed');
    expect(after.stateBy).toEqual({ kind: 'system', id: '00000000-0000-0000-0000-000000000000' });
    expect(after.evidence.at(-1)).toMatchObject({ result: 'pass', by: { kind: 'system' } });
    const events = (await eventsOf(t, 'acme')).filter((event) => event.subject.id === before.id);
    const checked = events.find(
      (event) => event.type === 'gate.checked' && event.via === 'connector',
    );
    const changed = events.find((event) => event.type === 'gate.state_changed');
    expect(checked?.actor.kind).toBe('system');
    expect(checked?.data).toMatchObject({ installId: asc.id, result: 'pass' });
    expect(changed?.requestId).toBe(checked?.requestId);

    // The same result again on the schedule changes nothing and appends nothing.
    const count = (await eventsOf(t, 'acme')).length;
    await t.post(`/api/v1/connector-installs/${asc.id}/run`, {}, w.owner);
    expect((await eventsOf(t, 'acme')).length).toBe(count);

    // A new state at the store sets the gate failed.
    versions = fixture('versions-waiting.json');
    await t.post(`/api/v1/connector-installs/${asc.id}/run`, {}, w.owner);
    expect((await gates()).find((one) => one.key === 'asc-review')?.state).toBe('failed');
  });

  it('a failure stays on the install, with connector.failed once and connector.recovered when it works again', async () => {
    const asc = (await installs()).items.find((one) => one.name === 'main')!;
    refuse = true;
    const failed = await bodyOf<RunInstallResponse>(
      await t.post(`/api/v1/connector-installs/${asc.id}/run`, {}, w.owner),
    );
    expect(failed.ok).toBe(false);
    expect(failed.install.lastError).toMatch(/HTTP 401/);
    // Nothing of the vendor's answer is kept.
    expect(failed.install.lastError).not.toMatch(/NOT_AUTHORIZED|credentials/i);
    await t.post(`/api/v1/connector-installs/${asc.id}/run`, {}, w.owner);
    refuse = false;
    await t.post(`/api/v1/connector-installs/${asc.id}/run`, {}, w.owner);
    const types = (await eventsOf(t, 'acme'))
      .filter((event) => event.subject.id === asc.id)
      .map((event) => event.type)
      .filter((type) => type === 'connector.failed' || type === 'connector.recovered');
    expect(types.slice(-2).sort()).toEqual(['connector.failed', 'connector.recovered']);
    expect((await installs()).items.find((one) => one.id === asc.id)?.lastError).toBeNull();
    // The gate's own view says how its check last ran.
    expect((await gates()).find((one) => one.key === 'asc-review')?.checkInstall?.failing).toBe(
      false,
    );
  });

  it('the scheduled job runs the installs that are due, and not a disabled one', async () => {
    const asc = (await installs()).items.find((one) => one.name === 'main')!;
    const inAnHour = new Date(Date.now() + 61 * 60 * 1000);
    tokens.length = 0;
    const ran = await runDueInstalls(
      t.test.db,
      t.runtime.connectors,
      { info() {}, warn() {}, error() {} },
      inAnHour,
    );
    expect(ran).toBeGreaterThanOrEqual(1);
    expect(tokens.length).toBe(1);
    await t.patch(`/api/v1/connector-installs/${asc.id}`, { disabled: true }, w.owner);
    tokens.length = 0;
    await runDueInstalls(
      t.test.db,
      t.runtime.connectors,
      { info() {}, warn() {}, error() {} },
      new Date(Date.now() + 3 * 60 * 60 * 1000),
    );
    expect(tokens.length).toBe(0);
    expect((await t.post(`/api/v1/connector-installs/${asc.id}/run`, {}, w.owner)).status).toBe(
      409,
    );
    await t.patch(`/api/v1/connector-installs/${asc.id}`, { disabled: false }, w.owner);
  });

  it('with several installs a gate names one, and a sync without it fails with the file and line', async () => {
    expect(
      (
        await install({
          connector: 'app-store-connect',
          name: 'beta',
          settings: { appId },
          secrets: ascSecrets,
        })
      ).status,
    ).toBe(201);
    const response = await syncer.post('/api/v1/workspaces/acme/projects/APP/gates/sync', {
      files: [
        {
          path: '.turnkeel/gates/store.md',
          text: '## Review\n- id: asc-review\n- waitsOn: @olive\n- pass: check\n- check: app-store-connect.review-status\n',
        },
      ],
    });
    expect(response.status).toBe(422);
    // The line of the gate's check field.
    expect((await errorOf(response)).message).toContain(
      '.turnkeel/gates/store.md:5: This project has more than one install',
    );
    const named = await syncer.post('/api/v1/workspaces/acme/projects/APP/gates/sync', {
      files: [
        {
          path: '.turnkeel/gates/store.md',
          text: '## Review\n- id: asc-review\n- waitsOn: @olive\n- pass: check\n- check: app-store-connect.review-status\n- install: beta\n',
        },
      ],
    });
    expect(named.status).toBe(200);
    // A new install on a check gate waits for a person to confirm it.
    expect((await bodyOf<{ held: unknown[] }>(named)).held).toEqual([
      { key: 'asc-review', change: 'check', check: 'app-store-connect.review-status' },
    ]);
    const held = (await gates()).find((one) => one.key === 'asc-review')!;
    expect(held.heldChange?.check?.install).toBe('beta');
    expect((await t.post(`/api/v1/gates/${held.id}/confirm-change`, {}, w.member)).status).toBe(
      200,
    );
    expect((await gates()).find((one) => one.key === 'asc-review')?.checkInstall?.name).toBe(
      'beta',
    );
    const unknown = await syncer.post('/api/v1/workspaces/acme/projects/APP/gates/sync', {
      files: [
        {
          path: '.turnkeel/gates/store.md',
          text: '## Review\n- id: asc-review\n- waitsOn: @olive\n- pass: check\n- check: app-store-connect.review-status\n- install: nope\n',
        },
      ],
    });
    expect((await errorOf(unknown)).message).toMatch(/install names no install/);
    const beta = (await installs()).items.find((one) => one.name === 'beta')!;
    expect((await t.delete(`/api/v1/connector-installs/${beta.id}`, w.owner)).status).toBe(200);
    expect(
      (await eventsOf(t, 'acme')).some(
        (event) => event.type === 'connector.removed' && event.subject.id === beta.id,
      ),
    ).toBe(true);
    // The gate now shows no install until a sync names the one left.
    expect((await gates()).find((one) => one.key === 'asc-review')?.checkInstall).toBeNull();
  });

  describe('webhooks (R57)', () => {
    let hook: ConnectorInstall;

    beforeAll(async () => {
      hook = await bodyOf<ConnectorInstall>(
        await install({
          connector: 'test-webhook',
          name: 'hook',
          secrets: { signingSecret: 'shh-it-is-a-secret' },
        }),
      );
    });

    const send = (installId: string, body: string, signature: string | null) =>
      t.request('POST', `/webhooks/${installId}`, {
        rawBody: body,
        headers: {
          'content-type': 'application/json',
          ...(signature === null ? {} : { 'x-test-signature': signature }),
        },
      });

    it('shows the URL to give the vendor', () => {
      expect(hook.webhookPath).toBe(`/webhooks/${hook.id}`);
    });

    it('calls webhook() only after verify() accepted the raw body, and keeps its state', async () => {
      const body = '{"event":"ready"}';
      const response = await send(hook.id, body, signBody('shh-it-is-a-secret', body));
      expect(response.status).toBe(204);
      expect(received).toContain(body);
      const stored = await queryRows<{ state: unknown }>(
        t.test.db,
        sql`select state from connector_installs where id = ${hook.id}`,
      );
      expect(stored[0]?.state).toEqual({ last: body });
    });

    it('gives the same 404 with no body for a bad signature, no signature, an unknown install, a connector with no verify(), and a disabled install', async () => {
      const count = received.length;
      const body = '{"event":"forged"}';
      const poller = await bodyOf<ConnectorInstall>(
        await install({ connector: 'test-poll', name: 'poller' }),
      );
      const answers = [
        await send(hook.id, body, signBody('another-secret', body)),
        await send(hook.id, body, null),
        await send(hook.id, body, signBody('shh-it-is-a-secret', '{"event":"other"}')),
        await send(
          '00000000-0000-4000-8000-000000000999',
          body,
          signBody('shh-it-is-a-secret', body),
        ),
        await send('not-an-id', body, null),
        await send(poller.id, body, signBody('shh-it-is-a-secret', body)),
      ];
      await t.patch(`/api/v1/connector-installs/${hook.id}`, { disabled: true }, w.owner);
      answers.push(await send(hook.id, body, signBody('shh-it-is-a-secret', body)));
      await t.patch(`/api/v1/connector-installs/${hook.id}`, { disabled: false }, w.owner);
      for (const answer of answers) {
        expect(answer.status).toBe(404);
        expect(await answer.text()).toBe('');
      }
      expect(received.length).toBe(count);
      expect(poller.webhookPath).toBeNull();
    });

    it('a webhook that fails records the error on the install, which says so', async () => {
      const body = '{"event":"fail"}';
      expect((await send(hook.id, body, signBody('shh-it-is-a-secret', body))).status).toBe(204);
      expect((await installs()).items.find((one) => one.id === hook.id)?.lastError).toMatch(
        /payload said fail/,
      );
    });
  });

  describe('who may (R20, R27)', () => {
    it('no agent token reads, installs, changes, runs or removes a connector install, whatever its scopes', async () => {
      const asc = (await installs()).items.find((one) => one.name === 'main')!;
      const answers = [
        await manager.get('/api/v1/workspaces/acme/connectors'),
        await manager.post('/api/v1/workspaces/acme/connectors', {
          connector: 'test-poll',
          name: 'x',
          project: 'APP',
        }),
        await manager.patch(`/api/v1/connector-installs/${asc.id}`, { schedule: 'none' }),
        await manager.post(`/api/v1/connector-installs/${asc.id}/run`, {}),
        await manager.delete(`/api/v1/connector-installs/${asc.id}`),
      ];
      // Reading installs is human-only; changing them is what R20 names.
      const rules: string[] = [];
      for (const answer of answers) {
        expect(answer.status).toBe(403);
        rules.push((await errorOf(answer)).rule ?? '');
      }
      expect(rules).toEqual(['R13', 'R20', 'R20', 'R20', 'R20']);
      expect((await manager.get('/api/v1/connectors')).status).toBe(403);
      const denied = (await eventsOf(t, 'acme')).filter((event) => event.type === 'access.denied');
      expect(denied.some((event) => event.data.action === 'connector.manage')).toBe(true);
    });

    it('a Member, a Reviewer and a Viewer neither read nor change installs', async () => {
      for (const who of [w.member, w.reviewer, w.viewer]) {
        expect((await t.get('/api/v1/workspaces/acme/connectors', who)).status).toBe(403);
        expect(
          (
            await t.post(
              '/api/v1/workspaces/acme/connectors',
              { connector: 'test-poll', name: 'y', project: 'APP' },
              who,
            )
          ).status,
        ).toBe(403);
      }
      expect((await t.get('/api/v1/workspaces/acme/connectors', w.admin)).status).toBe(200);
    });

    it('the events of installs reach only whoever reads connectors', async () => {
      const ofMember = await t.get('/api/v1/workspaces/acme/events?area=connectors', w.member);
      const body = (await ofMember.json()) as { items: unknown[] };
      expect(body.items).toEqual([]);
      const ofOwner = (await (
        await t.get('/api/v1/workspaces/acme/events?area=connectors', w.owner)
      ).json()) as { items: unknown[] };
      expect(ofOwner.items.length).toBeGreaterThan(0);
    });
  });
});

describe.each(testEngines)('a server without TURNKEEL_SECRETS_KEY on %s', (engine) => {
  let t: TestServer;
  let w: World;

  beforeAll(async () => {
    t = await createTestServer(engine);
    w = await buildWorld(t);
  }, 120_000);

  afterAll(async () => {
    await t.stop();
  }, 60_000);

  it('says it cannot store secrets, and refuses a connector with secrets with 409', async () => {
    const list = connectorInstallListSchema.parse(
      await (await t.get('/api/v1/workspaces/acme/connectors', w.owner)).json(),
    );
    expect(list.canStoreSecrets).toBe(false);
    const response = await t.post(
      '/api/v1/workspaces/acme/connectors',
      {
        connector: 'app-store-connect',
        name: 'main',
        project: 'APP',
        settings: { appId },
        secrets: ascSecrets,
      },
      w.owner,
    );
    expect(response.status).toBe(409);
    expect((await errorOf(response)).code).toBe('secrets_key_missing');
  });

  it('refuses to change the secrets of an install it cannot open, even to remove one, and keeps them', async () => {
    const id = randomUUID();
    const app = (
      await queryRows<{ id: string; workspace_id: string }>(
        t.test.db,
        sql`select id, workspace_id from projects where key = 'APP'`,
      )
    )[0]!;
    await t.test.db.execute(sql`
      insert into connector_installs (id, workspace_id, project_id, connector, name, settings, secrets,
        secret_names, schedule, created_at, created_by_kind, created_by_id, updated_at, updated_by_kind, updated_by_id)
      values (${id}, ${app.workspace_id}, ${app.id}, 'app-store-connect', 'sealed-elsewhere',
        ${JSON.stringify({ appId })}::jsonb, 'v1.sealed-with-a-key-this-server-lacks',
        array['issuerId', 'keyId', 'privateKey'], 'hourly',
        now(), 'user', ${w.ids.owner}, now(), 'user', ${w.ids.owner})`);
    for (const secrets of [{ keyId: null }, { keyId: 'NEWKEY1234' }]) {
      const response = await t.patch(`/api/v1/connector-installs/${id}`, { secrets }, w.owner);
      expect(response.status).toBe(409);
      expect((await errorOf(response)).code).toBe('secrets_key_missing');
    }
    const kept = await queryRows<{ secrets: string | null; names: string[] }>(
      t.test.db,
      sql`select secrets, secret_names as names from connector_installs where id = ${id}`,
    );
    expect(kept[0]).toEqual({
      secrets: 'v1.sealed-with-a-key-this-server-lacks',
      names: ['issuerId', 'keyId', 'privateKey'],
    });
    // A change of anything else is still taken.
    expect(
      (await t.patch(`/api/v1/connector-installs/${id}`, { schedule: 'daily' }, w.owner)).status,
    ).toBe(200);
  });
});
