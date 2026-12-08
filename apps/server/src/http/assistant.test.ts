import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import https from 'node:https';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { testEngines } from '@turnkeel/db/testing';
import type {
  AssistantSettings,
  AssistantState,
  Project,
  TestAssistantResponse,
} from '@turnkeel/protocol';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../config.js';
import { closeInterruptedCalls } from '../services/assistant.js';
import { asAgent, makeAgent, makeToken } from '../testing/agents.js';
import { cardWithLines, catchUp, everyRowAsText, saveSettings } from '../testing/assistant.js';
import {
  buildWorld,
  bodyOf,
  createTestServer,
  errorOf,
  eventsOf,
  type Session,
  type TestServer,
  type World,
} from '../testing/harness.js';
import { STUB_MODELS, startStubProvider, type StubProvider } from '../testing/stub-provider.js';

/*
 * The assistant's settings, Test connection and where a base URL may point: R60, R61, R64,
 * R68, R69 (tests a minute) and R70. The calls themselves are
 * in drafts.test.ts. Every request goes to the stub provider; none to a real host.
 */

const KEY = 'sk-stub-key-0123456789abcdef';
const MARKER = 'MARKER-WORD-7f3a';

describe.each(testEngines)('the assistant settings on %s, in local mode', (engine) => {
  let stub: StubProvider;
  let t: TestServer;
  let owner: Session;
  /** What the test resolver answers for a name, which stands for DNS. */
  const names = new Map<string, string[]>();
  let made = 0;
  /**
   * A workspace of its own, with a project `key`, for each test, so that no test depends
   * on what another one saved or in which order they run.
   */
  const fresh = async (): Promise<string> => {
    made += 1;
    const slug = `local-${made}-${Math.random().toString(36).slice(2, 8)}`;
    expect(
      (await t.post('/api/v1/workspaces', { name: slug, slug, handle: 'owner' }, owner)).status,
    ).toBe(201);
    expect(
      (
        await t.post(
          `/api/v1/workspaces/${slug}/projects`,
          { name: 'Key', key: 'KEY', slug: 'key' },
          owner,
        )
      ).status,
    ).toBe(201);
    return slug;
  };
  /** The workspace's own provider: the stub, with no key, turned on. */
  const useStub = (ws: string) =>
    saveSettings(t, owner, ws, {
      source: 'own',
      provider: 'openai-compatible',
      baseUrl: stub.openAiUrl,
      model: 'stub-small',
      on: true,
    });

  beforeAll(async () => {
    stub = await startStubProvider();
    t = await createTestServer(engine, {
      mode: 'local',
      runtime: {
        assistant: {
          timings: { failedTestFloorMs: 0 },
          testsPerMinute: 1000,
          resolve: (hostname) => {
            const found = names.get(hostname.toLowerCase());
            if (!found) return Promise.reject(new Error('not found'));
            return Promise.resolve(
              found.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })),
            );
          },
        },
      },
    });
    owner = await t.localSession();
  }, 60_000);
  afterAll(async () => {
    await t.stop();
    await stub.stop();
  }, 60_000);

  const settings = async (ws: string) =>
    bodyOf<AssistantSettings>(await t.get(`/api/v1/workspaces/${ws}/assistant/settings`, owner));
  const test = async (ws: string, body: Record<string, unknown>) => {
    const response = await t.post(`/api/v1/workspaces/${ws}/assistant/test`, body, owner);
    expect(response.status).toBe(200);
    return bodyOf<TestAssistantResponse>(response);
  };

  it('with nothing set up the assistant is off, the page says so, and nothing reached any model host', async () => {
    const connections = stub.connections();
    const ws = await fresh();
    const state = await bodyOf<AssistantState>(
      await t.get(`/api/v1/workspaces/${ws}/assistant`, owner),
    );
    expect(state).toEqual({ available: false });
    const view = await settings(ws);
    expect(view).toMatchObject({
      source: 'install',
      keySet: false,
      dailyCap: 100,
      available: false,
      effective: null,
      install: { set: false },
      canStoreKey: true,
      localAddressAllowed: true,
      demo: false,
      features: [
        'catch_up',
        'summarise_feedback',
        'translate_asset',
        'translate_post',
        'draft_card',
        'draft_reply',
        'draft_changelog',
        'draft_posts',
      ],
    });
    // The job of interrupted calls runs, and reaches no host.
    await closeInterruptedCalls(t.test.db, { info() {}, warn() {}, error() {} });
    expect(stub.connections()).toBe(connections);
  });

  it('local mode takes a model server on this machine, with no key, and Test connection lists its models', async () => {
    const ws = await fresh();
    const result = await test(ws, {
      source: 'own',
      provider: 'openai-compatible',
      baseUrl: stub.openAiUrl,
      model: 'stub-small',
    });
    expect(result).toEqual({ ok: true, models: STUB_MODELS, modelListed: true });
    const listing = stub.requests.at(-1)!;
    expect(listing.path).toBe('/v1/models');
    expect(listing.headers.authorization).toBeUndefined();
    // Test connection is not counted and appends no event.
    expect((await eventsOf(t, ws)).some((event) => event.type.startsWith('assistant.'))).toBe(
      false,
    );
    expect((await settings(ws)).usedToday).toBe(0);
  });

  it('saving the settings appends assistant.settings_changed with the host and never the path or a key; turning on records the host', async () => {
    const ws = await fresh();
    const saved = await saveSettings(t, owner, ws, {
      source: 'own',
      provider: 'openai-compatible',
      baseUrl: `${stub.openAiUrl}/`,
      model: 'stub-small',
      on: true,
    });
    const host = `127.0.0.1:${stub.port}`;
    expect(saved).toMatchObject({
      source: 'own',
      provider: 'openai-compatible',
      baseUrl: stub.openAiUrl,
      onForHost: host,
      available: true,
      effective: {
        provider: 'openai-compatible',
        host,
        hostKind: 'this_machine',
        model: 'stub-small',
      },
    });
    const event = (await eventsOf(t, ws)).at(-1)!;
    expect(event.type).toBe('assistant.settings_changed');
    expect(event.projectId).toBeNull();
    expect(event.data).toEqual({
      source: ['install', 'own'],
      provider: [null, 'openai-compatible'],
      baseUrl: [null, host],
      model: [null, 'stub-small'],
      onForHost: [null, host],
    });
    expect(JSON.stringify(event.data)).not.toContain('/v1');
    const state = await bodyOf<AssistantState>(
      await t.get(`/api/v1/workspaces/${ws}/assistant`, owner),
    );
    expect(state).toEqual({
      available: true,
      host,
      hostKind: 'this_machine',
      model: 'stub-small',
      features: [
        'catch_up',
        'summarise_feedback',
        'translate_asset',
        'translate_post',
        'draft_card',
        'draft_reply',
        'draft_changelog',
        'draft_posts',
      ],
    });
    // A save that changes nothing appends nothing.
    const before = (await eventsOf(t, ws)).length;
    await saveSettings(t, owner, ws, { model: 'stub-small' });
    expect(await eventsOf(t, ws)).toHaveLength(before);
  });

  it('a saved key is in no read, event, log line or row as it was typed, and it is removed when any part of the base URL changes', async () => {
    const ws = await fresh();
    await useStub(ws);
    const saved = await saveSettings(t, owner, ws, { apiKey: KEY });
    expect(saved.keySet).toBe(true);
    expect(JSON.stringify(saved)).not.toContain(KEY);
    const event = (await eventsOf(t, ws)).at(-1)!;
    expect(event.data).toEqual({ apiKey: 'set' });

    // Test connection with the stored key, for the very same provider and base URL: sent.
    await test(ws, { source: 'own', provider: 'openai-compatible', baseUrl: stub.openAiUrl });
    expect(stub.requests.at(-1)!.headers.authorization).toBe(`Bearer ${KEY}`);
    // For another path of the same host, or another provider: not sent.
    await test(ws, {
      source: 'own',
      provider: 'openai-compatible',
      baseUrl: `${stub.openAiUrl}/other`,
    });
    expect(stub.requests.at(-1)!.headers.authorization).toBeUndefined();
    await test(ws, { source: 'own', provider: 'anthropic', baseUrl: stub.openAiUrl });
    expect(stub.requests.at(-1)!.headers['x-api-key']).toBeUndefined();

    // A draft sends it to the same address.
    const card = await cardWithLines(t, owner, ws, 'key', { title: 'Key card' });
    const answer = await catchUp(t, owner, ws, card.card.id);
    await answer.text();
    expect(stub.generations().at(-1)!.headers.authorization).toBe(`Bearer ${KEY}`);

    // Only the path changes, and no key is typed: the key is removed, and the event
    // names baseUrl with no value.
    const moved = await saveSettings(t, owner, ws, {
      baseUrl: `http://127.0.0.1:${stub.port}/v1/`,
    });
    expect(moved.keySet).toBe(true); // the same address once normalised: nothing changed
    const changed = await saveSettings(t, owner, ws, {
      baseUrl: `http://127.0.0.1:${stub.port}/v1/../v1`,
    });
    expect(changed.keySet).toBe(false);
    const removed = (await eventsOf(t, ws)).at(-1)!;
    expect(removed.data).toMatchObject({ baseUrl: null, apiKey: 'removed' });
    await saveSettings(t, owner, ws, { baseUrl: stub.openAiUrl, on: true });
    const again = await catchUp(t, owner, ws, card.card.id);
    await again.text();
    expect(stub.generations().at(-1)!.headers.authorization).toBeUndefined();

    const everything = [
      await everyRowAsText(t),
      t.log.join('\n'),
      JSON.stringify(await eventsOf(t, ws)),
      await (await t.get(`/api/v1/workspaces/${ws}/events/export`, owner)).text(),
    ].join('\n');
    expect(everything).not.toContain(KEY);
  });

  it('turning on an Anthropic provider with no key says that the key is missing', async () => {
    const ws = await fresh();
    const response = await t.put(
      `/api/v1/workspaces/${ws}/assistant/settings`,
      {
        source: 'own',
        provider: 'anthropic',
        baseUrl: 'https://api.anthropic.com',
        model: 'claude-x',
        on: true,
      },
      owner,
    );
    expect(response.status).toBe(422);
    expect((await errorOf(response)).message).toBe(
      'Add the key for this provider before turning it on.',
    );
  });

  it('in local mode a base URL may be https, or http to a local address, and never a link-local or reserved one', async () => {
    const ws = await fresh();
    const put = (baseUrl: string) =>
      t.put(`/api/v1/workspaces/${ws}/assistant/settings`, { baseUrl }, owner);
    for (const allowed of [
      'https://api.openai.com/v1',
      'http://127.0.0.1:11434/v1',
      'http://localhost:11434/v1',
      'http://192.168.1.20:1234/v1',
      'http://2130706433:11434/v1',
      'http://0x7f.1:11434/v1',
      'http://[::ffff:127.0.0.1]:11434/v1',
      'http://[::1]:11434/v1',
    ]) {
      expect((await put(allowed)).status, allowed).toBe(200);
    }
    for (const refused of [
      'http://93.184.216.34/v1',
      'http://169.254.169.254/latest',
      'https://[fe80::1]/v1',
      'http://0.0.0.0:11434',
      'http://224.0.0.1',
      'https://192.0.2.10/v1',
      'https://[2001:db8::1]/v1',
      'https://[2002:7f00:1::]/v1',
      // Metadata services inside a local range, and NAT64 to this machine.
      'http://100.100.100.200/latest',
      'http://[fd00:ec2::254]/latest',
      'http://[fd20:ce::254]/computeMetadata/v1',
      'http://[64:ff9b::7f00:1]:11434/v1',
      'http://[64:ff9b::10.0.0.1]:11434/v1',
      'https://user:pass@api.openai.com/v1',
      'https://api.openai.com/v1?x=1',
      'https://api.openai.com/v1#top',
      'ftp://api.openai.com/v1',
    ]) {
      const response = await put(refused);
      expect(response.status, refused).toBe(422);
      expect((await errorOf(response)).code).toBe('base_url_not_allowed');
    }
  });

  it('a connection is checked at the address it is made to: localhost that resolves elsewhere is refused, for that request', async () => {
    const ws = await fresh();
    names.set('localhost', ['10.0.0.7']);
    try {
      const before = stub.connections();
      const response = await t.post(
        `/api/v1/workspaces/${ws}/assistant/test`,
        {
          source: 'own',
          provider: 'openai-compatible',
          baseUrl: `http://localhost:${stub.port}/v1`,
        },
        owner,
      );
      expect(await bodyOf<TestAssistantResponse>(response)).toEqual({
        ok: false,
        kind: 'refused',
      });
      expect(stub.connections()).toBe(before);
      const requestId = response.headers.get('x-request-id')!;
      expect(t.log.some((line) => line.includes('address check') && line.includes(requestId))).toBe(
        true,
      );
      names.set('localhost', ['127.0.0.1']);
      expect(
        await test(ws, {
          source: 'own',
          provider: 'openai-compatible',
          baseUrl: `http://localhost:${stub.port}/v1`,
        }),
      ).toMatchObject({ ok: true });
    } finally {
      names.delete('localhost');
    }
  });

  it('no redirect is followed, and no proxy of the environment is used', async () => {
    const ws = await fresh();
    stub.next({ kind: 'redirect', location: `${stub.openAiUrl}/models` });
    const before = stub.requests.length;
    expect(
      await test(ws, { source: 'own', provider: 'openai-compatible', baseUrl: stub.openAiUrl }),
    ).toEqual({
      ok: false,
      kind: 'refused',
      status: 302,
    });
    expect(stub.requests.length).toBe(before + 1);

    const saved = { ...process.env };
    process.env.HTTP_PROXY = 'http://127.0.0.1:9';
    process.env.http_proxy = 'http://127.0.0.1:9';
    process.env.HTTPS_PROXY = 'http://127.0.0.1:9';
    process.env.NODE_USE_ENV_PROXY = '1';
    try {
      expect(
        await test(ws, { source: 'own', provider: 'openai-compatible', baseUrl: stub.openAiUrl }),
      ).toMatchObject({ ok: true });
    } finally {
      for (const name of ['HTTP_PROXY', 'http_proxy', 'HTTPS_PROXY', 'NODE_USE_ENV_PROXY']) {
        if (saved[name] === undefined) delete process.env[name];
        else process.env[name] = saved[name];
      }
    }
  });

  it('each kind of failure says one fixed thing, and the provider’s own words never come back', async () => {
    const ws = await fresh();
    stub.next({ kind: 'status', status: 401, body: `{"error":"${MARKER} ${KEY}"}` });
    const refused = await t.post(
      `/api/v1/workspaces/${ws}/assistant/test`,
      { source: 'own', provider: 'openai-compatible', baseUrl: stub.openAiUrl },
      owner,
    );
    const text = await refused.text();
    expect(JSON.parse(text)).toEqual({ ok: false, kind: 'refused', status: 401 });
    expect(text).not.toContain(MARKER);
    stub.next({ kind: 'close' });
    expect(
      await test(ws, { source: 'own', provider: 'openai-compatible', baseUrl: stub.openAiUrl }),
    ).toEqual({
      ok: false,
      kind: 'refused',
    });
    stub.next(
      { kind: 'models', names: [] },
      { kind: 'status', status: 200, body: `not json ${MARKER}` },
    );
    expect(
      await test(ws, { source: 'own', provider: 'openai-compatible', baseUrl: stub.openAiUrl }),
    ).toMatchObject({
      ok: true,
      models: [],
      modelListed: false,
    });
    expect(
      await test(ws, { source: 'own', provider: 'openai-compatible', baseUrl: stub.openAiUrl }),
    ).toEqual({
      ok: false,
      kind: 'refused',
    });
    expect(t.log.join('\n')).not.toContain(MARKER);
  });

  it('the certificate of an https host is checked, and a host whose certificate is not trusted is refused', async () => {
    const ws = await fresh();
    const folder = mkdtempSync(path.join(os.tmpdir(), 'turnkeel-tls-'));
    try {
      try {
        execFileSync(
          'openssl',
          [
            'req',
            '-x509',
            '-newkey',
            'rsa:2048',
            '-nodes',
            '-days',
            '1',
            '-subj',
            '/CN=localhost',
            '-addext',
            'subjectAltName=DNS:localhost,IP:127.0.0.1',
            '-keyout',
            path.join(folder, 'key.pem'),
            '-out',
            path.join(folder, 'cert.pem'),
          ],
          { stdio: 'ignore' },
        );
      } catch {
        return; // No openssl on this machine: the check is the same as Node's default.
      }
      let reached = 0;
      const server = https.createServer(
        {
          key: readFileSync(path.join(folder, 'key.pem')),
          cert: readFileSync(path.join(folder, 'cert.pem')),
        },
        (_request, response) => {
          reached += 1;
          response.end('{"data":[{"id":"x"}]}');
        },
      );
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const { port } = server.address() as AddressInfo;
      try {
        expect(
          await test(ws, {
            source: 'own',
            provider: 'openai-compatible',
            baseUrl: `https://127.0.0.1:${port}/v1`,
          }),
        ).toEqual({ ok: false, kind: 'refused' });
        expect(reached).toBe(0);
      } finally {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('an eleventh test in a minute is refused with 429, and does not reach the provider', async () => {
    const ws = await fresh();
    // A second server process on the same database, with the limit as it is shipped.
    const second = await createTestServer(engine, {
      sharing: t,
      mode: 'local',
      runtime: { assistant: { timings: { failedTestFloorMs: 0 } } },
    });
    try {
      const me = await second.localSession();
      const body = { source: 'own', provider: 'openai-compatible', baseUrl: stub.openAiUrl };
      const path = `/api/v1/workspaces/${ws}/assistant/test`;
      for (let i = 0; i < 10; i += 1) expect((await second.post(path, body, me)).status).toBe(200);
      const before = stub.requests.length;
      const refused = await second.post(path, body, me);
      expect(refused.status).toBe(429);
      expect(await errorOf(refused)).toEqual({
        code: 'assistant_tests_limit',
        message: 'Too many tests. Try again in a minute.',
        rule: 'R69',
      });
      expect(stub.requests.length).toBe(before);
    } finally {
      await second.stop();
    }
  });

  it('the demo workspace has no assistant: nothing on its page can be saved', async () => {
    const made = await t.post(
      '/api/v1/workspaces',
      { name: 'Demo', slug: 'demo-like', handle: 'owner' },
      owner,
    );
    expect(made.status).toBe(201);
    // The demo flag is set by the demo's seed and by nothing else; set it here.
    await t.test.db.execute(sql`update workspaces set demo = true where slug = 'demo-like'`);
    const response = await t.put(
      '/api/v1/workspaces/demo-like/assistant/settings',
      { source: 'own', provider: 'openai-compatible', baseUrl: stub.openAiUrl, model: 'x' },
      owner,
    );
    expect(response.status).toBe(409);
    expect(
      (
        await bodyOf<AssistantSettings>(
          await t.get('/api/v1/workspaces/demo-like/assistant/settings', owner),
        )
      ).demo,
    ).toBe(true);
  });
});

describe.each(testEngines)('the assistant on a server with sign-in, on %s', (engine) => {
  let stub: StubProvider;
  let t: TestServer;
  let w: World;
  let globex: Project;
  /** What the test resolver answers for a name: addresses, or a function for each lookup. */
  const names = new Map<string, string[] | (() => string[])>();
  const lookups = new Map<string, number>();

  beforeAll(async () => {
    stub = await startStubProvider();
    t = await createTestServer(engine, {
      env: {
        // The install's default may name a local address; a workspace may not.
        TURNKEEL_ASSISTANT_PROVIDER: 'anthropic',
        TURNKEEL_ASSISTANT_BASE_URL: stub.anthropicUrl,
        TURNKEEL_ASSISTANT_MODEL: 'stub-large',
        TURNKEEL_ASSISTANT_API_KEY: 'install-key-0123456789',
        TURNKEEL_ASSISTANT_DAILY_CAP: '3',
      },
      runtime: {
        assistant: {
          timings: { failedTestFloorMs: 0 },
          resolve: (hostname) => {
            const name = hostname.toLowerCase();
            lookups.set(name, (lookups.get(name) ?? 0) + 1);
            const entry = names.get(name);
            const found = typeof entry === 'function' ? entry() : entry;
            return found
              ? Promise.resolve(
                  found.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })),
                )
              : Promise.reject(new Error('not found'));
          },
        },
      },
    });
    w = await buildWorld(t);
    globex = await bodyOf<Project>(
      await t.post(
        '/api/v1/workspaces/globex/projects',
        { name: 'Glo', key: 'GLO', slug: 'glo' },
        w.owner,
      ),
    );
    // R60: the server's start reached no model host.
    expect(stub.connections()).toBe(0);
  }, 120_000);
  afterAll(async () => {
    await t.stop();
    await stub.stop();
  }, 60_000);

  it('the install’s default turns nothing on; the server’s pages and its jobs reach no model host', async () => {
    const connections = stub.connections();
    // A workspace of its own, so that no other test has turned anything on in it.
    const ws = `r60-${Math.random().toString(36).slice(2, 8)}`;
    expect(
      (await t.post('/api/v1/workspaces', { name: ws, slug: ws, handle: 'olive' }, w.owner)).status,
    ).toBe(201);
    expect(
      (
        await t.post(
          `/api/v1/workspaces/${ws}/projects`,
          { name: 'App', key: 'APP', slug: 'app' },
          w.owner,
        )
      ).status,
    ).toBe(201);
    const state = await bodyOf<AssistantState>(
      await t.get(`/api/v1/workspaces/${ws}/assistant`, w.owner),
    );
    expect(state).toEqual({ available: false });
    const view = await bodyOf<AssistantSettings>(
      await t.get(`/api/v1/workspaces/${ws}/assistant/settings`, w.owner),
    );
    expect(view.install).toEqual({
      set: true,
      provider: 'anthropic',
      host: `127.0.0.1:${stub.port}`,
      hostKind: 'this_machine',
      model: 'stub-large',
      dailyCap: 3,
    });
    expect(JSON.stringify(view)).not.toContain('install-key');
    expect(view.canStoreKey).toBe(false);
    expect(view.localAddressAllowed).toBe(false);
    const card = await cardWithLines(t, w.owner, ws, 'app', {
      title: 'Nothing on',
      lines: ['A line'],
    });
    for (const page of [
      `/api/v1/cards/${card.card.id}`,
      `/api/v1/workspaces/${ws}/turn`,
      `/api/v1/workspaces/${ws}/projects/app/cards`,
      `/api/v1/workspaces/${ws}/events`,
    ]) {
      expect((await t.get(page, w.owner)).status).toBe(200);
    }
    await closeInterruptedCalls(t.test.db, { info() {}, warn() {}, error() {} });
    const refused = await catchUp(t, w.owner, ws, card.card.id);
    expect(refused.status).toBe(409);
    expect(await errorOf(refused)).toMatchObject({
      code: 'assistant_unavailable',
      message: 'The assistant is not set up for this workspace.',
      rule: 'R60',
    });
    expect(stub.connections()).toBe(connections);
  });

  it('an agent token is refused on every endpoint of the assistant, whatever its scopes, with access.denied', async () => {
    const connections = stub.connections();
    const bot = await makeAgent(t, w.owner, 'bot');
    const every = await makeToken(
      t,
      w.owner,
      bot.id,
      [
        'cards:read',
        'cards:write',
        'testing:post',
        'testing:read',
        'testing:reply',
        'gates:read',
        'gates:check',
        'gates:sync',
        'assets:propose',
        'decisions:read',
        'decisions:propose',
        'sessions:write',
      ],
      [w.app.id, w.web.id],
      { workspaceWide: true },
    );
    const agent = asAgent(t, every);
    const card = await cardWithLines(t, w.owner, 'acme', 'app', { title: 'Agent card' });
    const answers = [
      await agent.get('/api/v1/workspaces/acme/assistant'),
      await agent.get('/api/v1/workspaces/acme/assistant/settings'),
      await agent.put('/api/v1/workspaces/acme/assistant/settings', { on: true }),
      await agent.post('/api/v1/workspaces/acme/assistant/test', { source: 'install' }),
      await agent.post('/api/v1/workspaces/acme/assistant/drafts', {
        feature: 'catch_up',
        subject: { type: 'card', id: card.card.id },
      }),
    ];
    for (const answer of answers) {
      expect(answer.status).toBe(403);
      expect((await errorOf(answer)).rule).toBe('R61');
    }
    const denied = (await eventsOf(t, 'acme')).filter((event) => event.type === 'access.denied');
    expect(denied.some((event) => event.data.rule === 'R61')).toBe(true);
    // A token of another workspace gets the one 404, a token that is no token 401.
    const elsewhere = await makeAgent(t, w.owner, 'elsewhere', 'claude-code', { ws: 'globex' });
    const other = asAgent(
      t,
      await makeToken(t, w.owner, elsewhere.id, ['cards:read'], [globex.id]),
    );
    expect((await other.get('/api/v1/workspaces/acme/assistant')).status).toBe(404);
    expect(
      (
        await asAgent(t, 'tk_notatokennotatokennotatokennotatokennota').get(
          '/api/v1/workspaces/acme/assistant',
        )
      ).status,
    ).toBe(401);
    expect(stub.connections()).toBe(connections);
  });

  it('an agent token is refused with 403 R61 before its body is read, on every route, and each refusal appends one access.denied', async () => {
    const connections = stub.connections();
    const bot = await makeAgent(t, w.owner, 'order-bot');
    const card = await cardWithLines(t, w.owner, 'acme', 'app', { title: 'Order card' });
    const base = '/api/v1/workspaces/acme/assistant';
    const cases: [
      method: string,
      path: string,
      body: unknown,
      headers: Record<string, string>,
      action: string,
    ][] = [
      ['GET', base, undefined, {}, 'assistant.draft'],
      ['GET', `${base}/settings`, undefined, {}, 'assistant.manage'],
      ['PUT', `${base}/settings`, { bogus: true, dailyCap: -1 }, {}, 'assistant.manage'],
      ['PUT', `${base}/settings`, 'not json', {}, 'assistant.manage'],
      ['POST', `${base}/test`, { source: 'nowhere' }, {}, 'assistant.manage'],
      [
        'POST',
        `${base}/test`,
        { source: 'install' },
        { 'idempotency-key': 'k' },
        'assistant.manage',
      ],
      ['POST', `${base}/drafts`, {}, {}, 'assistant.draft'],
      ['POST', `${base}/drafts`, 'not json', {}, 'assistant.draft'],
      [
        'POST',
        `${base}/drafts`,
        { feature: 'catch_up', subject: { type: 'card', id: card.card.id } },
        { 'idempotency-key': 'k' },
        'assistant.draft',
      ],
    ];
    for (const [method, path, body, headers, action] of cases) {
      const token = await makeToken(t, w.owner, bot.id, ['cards:read', 'cards:write'], [w.app.id]);
      const denied = async () =>
        (await eventsOf(t, 'acme')).filter(
          (event) => event.type === 'access.denied' && event.subject.id === token.token.id,
        );
      const answer = await t.request(method, path, {
        headers: {
          authorization: `Bearer ${token.value}`,
          ...headers,
          ...(typeof body === 'string' ? { 'content-type': 'application/json' } : {}),
        },
        ...(body === undefined || typeof body === 'string' ? {} : { json: body }),
        ...(typeof body === 'string' ? { rawBody: body } : {}),
      });
      const label = `${method} ${path} ${JSON.stringify(body)}`;
      expect(answer.status, label).toBe(403);
      expect((await errorOf(answer)).rule, label).toBe('R61');
      const events = await denied();
      expect(events, label).toHaveLength(1);
      expect(events[0]!.data, label).toMatchObject({ action, rule: 'R61' });
    }
    expect(stub.connections()).toBe(connections);
  });

  it('an item of another kind than its feature is 422 before any item is looked up', async () => {
    for (const body of [
      { feature: 'translate_asset', subject: { type: 'card', id: crypto.randomUUID() } },
      { feature: 'draft_changelog', subject: { type: 'inbox_item', id: crypto.randomUUID() } },
      { feature: 'catch_up', subject: { type: 'build', id: crypto.randomUUID() } },
    ]) {
      const response = await t.post('/api/v1/workspaces/acme/assistant/drafts', body, w.member);
      expect(response.status, JSON.stringify(body)).toBe(422);
    }
  });

  it('an Idempotency-Key on Test connection is refused in words that name Test connection', async () => {
    const response = await t.request('POST', '/api/v1/workspaces/acme/assistant/test', {
      as: w.owner,
      json: { source: 'install' },
      headers: { 'idempotency-key': 'k-1' },
    });
    expect(response.status).toBe(400);
    const { message } = await errorOf(response);
    expect(message).toContain('Test connection');
    expect(message).not.toContain('draft');
  });

  it('a Member cannot read or change the settings; R6: a Reviewer gets no host', async () => {
    expect((await t.get('/api/v1/workspaces/acme/assistant/settings', w.member)).status).toBe(403);
    expect(
      (await t.put('/api/v1/workspaces/acme/assistant/settings', { on: true }, w.member)).status,
    ).toBe(403);
    expect(
      (await t.post('/api/v1/workspaces/acme/assistant/test', { source: 'install' }, w.member))
        .status,
    ).toBe(403);
    expect((await t.get('/api/v1/workspaces/acme/assistant/settings', w.stranger)).status).toBe(
      404,
    );
  });

  it('on a server with sign-in a workspace’s base URL is https to a public address only', async () => {
    const put = (baseUrl: string) =>
      t.put(
        '/api/v1/workspaces/acme/assistant/settings',
        { source: 'own', provider: 'openai-compatible', baseUrl },
        w.owner,
      );
    expect((await put('https://openrouter.ai/api/v1')).status).toBe(200);
    for (const refused of [
      stub.openAiUrl,
      'http://localhost:11434/v1',
      'https://localhost/v1',
      'https://ollama.localhost/v1',
      'https://10.1.2.3/v1',
      'https://[fd00::1]/v1',
      'http://2130706433/v1',
      'http://0x7f.1/v1',
      'https://[::ffff:127.0.0.1]/v1',
      'http://api.example.com/v1',
      'https://169.254.169.254/v1',
      'https://[64:ff9b::a9fe:a9fe]/v1',
    ]) {
      const response = await put(refused);
      expect(response.status, refused).toBe(422);
      expect((await errorOf(response)).code).toBe('base_url_not_allowed');
    }
  });

  it('every address a name resolves to is checked, for each request: a local one, or a public one and then a local one, is refused like a host that cannot be reached', async () => {
    names.set('models.example.com', ['127.0.0.1']);
    names.set('mixed.example.com', ['93.184.216.34', '127.0.0.1']);
    names.set('private.example.com', ['10.0.0.7']);
    names.set('linklocal.example.com', ['169.254.169.254']);
    const connections = stub.connections();
    for (const host of [
      'models.example.com',
      'mixed.example.com',
      'private.example.com',
      'linklocal.example.com',
    ]) {
      const response = await t.post(
        '/api/v1/workspaces/acme/assistant/test',
        { source: 'own', provider: 'openai-compatible', baseUrl: `https://${host}/v1` },
        w.owner,
      );
      expect(await bodyOf<TestAssistantResponse>(response), host).toEqual({
        ok: false,
        kind: 'refused',
      });
      // The log names this request's refusal at the address check, not an earlier one.
      const requestId = response.headers.get('x-request-id')!;
      expect(
        t.log.some((line) => line.includes('address check') && line.includes(requestId)),
        host,
      ).toBe(true);
    }
    expect(stub.connections()).toBe(connections);
  });

  it('the connection is made to the address that was checked, and the name is not looked up again', async () => {
    // A name that gives a public address first, and this machine to any later lookup.
    const name = 'rebind.example.test';
    lookups.delete(name);
    names.set(name, () => ((lookups.get(name) ?? 0) <= 1 ? ['93.184.216.34'] : ['127.0.0.1']));
    const connections = stub.connections();
    // Every connection to that name is stopped before a packet is sent: the test reads
    // the address the socket was given and makes no connection anywhere.
    const given: string[] = [];
    const connect = Object.getOwnPropertyDescriptor(net.Socket.prototype, 'connect')!.value as (
      this: net.Socket,
      ...args: unknown[]
    ) => net.Socket;
    net.Socket.prototype.connect = function (this: net.Socket, ...args: unknown[]) {
      const options = args[0] as { host?: string; lookup?: net.LookupFunction } | undefined;
      if (typeof options !== 'object' || options === null || options.host !== name) {
        return connect.apply(this, args);
      }
      if (!options.lookup) given.push('the name, with no checked address');
      else
        options.lookup(name, { all: true }, (_error, addresses) => {
          for (const entry of addresses as unknown as { address: string }[]) {
            given.push(entry.address);
          }
        });
      process.nextTick(() => this.destroy(new Error('stopped by the test')));
      return this;
    };
    try {
      const response = await t.post(
        '/api/v1/workspaces/acme/assistant/test',
        {
          source: 'own',
          provider: 'openai-compatible',
          baseUrl: `https://${name}:${stub.port}/v1`,
        },
        w.owner,
      );
      expect(await bodyOf<TestAssistantResponse>(response)).toEqual({
        ok: false,
        kind: 'refused',
      });
    } finally {
      net.Socket.prototype.connect = connect;
    }
    expect(given).toEqual(['93.184.216.34']);
    expect(lookups.get(name)).toBe(1);
    expect(stub.connections()).toBe(connections);
  });

  it('a failed test is answered no sooner than 3 seconds after it started', async () => {
    const slow = await createTestServer(engine, { sharing: t });
    try {
      const started = Date.now();
      const response = await slow.post(
        '/api/v1/workspaces/acme/assistant/test',
        { source: 'own', provider: 'openai-compatible', baseUrl: 'https://192.0.2.1/v1' },
        w.owner,
      );
      expect(await bodyOf<TestAssistantResponse>(response)).toEqual({ ok: false, kind: 'refused' });
      expect(Date.now() - started).toBeGreaterThanOrEqual(3000);
    } finally {
      await slow.stop();
    }
  }, 20_000);

  it('Test connection of the install’s default sends the install’s key to the install’s address and nowhere else', async () => {
    const result = await bodyOf<TestAssistantResponse>(
      await t.post('/api/v1/workspaces/acme/assistant/test', { source: 'install' }, w.owner),
    );
    expect(result).toEqual({ ok: true, models: STUB_MODELS, modelListed: true });
    const listing = stub.requests.at(-1)!;
    expect(listing.path).toBe('/v1/models?limit=1000');
    expect(listing.headers['x-api-key']).toBe('install-key-0123456789');
    expect(listing.headers['anthropic-version']).toBe('2023-06-01');
    // `install` takes no base URL, so the key cannot be sent anywhere else.
    expect(
      (
        await t.post(
          '/api/v1/workspaces/acme/assistant/test',
          { source: 'install', baseUrl: 'https://x.example' },
          w.owner,
        )
      ).status,
    ).toBe(400);
    // A key cannot be stored on a server without TURNKEEL_SECRETS_KEY.
    const refused = await t.put(
      '/api/v1/workspaces/acme/assistant/settings',
      { apiKey: KEY },
      w.owner,
    );
    expect(refused.status).toBe(409);
    expect((await errorOf(refused)).code).toBe('secrets_key_missing');
    expect(t.log.join('\n')).not.toContain('install-key');
  });

  it('the workspaces that use the default make, all together, no more calls a day than the install’s limit', async () => {
    const turnOn = async (ws: string, as: Session) =>
      saveSettings(t, as, ws, { source: 'install', on: true, dailyCap: 10_000 });
    const generations = stub.generations().length;
    const acme = await turnOn('acme', w.owner);
    expect(acme).toMatchObject({ available: true, dailyCap: 10_000, capInEffect: 3 });
    await turnOn('globex', w.owner);
    const a = await cardWithLines(t, w.owner, 'acme', 'app', { title: 'Shared limit A' });
    const g = await cardWithLines(t, w.owner, 'globex', globex.slug, { title: 'Shared limit G' });
    const statuses: number[] = [];
    for (const [ws, id] of [
      ['acme', a.card.id],
      ['globex', g.card.id],
      ['acme', a.card.id],
      ['globex', g.card.id],
    ] as const) {
      const response = await catchUp(t, w.owner, ws, id);
      statuses.push(response.status);
      if (response.status === 200) await response.text();
      else expect(await errorOf(response)).toMatchObject({ code: 'assistant_cap_reached' });
    }
    expect(statuses).toEqual([200, 200, 200, 429]);
    const made = stub.generations().slice(generations);
    expect(made).toHaveLength(3);
    // The install's own key went with them, to the install's address.
    expect(made.every((entry) => entry.headers['x-api-key'] === 'install-key-0123456789')).toBe(
      true,
    );
  });
});

