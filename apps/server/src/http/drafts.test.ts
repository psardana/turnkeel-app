import { monitorEventLoopDelay } from 'node:perf_hooks';
import { queryRows } from '@turnkeel/db';
import { testEngines } from '@turnkeel/db/testing';
import type { AgentCardView, CardView, DraftStart, HumanText, Project } from '@turnkeel/protocol';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DATA_LINE } from '../assistant/frame.js';
import { instructionOf } from '../assistant/prompts.js';
import { closeInterruptedCalls, finishCall, type StartedCall } from '../services/assistant.js';
import type { ServiceContext } from '../services/context.js';
import { asAgent, makeAgent, makeToken } from '../testing/agents.js';
import {
  answerOf,
  cardWithLines,
  catchUp,
  draftEvents,
  everyRowAsText,
  parseEvents,
  readUntil,
  saveSettings,
} from '../testing/assistant.js';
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
import { startStubProvider, type StubProvider } from '../testing/stub-provider.js';

/*
 * Assistant calls: Catch me up on a card, its stream, what is sent, the
 * limits and the draft mark. R62, R63, R65, R66, R67, R69 (calls at once) and R71. Every
 * call goes to the stub provider.
 */

const ANSWER_MARKER = 'ANSWER-ONLY-WORD-91c2';

async function runningCalls(t: TestServer): Promise<number> {
  const rows = await queryRows<{ n: number }>(
    t.test.db,
    sql`select count(*)::int as n from assistant_calls where outcome = 'running'`,
  );
  return rows[0]?.n ?? 0;
}

async function waitUntilNoneRunning(t: TestServer): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if ((await runningCalls(t)) === 0) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('Calls were still running.');
}

