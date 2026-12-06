import { createHash } from 'node:crypto';
import { testEngines } from '@turnkeel/db/testing';
import type { Agent, AssetView, CardView, DeclareFileResponse, Gate } from '@turnkeel/protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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

/**
 * Every write of sessions, files, builds, gates, assets and decisions that can be repeated
 * takes an Idempotency-Key, and the file declaration, whose answer holds a signed address,
 * refuses one. The routes the
 * CLI calls by key need only the scope of their MCP tool.
 */
describe.each(testEngines)('keyed writes and key-addressed routes on %s', (engine) => {
  let t: TestServer;
  let w: World;
  let bot: Agent;
  let card: CardView;
  let gateId: string;
  let asset: AssetView;
  let every: AgentClient;

  const gateFile = {
    path: '.turnkeel/gates/legal.md',
    text: '## Privacy\n- id: privacy\n- pass: agent\n- waitsOn: agent:runner\n\n## Terms\n- id: terms\n- pass: human\n- waitsOn: @olive\n',
  };

  beforeAll(async () => {
    t = await createTestServer(engine);
    w = await buildWorld(t);
    bot = await makeAgent(t, w.owner, 'runner', 'script');
    every = asAgent(
      t,
      await makeToken(
        t,
        w.owner,
        bot.id,
        [
          'cards:read',
          'cards:write',
          'testing:read',
          'testing:post',
          'testing:reply',
          'assets:read',
          'assets:propose',
          'gates:read',
          'gates:check',
          'gates:sync',
          'decisions:read',
          'decisions:propose',
          'sessions:write',
        ],
        [w.app.id],
      ),
    );
    card = await bodyOf<CardView>(
      await t.post('/api/v1/workspaces/acme/projects/app/cards', { title: 'Keyed' }, w.owner),
    );
    expect(
      (await every.post('/api/v1/workspaces/acme/projects/APP/gates/sync', { files: [gateFile] }))
        .status,
    ).toBe(200);
    const gates = await bodyOf<{ items: Gate[] }>(
      await t.get('/api/v1/workspaces/acme/projects/app/gates', w.owner),
    );
    gateId = gates.items.find((gate) => gate.key === 'privacy')!.id;
    expect(
      (
        await every.put('/api/v1/workspaces/acme/projects/APP/builds/tf-1', {
          build: { title: 'First', platform: 'ios' },
          features: [{ key: 'f', title: 'F', steps: [{ key: 's1', text: 'Open it' }] }],
        })
      ).status,
    ).toBe(200);
    asset = await bodyOf<AssetView>(
      await every.put('/api/v1/workspaces/acme/projects/APP/assets/subtitle', {
        title: 'Subtitle',
        group: 'text',
        kind: 'text',
        variants: [{ locale: 'en', text: 'Hi' }],
      }),
    );
  }, 120_000);

  afterAll(async () => {
    await t.stop();
  }, 60_000);

  /** Sends a request twice with one key: the second answer is the kept one and writes nothing. */
  async function twice(send: (headers: Record<string, string>) => Promise<Response>, key: string) {
    const first = await send({ 'idempotency-key': key });
    expect(first.status, key).toBeLessThan(300);
    const before = (await eventsOf(t, 'acme')).length;
    const second = await send({ 'idempotency-key': key });
    expect(second.status, key).toBe(first.status);
    expect(second.headers.get('idempotency-replayed'), key).toBe('true');
    expect(await second.json()).toEqual(await first.json());
    expect((await eventsOf(t, 'acme')).length, key).toBe(before);
  }

  it('the writes of agents keep their answer under an Idempotency-Key', async () => {
    await twice(
      (headers) =>
        every.post(
          `/api/v1/gates/${gateId}/check`,
          { result: 'fail', evidence: { text: 'Not yet' } },
          headers,
        ),
      'check-by-id',
    );
    await twice(
      (headers) =>
        every.post(
          '/api/v1/workspaces/acme/projects/APP/gates/privacy/check',
          { result: 'pass', evidence: { text: 'Done' } },
          headers,
        ),
      'check-by-key',
    );
    await twice(
      (headers) =>
        every.post(
          '/api/v1/workspaces/acme/projects/APP/gates/sync',
          { files: [gateFile] },
          headers,
        ),
      'sync',
    );
    await twice(
      (headers) =>
        every.put(
          '/api/v1/workspaces/acme/projects/APP/assets/subtitle',
          {
            title: 'Subtitle',
            group: 'text',
            kind: 'text',
            variants: [{ locale: 'en', text: 'Hello' }],
          },
          headers,
        ),
      'propose',
    );
    await twice(
      (headers) =>
        every.put(
          '/api/v1/workspaces/acme/projects/APP/builds/tf-2',
          {
            build: { title: 'Second', platform: 'ios' },
            features: [{ key: 'f', title: 'F', steps: [{ key: 's1', text: 'Open it' }] }],
          },
          headers,
        ),
      'post-steps',
    );
    await twice(
      (headers) =>
        every.post(
          '/api/v1/workspaces/acme/projects/APP/builds/tf-1/replies',
          { feature: 'f', step: 's1', text: 'Fixed in the next build' },
          headers,
        ),
      'reply',
    );
    await twice(
      (headers) =>
        every.post(
          '/api/v1/workspaces/acme/sessions/report',
          { session: 'keyed-1', state: 'working' },
          headers,
        ),
      'report',
    );
    await twice(
      (headers) =>
        every.post(
          '/api/v1/workspaces/acme/sessions/reconcile',
          { entries: [{ sessionId: 'keyed-2', state: 'working', status: 'busy' }] },
          headers,
        ),
      'reconcile',
    );
    await twice(
      (headers) =>
        every.post(
          '/api/v1/workspaces/acme/decisions',
          { title: 'Ship', words: 'We ship.', project: 'APP', source: { kind: 'session' } },
          headers,
        ),
      'decision',
    );
    await twice(
      (headers) =>
        every.post(
          `/api/v1/workspaces/acme/cards/${card.card.key}/status`,
          { text: 'On it' },
          headers,
        ),
      'status-by-key',
    );
    await twice(
      (headers) =>
        every.post(
          `/api/v1/workspaces/acme/cards/${card.card.key}/move`,
          { column: 'doing' },
          headers,
        ),
      'move-by-key',
    );
  });

  it("a person's writes keep their answer too: decide, state, confirm-change, dismiss, notes", async () => {
    const as =
      (path: string, method: 'POST' | 'PUT' | 'DELETE', json?: unknown) =>
      (headers: Record<string, string>) =>
        t.request(method, path, {
          ...(json === undefined ? {} : { json }),
          headers: { ...headers, cookie: w.owner.cookie },
        });
    await twice(
      as(`/api/v1/assets/${asset.asset.id}/decision`, 'POST', { status: 'approved' }),
      'decide',
    );
    await twice(as(`/api/v1/assets/${asset.asset.id}/note`, 'PUT', { text: 'Nice' }), 'asset-note');
    const terms = (
      await bodyOf<{ items: Gate[] }>(
        await t.get('/api/v1/workspaces/acme/projects/app/gates', w.owner),
      )
    ).items.find((gate) => gate.key === 'terms')!;
    await twice(as(`/api/v1/gates/${terms.id}/state`, 'POST', { state: 'passed' }), 'state');
    // A held change: the human gate is asked to pass by agent, and a person confirms it.
    await every.post('/api/v1/workspaces/acme/projects/APP/gates/sync', {
      files: [{ ...gateFile, text: gateFile.text.replace('- pass: human', '- pass: agent') }],
    });
    await twice(as(`/api/v1/gates/${terms.id}/confirm-change`, 'POST', {}), 'confirm');
    await every.post('/api/v1/workspaces/acme/sessions/report', {
      session: 'keyed-needs',
      state: 'needs_you',
    });
    const sessions = await bodyOf<{ items: { id: string; externalId: string }[] }>(
      await t.get('/api/v1/workspaces/acme/sessions', w.owner),
    );
    const needs = sessions.items.find((one) => one.externalId === 'keyed-needs')!;
    await twice(as(`/api/v1/sessions/${needs.id}/dismiss`, 'POST', {}), 'dismiss');
  });

  it('declaring a file refuses an Idempotency-Key, because its answer holds a signed address', async () => {
    const bytes = Buffer.from('evidence');
    const response = await every.post(
      '/api/v1/workspaces/acme/projects/APP/files',
      {
        name: 'e.txt',
        mime: 'text/plain',
        bytes: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex'),
        purpose: 'gate_evidence',
      },
      { 'idempotency-key': 'declare-1' },
    );
    expect(response.status).toBe(400);
    expect((await errorOf(response)).message).toMatch(/Idempotency-Key/);
    const plain = await every.post('/api/v1/workspaces/acme/projects/APP/files', {
      name: 'e.txt',
      mime: 'text/plain',
      bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      purpose: 'gate_evidence',
    });
    expect(plain.status).toBe(201);
    expect((await bodyOf<DeclareFileResponse>(plain)).upload.url).toBeTruthy();
  });

  it('each key route needs only the scope of its MCP tool', async () => {
    const narrow = async (scopes: string[]) =>
      asAgent(t, await makeToken(t, w.owner, bot.id, scopes, [w.app.id]));
    const writer = await narrow(['cards:write']);
    expect(
      (
        await writer.post(`/api/v1/workspaces/acme/cards/${card.card.key}/status`, {
          text: 'Narrow',
        })
      ).status,
    ).toBe(201);
    const other = await bodyOf<CardView>(
      await t.post('/api/v1/workspaces/acme/projects/app/cards', { title: 'Blocker' }, w.owner),
    );
    const moved = await writer.post(`/api/v1/workspaces/acme/cards/${card.card.key}/move`, {
      column: 'todo',
      addBlockedBy: [other.card.key],
    });
    expect(moved.status).toBe(200);
    expect((await bodyOf<CardView>(moved)).card.blockedBy).toEqual([other.card.id]);
    // An unknown key is the one 404.
    expect(
      (await writer.post('/api/v1/workspaces/acme/cards/APP-999/status', { text: 'x' })).status,
    ).toBe(404);
    // `turnkeel card create`: the project by its key, under create_card's scope.
    const created = await writer.post('/api/v1/workspaces/acme/projects/APP/cards', {
      title: 'From the CLI',
      owner: '@olive',
      column: 'doing',
      body: 'Made by key.',
      dueOn: '2099-01-01',
    });
    expect(created.status).toBe(201);
    expect((await bodyOf<CardView>(created)).card).toMatchObject({
      column: 'doing',
      dueOn: '2099-01-01',
      owner: { kind: 'user', id: w.ids.owner },
    });

    const checker = await narrow(['gates:check']);
    expect(
      (
        await checker.post('/api/v1/workspaces/acme/projects/APP/gates/privacy/check', {
          result: 'pass',
          evidence: { text: 'Checked by key' },
        })
      ).status,
    ).toBe(200);

    const replier = await narrow(['testing:reply']);
    expect(
      (
        await replier.post('/api/v1/workspaces/acme/projects/APP/builds/tf-1/replies', {
          feature: 'f',
          step: 's1',
          text: 'Narrow reply',
        })
      ).status,
    ).toBe(201);

    const reader = await narrow(['testing:read']);
    expect(
      (await reader.get('/api/v1/workspaces/acme/projects/APP/builds/tf-1/feedback')).status,
    ).toBe(200);
    expect(
      (await reader.post('/api/v1/workspaces/acme/projects/APP/builds/tf-1/feedback/read', {}))
        .status,
    ).toBe(200);

    // And without the scope, the key route is refused with R12, as the tool is.
    const wrong = await narrow(['cards:read']);
    const refused = await wrong.post(`/api/v1/workspaces/acme/cards/${card.card.key}/status`, {
      text: 'x',
    });
    expect(refused.status).toBe(403);
    expect((await errorOf(refused)).rule).toBe('R12');
    const notCreated = await wrong.post('/api/v1/workspaces/acme/projects/APP/cards', {
      title: 'x',
    });
    expect(notCreated.status).toBe(403);
    expect((await errorOf(notCreated)).rule).toBe('R12');
  });
});