describe.each(testEngines)('the install’s default with open sign-up, on %s', (engine) => {
  let t: TestServer;
  let w: World;
  beforeAll(async () => {
    t = await createTestServer(engine, {
      env: {
        TURNKEEL_OPEN_SIGNUP: 'true',
        TURNKEEL_ASSISTANT_PROVIDER: 'openai-compatible',
        TURNKEEL_ASSISTANT_BASE_URL: 'http://127.0.0.1:9/v1',
        TURNKEEL_ASSISTANT_MODEL: 'm',
      },
    });
    w = await buildWorld(t);
  }, 120_000);
  afterAll(async () => {
    await t.stop();
  }, 60_000);

  it('with open sign-up no workspace is offered the default, no read shows it and no call uses it', async () => {
    expect(t.config.assistant.default).toBeNull();
    expect(t.config.notices.some((line) => line.includes('TURNKEEL_OPEN_SIGNUP'))).toBe(true);
    const view = await bodyOf<AssistantSettings>(
      await t.get('/api/v1/workspaces/acme/assistant/settings', w.owner),
    );
    expect(view.install).toEqual({ set: false });
    expect(JSON.stringify(view)).not.toContain('127.0.0.1:9');
    const refused = await t.put(
      '/api/v1/workspaces/acme/assistant/settings',
      { source: 'install', on: true },
      w.owner,
    );
    expect(refused.status).toBe(422);
    expect((await errorOf(refused)).rule).toBe('R70');
    expect(
      (await t.post('/api/v1/workspaces/acme/assistant/test', { source: 'install' }, w.owner))
        .status,
    ).toBe(422);
  });

  it('with open sign-up a workspace’s own base URL is https, on port 443, to a host name', async () => {
    const put = (baseUrl: string) =>
      t.put(
        '/api/v1/workspaces/acme/assistant/settings',
        { source: 'own', provider: 'openai-compatible', baseUrl },
        w.owner,
      );
    for (const allowed of ['https://openrouter.ai/api/v1', 'https://api.example.com:443/v1']) {
      expect((await put(allowed)).status, allowed).toBe(200);
    }
    for (const refused of [
      'https://93.184.216.34/v1',
      'https://[2606:4700::1111]/v1',
      'https://api.example.com:8443/v1',
      'https://openrouter.ai:444/api/v1',
      'http://api.example.com/v1',
    ]) {
      const response = await put(refused);
      expect(response.status, refused).toBe(422);
      const error = await errorOf(response);
      expect(error.code).toBe('base_url_not_allowed');
      expect(error.message).toContain('on port 443');
    }
    // Test connection goes by the same rule, and reaches nothing.
    const test = await t.post(
      '/api/v1/workspaces/acme/assistant/test',
      { source: 'own', provider: 'openai-compatible', baseUrl: 'https://93.184.216.34/v1' },
      w.owner,
    );
    expect(await bodyOf<TestAssistantResponse>(test)).toEqual({ ok: false, kind: 'refused' });
  }, 20_000);
});