describe.each(testEngines)('assistant calls on %s', (engine) => {
  let stub: StubProvider;
  let t: TestServer;
  let w: World;
  let globex: Project;

  beforeAll(async () => {
    stub = await startStubProvider();
    t = await createTestServer(engine, {
      env: {
        TURNKEEL_ASSISTANT_PROVIDER: 'openai-compatible',
        TURNKEEL_ASSISTANT_BASE_URL: stub.openAiUrl,
        TURNKEEL_ASSISTANT_MODEL: 'stub-small',
        TURNKEEL_ASSISTANT_DAILY_CAP: '10000',
      },
      runtime: { assistant: { timings: { idleMs: 3000 } } },
    });
    w = await buildWorld(t);
    globex = await bodyOf<Project>(
      await t.post(
        '/api/v1/workspaces/globex/projects',
        { name: 'Glo', key: 'GLO', slug: 'glo' },
        w.owner,
      ),
    );
    await saveSettings(t, w.owner, 'acme', { source: 'install', on: true, dailyCap: 10_000 });
  }, 120_000);
  afterAll(async () => {
    await t.stop();
    await stub.stop();
  }, 60_000);

  it('Catch me up streams a suggestion; the provider got the card’s text between markers, with letters for names, and the call changed nothing but one event', async () => {
    const blocker = await cardWithLines(t, w.owner, 'acme', 'app', {
      title: 'SECRET-BLOCKER-TITLE',
    });
    const card = await cardWithLines(t, w.member, 'acme', 'app', {
      title: 'Share sheet closes',
      body: 'Body text with a [link](https://example.com/x) in it.',
      lines: ['Opened, then closed by itself.'],
    });
    const bot = await makeAgent(t, w.owner, 'reporter-bot');
    const token = await makeToken(t, w.owner, bot.id, ['cards:read', 'cards:write'], [w.app.id]);
    const agent = asAgent(t, token);
    expect(
      (await agent.post(`/api/v1/cards/${card.card.id}/status`, { text: 'Agent saw it too.' }))
        .status,
    ).toBe(201);
    expect(
      (
        await t.post(
          `/api/v1/cards/${card.card.id}/move`,
          {
            waitingFor: { party: 'party:Apple', note: 'Review' },
            addBlockedBy: [blocker.card.id],
          },
          w.owner,
        )
      ).status,
    ).toBe(200);
    const before = await bodyOf<CardView>(await t.get(`/api/v1/cards/${card.card.id}`, w.member));
    const eventsBefore = (await eventsOf(t, 'acme')).length;

    const response = await catchUp(t, w.member, 'acme', card.card.id);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    expect(response.headers.get('cache-control')).toBe('no-store');
    const events = await draftEvents(response);
    expect(events.map((entry) => entry.event)).toEqual([
      'start',
      'delta',
      'delta',
      'delta',
      'done',
    ]);
    const start = events[0]!.data as unknown as DraftStart;
    expect(start).toMatchObject({
      provider: 'openai-compatible',
      host: `127.0.0.1:${stub.port}`,
      hostKind: 'this_machine',
      model: 'stub-small',
      inputCut: false,
    });
    expect(answerOf(events)).toBe('The card waits on Party A. Person A added the last line.');
    expect(events.at(-1)!.data).toEqual({
      outcome: 'ok',
      truncated: false,
      inputTokens: 812,
      outputTokens: 96,
    });
    // The key to the letters went to the page.
    expect(start.legend).toEqual(
      expect.arrayContaining([
        { as: 'Person A', ref: { kind: 'user', id: w.ids.member } },
        { as: 'Agent A', ref: { kind: 'agent', id: bot.id } },
        expect.objectContaining({ as: 'Party A' }),
      ]),
    );

    // R63: what the provider received.
    const sent = stub.generations().at(-1)!;
    const body = sent.json!;
    expect(Object.keys(body).sort()).toEqual([
      'max_tokens',
      'messages',
      'model',
      'stream',
      'stream_options',
    ]);
    expect(body.max_tokens).toBe(2000);
    const [system, user] = body.messages as { role: string; content: string }[];
    expect(system).toEqual({ role: 'system', content: instructionOf('catch_up') });
    expect(user!.role).toBe('user');
    const match = /^(.*)\n=== data ([0-9a-f]{32}) ===\n([\s\S]*)\n=== end \2 ===$/.exec(
      user!.content,
    );
    expect(match).not.toBeNull();
    expect(match![1]).toBe(DATA_LINE);
    const data = match![3]!;
    for (const expected of [
      'Share sheet closes',
      'Body text with a',
      'Opened, then closed by itself.',
      'Agent saw it too.',
      'status line, Person A',
      'status line, Agent A',
      'Set it to wait on Party A',
      `made it wait for APP-${blocker.card.number}`,
    ]) {
      expect(data).toContain(expected);
    }
    for (const never of [
      'Mia',
      'Olive',
      'mia@example.com',
      'olive@example.com',
      'mia-member',
      '@olive',
      'reporter-bot',
      'Apple',
      'SECRET-BLOCKER-TITLE',
      'acme',
      w.ids.member,
    ]) {
      expect(sent.body, never).not.toContain(never);
    }
    expect(sent.headers['user-agent']).toMatch(/^Turnkeel\/\d+\.\d+\.\d+$/);
    expect(sent.headers.referer).toBeUndefined();
    expect(sent.headers['http-referer']).toBeUndefined();
    expect(sent.headers['x-title']).toBeUndefined();

    // R62: nothing of the card changed, and the only new event is assistant.called.
    const after = await bodyOf<CardView>(await t.get(`/api/v1/cards/${card.card.id}`, w.member));
    expect(after).toEqual(before);
    const newEvents = (await eventsOf(t, 'acme')).slice(eventsBefore);
    expect(newEvents.map((event) => event.type)).toEqual(['assistant.called']);
    const called = newEvents[0]!;
    expect(called).toMatchObject({
      actor: { kind: 'user', id: w.ids.member },
      via: 'web',
      subject: { type: 'card', id: card.card.id },
      projectId: w.app.id,
    });
    expect(called.data).toEqual({
      callId: start.callId,
      key: card.card.key,
      feature: 'catch_up',
      provider: 'openai-compatible',
      host: `127.0.0.1:${stub.port}`,
      model: 'stub-small',
      outcome: 'ok',
      truncated: false,
      inputCut: false,
      inputTokens: 812,
      outputTokens: 96,
    });
  });

  it('the markers are new for every call, and the request carries exactly these headers', async () => {
    const card = await cardWithLines(t, w.member, 'acme', 'app', { title: 'Markers' });
    const markers: string[] = [];
    for (let i = 0; i < 2; i += 1) {
      await (await catchUp(t, w.member, 'acme', card.card.id)).text();
      const sent = stub.generations().at(-1)!;
      const content = (sent.json!.messages as { content: string }[])[1]!.content;
      markers.push(/=== data ([0-9a-f]{32}) ===/.exec(content)![1]!);
      expect(content).toContain(`=== end ${markers.at(-1)!} ===`);
      expect(Object.keys(sent.headers).sort()).toEqual([
        'accept',
        'connection',
        'content-length',
        'content-type',
        'host',
        'user-agent',
      ]);
      expect(sent.headers).toMatchObject({
        accept: 'text/event-stream',
        'content-type': 'application/json',
        host: `127.0.0.1:${stub.port}`,
      });
    }
    expect(markers[0]).not.toBe(markers[1]);
  });

  it('a page that leaves after the last piece of text and before done records the call as stopped', async () => {
    const card = await cardWithLines(t, w.member, 'acme', 'app', { title: 'Leave early' });
    stub.next({ kind: 'answer', pieces: ['All ', 'of it.'], stallAfter: true });
    const response = await catchUp(t, w.member, 'acme', card.card.id);
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let text = '';
    while (!answerOf(parseEvents(text.slice(0, text.lastIndexOf('\n\n') + 2))).endsWith('of it.')) {
      const chunk = (await reader.read()) as { done: boolean; value?: Uint8Array };
      if (chunk.done) throw new Error('The stream ended before the text did.');
      text += decoder.decode(chunk.value, { stream: true });
    }
    expect(text).not.toContain('event: done');
    await reader.cancel();
    await waitUntilNoneRunning(t);
    const called = (await eventsOf(t, 'acme')).at(-1)!;
    expect(called.type).toBe('assistant.called');
    expect(called.data.outcome).toBe('stopped');
  });

  it('Owner, Admin and Member may ask; a Reviewer, a Viewer and a Tester may not; a feature not built is 422', async () => {
    const card = await cardWithLines(t, w.owner, 'acme', 'app', { title: 'Who may ask' });
    for (const as of [w.owner, w.admin]) {
      const response = await catchUp(t, as, 'acme', card.card.id);
      expect(response.status).toBe(200);
      await response.text();
    }
    for (const [as, status, rule] of [
      [w.reviewer, 403, 'R6'],
      [w.viewer, 403, undefined],
      [w.tester, 404, undefined],
      [w.stranger, 404, undefined],
    ] as const) {
      const response = await catchUp(t, as, 'acme', card.card.id);
      expect(response.status).toBe(status);
      if (rule) expect((await errorOf(response)).rule).toBe(rule);
    }
    const notBuilt = await t.post(
      '/api/v1/workspaces/acme/assistant/drafts',
      { feature: 'summarise_feedback', subject: { type: 'card', id: card.card.id } },
      w.member,
    );
    expect(notBuilt.status).toBe(422);
    const keyed = await catchUp(t, w.member, 'acme', card.card.id, { 'idempotency-key': 'k-1' });
    expect(keyed.status).toBe(400);
  });

  it('Add as status line sets the mark only for the person, the card and the call that returned text; agents see "drafted by the assistant"', async () => {
    const card = await cardWithLines(t, w.member, 'acme', 'app', {
      title: 'Mark me',
      lines: ['First'],
    });
    const other = await cardWithLines(t, w.member, 'acme', 'app', { title: 'Other card' });
    const ask = async (as: Session, id: string) => {
      const events = await draftEvents(await catchUp(t, as, 'acme', id));
      return String(events[0]!.data.callId);
    };
    const mine = await ask(w.member, card.card.id);
    const admins = await ask(w.admin, card.card.id);
    const onOther = await ask(w.member, other.card.id);
    stub.next({ kind: 'status', status: 500 });
    const refusedEvents = await draftEvents(await catchUp(t, w.member, 'acme', card.card.id));
    expect(refusedEvents.at(-1)).toEqual({ event: 'error', data: { code: 'refused' } });
    const refused = String(refusedEvents[0]!.data.callId);

    const save = (draft: string, as: Session = w.member, id = card.card.id) =>
      t.post(`/api/v1/cards/${id}/status`, { text: 'From the assistant', draft }, as);
    for (const [draft, why] of [
      [admins, 'another person'],
      [onOther, 'another card'],
      [refused, 'a refused call'],
      ['00000000-0000-4000-8000-000000000000', 'no call'],
    ] as const) {
      const response = await save(draft);
      expect(response.status, why).toBe(422);
      expect((await errorOf(response)).code).toBe('draft_not_usable');
    }
    const linesBefore = (
      await bodyOf<CardView>(await t.get(`/api/v1/cards/${card.card.id}`, w.member))
    ).statusLines.length;

    const saved = await save(mine);
    expect(saved.status).toBe(201);
    const view = await bodyOf<CardView>(saved);
    expect(view.statusLines).toHaveLength(linesBefore + 1);
    expect(view.statusLines[0]).toMatchObject({
      text: 'From the assistant',
      draft: 'assistant',
      by: { kind: 'user', id: w.ids.member },
    });
    const event = (await eventsOf(t, 'acme')).at(-1)!;
    expect(event.type).toBe('card.status_added');
    expect(event.data.draft).toBe(mine);

    // A line without `draft` has no mark: a text copied by hand is not marked.
    const plain = await bodyOf<CardView>(
      await t.post(`/api/v1/cards/${card.card.id}/status`, { text: 'Typed' }, w.member),
    );
    expect(plain.statusLines[0]!.draft).toBeNull();

    // An agent reads the line wrapped, with the mark in its label.
    const bot = await makeAgent(t, w.owner, 'reader-bot');
    const agent = asAgent(
      t,
      await makeToken(t, w.owner, bot.id, ['cards:read', 'cards:write'], [w.app.id]),
    );
    const read = await bodyOf<AgentCardView>(await agent.get(`/api/v1/cards/${card.card.id}`));
    const marked = read.statusLines.find((line) => line.draft === 'assistant')!;
    expect((marked.text as HumanText).by).toBe('Mia Member (member), drafted by the assistant');
    // An agent cannot cause a mark, with its own call id or any other.
    const denied = await agent.post(`/api/v1/cards/${card.card.id}/status`, {
      text: 'x',
      draft: mine,
    });
    expect(denied.status).toBe(403);
    expect((await errorOf(denied)).rule).toBe('R67');
    const byKey = await agent.post(`/api/v1/workspaces/acme/cards/${card.card.key}/status`, {
      text: 'x',
      draft: mine,
    });
    expect(byKey.status).toBe(403);

    // A call that ended more than 24 hours ago can no longer be named.
    await t.test.db.execute(
      sql`update assistant_calls set ended_at = now() - interval '25 hours' where id = ${mine}`,
    );
    expect((await save(mine)).status).toBe(422);
  });

  it('a call that returned no text marks nothing, and one call marks at most one save', async () => {
    const card = await cardWithLines(t, w.member, 'acme', 'app', { title: 'One mark' });
    const save = (draft: string) =>
      t.post(
        `/api/v1/cards/${card.card.id}/status`,
        { text: 'From the assistant', draft },
        w.member,
      );

    // Finished with no text at all.
    stub.next({ kind: 'answer', pieces: [] });
    const empty = await draftEvents(await catchUp(t, w.member, 'acme', card.card.id));
    expect(empty.at(-1)!.data).toMatchObject({ outcome: 'ok' });
    // Stopped by the page before any text came, once the stub has the request.
    stub.next({ kind: 'stall' });
    const sent = stub.generations().length;
    const stalled = await catchUp(t, w.member, 'acme', card.card.id);
    const { events: started, reader } = await readUntil(stalled, 'start');
    while (stub.generations().length === sent) await new Promise((r) => setTimeout(r, 10));
    await reader.cancel();
    await waitUntilNoneRunning(t);
    for (const callId of [empty[0]!.data.callId, started[0]!.data.callId]) {
      const response = await save(String(callId));
      expect(response.status).toBe(422);
      expect((await errorOf(response)).code).toBe('draft_not_usable');
    }

    // A call with text marks one save, and the next save that names it is refused.
    const answered = await draftEvents(await catchUp(t, w.member, 'acme', card.card.id));
    const callId = String(answered[0]!.data.callId);
    expect((await save(callId)).status).toBe(201);
    const again = await save(callId);
    expect(again.status).toBe(422);
    expect((await errorOf(again)).code).toBe('draft_not_usable');
    const view = await bodyOf<CardView>(await t.get(`/api/v1/cards/${card.card.id}`, w.member));
    expect(view.statusLines.filter((line) => line.draft === 'assistant')).toHaveLength(1);
  });

  it('an answer reaches the page as text, without control, direction, format or tag characters, and with no-store', async () => {
    const card = await cardWithLines(t, w.member, 'acme', 'app', { title: 'Odd answer' });
    const direction = [
      '\u202a',
      '\u202b',
      '\u202c',
      '\u202d',
      '\u202e',
      '\u2066',
      '\u2067',
      '\u2068',
      '\u2069',
      '\u200e',
      '\u200f',
      '\u061c',
    ];
    stub.next({
      kind: 'answer',
      pieces: [
        'Line one\u0007 with a bell\n',
        '\u001b[31mred\u001b[0m and \u202ereversed\u202c text\r\n',
        `marks:${direction.join('')}:end\n`,
        'zero\u200bwidth\ufeff soft\u00adhyphen \u{E0041}\u{E0042}tags\u2028next\n',
        '# Heading **bold** <img src=x onerror=alert(1)>\t',
        'see https://evil.example/path',
      ],
    });
    const response = await catchUp(t, w.member, 'acme', card.card.id);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const text = answerOf(await draftEvents(response));
    expect(text).toBe(
      'Line one with a bell\n[31mred[0m and reversed text\nmarks::end\nzerowidth softhyphen tags\nnext\n# Heading **bold** <img src=x onerror=alert(1)>\tsee https://evil.example/path',
    );
    // eslint-disable-next-line no-control-regex -- the control characters are what it looks for
    expect(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F\p{Cf}\u{E0000}-\u{E007F}]/u.test(text)).toBe(
      false,
    );
  });

  it('a provider that floods its stream is read no further than the limits: each call ends quickly as refused, and the event loop is not held', async () => {
    const card = await cardWithLines(t, w.member, 'acme', 'app', { title: 'Flood' });
    for (const shape of ['lines', 'event', 'noBreak'] as const) {
      stub.next({ kind: 'flood', shape, bytes: 200 * 1024 * 1024 });
      const delay = monitorEventLoopDelay({ resolution: 10 });
      delay.enable();
      const started = Date.now();
      const events = await draftEvents(await catchUp(t, w.member, 'acme', card.card.id));
      delay.disable();
      expect(events.at(-1), shape).toEqual({ event: 'error', data: { code: 'refused' } });
      expect(Date.now() - started, shape).toBeLessThan(10_000);
      // What the stub could write before the server stopped reading: the limits, and the
      // buffers of the two sockets.
      expect(stub.floodBytes(), shape).toBeLessThan(8 * 1024 * 1024);
      expect(delay.max / 1e6, shape).toBeLessThan(500);
    }
    const called = (await eventsOf(t, 'acme')).filter((event) => event.type === 'assistant.called');
    expect(called.slice(-3).map((event) => event.data.outcome)).toEqual([
      'refused',
      'refused',
      'refused',
    ]);
  }, 60_000);

  it('token counts that are not whole numbers up to 2^31-1 are left out, and the call is recorded', async () => {
    const card = await cardWithLines(t, w.member, 'acme', 'app', { title: 'Huge counts' });
    for (const [inputTokens, outputTokens] of [
      [1e20, 2 ** 31],
      [-1, 1.5],
    ]) {
      stub.next({ kind: 'answer', pieces: ['Counted.'], inputTokens, outputTokens });
      const events = await draftEvents(await catchUp(t, w.member, 'acme', card.card.id));
      expect(events.at(-1)).toEqual({ event: 'done', data: { outcome: 'ok', truncated: false } });
      await waitUntilNoneRunning(t);
      const called = (await eventsOf(t, 'acme')).at(-1)!;
      expect(called.type).toBe('assistant.called');
      expect(called.data).toMatchObject({ callId: events[0]!.data.callId, outcome: 'ok' });
      expect(called.data).not.toHaveProperty('inputTokens');
      expect(called.data).not.toHaveProperty('outputTokens');
    }
  });

  it('when the end of a call cannot be recorded with its counts, it is recorded without them', async () => {
    const card = await cardWithLines(t, w.member, 'acme', 'app', { title: 'Retry the end' });
    stub.next({ kind: 'stall' });
    const sent = stub.generations().length;
    const response = await catchUp(t, w.member, 'acme', card.card.id);
    const { events, reader } = await readUntil(response, 'start');
    while (stub.generations().length === sent) await new Promise((r) => setTimeout(r, 10));
    const callId = String(events[0]!.data.callId);
    const ctx = {
      db: t.test.db,
      caller: {
        actor: { kind: 'user', id: w.ids.member, name: 'Mia Member' },
        via: 'web',
        tokenId: null,
      },
      requestId: '00000000-0000-4000-8000-000000000001',
      logger: { info() {}, warn() {}, error() {} },
    } as unknown as ServiceContext;
    const workspaceId = (
      await queryRows<{ id: string }>(
        t.test.db,
        sql`select workspace_id as id from assistant_calls where id = ${callId}`,
      )
    )[0]!.id;
    // A count the column cannot hold makes the first write fail.
    await finishCall(ctx, { workspaceId, row: { id: callId } } as unknown as StartedCall, {
      outcome: 'ok',
      truncated: false,
      textReturned: false,
      inputTokens: 2 ** 40,
      outputTokens: 7,
    });
    const rows = await queryRows<{ outcome: string; input: number | null; output: number | null }>(
      t.test.db,
      sql`select outcome, input_tokens as input, output_tokens as output from assistant_calls where id = ${callId}`,
    );
    expect(rows).toEqual([{ outcome: 'ok', input: null, output: null }]);
    const called = (await eventsOf(t, 'acme')).filter(
      (event) => event.type === 'assistant.called' && event.data.callId === callId,
    );
    expect(called).toHaveLength(1);
    await reader.cancel();
    await waitUntilNoneRunning(t);
  });

  it('cuts a Catch me up answer at 2,000 characters, which a status line holds, and an item at 24,000, oldest part first, and says so', async () => {
    const lines = Array.from(
      { length: 30 },
      (_, i) => `Line ${String(i).padStart(2, '0')} ${'x'.repeat(990)}`,
    );
    const card = await cardWithLines(t, w.member, 'acme', 'app', { title: 'Long card', lines });
    stub.next({ kind: 'answer', pieces: Array.from({ length: 9 }, () => 'y'.repeat(1000)) });
    const cutResponse = await catchUp(t, w.member, 'acme', card.card.id);
    expect(cutResponse.status, await cutResponse.clone().text()).toBe(200);
    const events = await draftEvents(cutResponse);
    expect(events[0]!.data.inputCut).toBe(true);
    expect(answerOf(events)).toHaveLength(2000);
    // The server stopped reading there, before the provider's counts came.
    expect(events.at(-1)!.data).toEqual({ outcome: 'ok', truncated: true, cutToFit: true });
    // A status line takes the whole of it.
    const saved = await t.post(
      `/api/v1/cards/${card.card.id}/status`,
      { text: answerOf(events), draft: String(events[0]!.data.callId) },
      w.member,
    );
    expect(saved.status).toBe(201);
    const sent = (stub.generations().at(-1)!.json!.messages as { content: string }[])[1]!.content;
    const inside = sent.split('\n').slice(2, -1).join('\n');
    expect(inside.length).toBeLessThanOrEqual(24_000);
    expect(sent).toContain('Line 29');
    expect(sent).not.toContain('Line 00');
    const called = (await eventsOf(t, 'acme')).findLast(
      (event) => event.type === 'assistant.called',
    )!;
    expect(called.data).toMatchObject({ truncated: true, inputCut: true });

    stub.next({ kind: 'answer', pieces: ['Cut short'], cutAtLimit: true });
    const cut = await draftEvents(await catchUp(t, w.member, 'acme', card.card.id));
    expect(cut.at(-1)!.data).toMatchObject({ outcome: 'ok', truncated: true });
    expect(cut.at(-1)!.data).not.toHaveProperty('cutToFit');
  });

  it('a third call of one person and a sixth of one workspace are refused while the others run, and reach no provider', async () => {
    const card = await cardWithLines(t, w.owner, 'acme', 'app', { title: 'Busy' });
    const open: ReadableStreamDefaultReader<Uint8Array>[] = [];
    const stall = async (as: Session) => {
      stub.next({ kind: 'stall' });
      const response = await catchUp(t, as, 'acme', card.card.id);
      expect(response.status).toBe(200);
      open.push((await readUntil(response, 'start')).reader);
    };
    const base = stub.generations().length;
    try {
      await stall(w.owner);
      await stall(w.owner);
      const third = await catchUp(t, w.owner, 'acme', card.card.id);
      expect(third.status).toBe(429);
      expect(await errorOf(third)).toEqual({
        code: 'assistant_busy',
        message: 'Another draft is still being written. Try again when it is done.',
        rule: 'R69',
      });
      await stall(w.admin);
      await stall(w.admin);
      await stall(w.member);
      const sixth = await catchUp(t, w.member, 'acme', card.card.id);
      expect(sixth.status).toBe(429);
      // The five that run reached the stub, and the two refused did not. A started
      // call's request can reach the stub a moment after its `start` event.
      const deadline = Date.now() + 10_000;
      while (stub.generations().length < base + 5 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(stub.generations().length).toBe(base + 5);
    } finally {
      for (const reader of open) await reader.cancel();
      await waitUntilNoneRunning(t);
    }
    // Stopped by the page: each is recorded as stopped.
    const stopped = (await eventsOf(t, 'acme')).filter(
      (event) => event.type === 'assistant.called' && event.data.outcome === 'stopped',
    );
    expect(stopped.length).toBeGreaterThanOrEqual(5);
  });

  // On PGlite there is one connection, and PGlite runs one transaction at a time, so
  // calls that start together are counted one after the other whether or not the
  // workspace is locked: there the test shows the count, and cannot fail when the lock
  // is taken out. On Postgres the transactions run at once, and it shows the lock.
  it('calls that start at the same moment do not pass the cap, and the call over it sends nothing (the lock itself: Postgres only)', async () => {
    await saveSettings(t, w.owner, 'globex', { source: 'install', on: true, dailyCap: 2 });
    const card = await cardWithLines(t, w.owner, 'globex', globex.slug, { title: 'Cap' });
    const before = stub.generations().length;
    const answers = await Promise.all([
      catchUp(t, w.owner, 'globex', card.card.id),
      catchUp(t, w.stranger, 'globex', card.card.id),
      catchUp(t, w.stranger, 'globex', card.card.id),
    ]);
    const statuses = answers.map((answer) => answer.status).sort();
    expect(statuses).toEqual([200, 200, 429]);
    for (const answer of answers) {
      if (answer.status === 200) await answer.text();
      else
        expect(await errorOf(answer)).toEqual({
          code: 'assistant_cap_reached',
          message: 'This workspace has used its assistant calls for today.',
          rule: 'R65',
        });
    }
    expect(stub.generations().length).toBe(before + 2);
  });

  it('a refused, a stopped, a timed-out and an interrupted call each count and each leave one assistant.called; the answer is stored nowhere', async () => {
    await saveSettings(t, w.owner, 'globex', { dailyCap: 7 });
    const card = await cardWithLines(t, w.owner, 'globex', globex.slug, { title: 'Ways to end' });
    const calledBefore = (await eventsOf(t, 'globex')).filter(
      (event) => event.type === 'assistant.called',
    ).length;

    // Refused by the provider, with its words, which never come back.
    stub.next({ kind: 'status', status: 503, body: `{"error":"${ANSWER_MARKER} provider words"}` });
    const refused = await catchUp(t, w.owner, 'globex', card.card.id);
    const refusedText = await refused.text();
    expect(refusedText).toContain('"code":"refused"');
    expect(refusedText).not.toContain(ANSWER_MARKER);

    // Stopped by the page.
    stub.next({ kind: 'answer', pieces: [ANSWER_MARKER, ' more'], stallAfter: true });
    const stoppedResponse = await catchUp(t, w.owner, 'globex', card.card.id);
    const { reader } = await readUntil(stoppedResponse, 'delta');
    await reader.cancel();
    await waitUntilNoneRunning(t);

    // Timed out: some text, then nothing for longer than the idle limit.
    stub.next({ kind: 'answer', pieces: ['Partial ', ANSWER_MARKER], stallAfter: true });
    const timed = await draftEvents(await catchUp(t, w.owner, 'globex', card.card.id));
    expect(timed.at(-1)).toEqual({
      event: 'done',
      data: { outcome: 'timed_out', truncated: false },
    });
    // Timed out with no text at all is an error.
    stub.next({ kind: 'stall' });
    const silent = await draftEvents(await catchUp(t, w.owner, 'globex', card.card.id));
    expect(silent.at(-1)).toEqual({ event: 'error', data: { code: 'timed_out' } });

    // Interrupted: a server that stops leaves the call running; the job closes it.
    stub.next({ kind: 'stall' });
    const left = await catchUp(t, w.owner, 'globex', card.card.id);
    const leftStart = await readUntil(left, 'start');
    const callId = String(leftStart.events[0]!.data.callId);
    expect(
      await closeInterruptedCalls(
        t.test.db,
        { info() {}, warn() {}, error() {} },
        new Date(Date.now() + 11 * 60_000),
      ),
    ).toBe(1);
    await leftStart.reader.cancel();
    await waitUntilNoneRunning(t);

    const called = (await eventsOf(t, 'globex')).filter(
      (event) => event.type === 'assistant.called',
    );
    const outcomes = called.slice(calledBefore).map((event) => event.data.outcome);
    expect(outcomes).toEqual(['refused', 'stopped', 'timed_out', 'timed_out', 'interrupted']);
    const interrupted = called.at(-1)!;
    expect(interrupted).toMatchObject({ actor: { kind: 'system' }, via: 'job' });
    expect(interrupted.data).toMatchObject({
      callId,
      key: card.card.key,
      startedBy: w.ids.owner,
      outcome: 'interrupted',
    });

    // Each was counted: 2 earlier calls + 5 now = 7, so the next is over the cap.
    const over = await catchUp(t, w.owner, 'globex', card.card.id);
    expect(over.status).toBe(429);

    const everything = [
      await everyRowAsText(t),
      t.log.join('\n'),
      await (await t.get('/api/v1/workspaces/globex/events/export', w.owner)).text(),
    ].join('\n');
    expect(everything).not.toContain(ANSWER_MARKER);
  }, 60_000);
});

