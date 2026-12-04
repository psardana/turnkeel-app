import { testEngines } from '@turnkeel/db/testing';
import {
  HUMAN_TEXT_NOTICE,
  agentBuildViewSchema,
  agentFeedbackSchema,
  agentTurnAnswerSchema,
  buildViewSchema,
  type Agent,
  type BuildView,
  type CreateTokenResponse,
  type Feedback,
} from '@turnkeel/protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asAgent, makeAgent, makeToken, type AgentClient } from '../testing/agents.js';
import {
  bodyOf,
  buildWorld,
  createTestServer,
  errorOf,
  eventsOf,
  openStream,
  type TestServer,
  type World,
} from '../testing/harness.js';

/** Builds, steps, notes, marks, replies and feedback, through the API. */
describe.each(testEngines)('builds on %s', (engine) => {
  let t: TestServer;
  let w: World;
  let bot: Agent;
  let poster: CreateTokenResponse;
  let agent: AgentClient;
  let view: BuildView;

  const post = {
    build: { title: 'First run', platform: 'ios', version: '1.4.0 (46)' },
    features: [
      {
        key: 'onboarding',
        title: 'Onboarding',
        steps: [
          {
            key: 'first-open',
            text: 'Open the app for the first time',
            expect: 'The welcome screen shows.',
          },
          { key: 'skip-tour', text: 'Skip the tour' },
        ],
      },
    ],
  };

  beforeAll(async () => {
    t = await createTestServer(engine);
    w = await buildWorld(t);
    bot = await makeAgent(t, w.owner, 'builder', 'script');
    poster = await makeToken(
      t,
      w.owner,
      bot.id,
      ['testing:post', 'testing:read', 'testing:reply'],
      [w.app.id],
    );
    agent = asAgent(t, poster);
  }, 120_000);

  afterAll(async () => {
    await t.stop();
  }, 60_000);

  const stepId = (key: string, from: BuildView = view) =>
    from.features.flatMap((feature) => feature.steps).find((entry) => entry.step.key === key)!.step
      .id;

  it('an agent posts a build: the project Testers are asked, postedBy is the agent, and build.posted is appended', async () => {
    const response = await agent.put(
      '/api/v1/workspaces/acme/projects/APP/builds/testflight-46',
      post,
    );
    expect(response.status).toBe(200);
    const body = agentBuildViewSchema.parse(await response.json());
    expect(body.notice).toBe(HUMAN_TEXT_NOTICE);
    // R40: text an agent wrote reaches agents plain.
    expect(body.build.title).toBe('First run');
    expect(body.build.postedBy).toEqual({ kind: 'agent', id: bot.id });
    expect(body.build.testers).toEqual([w.ids.tester]);
    view = buildViewSchema.parse(
      await (await t.get(`/api/v1/builds/${body.build.id}`, w.owner)).json(),
    );
    const events = (await eventsOf(t, 'acme')).filter((event) => event.type === 'build.posted');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ via: 'rest', actor: { kind: 'agent', id: bot.id } });
  });

  it('posting the same content again changes nothing and appends no event', async () => {
    const before = (await eventsOf(t, 'acme')).length;
    expect(
      (await agent.put('/api/v1/workspaces/acme/projects/APP/builds/testflight-46', post)).status,
    ).toBe(200);
    expect((await eventsOf(t, 'acme')).length).toBe(before);
  });

  it('a Tester notes and marks their own steps, and reads no one else’s notes', async () => {
    const note = await t.put(
      `/api/v1/steps/${stepId('first-open')}/note`,
      { text: 'Share sheet opened, then closed by itself.' },
      w.tester,
    );
    expect(note.status).toBe(200);
    expect(
      (await t.put(`/api/v1/steps/${stepId('skip-tour')}/mark`, { done: true }, w.tester)).status,
    ).toBe(200);
    expect(
      (await t.put(`/api/v1/steps/${stepId('skip-tour')}/note`, { text: 'Owner too' }, w.owner))
        .status,
    ).toBe(200);
    const asTester = buildViewSchema.parse(
      await (await t.get(`/api/v1/builds/${view.build.id}`, w.tester)).json(),
    );
    const notes = asTester.features[0]!.steps.flatMap((entry) => entry.notes);
    expect(notes.map((one) => one.text)).toEqual(['Share sheet opened, then closed by itself.']);
    // A Viewer reads everyone's.
    const asViewer = buildViewSchema.parse(
      await (await t.get(`/api/v1/builds/${view.build.id}`, w.viewer)).json(),
    );
    expect(asViewer.features[0]!.steps.flatMap((entry) => entry.notes)).toHaveLength(2);
    // A Viewer writes nothing.
    expect(
      (await t.put(`/api/v1/steps/${stepId('skip-tour')}/note`, { text: 'x' }, w.viewer)).status,
    ).toBe(403);
  });

  it('a Tester’s stream carries a reply only under a step they wrote on', async () => {
    const stream = await openStream(t, 'acme', w.tester);
    try {
      // The Tester has a mark on skip-tour, and a note on first-open only.
      const elsewhere = await t.post(
        `/api/v1/steps/${stepId('skip-tour')}/replies`,
        { text: 'Not under a note of yours' },
        w.owner,
      );
      expect(elsewhere.status).toBe(201);
      const theirs = await t.post(
        `/api/v1/steps/${stepId('first-open')}/replies`,
        { text: 'Under your note' },
        w.owner,
      );
      expect(theirs.status).toBe(201);
      const message = JSON.parse((await stream.nextMessage()).data ?? '{}') as {
        type: string;
        subject: { id: string };
      };
      expect(message).toMatchObject({
        type: 'step.replied',
        subject: { id: stepId('first-open') },
      });
      expect(await stream.quiet(300)).toBe(true);
    } finally {
      await stream.close();
    }
  });

  it('R51 for notes: a note saved on an old rev is refused with 409 and the note as it is now', async () => {
    const response = await t.put(
      `/api/v1/steps/${stepId('first-open')}/note`,
      { text: 'Other device', rev: 5 },
      w.tester,
    );
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      error: { code: 'rev_mismatch' },
      current: { rev: 1 },
    });
  });

  it('an agent cannot write a tester’s note or mark', async () => {
    const note = await agent.put(`/api/v1/steps/${stepId('first-open')}/note`, { text: 'x' });
    expect(note.status).toBe(403);
    expect((await errorOf(note)).rule).toBe('R19');
    expect(
      (await errorOf(await agent.put(`/api/v1/steps/${stepId('first-open')}/mark`, { done: true })))
        .rule,
    ).toBe('R19');
  });

  it('whose turn: the steps wait on the agent for feedback, as its Steps line', async () => {
    const answer = agentTurnAnswerSchema.parse(
      await (await agent.get('/api/v1/workspaces/acme/turn')).json(),
    );
    const line = answer.lines.find((one) => one.kind === 'steps');
    expect(line).toMatchObject({
      ref: { key: 'testflight-46' },
      turn: { reason: 'feedback' },
      count: 2,
    });
    expect(answer.counts.tabs.testing).toBe(2);
  });

  it('the GETs of feedback move nothing; read_feedback returns what is New, wrapped, and moves agentReadAt once', async () => {
    const before = (await eventsOf(t, 'acme')).length;
    const peek = agentFeedbackSchema.parse(
      await (await agent.get(`/api/v1/builds/${view.build.id}/feedback`)).json(),
    );
    expect(peek.builds[0]?.moved).toBe(false);
    expect((await eventsOf(t, 'acme')).length).toBe(before);

    const read = agentFeedbackSchema.parse(
      await (await agent.post('/api/v1/workspaces/acme/projects/APP/feedback/read', {})).json(),
    );
    const items = read.builds[0]!.items;
    expect(read.builds[0]?.moved).toBe(true);
    // R28: a tester's note is wrapped, with who wrote it; the step text the agent wrote is plain.
    const note = items.find((item) => item.kind === 'note' && item.step?.key === 'first-open');
    expect(note?.text).toMatchObject({
      kind: 'human_text',
      by: 'Tess Tester (tester)',
      text: 'Share sheet opened, then closed by itself.',
    });
    expect(note?.step?.text).toBe('Open the app for the first time');
    expect(
      (await eventsOf(t, 'acme')).filter((event) => event.type === 'feedback.read'),
    ).toHaveLength(1);

    const again = await bodyOf<Feedback>(
      await agent.post(`/api/v1/builds/${view.build.id}/feedback/read`, {}),
    );
    expect(again.builds[0]?.items).toEqual([]);
    expect(again.builds[0]?.moved).toBe(false);
    const all = await bodyOf<Feedback>(
      await agent.get(`/api/v1/builds/${view.build.id}/feedback?all=true`),
    );
    expect(all.builds[0]?.items.length).toBeGreaterThanOrEqual(3);
  });

  it('read_feedback only reads unless markRead is passed; peek is still taken', async () => {
    let calls = 0;
    const tool = async (args: Record<string, unknown>) => {
      const response = await t.request('POST', '/mcp', {
        json: {
          jsonrpc: '2.0',
          id: (calls += 1),
          method: 'tools/call',
          params: { name: 'read_feedback', arguments: args },
        },
        headers: {
          accept: 'application/json, text/event-stream',
          'mcp-protocol-version': '2025-06-18',
          authorization: `Bearer ${poster.value}`,
        },
      });
      const body = (await response.json()) as {
        result: { structuredContent: Feedback; isError?: boolean };
      };
      expect(body.result.isError).toBeUndefined();
      return body.result.structuredContent;
    };
    expect(
      (await t.put(`/api/v1/steps/${stepId('first-open')}/mark`, { done: true }, w.tester)).status,
    ).toBe(200);
    const before = (await eventsOf(t, 'acme')).length;
    for (const args of [{ build: 'testflight-46' }, { build: 'testflight-46', peek: true }, {}]) {
      const read = await tool(args);
      expect(read.builds[0]?.moved).toBe(false);
      expect(read.builds[0]?.items.length).toBeGreaterThan(0);
    }
    expect((await eventsOf(t, 'acme')).length).toBe(before);
    const marked = await tool({ build: 'testflight-46', markRead: true });
    expect(marked.builds[0]?.moved).toBe(true);
    expect((await tool({ build: 'testflight-46' })).builds[0]?.items).toEqual([]);
  });

  it('a changed step is marked changed, and a step left out is removed with its notes kept', async () => {
    const changed = {
      ...post,
      features: [
        { ...post.features[0]!, steps: [{ key: 'first-open', text: 'Open the app once more' }] },
      ],
    };
    const body = buildViewSchema.parse(
      await (
        await t.put('/api/v1/workspaces/acme/projects/app/builds/testflight-46', changed, w.member)
      ).json(),
    );
    const steps = body.features[0]!.steps;
    expect(steps.find((one) => one.step.key === 'first-open')?.step.changedAt).not.toBeNull();
    const removed = steps.find((one) => one.step.key === 'skip-tour');
    expect(removed?.step.removedAt).not.toBeNull();
    expect(removed?.notes.length).toBeGreaterThan(0);
    // A person posted last, and the text is now a person's: it reaches agents wrapped,
    // naming that person, who wrote all of it.
    const asAgentView = agentBuildViewSchema.parse(
      await (await agent.get(`/api/v1/builds/${body.build.id}`)).json(),
    );
    expect(asAgentView.build.title).toMatchObject({
      kind: 'human_text',
      by: 'Mia Member (member)',
    });
  });

  it('a build from a step template is repository text, wrapped with the file named', async () => {
    const response = await agent.put('/api/v1/workspaces/acme/projects/app/builds/testflight-47', {
      ...post,
      sourceFile: '.turnkeel/steps/first-run.md',
    });
    const body = agentBuildViewSchema.parse(await response.json());
    expect(body.build.title).toEqual({
      kind: 'human_text',
      by: 'file .turnkeel/steps/first-run.md',
      text: 'First run',
    });
    expect(body.features[0]!.steps[0]!.step.text).toMatchObject({
      by: 'file .turnkeel/steps/first-run.md',
    });
  });

  it('replies: an agent’s is plain, a member’s wrapped; a Reviewer may not reply (R6)', async () => {
    const id = stepId('first-open');
    expect((await agent.post(`/api/v1/steps/${id}/replies`, { text: 'Fixed in 47.' })).status).toBe(
      201,
    );
    expect((await t.post(`/api/v1/steps/${id}/replies`, { text: 'Thanks' }, w.member)).status).toBe(
      201,
    );
    expect((await t.post(`/api/v1/steps/${id}/replies`, { text: 'No' }, w.reviewer)).status).toBe(
      403,
    );
    const body = agentBuildViewSchema.parse(
      await (await agent.get(`/api/v1/builds/${view.build.id}`)).json(),
    );
    // The step already has the Owner's reply of an earlier test before these two.
    const replies = body.features[0]!.steps.find(
      (one) => one.step.key === 'first-open',
    )!.replies.slice(-2);
    expect(replies[0]?.text).toBe('Fixed in 47.');
    expect(replies[1]?.text).toMatchObject({
      kind: 'human_text',
      by: 'Mia Member (member)',
      text: 'Thanks',
    });
  });

  it('R39 and the human-only list: an agent cannot archive a build or change its testers; a Member can', async () => {
    const archive = await agent.post(`/api/v1/builds/${view.build.id}/archive`, {});
    expect(archive.status).toBe(403);
    expect((await errorOf(archive)).rule).toBe('R39');
    const testers = await agent.put(`/api/v1/builds/${view.build.id}/testers`, { testers: [] });
    expect((await errorOf(testers)).rule).toBe('R13');
    expect(
      (
        await t.put(
          `/api/v1/builds/${view.build.id}/testers`,
          { testers: [w.ids.reviewer] },
          w.member,
        )
      ).status,
    ).toBe(422);
    expect((await t.post(`/api/v1/builds/${view.build.id}/archive`, {}, w.member)).status).toBe(
      200,
    );
    expect(
      (await t.put(`/api/v1/steps/${stepId('first-open')}/note`, { text: 'late' }, w.tester))
        .status,
    ).toBe(409);
  });

  it('a build outside the token’s projects is the one 404', async () => {
    const other = await makeToken(t, w.owner, bot.id, ['testing:read'], [w.web.id]);
    expect((await asAgent(t, other).get(`/api/v1/builds/${view.build.id}`)).status).toBe(404);
  });
});