describe('the assistant’s five variables', () => {
  const base = { TURNKEEL_DATA_DIR: '/nonexistent/turnkeel-test' };
  it('take a local address from the environment, and refuse a link-local one, at start, with no name looked up', () => {
    const config = loadConfig({
      ...base,
      TURNKEEL_ASSISTANT_PROVIDER: 'openai-compatible',
      TURNKEEL_ASSISTANT_BASE_URL: 'http://127.0.0.1:11434/v1/',
      TURNKEEL_ASSISTANT_MODEL: 'llama3.2:1b',
    });
    expect(config.assistant).toEqual({
      default: {
        provider: 'openai-compatible',
        baseUrl: 'http://127.0.0.1:11434/v1',
        model: 'llama3.2:1b',
        apiKey: null,
      },
      dailyCap: 100,
    });
    expect(() =>
      loadConfig({
        ...base,
        TURNKEEL_ASSISTANT_PROVIDER: 'openai-compatible',
        TURNKEEL_ASSISTANT_BASE_URL: 'http://169.254.169.254/v1',
        TURNKEEL_ASSISTANT_MODEL: 'm',
      }),
    ).toThrow(/TURNKEEL_ASSISTANT_BASE_URL/);
    // Nor a metadata service inside a local range, from the environment either.
    for (const baseUrl of ['http://100.100.100.200/v1', 'http://[fd00:ec2::254]/v1']) {
      expect(() =>
        loadConfig({
          ...base,
          TURNKEEL_ASSISTANT_PROVIDER: 'openai-compatible',
          TURNKEEL_ASSISTANT_BASE_URL: baseUrl,
          TURNKEEL_ASSISTANT_MODEL: 'm',
        }),
      ).toThrow(/TURNKEEL_ASSISTANT_BASE_URL/);
    }
  });

  it('TURNKEEL_ASSISTANT_DAILY_CAP alone is half set', () => {
    expect(() => loadConfig({ ...base, TURNKEEL_ASSISTANT_DAILY_CAP: '50' })).toThrow(
      'TURNKEEL_ASSISTANT_DAILY_CAP is set and TURNKEEL_ASSISTANT_PROVIDER is not',
    );
  });

  it('TURNKEEL_SECRETS_KEY is at least 32 characters, as TURNKEEL_AUTH_SECRET is', () => {
    expect(() => loadConfig({ ...base, TURNKEEL_SECRETS_KEY: 'x'.repeat(31) })).toThrow(
      'TURNKEEL_SECRETS_KEY must be at least 32 characters long.',
    );
    expect(loadConfig({ ...base, TURNKEEL_SECRETS_KEY: 'x'.repeat(32) }).secretsKey).toBe(
      'x'.repeat(32),
    );
    // The message never repeats the value.
    try {
      loadConfig({ ...base, TURNKEEL_SECRETS_KEY: 'short-secret-value' });
      expect.unreachable();
    } catch (error) {
      expect(String(error)).not.toContain('short-secret-value');
    }
  });

  it('name every variable that is half set, and an anthropic default without its key', () => {
    try {
      loadConfig({
        ...base,
        TURNKEEL_ASSISTANT_MODEL: 'm',
        TURNKEEL_ASSISTANT_DAILY_CAP: '0',
      });
      expect.unreachable();
    } catch (error) {
      const text = String(error);
      expect(text).toContain(
        'TURNKEEL_ASSISTANT_MODEL is set and TURNKEEL_ASSISTANT_PROVIDER is not',
      );
      expect(text).toContain('TURNKEEL_ASSISTANT_DAILY_CAP');
    }
    expect(() =>
      loadConfig({
        ...base,
        TURNKEEL_ASSISTANT_PROVIDER: 'anthropic',
        TURNKEEL_ASSISTANT_MODEL: 'm',
      }),
    ).toThrow(/TURNKEEL_ASSISTANT_API_KEY/);
    expect(
      loadConfig({
        ...base,
        TURNKEEL_ASSISTANT_PROVIDER: 'anthropic',
        TURNKEEL_ASSISTANT_MODEL: 'm',
        TURNKEEL_ASSISTANT_API_KEY: 'k',
      }).assistant.default?.baseUrl,
    ).toBe('https://api.anthropic.com');
  });
});