describe.each(testEngines)('a server stopped in the middle of a call, on %s', (engine) => {
  let stub: StubProvider;
  let t: TestServer;
  let w: World;

  beforeAll(async () => {
    stub = await startStubProvider();
    t = await createTestServer(engine, {
      env: {
        TURNKEEL_ASSISTANT_PROVIDER: 'openai-compatible',
        TURNKEEL_ASSISTANT_BASE_URL: stub.openAiUrl,
        TURNKEEL_ASSISTANT_MODEL: 'stub-small',
      },
    });
    w = await buildWorld(t);
    await saveSettings(t, w.owner, 'acme', { source: 'install', on: true });
  }, 120_000);
  afterAll(async () => {
    await t.stop();
    await stub.stop();
  }, 60_000);

  it('stopping the server records each running call as interrupted with its assistant.called, before it is done, and tells the page', async () => {
    // A second server process on the same database, which this test stops.
    const second = await createTestServer(engine, {
      sharing: t,
      env: {
        TURNKEEL_ASSISTANT_PROVIDER: 'openai-compatible',
        TURNKEEL_ASSISTANT_BASE_URL: stub.openAiUrl,
        TURNKEEL_ASSISTANT_MODEL: 'stub-small',
      },
    });
    const card = await cardWithLines(t, w.member, 'acme', 'app', { title: 'Shut down' });
    stub.next({ kind: 'answer', pieces: ['Some text'], stallAfter: true });
    const response = await catchUp(second, w.member, 'acme', card.card.id);
    const { events, reader } = await readUntil(response, 'delta');
    const callId = String(events[0]!.data.callId);

    await second.stop();
    // Recorded by the time stop() is done, not later.
    const rows = await queryRows<{ outcome: string }>(
      t.test.db,
      sql`select outcome from assistant_calls where id = ${callId}`,
    );
    expect(rows).toEqual([{ outcome: 'interrupted' }]);
    const called = (await eventsOf(t, 'acme')).filter(
      (event) => event.type === 'assistant.called' && event.data.callId === callId,
    );
    expect(called).toHaveLength(1);
    expect(called[0]).toMatchObject({ actor: { kind: 'user', id: w.ids.member }, via: 'web' });
    expect(called[0]!.data).toMatchObject({ outcome: 'interrupted', key: card.card.key });

    // The page was told, with the code of its fixed sentence, before the stream ended.
    const decoder = new TextDecoder();
    let rest = '';
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      rest += decoder.decode(chunk.value, { stream: true });
    }
    expect(parseEvents(rest).at(-1)).toEqual({ event: 'error', data: { code: 'interrupted' } });
  }, 60_000);
});

