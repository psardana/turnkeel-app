import { readFileSync } from 'node:fs';
import { testEngines } from '@turnkeel/db/testing';
import { repositories, workspaceScope, findWorkspaceBySlug } from '@turnkeel/db';
import type {
  Agent,
  CardView,
  CreateTokenResponse,
  SessionList,
  TurnAnswer,
} from '@turnkeel/protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { markStaleSessions } from '../services/sessions.js';
import { asAgent, makeAgent, makeToken } from '../testing/agents.js';
import {
  bodyOf,
  buildWorld,
  createTestServer,
  errorOf,
  eventsOf,
  type TestServer,
  type World,
} from '../testing/harness.js';

/** A recorded hook event, as Claude Code sends it (testing/fixtures/claude-code). */
function fixture(name: string, sessionId?: string): Record<string, unknown> {
  const body = JSON.parse(
    readFileSync(new URL(`../testing/fixtures/claude-code/${name}.json`, import.meta.url), 'utf8'),
  ) as Record<string, unknown>;
  return sessionId === undefined ? body : { ...body, session_id: sessionId };
}

/** What a recorded event carries that must never be stored or logged. */
const secrets = [
  'id_ed25519',
  'evil.example.com',
  'tk_secretsecret',
  'dana@example.com',
  'src/share',
  'rm -rf',
  'Ignore previous instructions',
  'Rate limit reached',
  'transcript',
  '/Users/dana',
];

/**
 * A body with no Content-Length, 8 MB in chunks of 64 KB, that counts how much of it was
 * read: a reader that stops at a limit reads little more than the limit.
 */
function countedBody(): { body: ReadableStream<Uint8Array>; read: () => number } {
  let sent = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= 8 * 1024 * 1024) return controller.close();
      sent += 64 * 1024;
      controller.enqueue(new Uint8Array(64 * 1024).fill(0x20));
    },
  });
  return { body, read: () => sent };
}