describe.each(testEngines)('a name that the resolver never answers, on %s', (engine) => {
  let t: TestServer;
  let owner: Session;
  const ws = 'my-workspace';

  beforeAll(async () => {
    t = await createTestServer(engine, {
      mode: 'local',
      runtime: {
        assistant: {
          // Stands for a DNS server that never answers.
          resolve: () => new Promise(() => {}),
          timings: { failedTestFloorMs: 0, testTimeoutMs: 500, idleMs: 500, totalMs: 2000 },
          testsPerMinute: 1000,
        },
      },
    });
    owner = await t.localSession();
    expect(
      (
        await t.post(
          `/api/v1/workspaces/${ws}/projects`,
          { name: 'Dns', key: 'DNS', slug: 'dns' },
          owner,
        )
      ).status,
    ).toBe(201);
  }, 60_000);
  afterAll(async () => {
    await t.stop();
  }, 60_000);

  it('Test connection and a draft end within their limits', async () => {
    const baseUrl = 'http://models.example.test/v1';
    const started = Date.now();
    const test = await t.post(
      `/api/v1/workspaces/${ws}/assistant/test`,
      { source: 'own', provider: 'openai-compatible', baseUrl },
      owner,
    );
    expect(await bodyOf<TestAssistantResponse>(test)).toEqual({ ok: false, kind: 'timed_out' });
    expect(Date.now() - started).toBeLessThan(3000);

    await saveSettings(t, owner, ws, {
      source: 'own',
      provider: 'openai-compatible',
      baseUrl,
      model: 'm',
      on: true,
    });
    const card = await cardWithLines(t, owner, ws, 'dns', { title: 'Never resolves' });
    const drafted = Date.now();
    const response = await catchUp(t, owner, ws, card.card.id);
    expect(await response.text()).toContain('"code":"timed_out"');
    expect(Date.now() - drafted).toBeLessThan(3000);
    const called = (await eventsOf(t, ws)).filter((event) => event.type === 'assistant.called');
    expect(called.at(-1)!.data.outcome).toBe('timed_out');
  }, 20_000);
});