describe.each(testEngines)('the anthropic adapter against the stub, on %s', (engine) => {
  let stub: StubProvider;
  let t: TestServer;
  let owner: Session;

  beforeAll(async () => {
    stub = await startStubProvider();
    t = await createTestServer(engine, { mode: 'local' });
    owner = await t.localSession();
    expect(
      (
        await t.post(
          '/api/v1/workspaces/my-workspace/projects',
          { name: 'App', key: 'APP', slug: 'app' },
          owner,
        )
      ).status,
    ).toBe(201);
  }, 60_000);
  afterAll(async () => {
    await t.stop();
    await stub.stop();
  }, 60_000);

  it('lists models and drafts with the Messages API: the key, the version, a system text and no tools', async () => {
    await saveSettings(t, owner, 'my-workspace', {
      source: 'own',
      provider: 'anthropic',
      baseUrl: stub.anthropicUrl,
      model: 'stub-large',
      apiKey: 'sk-ant-stub-key-123',
      on: true,
    });
    const test = await t.post(
      '/api/v1/workspaces/my-workspace/assistant/test',
      { source: 'own', provider: 'anthropic', baseUrl: stub.anthropicUrl, model: 'stub-large' },
      owner,
    );
    expect(await test.json()).toEqual({
      ok: true,
      models: ['stub-small', 'stub-large'],
      modelListed: true,
    });
    const card = await cardWithLines(t, owner, 'my-workspace', 'app', {
      title: 'Anthropic',
      lines: ['One line'],
    });
    const events = await draftEvents(await catchUp(t, owner, 'my-workspace', card.card.id));
    expect(answerOf(events)).toBe('The card waits on Party A. Person A added the last line.');
    expect(events.at(-1)!.data).toEqual({
      outcome: 'ok',
      truncated: false,
      inputTokens: 812,
      outputTokens: 96,
    });
    const sent = stub.generations().at(-1)!;
    expect(sent.path).toBe('/v1/messages');
    expect(sent.headers['x-api-key']).toBe('sk-ant-stub-key-123');
    expect(sent.headers['anthropic-version']).toBe('2023-06-01');
    // R63: exactly these headers, and nothing that tells who asks.
    expect(Object.keys(sent.headers).sort()).toEqual([
      'accept',
      'anthropic-version',
      'connection',
      'content-length',
      'content-type',
      'host',
      'user-agent',
      'x-api-key',
    ]);
    expect(Object.keys(sent.json!).sort()).toEqual([
      'max_tokens',
      'messages',
      'model',
      'stream',
      'system',
    ]);
    expect(sent.json).toMatchObject({
      model: 'stub-large',
      max_tokens: 2000,
      stream: true,
      system: instructionOf('catch_up'),
    });
    expect((sent.json!.messages as unknown[]).length).toBe(1);
  });
});