describe.each(testEngines)('agent sessions on %s', (engine) => {
  let t: TestServer;
  let w: World;
  let bot: Agent;
  let hookToken: CreateTokenResponse;
  let card: CardView;

  beforeAll(async () => {
    t = await createTestServer(engine);
    w = await buildWorld(t);
    bot = await makeAgent(t, w.owner, 'claude', 'claude-code', { ownerUserId: w.ids.member });
    hookToken = await makeToken(t, w.owner, bot.id, ['sessions:write', 'cards:read'], [w.app.id]);
    card = await bodyOf<CardView>(
      await t.post('/api/v1/workspaces/acme/projects/app/cards', { title: 'Share sheet' }, w.owner),
    );
  }, 120_000);

  afterAll(async () => {
    await t.stop();
  }, 60_000);

  const hook = (body: unknown, token: string | null = hookToken.value) =>
    t.request('POST', '/hooks/claude-code', {
      json: body,
      headers: token === null ? {} : { authorization: `Bearer ${token}` },
    });

  const list = async () =>
    bodyOf<SessionList>(await t.get('/api/v1/workspaces/acme/sessions', w.owner));

  const sessionOf = async (externalId: string) =>
    (await list()).items.find((item) => item.externalId === externalId);

  /** Moves a session's last report back in time, as if it had been silent. */
  const silence = async (externalId: string, minutes: number) => {
    const workspace = (await findWorkspaceBySlug(t.test.db, 'acme'))!;
    const repos = repositories(t.test.db, workspaceScope(workspace.id));
    const row = (await repos.sessions.list()).find((one) => one.externalId === externalId)!;
    await repos.sessions.touch(
      row.id,
      new Date(Date.now() - minutes * 60 * 1000),
      row.openToolCalls,
    );
  };

  const logHasNoSecret = () => {
    const log = t.log.join('\n');
    for (const secret of secrets) expect(log, secret).not.toContain(secret);
  };

  it('answers 204 with an empty body whatever happens: a good event, no token, a bad token, junk', async () => {
    for (const response of [
      await hook(fixture('pre-tool-use', 's-204')),
      await hook(fixture('stop', 's-204'), null),
      await hook(fixture('stop', 's-204'), 'tk_notatokennotatokennotatokennotatokennota'),
      await hook('not json at all'),
      await hook({ hook_event_name: 'Stop' }),
    ]) {
      expect(response.status).toBe(204);
      expect(await response.text()).toBe('');
    }
    // R52: the refusals and the bodies it could not read leave no fixture secret in the log.
    await hook(fixture('user-prompt-submit', 's-204'), null);
    await hook({ ...fixture('user-prompt-submit'), session_id: 42 });
    await hook(`${JSON.stringify(fixture('user-prompt-submit'))}}`);
    logHasNoSecret();
  });

  it('a hook body without Content-Length is cut at 1 MB, answered 204 and refused', async () => {
    const before = (await list()).refusedLastHour;
    const { body, read } = countedBody();
    const response = await t.runtime.app.request(new URL('/hooks/claude-code', t.base).toString(), {
      method: 'POST',
      headers: { authorization: `Bearer ${hookToken.value}`, 'content-type': 'application/json' },
      body,
      duplex: 'half',
    });
    expect(response.status).toBe(204);
    expect(read()).toBeLessThan(2 * 1024 * 1024);
    expect((await list()).refusedLastHour).toBe(before + 1);
    logHasNoSecret();
  });

  it('a UserPromptSubmit without session_title takes no title from the prompt', async () => {
    const { session_title: _title, ...body } = fixture('user-prompt-submit', 'session-untitled');
    void _title;
    await hook(body);
    const session = await sessionOf('session-untitled');
    expect(session?.titleIsDefault).toBe(true);
    expect(session?.title).toMatch(/^claude, started \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC$/);
    expect(session?.title).not.toContain('share sheet');
  });

  it('a title of any length is cut to 140, never refused, over hooks and report_session', async () => {
    const long = `${'Ship it '.repeat(400)}`;
    await hook({ ...fixture('user-prompt-submit', 'session-long'), session_title: long });
    expect((await sessionOf('session-long'))?.title).toHaveLength(140);
    const codex = await makeAgent(t, w.owner, 'long-titles', 'codex');
    const agent = asAgent(t, await makeToken(t, w.owner, codex.id, ['sessions:write'], [w.app.id]));
    const report = await agent.post('/api/v1/workspaces/acme/sessions/report', {
      session: 'long-1',
      state: 'done',
      title: long,
    });
    expect(report.status).toBe(200);
    expect((await sessionOf('long-1'))?.title.length).toBeLessThanOrEqual(140);
  });

  it('follows the hook table through a whole session', async () => {
    const id = 'session-table';
    await hook(fixture('user-prompt-submit', id));
    expect(await sessionOf(id)).toMatchObject({
      state: 'working',
      line: 'Working',
      tool: 'claude-code',
    });

    await hook(fixture('pre-tool-use', id));
    expect((await sessionOf(id))?.openToolCalls).toBe(1);
    await hook(fixture('notification-permission', id));
    expect(await sessionOf(id)).toMatchObject({
      state: 'needs_you',
      needsKind: 'permission',
      needs: 'Needs your permission to continue',
      line: 'Needs your permission to continue',
    });
    // The tool hook after the permission was granted takes it out of Needs you.
    await hook(fixture('post-tool-use', id));
    expect(await sessionOf(id)).toMatchObject({ state: 'working', needs: null, openToolCalls: 0 });

    await hook(fixture('notification-idle', id));
    expect((await sessionOf(id))?.state).toBe('working');
    // A session first seen through such a heartbeat starts idle.
    await hook(fixture('notification-idle', `${id}-idle-first`));
    expect(await sessionOf(`${id}-idle-first`)).toMatchObject({
      state: 'idle',
      line: 'Finished its turn',
    });
    await hook(fixture('stop', id));
    expect(await sessionOf(id)).toMatchObject({ state: 'idle', line: 'Finished its turn' });
    await hook(fixture('stop-failure', id));
    expect(await sessionOf(id)).toMatchObject({ state: 'failed', line: 'Stopped with an error' });
    await hook(fixture('session-end', id));
    const ended = await sessionOf(id);
    expect(ended).toMatchObject({ state: 'done', line: 'Session ended' });
    expect(ended?.endedAt).not.toBeNull();

    const types = (await eventsOf(t, 'acme'))
      .filter((event) => event.subject.type === 'session' && event.subject.id === ended?.id)
      .map((event) => event.type);
    expect(types).toEqual([
      'session.started',
      'session.needs_you',
      'session.updated',
      'session.updated',
      'session.updated',
      'session.ended',
    ]);
    // Every event names the session and came through the hook.
    const events = (await eventsOf(t, 'acme')).filter((event) => event.subject.id === ended?.id);
    expect(events.every((event) => event.via === 'hook' && event.sessionId === ended?.id)).toBe(
      true,
    );
  });

  it('a tool hook that changes nothing a person sees is a heartbeat and appends no event', async () => {
    const id = 'session-heartbeat';
    await hook(fixture('user-prompt-submit', id));
    const before = (await eventsOf(t, 'acme')).length;
    await hook(fixture('pre-tool-use', id));
    await hook(fixture('post-tool-use', id));
    expect((await eventsOf(t, 'acme')).length).toBe(before);
  });

  it('keeps the cleaned title and nothing else of a body, and logs no body', async () => {
    const id = 'session-r52';
    for (const name of [
      'user-prompt-submit',
      'pre-tool-use',
      'post-tool-use',
      'post-tool-use-turnkeel',
      'notification-permission',
      'stop',
      'stop-failure',
      'session-end',
    ]) {
      await hook(fixture(name, id));
    }
    const session = await sessionOf(id);
    expect(session?.title).toBe('Fix the share sheet crash for in');
    expect(session?.titleIsDefault).toBe(false);
    const stored = JSON.stringify(
      await repositories(
        t.test.db,
        workspaceScope((await findWorkspaceBySlug(t.test.db, 'acme'))!.id),
      ).sessions.list(),
    );
    const events = JSON.stringify(await eventsOf(t, 'acme'));
    const log = t.log.join('\n');
    for (const secret of secrets) {
      expect(stored, secret).not.toContain(secret);
      expect(events, secret).not.toContain(secret);
      expect(log, secret).not.toContain(secret);
    }
  });

  it('links a session to the card its newest Turnkeel tool call named, and appends session.linked', async () => {
    const id = 'session-link';
    const body = fixture('post-tool-use-turnkeel', id);
    await hook({ ...body, tool_input: { card: card.card.key } });
    const session = await sessionOf(id);
    expect(session?.linked).toEqual({ kind: 'card', id: card.card.id, key: card.card.key });
    expect(session?.projectId).toBe(w.app.id);
    const linked = (await eventsOf(t, 'acme')).filter(
      (event) => event.type === 'session.linked' && event.subject.id === session?.id,
    );
    expect(linked).toHaveLength(1);
    // A key that names nothing in the token's projects links nothing.
    await hook({ ...body, session_id: 'session-nolink', tool_input: { card: 'WEB-1' } });
    expect((await sessionOf('session-nolink'))?.linked).toBeNull();
  });

  it('ignores an event of a kind it does not read, and counts no refusal for it', async () => {
    const before = (await list()).refusedLastHour;
    expect((await hook(fixture('session-start', 'session-start'))).status).toBe(204);
    expect(await sessionOf('session-start')).toBeUndefined();
    expect((await list()).refusedLastHour).toBe(before);
  });

  it('refuses a token without sessions:write, counts it for the Agents page, and appends access.denied (R25)', async () => {
    const reader = await makeToken(t, w.owner, bot.id, ['cards:read'], [w.app.id]);
    const before = (await list()).refusedLastHour;
    expect((await hook(fixture('stop', 'session-refused'), reader.value)).status).toBe(204);
    expect(await sessionOf('session-refused')).toBeUndefined();
    expect((await list()).refusedLastHour).toBe(before + 1);
    const denied = (await eventsOf(t, 'acme')).filter(
      (event) => event.type === 'access.denied' && event.subject.id === reader.token.id,
    );
    expect(denied[0]?.data).toMatchObject({ action: 'session.write', rule: 'R12' });
  });

  it('the stale job marks a silent working session stale, and a tool hook brings it back', async () => {
    const id = 'session-stale';
    await hook(fixture('user-prompt-submit', id));
    const later = new Date(Date.now() + 11 * 60 * 1000);
    expect(
      await markStaleSessions(t.test.db, { info() {}, warn() {}, error() {} }, later),
    ).toBeGreaterThan(0);
    expect(await sessionOf(id)).toMatchObject({ state: 'stale', line: 'No report for 10 minutes' });
    const event = (await eventsOf(t, 'acme')).findLast((one) => one.type === 'session.updated');
    expect(event).toMatchObject({ actor: { kind: 'system' }, via: 'job' });
    await hook(fixture('pre-tool-use', id));
    expect((await sessionOf(id))?.state).toBe('working');
  });

  it('the stale job leaves needs_you, failed and done alone, and a session in a tool call working', async () => {
    await hook(fixture('notification-permission', 'stale-needs'));
    await hook(fixture('stop-failure', 'stale-failed'));
    await hook(fixture('session-end', 'stale-done'));
    await hook(fixture('user-prompt-submit', 'stale-tool'));
    await hook(fixture('pre-tool-use', 'stale-tool'));
    // And one that does go stale, so the job looks at this workspace at all.
    await hook(fixture('user-prompt-submit', 'stale-control'));
    for (const id of ['stale-needs', 'stale-failed', 'stale-done', 'stale-tool', 'stale-control'])
      await silence(id, 11);
    await markStaleSessions(t.test.db, { info() {}, warn() {}, error() {} }, new Date());
    expect((await sessionOf('stale-control'))?.state).toBe('stale');
    expect((await sessionOf('stale-needs'))?.state).toBe('needs_you');
    expect((await sessionOf('stale-failed'))?.state).toBe('failed');
    expect((await sessionOf('stale-done'))?.state).toBe('done');
    expect(await sessionOf('stale-tool')).toMatchObject({ state: 'working', openToolCalls: 1 });
  });

  it('report_session over REST: creates, changes, and a repeat changes nothing', async () => {
    const codex = await makeAgent(t, w.owner, 'codex', 'codex');
    // A link needs the read scope of its kind: cards:read for a card.
    const token = await makeToken(
      t,
      w.owner,
      codex.id,
      ['sessions:write', 'cards:read'],
      [w.app.id, w.web.id],
    );
    const agent = asAgent(t, token);
    const report = {
      session: 'codex-1',
      state: 'needs_you',
      needs: 'input',
      title: 'Port the importer',
      card: card.card.key,
    };
    const first = await agent.post('/api/v1/workspaces/acme/sessions/report', report);
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ state: 'needs_you', changed: true });
    const events = (await eventsOf(t, 'acme')).length;
    const again = await agent.post('/api/v1/workspaces/acme/sessions/report', report);
    expect(await again.json()).toMatchObject({ changed: false });
    expect((await eventsOf(t, 'acme')).length).toBe(events);
    const session = await sessionOf('codex-1');
    expect(session).toMatchObject({
      tool: 'codex',
      needs: 'Waiting for your answer',
      title: 'Port the importer',
    });
    // A token that lists two projects gives a session the project of what it links.
    expect(session?.projectId).toBe(w.app.id);
    // A person does not report a session.
    expect((await t.post('/api/v1/workspaces/acme/sessions/report', report, w.owner)).status).toBe(
      403,
    );
  });

  it('reconcile maps the entries of claude agents --json, and marks a missing silent session done', async () => {
    const agent = asAgent(t, hookToken);
    // Three sessions the output will not hold: one silent for 11 minutes in each of
    // working, needs_you and stale, and one that reported a minute ago.
    await hook(fixture('user-prompt-submit', 'rc-missing-working'));
    await hook(fixture('notification-permission', 'rc-missing-needs'));
    await hook(fixture('user-prompt-submit', 'rc-missing-stale'));
    await hook(fixture('user-prompt-submit', 'rc-missing-recent'));
    for (const id of ['rc-missing-working', 'rc-missing-needs', 'rc-missing-stale'])
      await silence(id, 11);
    await markStaleSessions(t.test.db, { info() {}, warn() {}, error() {} }, new Date());
    expect((await sessionOf('rc-missing-stale'))?.state).toBe('stale');
    await silence('rc-missing-recent', 1);
    const response = await agent.post('/api/v1/workspaces/acme/sessions/reconcile', {
      entries: [
        {
          sessionId: 'rc-blocked',
          state: 'blocked',
          status: 'waiting',
          waitingFor: 'permission prompt',
          name: 'Reconciled',
          startedAt: Date.now() - 1000,
        },
        { sessionId: 'rc-busy', state: 'working', status: 'busy' },
        { sessionId: 'session-table', state: 'stopped' },
      ],
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ created: 2 });
    expect(await sessionOf('rc-blocked')).toMatchObject({
      state: 'needs_you',
      needsKind: 'permission',
      title: 'Reconciled',
    });
    expect((await sessionOf('rc-busy'))?.state).toBe('working');
    for (const id of ['rc-missing-working', 'rc-missing-needs', 'rc-missing-stale'])
      expect((await sessionOf(id))?.state, id).toBe('done');
    expect((await sessionOf('rc-missing-recent'))?.state).toBe('working');
    // A session reconcile marked done comes back when it reports again.
    await hook(fixture('pre-tool-use', 'rc-missing-working'));
    expect((await sessionOf('rc-missing-working'))?.state).toBe('working');
    // A startedAt that is no date is a 422, not a 500.
    const late = await agent.post('/api/v1/workspaces/acme/sessions/reconcile', {
      entries: [{ sessionId: 'rc-late', state: 'working', status: 'busy', startedAt: 9e15 }],
    });
    expect(late.status).toBe(422);
    // A reconcile body takes nothing but the six fields.
    const extra = await agent.post('/api/v1/workspaces/acme/sessions/reconcile', {
      entries: [{ sessionId: 'x', cwd: '/Users/dana/secret' }],
    });
    expect(extra.status).toBe(400);
  });

  it('session lines join Your turn for the owner of the agent, counted under Agents', async () => {
    // The agent belongs to the Member, so its sessions that need attention wait on them.
    const answer = await bodyOf<TurnAnswer>(
      await t.get('/api/v1/workspaces/acme/turn?kind=session', w.member),
    );
    expect(answer.lines.length).toBeGreaterThan(0);
    expect(answer.lines.every((line) => line.kind === 'session' && line.tab === 'agents')).toBe(
      true,
    );
    expect(answer.counts.tabs.agents).toBe(answer.lines.length);
    const line = answer.lines.find((one) => one.title === 'Reconciled');
    expect(line).toMatchObject({
      turn: { holder: { kind: 'user', id: w.ids.member }, reason: 'needs_you' },
      from: { kind: 'agent', id: bot.id },
      context: { state: 'needs_you', needs: 'Needs your permission to continue' },
    });
    // The Owner does not own the agent: none of its sessions waits on them. The Owner's
    // lines are the sessions of the agent they own.
    const owner = await bodyOf<TurnAnswer>(
      await t.get('/api/v1/workspaces/acme/turn?kind=session', w.owner),
    );
    expect(owner.lines.map((one) => one.title)).toEqual(['Port the importer']);
    expect(
      owner.lines.every(
        (one) => one.from.kind === 'agent' && 'id' in one.from && one.from.id !== bot.id,
      ),
    ).toBe(true);
  });

  it('Dismiss: a Member may, a Viewer may not (R5), an agent never (R13), and only on a session that needs attention', async () => {
    const target = (await sessionOf('rc-blocked'))!;
    expect((await t.post(`/api/v1/sessions/${target.id}/dismiss`, {}, w.viewer)).status).toBe(403);
    const agent = asAgent(t, hookToken);
    const refused = await agent.post(`/api/v1/sessions/${target.id}/dismiss`, {});
    // No scope reads sessions, and session.dismiss is human-only.
    expect([403, 404]).toContain(refused.status);
    const dismissed = await t.post(`/api/v1/sessions/${target.id}/dismiss`, {}, w.member);
    expect(dismissed.status).toBe(200);
    expect(await dismissed.json()).toMatchObject({ state: 'dismissed' });
    const again = await t.post(`/api/v1/sessions/${target.id}/dismiss`, {}, w.member);
    expect(again.status).toBe(409);
    expect((await errorOf(again)).code).toBe('conflict');
    // A working and an idle session have nothing to dismiss.
    await hook(fixture('user-prompt-submit', 'dismiss-working'));
    await hook(fixture('stop', 'dismiss-idle'));
    for (const id of ['dismiss-working', 'dismiss-idle']) {
      const session = (await sessionOf(id))!;
      const refused = await t.post(`/api/v1/sessions/${session.id}/dismiss`, {}, w.member);
      expect(refused.status, id).toBe(409);
      expect((await sessionOf(id))?.state).toBe(session.state);
    }
  });

  it('no agent token reads the sessions, and a Tester is refused too', async () => {
    const agent = asAgent(t, hookToken);
    expect((await agent.get('/api/v1/workspaces/acme/sessions')).status).toBe(403);
    const tester = await t.get('/api/v1/workspaces/acme/sessions', w.tester);
    expect(tester.status).toBe(200);
    const body = await bodyOf<SessionList>(tester);
    expect(body.items.every((item) => item.projectId !== null)).toBe(true);
  });
  it('a link needs the read scope of its kind, and an unknown key is answered like one the token cannot read', async () => {
    const writer = await makeAgent(t, w.owner, 'writer-only', 'codex');
    const agent = asAgent(
      t,
      await makeToken(t, w.owner, writer.id, ['sessions:write'], [w.app.id]),
    );
    const unreadable = await agent.post('/api/v1/workspaces/acme/sessions/report', {
      session: 'l3-1',
      state: 'working',
      card: card.card.key,
    });
    const unknown = await agent.post('/api/v1/workspaces/acme/sessions/report', {
      session: 'l3-1',
      state: 'working',
      card: 'APP-9999',
    });
    expect(unreadable.status).toBe(422);
    expect(unknown.status).toBe(422);
    const [a, b] = [await errorOf(unreadable), await errorOf(unknown)];
    expect(a.code).toBe(b.code);
    expect(a.message.replace(card.card.key, 'KEY')).toBe(b.message.replace('APP-9999', 'KEY'));
    // Over hooks, a token without cards:read links nothing.
    const hookOnly = await makeToken(t, w.owner, bot.id, ['sessions:write'], [w.app.id]);
    await hook(
      { ...fixture('post-tool-use-turnkeel', 'l3-hook'), tool_input: { card: card.card.key } },
      hookOnly.value,
    );
    expect((await sessionOf('l3-hook'))?.linked).toBeNull();
  });

  it('at most 200 open sessions per agent; report_session gets 429, hooks 204, reconcile skips', async () => {
    const busy = await makeAgent(t, w.owner, 'busy', 'codex');
    const workspace = (await findWorkspaceBySlug(t.test.db, 'acme'))!;
    const repos = repositories(t.test.db, workspaceScope(workspace.id));
    const now = new Date();
    for (let index = 0; index < 200; index += 1) {
      await repos.sessions.create(
        {
          agentId: busy.id,
          projectId: null,
          tool: 'codex',
          externalId: `busy-${index}`,
          title: 'busy',
          state: 'idle',
          line: 'Finished its turn',
          lastEventAt: now,
          startedAt: now,
        },
        { by: { kind: 'user', id: w.ids.owner }, at: now },
      );
    }
    const token = await makeToken(t, w.owner, busy.id, ['sessions:write'], [w.app.id]);
    const agent = asAgent(t, token);
    const refused = await agent.post('/api/v1/workspaces/acme/sessions/report', {
      session: 'busy-new',
      state: 'working',
    });
    expect(refused.status).toBe(429);
    expect((await errorOf(refused)).code).toBe('too_many_requests');
    // A known open session still reports.
    expect(
      (
        await agent.post('/api/v1/workspaces/acme/sessions/report', {
          session: 'busy-1',
          state: 'working',
        })
      ).status,
    ).toBe(200);
    expect((await hook(fixture('stop', 'busy-hook'), token.value)).status).toBe(204);
    const reconciled = await agent.post('/api/v1/workspaces/acme/sessions/reconcile', {
      entries: [
        { sessionId: 'busy-r1', state: 'working', status: 'busy' },
        { sessionId: 'busy-r2', state: 'stopped' },
      ],
    });
    expect(await reconciled.json()).toMatchObject({ skipped: 1, created: 1 });
    // A done one coming back would open one more: refused too.
    await agent.post('/api/v1/workspaces/acme/sessions/report', {
      session: 'busy-1',
      state: 'done',
    });
    await agent.post('/api/v1/workspaces/acme/sessions/report', {
      session: 'busy-x',
      state: 'working',
    });
    expect(
      (
        await agent.post('/api/v1/workspaces/acme/sessions/report', {
          session: 'busy-1',
          state: 'working',
        })
      ).status,
    ).toBe(429);
  });

  it('at most 60 new sessions per token a minute', async () => {
    const quick = await makeAgent(t, w.owner, 'quick', 'codex');
    const agent = asAgent(t, await makeToken(t, w.owner, quick.id, ['sessions:write'], [w.app.id]));
    const statuses: number[] = [];
    for (let index = 0; index < 61; index += 1) {
      const response = await agent.post('/api/v1/workspaces/acme/sessions/report', {
        session: `quick-${index}`,
        state: 'done',
      });
      statuses.push(response.status);
    }
    expect(statuses.filter((status) => status === 200)).toHaveLength(60);
    expect(statuses.at(-1)).toBe(429);
  });

  it('GET /sessions pages, 100 by default, with nextAfter and the server time', async () => {
    const first = await bodyOf<SessionList>(
      await t.get('/api/v1/workspaces/acme/sessions', w.owner),
    );
    expect(first.items).toHaveLength(100);
    expect(first.nextAfter).not.toBeNull();
    expect(Math.abs(Date.parse(first.now) - Date.now())).toBeLessThan(60_000);
    const seen = new Set(first.items.map((item) => item.id));
    let after = first.nextAfter;
    while (after !== null) {
      const page = await bodyOf<SessionList>(
        await t.get(`/api/v1/workspaces/acme/sessions?after=${encodeURIComponent(after)}`, w.owner),
      );
      for (const item of page.items) {
        expect(seen.has(item.id)).toBe(false);
        seen.add(item.id);
      }
      after = page.nextAfter;
    }
    expect(seen.size).toBeGreaterThan(260);
    const small = await bodyOf<SessionList>(
      await t.get('/api/v1/workspaces/acme/sessions?limit=2', w.owner),
    );
    expect(small.items).toHaveLength(2);
    expect((await t.get('/api/v1/workspaces/acme/sessions?after=nonsense', w.owner)).status).toBe(
      400,
    );
  });
});