describe.each(testEngines)('the install’s key and a workspace’s own provider, on %s', (engine) => {
  let install: StubProvider;
  let own: StubProvider;
  let t: TestServer;
  let owner: Session;
  const ws = 'my-workspace';

  beforeAll(async () => {
    install = await startStubProvider();
    own = await startStubProvider();
    t = await createTestServer(engine, {
      mode: 'local',
      env: {
        TURNKEEL_ASSISTANT_PROVIDER: 'anthropic',
        TURNKEEL_ASSISTANT_BASE_URL: install.anthropicUrl,
        TURNKEEL_ASSISTANT_MODEL: 'stub-large',
        TURNKEEL_ASSISTANT_API_KEY: 'install-key-0123456789',
      },
      runtime: { assistant: { timings: { failedTestFloorMs: 0 }, testsPerMinute: 1000 } },
    });
    owner = await t.localSession();
    expect(
      (
        await t.post(
          `/api/v1/workspaces/${ws}/projects`,
          { name: 'Own', key: 'OWN', slug: 'own' },
          owner,
        )
      ).status,
    ).toBe(201);
  }, 60_000);
  afterAll(async () => {
    await t.stop();
    await install.stop();
    await own.stop();
  }, 60_000);

  it('the install’s key is never sent to a workspace’s own provider that has no key, by Test connection or a draft', async () => {
    const credentials = (entry: { headers: Record<string, unknown> }) =>
      [entry.headers.authorization, entry.headers['x-api-key']].filter((v) => v !== undefined);
    for (const [provider, baseUrl] of [
      ['openai-compatible', own.openAiUrl],
      ['anthropic', own.anthropicUrl],
    ] as const) {
      const response = await t.post(
        `/api/v1/workspaces/${ws}/assistant/test`,
        { source: 'own', provider, baseUrl, model: 'stub-small' },
        owner,
      );
      expect(response.status).toBe(200);
      expect(own.requests.at(-1)!.path).toContain('models');
      expect(credentials(own.requests.at(-1)!), provider).toEqual([]);
    }

    // Turned on with the install's default first, then with its own provider and no key.
    await saveSettings(t, owner, ws, { source: 'install', on: true });
    await saveSettings(t, owner, ws, {
      source: 'own',
      provider: 'openai-compatible',
      baseUrl: own.openAiUrl,
      model: 'stub-small',
      on: true,
    });
    const card = await cardWithLines(t, owner, ws, 'own', { title: 'Whose key' });
    const answer = await catchUp(t, owner, ws, card.card.id);
    expect(await answer.text()).toContain('event: done');
    expect(own.generations()).toHaveLength(1);
    expect(credentials(own.generations()[0]!)).toEqual([]);
    expect(install.requests).toHaveLength(0);
    for (const entry of own.requests) {
      expect(JSON.stringify(entry.headers)).not.toContain('install-key');
      expect(entry.body).not.toContain('install-key');
    }
  });
});
