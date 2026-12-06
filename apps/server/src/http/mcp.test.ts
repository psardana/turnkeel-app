import { testEngines } from '@turnkeel/db/testing';
import { HUMAN_TEXT_NOTICE, type Agent, type CardView } from '@turnkeel/protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeAgent, makeToken } from '../testing/agents.js';
import {
  bodyOf,
  buildWorld,
  createTestServer,
  eventsOf,
  type TestServer,
  type World,
} from '../testing/harness.js';

interface ToolResult {
  content: { type: string; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

/** The MCP server through its endpoint: JSON-RPC over Streamable HTTP, with an agent token. */
describe.each(testEngines)('the MCP server on %s', (engine) => {
  let t: TestServer;
  let w: World;
  let bot: Agent;
  let card: CardView;
  let every: string;
  let calls = 0;

  beforeAll(async () => {
    t = await createTestServer(engine);
    w = await buildWorld(t);
    bot = await makeAgent(t, w.owner, 'claude');
    every = (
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
      )
    ).value;
    card = await bodyOf<CardView>(
      await t.post(
        '/api/v1/workspaces/acme/projects/app/cards',
        { title: 'Ship it', owner: '@olive' },
        w.owner,
      ),
    );
  }, 120_000);

  afterAll(async () => {
    await t.stop();
  }, 60_000);

  const rpc = (token: string | null, method: string, params: unknown = {}) =>
    t.request('POST', '/mcp', {
      json: { jsonrpc: '2.0', id: (calls += 1), method, params },
      headers: {
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2025-06-18',
        ...(token === null ? {} : { authorization: `Bearer ${token}` }),
      },
    });

  const call = async (
    token: string,
    name: string,
    args: Record<string, unknown>,
  ): Promise<ToolResult> => {
    const response = await rpc(token, 'tools/call', { name, arguments: args });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { result: ToolResult };
    return body.result;
  };

  const toolNames = async (token: string) => {
    const response = await rpc(token, 'tools/list');
    const body = (await response.json()) as { result: { tools: { name: string }[] } };
    return body.result.tools.map((tool) => tool.name).sort();
  };

  it('initializes as the server named turnkeel, statelessly, with no session id', async () => {
    const response = await rpc(every, 'initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'test', version: '1' },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('mcp-session-id')).toBeNull();
    const body = (await response.json()) as { result: { serverInfo: { name: string } } };
    expect(body.result.serverInfo.name).toBe('turnkeel');
  });

  it('needs an agent token: none, a bad one and a local session all get 401; GET and DELETE get 405', async () => {
    expect((await rpc(null, 'tools/list')).status).toBe(401);
    expect((await rpc('tk_notatokennotatokennotatokennotatokennota', 'tools/list')).status).toBe(
      401,
    );
    expect(
      (await t.request('GET', '/mcp', { headers: { authorization: `Bearer ${every}` } })).status,
    ).toBe(405);
    expect(
      (await t.request('DELETE', '/mcp', { headers: { authorization: `Bearer ${every}` } })).status,
    ).toBe(405);
  });

  it('no tool starts the assistant or reads its settings, and no writing tool takes draft', async () => {
    const response = await rpc(every, 'tools/list');
    const body = (await response.json()) as {
      result: { tools: { name: string; description?: string; inputSchema?: unknown }[] };
    };
    for (const tool of body.result.tools) {
      expect(tool.name).not.toMatch(/assist|draft|summar|catch|translat|model/i);
      expect(JSON.stringify(tool.inputSchema ?? {})).not.toMatch(/"draft"/);
    }
  });

  it('tools/list shows only what the scopes allow, and never a tool that decides, approves, sends or spends', async () => {
    const all = await toolNames(every);
    expect(all).toEqual(
      [
        'add_status',
        'check_gate',
        'create_card',
        'edit_card',
        'list_cards',
        'list_epics',
        'list_gates',
        'list_people',
        'move_card',
        'plan_card',
        'post_test_steps',
        'propose_epic',
        'propose_asset',
        'read_decisions',
        'read_feedback',
        'read_plan',
        'read_reviews',
        'record_decision',
        'reply_to_step',
        'report_session',
        'update_checklist',
        'whose_turn',
      ].sort(),
    );
    const reader = (await makeToken(t, w.owner, bot.id, ['cards:read'], [w.app.id])).value;
    expect(await toolNames(reader)).toEqual([
      'list_cards',
      'list_epics',
      'list_people',
      'read_plan',
      'whose_turn',
    ]);
    const sessions = (await makeToken(t, w.owner, bot.id, ['sessions:write'], [w.app.id])).value;
    expect(await toolNames(sessions)).toEqual(['report_session']);
    // gates:read shows the gates, and not check_gate, which needs gates:check.
    const gatesReader = (await makeToken(t, w.owner, bot.id, ['gates:read'], [w.app.id])).value;
    expect(await toolNames(gatesReader)).toEqual(['list_gates', 'list_people', 'whose_turn']);
  });

  it('every result ends with the closing line, in a block of its own after the JSON, and human text is wrapped (R28)', async () => {
    const result = await call(every, 'list_people', {});
    expect(result.content).toHaveLength(2);
    // The first block is the JSON and nothing else, so `jq` reads it as it is.
    expect(JSON.parse(result.content[0]!.text)).toEqual(result.structuredContent);
    expect(result.content[1]).toEqual({ type: 'text', text: HUMAN_TEXT_NOTICE });
    const people = result.structuredContent as { people: { name: unknown }[] };
    expect(people.people[0]?.name).toMatchObject({ kind: 'human_text' });
  });

  it('move_card by key, add_status, whose_turn and create_card go through the same services and events', async () => {
    const moved = await call(every, 'move_card', {
      card: card.card.key,
      owner: 'agent:claude',
      column: 'doing',
    });
    expect(moved.isError).toBeUndefined();
    expect(moved.structuredContent).toMatchObject({
      turn: { holder: { kind: 'agent', id: bot.id }, reason: 'owner' },
    });
    const line = await call(every, 'add_status', {
      card: card.card.key,
      text: 'On it',
      idempotencyKey: 'line-1',
    });
    expect(line.isError).toBeUndefined();
    // The same key again adds no second line.
    await call(every, 'add_status', {
      card: card.card.key,
      text: 'On it',
      idempotencyKey: 'line-1',
    });
    const lines = (await eventsOf(t, 'acme')).filter((event) => event.type === 'card.status_added');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ via: 'mcp', actor: { kind: 'agent', id: bot.id } });
    const turn = await call(every, 'whose_turn', {});
    expect(
      (turn.structuredContent as { lines: { ref: { key?: string } }[] }).lines.map(
        (one) => one.ref.key,
      ),
    ).toContain(card.card.key);
    const created = await call(every, 'create_card', {
      title: 'From the agent',
      idempotencyKey: 'c-1',
    });
    expect((created.structuredContent as { card: { titleBy: string } }).card.titleBy).toBe('agent');
    const found = await call(every, 'list_cards', { turn: 'me' });
    expect((found.structuredContent as { items: unknown[] }).items.length).toBe(1);
  });

  it('a call to a tool the scopes do not show is refused by the permission check, named, and recorded (R25)', async () => {
    const writer = (await makeToken(t, w.owner, bot.id, ['cards:read', 'cards:write'], [w.app.id]))
      .value;
    const missing = await call(writer, 'move_card', { card: 'APP-999', column: 'done' });
    expect(missing.isError).toBe(true);
    const sessionsOnly = await makeToken(t, w.owner, bot.id, ['sessions:write'], [w.app.id]);
    const hidden = await call(sessionsOnly.value, 'move_card', {
      card: card.card.key,
      column: 'done',
    });
    expect(hidden.isError).toBe(true);
    expect(hidden.content[0]?.text).toMatch(/^R12: /);
    expect(hidden.content.at(-1)?.text).toBe(HUMAN_TEXT_NOTICE);
    expect(hidden.structuredContent).toMatchObject({ error: { rule: 'R12' } });
    const denied = (await eventsOf(t, 'acme')).filter(
      (event) => event.type === 'access.denied' && event.subject.id === sessionsOnly.token.id,
    );
    expect(denied[0]?.data).toMatchObject({ action: 'card.move', rule: 'R12' });
    // The card did not move.
    const after = await bodyOf<CardView>(await t.get(`/api/v1/cards/${card.card.id}`, w.owner));
    expect(after.card.column).not.toBe('done');
  });

  it('arguments that do not fit and an unknown tool end with the closing line, and no raw message reaches the agent', async () => {
    const wrong = await call(every, 'move_card', { card: card.card.key, column: 'sideways' });
    expect(wrong.isError).toBe(true);
    expect(wrong.content[0]?.text).toMatch(/column/);
    expect(wrong.content.at(-1)?.text).toBe(HUMAN_TEXT_NOTICE);
    const unknown = await call(every, 'drop_tables', {});
    expect(unknown.isError).toBe(true);
    expect(unknown.content.at(-1)?.text).toBe(HUMAN_TEXT_NOTICE);
  });

  it('every writing tool takes idempotencyKey; another input under a used key is refused naming idempotencyKey', async () => {
    const first = await call(every, 'add_status', {
      card: card.card.key,
      text: 'Once',
      idempotencyKey: 'reuse-1',
    });
    expect(first.isError).toBeUndefined();
    const other = await call(every, 'add_status', {
      card: card.card.key,
      text: 'Something else',
      idempotencyKey: 'reuse-1',
    });
    expect(other.isError).toBe(true);
    expect(other.content[0]?.text).toMatch(/idempotencyKey/);
    expect(other.content[0]?.text).not.toMatch(/Idempotency-Key/);
    const before = (await eventsOf(t, 'acme')).length;
    for (let index = 0; index < 2; index += 1) {
      const posted = await call(every, 'post_test_steps', {
        build: { key: 'tf-keyed', title: 'Keyed', platform: 'web' },
        features: [{ key: 'f', title: 'F', steps: [{ key: 's1', text: 'Open it' }] }],
        idempotencyKey: 'steps-1',
      });
      expect(posted.isError).toBeUndefined();
      const session = await call(every, 'report_session', {
        session: 'keyed-session',
        state: 'idle',
        idempotencyKey: 'session-1',
      });
      expect(session.isError).toBeUndefined();
    }
    expect((await eventsOf(t, 'acme')).length - before).toBe(2);
  });

  it('post_test_steps, read_feedback and reply_to_step by keys', async () => {
    const posted = await call(every, 'post_test_steps', {
      build: { key: 'tf-1', title: 'First', platform: 'ios' },
      features: [{ key: 'f', title: 'F', steps: [{ key: 's1', text: 'Open it' }] }],
    });
    expect(posted.isError).toBeUndefined();
    const feedback = await call(every, 'read_feedback', { build: 'tf-1' });
    expect((feedback.structuredContent as { builds: unknown[] }).builds).toHaveLength(1);
    const reply = await call(every, 'reply_to_step', {
      build: 'tf-1',
      feature: 'f',
      step: 's1',
      text: 'Try now',
    });
    expect(reply.isError).toBeUndefined();
  });

  it('check_gate on a human gate adds evidence and says needsHuman (R16); an agent can never pass it', async () => {
    const sync = await t.request('POST', '/api/v1/workspaces/acme/projects/APP/gates/sync', {
      json: {
        files: [
          {
            path: '.turnkeel/gates/legal.md',
            text: '## Privacy\n- id: privacy\n- waitsOn: @olive\n',
          },
        ],
      },
      headers: { authorization: `Bearer ${every}` },
    });
    expect(sync.status).toBe(200);
    const result = await call(every, 'check_gate', {
      gate: 'privacy',
      result: 'pass',
      evidence: { text: 'Done.' },
    });
    expect(result.structuredContent).toMatchObject({
      needsHuman: true,
      stateChanged: false,
      gate: { state: 'open' },
    });
    // The same check again, with no key, changes nothing and appends no event.
    const before = (await eventsOf(t, 'acme')).length;
    const again = await call(every, 'check_gate', {
      gate: 'privacy',
      result: 'pass',
      evidence: { text: 'Done.' },
    });
    expect(again.isError).toBeUndefined();
    expect(
      (again.structuredContent as { gate: { evidence: unknown[] } }).gate.evidence,
    ).toHaveLength(1);
    expect((await eventsOf(t, 'acme')).length).toBe(before);
    // Another evidence is another check.
    await call(every, 'check_gate', {
      gate: 'privacy',
      result: 'pass',
      evidence: { text: 'Again.' },
    });
    expect((await eventsOf(t, 'acme')).length).toBe(before + 1);
  });

  it('propose_asset and read_reviews; record_decision is always a proposal, and read_decisions shows it so', async () => {
    const asset = await call(every, 'propose_asset', {
      key: 'subtitle',
      title: 'Subtitle',
      group: 'text',
      kind: 'text',
      variants: [{ locale: 'en', text: 'Hi' }],
    });
    expect(asset.structuredContent).toMatchObject({ status: 'waiting' });
    const reviews = await call(every, 'read_reviews', { status: ['waiting'] });
    expect((reviews.structuredContent as { items: unknown[] }).items).toHaveLength(1);
    const decision = await call(every, 'record_decision', {
      title: 'German first',
      words: 'We go German first.',
      source: { kind: 'session' },
      idempotencyKey: 'd-1',
    });
    expect(decision.structuredContent).toMatchObject({ status: 'proposed', statusBy: null });
    const read = await call(every, 'read_decisions', { status: ['proposed'] });
    expect((read.structuredContent as { items: unknown[] }).items).toHaveLength(1);
  });

  it('record_decision with a token of two projects needs project or workspaceWide', async () => {
    const two = (await makeToken(t, w.owner, bot.id, ['decisions:propose'], [w.app.id, w.web.id]))
      .value;
    const result = await call(two, 'record_decision', {
      title: 'x',
      words: 'y',
      source: { kind: 'other' },
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toMatch(/project/);
    const wide = await call(two, 'record_decision', {
      title: 'x',
      words: 'y',
      source: { kind: 'other' },
      workspaceWide: true,
    });
    expect(wide.content[0]?.text).toMatch(/^R11: /);
  });

  it('report_session makes a session, and a repeat changes nothing', async () => {
    const first = await call(every, 'report_session', {
      session: 'cursor-1',
      state: 'working',
      card: card.card.key,
    });
    expect(first.structuredContent).toMatchObject({ state: 'working', changed: true });
    const again = await call(every, 'report_session', {
      session: 'cursor-1',
      state: 'working',
      card: card.card.key,
    });
    expect(again.structuredContent).toMatchObject({ changed: false });
  });
});
