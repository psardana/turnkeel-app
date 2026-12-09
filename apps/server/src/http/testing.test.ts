import { createHash } from 'node:crypto';
import { testEngines } from '@turnkeel/db/testing';
import {
  buildViewSchema,
  type DeclareFileResponse,
  peopleSchema,
  turnAnswerSchema,
  type BuildView,
  type DraftStart,
} from '@turnkeel/protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DATA_LINE } from '../assistant/frame.js';
import { instructionOf } from '../assistant/prompts.js';
import { asAgent, makeAgent, makeToken, type AgentClient } from '../testing/agents.js';
import { answerOf, draftEvents, saveSettings } from '../testing/assistant.js';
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
import { startStubProvider, type StubProvider } from '../testing/stub-provider.js';

/*
 * The back end of Testing: a person's seen
 * marks in the build's view, a note's first save against a note another tab saved, the
 * Steps lines of a person's Your turn with what is New for them, who may be asked to
 * test, and Summarise feedback against the stub provider.
 */
describe.each(testEngines)('Testing on %s', (engine) => {
  let stub: StubProvider;
  let t: TestServer;
  let w: World;
  let agent: AgentClient;
  let botId: string;
  let view: BuildView;
  /** The file of the agent's own run of step "open": never sent to a model. */
  let runFileId: string;

  const post = {
    build: { title: 'Second run', platform: 'android', note: 'Try it on a slow network.' },
    features: [
      {
        key: 'share',
        title: 'Share',
        steps: [
          { key: 'open', text: 'Open the share sheet', expect: 'The sheet stays open.' },
          { key: 'send', text: 'Send a note to yourself' },
        ],
      },
      { key: 'export', title: 'Export', steps: [{ key: 'pdf', text: 'Export a note as PDF' }] },
    ],
  };
  const stepOf = (key: string, from: BuildView = view) =>
    from.features.flatMap((feature) => feature.steps).find((entry) => entry.step.key === key)!.step;
  const read = async (as: World['owner']) =>
    buildViewSchema.parse(await (await t.get(`/api/v1/builds/${view.build.id}`, as)).json());

  beforeAll(async () => {
    stub = await startStubProvider();
    t = await createTestServer(engine, {
      env: {
        TURNKEEL_ASSISTANT_PROVIDER: 'openai-compatible',
        TURNKEEL_ASSISTANT_BASE_URL: stub.openAiUrl,
        TURNKEEL_ASSISTANT_MODEL: 'stub-small',
        TURNKEEL_ASSISTANT_DAILY_CAP: '10000',
      },
    });
    w = await buildWorld(t);
    const bot = await makeAgent(t, w.owner, 'runner', 'script');
    botId = bot.id;
    agent = asAgent(
      t,
      await makeToken(
        t,
        w.owner,
        bot.id,
        ['testing:post', 'testing:read', 'testing:reply'],
        [w.app.id],
      ),
    );
    // The agent's own run of the first step, with a screenshot it uploaded.
    const png = Buffer.from(
      '89504e470d0a1a0a0000000d4948445200000001000000010806000000' +
        '1f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082',
      'hex',
    );
    const declared = await agent.post('/api/v1/workspaces/acme/projects/APP/files', {
      name: 'run.png',
      mime: 'image/png',
      bytes: png.length,
      sha256: createHash('sha256').update(png).digest('hex'),
      purpose: 'step_run',
    });
    expect(declared.status).toBe(201);
    const file = await bodyOf<DeclareFileResponse>(declared);
    const target = new URL(file.upload.url);
    const stored = await t.runtime.app.request(
      new URL(`${target.pathname}${target.search}`, t.base).toString(),
      { method: 'PUT', headers: file.upload.headers, body: png },
    );
    expect(stored.status).toBeLessThan(300);
    expect((await agent.post(`/api/v1/files/${file.fileId}/complete`, {})).status).toBe(200);
    runFileId = file.fileId;
    const [share, ...rest] = post.features;
    const withRun = {
      ...post,
      features: [
        {
          ...share!,
          steps: [
            {
              ...share!.steps[0]!,
              agentRun: {
                result: 'fail',
                note: 'The sheet closed on the simulator.',
                fileIds: [runFileId],
              },
            },
            ...share!.steps.slice(1),
          ],
        },
        ...rest,
      ],
    };
    const posted = await agent.put('/api/v1/workspaces/acme/projects/APP/builds/play-12', withRun);
    expect(posted.status).toBe(200);
    const id = ((await posted.json()) as { build: { id: string } }).build.id;
    view = buildViewSchema.parse(await (await t.get(`/api/v1/builds/${id}`, w.owner)).json());
  }, 120_000);
  afterAll(async () => {
    await t.stop();
    await stub.stop();
  }, 60_000);

  it('a person’s view carries their own seenAt per feature; opening a feature moves it and appends nothing', async () => {
    const before = await read(w.member);
    expect(before.features.map((feature) => feature.seenAt)).toEqual([null, null]);
    expect(stepOf('open', before).createdAt).toEqual(expect.any(String));
    const events = (await eventsOf(t, 'acme')).length;
    const seen = await t.post(
      `/api/v1/features/${before.features[0]!.feature.id}/seen`,
      {},
      w.member,
    );
    expect(seen.status).toBe(200);
    const after = await read(w.member);
    expect(after.features[0]!.seenAt).toEqual(expect.any(String));
    expect(after.features[1]!.seenAt).toBeNull();
    // A person's seen mark is not the agent's read.
    expect(after.build.agentReadAt).toBe(before.build.agentReadAt);
    // Another person's seen marks are their own.
    expect((await read(w.owner)).features[0]!.seenAt).toBeNull();
    expect((await eventsOf(t, 'acme')).length).toBe(events);
    // An agent has no seen marks.
    const asAgentView = (await (await agent.get(`/api/v1/builds/${view.build.id}`)).json()) as {
      features: Record<string, unknown>[];
    };
    expect('seenAt' in asAgentView.features[0]!).toBe(false);
  });

  it('a first save with rev 0 against a note another tab saved is a conflict with both texts kept', async () => {
    const step = stepOf('send');
    const first = await t.put(
      `/api/v1/steps/${step.id}/note`,
      { text: 'From tab one', rev: 0 },
      w.tester,
    );
    expect(first.status).toBe(200);
    const second = await t.put(
      `/api/v1/steps/${step.id}/note`,
      { text: 'From tab two', rev: 0 },
      w.tester,
    );
    expect(second.status).toBe(409);
    const body = (await second.json()) as {
      error: { code: string };
      current: { text: string; rev: number };
    };
    expect(body.error.code).toBe('rev_mismatch');
    expect(body.current).toMatchObject({ text: 'From tab one', rev: 1 });
    const third = await t.put(
      `/api/v1/steps/${step.id}/note`,
      { text: 'From tab two', rev: 1 },
      w.tester,
    );
    expect(third.status).toBe(200);
  });

  it('a person’s Your turn has Steps lines; a Tester gets their own to test, with what is New for them', async () => {
    const asTester = turnAnswerSchema.parse(
      await (await t.get('/api/v1/workspaces/acme/turn?project=APP&list=mine', w.tester)).json(),
    );
    const line = asTester.lines.find((entry) => entry.kind === 'steps');
    expect(line).toMatchObject({
      kind: 'steps',
      tab: 'testing',
      ref: { id: view.build.id, key: 'play-12' },
      turn: { reason: 'test' },
      count: 2,
      title: 'Second run',
    });
    // Three steps, never opened: all three are New for the Tester.
    expect(line!.context).toMatchObject({ toTest: 2, of: 3, newForYou: 3 });
    expect(asTester.counts.tabs.testing).toBe(2);
    expect(asTester.counts.yourTurn).toBe(1);
    // A Tester names no holders: nothing in the other list.
    const others = turnAnswerSchema.parse(
      await (await t.get('/api/v1/workspaces/acme/turn?project=APP&list=others', w.tester)).json(),
    );
    expect(others.lines).toEqual([]);

    // A Member sees the Tester's steps under Waiting on others, and the note the Tester
    // wrote as feedback that waits on the agent that posted the build.
    const asMember = turnAnswerSchema.parse(
      await (await t.get('/api/v1/workspaces/acme/turn?project=APP&list=others', w.member)).json(),
    );
    const steps = asMember.lines.filter((entry) => entry.kind === 'steps');
    expect(steps.map((entry) => entry.group)).toEqual(
      expect.arrayContaining([
        { kind: 'person', holder: { kind: 'user', id: w.ids.tester } },
        { kind: 'agent', holder: { kind: 'agent', id: botId } },
      ]),
    );
  });

  it('an agent’s reply under a step the Tester noted is New for them until they open the feature', async () => {
    const share = view.features[0]!.feature.id;
    await t.post(`/api/v1/features/${share}/seen`, {}, w.tester);
    await t.post(`/api/v1/features/${view.features[1]!.feature.id}/seen`, {}, w.tester);
    const newFor = async () =>
      turnAnswerSchema
        .parse(
          await (
            await t.get('/api/v1/workspaces/acme/turn?project=APP&list=mine', w.tester)
          ).json(),
        )
        .lines.find((entry) => entry.kind === 'steps')!.context as { newForYou: number };
    expect((await newFor()).newForYou).toBe(0);
    expect(
      (
        await agent.post('/api/v1/workspaces/acme/projects/APP/builds/play-12/replies', {
          feature: 'share',
          step: 'send',
          text: 'Fixed in the next build.',
        })
      ).status,
    ).toBe(201);
    // A reply under a step the Tester did not note is not theirs to read.
    await agent.post('/api/v1/workspaces/acme/projects/APP/builds/play-12/replies', {
      feature: 'share',
      step: 'open',
      text: 'Not for the Tester.',
    });
    expect((await newFor()).newForYou).toBe(1);
    await t.post(`/api/v1/features/${share}/seen`, {}, w.tester);
    expect((await newFor()).newForYou).toBe(0);
  });

  it('the member who posted a build gets a feedback line once a tester noted a step, until Mark feedback read', async () => {
    const posted = await t.put(
      '/api/v1/workspaces/acme/projects/APP/builds/own-3',
      { build: { title: 'Member build', platform: 'web' }, features: post.features },
      w.member,
    );
    expect(posted.status).toBe(200);
    const own = buildViewSchema.parse(await posted.json());
    // The project's Tester is asked; the member who posted waits for feedback.
    expect(own.build.testers).toEqual([w.ids.tester]);
    const open = stepOf('open', own);
    await t.put(`/api/v1/steps/${open.id}/note`, { text: 'It closed again.' }, w.tester);
    const feedbackLine = async () =>
      turnAnswerSchema
        .parse(
          await (
            await t.get('/api/v1/workspaces/acme/turn?project=APP&list=mine', w.member)
          ).json(),
        )
        .lines.find((entry) => entry.kind === 'steps' && entry.ref.id === own.build.id);
    expect(await feedbackLine()).toMatchObject({
      turn: { reason: 'feedback', holder: { kind: 'user', id: w.ids.member } },
      count: 1,
      from: { kind: 'user', id: w.ids.tester },
      title: 'Member build',
    });
    expect(
      (await t.post(`/api/v1/builds/${own.build.id}/feedback/read`, {}, w.member)).status,
    ).toBe(200);
    expect(await feedbackLine()).toBeUndefined();
  });

  it('with ?project, a caller who may change who tests learns who may write notes there', async () => {
    const asMember = peopleSchema.parse(
      await (await t.get('/api/v1/workspaces/acme/people?project=APP', w.member)).json(),
    );
    const tests = Object.fromEntries(
      asMember.people.map((person) => [person.userId, person.tests]),
    );
    expect(tests[w.ids.tester]).toBe(true);
    expect(tests[w.ids.member]).toBe(true);
    expect(tests[w.ids.owner]).toBe(true);
    expect(tests[w.ids.reviewer]).toBe(false);
    expect(tests[w.ids.viewer]).toBe(false);
    // A Reviewer may not change who tests, and learns nothing of it.
    const asReviewer = peopleSchema.parse(
      await (await t.get('/api/v1/workspaces/acme/people?project=APP', w.reviewer)).json(),
    );
    expect(asReviewer.people.every((person) => person.tests === undefined)).toBe(true);
  });

  it('Summarise feedback sends the build, its notes, marks, runs and replies, with letters for names; it moves nothing', async () => {
    await saveSettings(t, w.owner, 'acme', { source: 'install', on: true, dailyCap: 10_000 });
    await t.put(`/api/v1/steps/${stepOf('open').id}/mark`, { done: true }, w.tester);
    await t.put(`/api/v1/steps/${stepOf('pdf').id}/note`, { text: 'PDF has no images.' }, w.owner);
    // A whole feature marked done.
    await t.put(`/api/v1/features/${view.features[1]!.feature.id}/mark`, { done: true }, w.tester);
    const before = await read(w.member);
    const eventsBefore = await eventsOf(t, 'acme');
    const ask = (as: World['owner']) =>
      t.post(
        '/api/v1/workspaces/acme/assistant/drafts',
        { feature: 'summarise_feedback', subject: { type: 'build', id: view.build.id } },
        as,
      );

    // A Tester never has it (404: they read builds, not the assistant), a Reviewer is refused.
    expect((await ask(w.reviewer)).status).toBe(403);
    expect((await ask(w.viewer)).status).toBe(403);
    expect((await ask(w.tester)).status).toBe(403);

    const response = await ask(w.member);
    expect(response.status).toBe(200);
    const events = await draftEvents(response);
    const start = events[0]!.data as unknown as DraftStart;
    expect(answerOf(events)).toBe('The card waits on Party A. Person A added the last line.');
    expect(start.legend).toEqual(
      expect.arrayContaining([
        { as: 'Person A', ref: { kind: 'user', id: w.ids.tester } },
        { as: 'Agent A', ref: { kind: 'agent', id: botId } },
      ]),
    );

    const sent = stub.generations().at(-1)!.json!;
    const [system, user] = sent.messages as { role: string; content: string }[];
    expect(system).toEqual({ role: 'system', content: instructionOf('summarise_feedback') });
    const match = /^(.*)\n=== data ([0-9a-f]{32}) ===\n([\s\S]*)\n=== end \2 ===$/.exec(
      user!.content,
    );
    expect(match![1]).toBe(DATA_LINE);
    const data = match![3]!;
    for (const expected of [
      '[build play-12]',
      'Title: Second run',
      'Try it on a slow network.',
      'Feature "Share"',
      'Open the share sheet',
      'Should happen: The sheet stays open.',
      'From tab two',
      'note, Person A',
      'mark, Person A',
      'Marked done.',
      'reply, Agent A',
      'Fixed in the next build.',
      'PDF has no images.',
      // The agent's own run and a whole feature marked done are sent.
      "agent's run, Agent A",
      'Failed.',
      'The sheet closed on the simulator.',
      'Marked the whole feature done.',
    ]) {
      expect(data).toContain(expected);
    }
    for (const never of ['Tess', 'Olive', 'tess@example.com', 'runner', '@olive', 'acme']) {
      expect(data).not.toContain(never);
    }
    // No file: the run's screenshot is neither sent nor named.
    expect(sent.messages).toBeDefined();
    expect(JSON.stringify(sent)).not.toContain(runFileId);

    // R62: nothing moved: no seen mark, no agentReadAt, no reply; one assistant.called.
    const after = await read(w.member);
    expect(after.build.agentReadAt).toBe(before.build.agentReadAt);
    expect(after.features.map((feature) => feature.seenAt)).toEqual(
      before.features.map((feature) => feature.seenAt),
    );
    const added = (await eventsOf(t, 'acme')).slice(eventsBefore.length);
    expect(added.map((event) => event.type)).toEqual(['assistant.called']);
    expect(added[0]).toMatchObject({
      subject: { type: 'build', id: view.build.id },
      data: { key: 'play-12', feature: 'summarise_feedback', outcome: 'ok' },
    });
  });

  it('Summarise feedback is refused with 409 while the assistant is off, and an archived build does not fit', async () => {
    await saveSettings(t, w.owner, 'acme', { on: false });
    const off = await t.post(
      '/api/v1/workspaces/acme/assistant/drafts',
      { feature: 'summarise_feedback', subject: { type: 'build', id: view.build.id } },
      w.member,
    );
    expect(off.status).toBe(409);
    expect((await errorOf(off)).rule).toBe('R60');
    await saveSettings(t, w.owner, 'acme', { source: 'install', on: true });
    expect((await t.post(`/api/v1/builds/${view.build.id}/archive`, {}, w.member)).status).toBe(
      200,
    );
    const archived = await t.post(
      '/api/v1/workspaces/acme/assistant/drafts',
      { feature: 'summarise_feedback', subject: { type: 'build', id: view.build.id } },
      w.member,
    );
    expect(archived.status).toBe(422);
    expect(
      await bodyOf<unknown>(await t.get(`/api/v1/builds/${view.build.id}`, w.member)),
    ).toBeTruthy();
  });

  /** A build of its own, posted by the Owner in a project of the test's own. */
  const ownBuild = async (projectKey: string, key: string) => {
    const response = await t.put(
      `/api/v1/workspaces/acme/projects/${projectKey}/builds/${key}`,
      { build: { title: `Build ${key}`, platform: 'web' }, features: post.features },
      w.owner,
    );
    expect(response.status).toBe(200);
    return buildViewSchema.parse(await response.json());
  };

  it('every write to a build of an archived project is refused with 409; a seen mark is not a write', async () => {
    expect(
      (
        await t.post(
          '/api/v1/workspaces/acme/projects',
          { name: 'Old', key: 'OLD', slug: 'old' },
          w.owner,
        )
      ).status,
    ).toBe(201);
    const old = await ownBuild('OLD', 'old-1');
    const open = stepOf('open', old);
    expect(
      (await t.put(`/api/v1/steps/${open.id}/note`, { text: 'Before.' }, w.owner)).status,
    ).toBe(200);
    expect((await t.post('/api/v1/workspaces/acme/projects/old/archive', {}, w.owner)).status).toBe(
      200,
    );
    const events = (await eventsOf(t, 'acme')).length;

    const writes: [string, Promise<Response>][] = [
      ['note', t.put(`/api/v1/steps/${open.id}/note`, { text: 'After.' }, w.owner)],
      ['mark', t.put(`/api/v1/steps/${open.id}/mark`, { done: true }, w.owner)],
      [
        'feature mark',
        t.put(`/api/v1/features/${old.features[0]!.feature.id}/mark`, { done: true }, w.owner),
      ],
      ['reply', t.post(`/api/v1/steps/${open.id}/replies`, { text: 'Thanks.' }, w.owner)],
      [
        'testers',
        t.put(`/api/v1/builds/${old.build.id}/testers`, { testers: [w.ids.member] }, w.owner),
      ],
      ['archive', t.post(`/api/v1/builds/${old.build.id}/archive`, {}, w.owner)],
      ['feedback read', t.post(`/api/v1/builds/${old.build.id}/feedback/read`, {}, w.owner)],
      [
        'feedback read by project',
        t.post('/api/v1/workspaces/acme/projects/old/feedback/read', {}, w.owner),
      ],
    ];
    for (const [what, sent] of writes) {
      const response = await sent;
      expect({ what, status: response.status }).toEqual({ what, status: 409 });
      expect({ what, code: (await errorOf(response)).code }).toEqual({
        what,
        code: 'project_archived',
      });
    }
    expect((await eventsOf(t, 'acme')).length).toBe(events);
    // Opening a feature is the person's own view state, not a write to the project.
    expect(
      (await t.post(`/api/v1/features/${old.features[0]!.feature.id}/seen`, {}, w.owner)).status,
    ).toBe(200);
  });

  it('a tick on a removed step is refused with 409 step_removed, as a note is', async () => {
    const own = await ownBuild('APP', 'removed-1');
    const send = stepOf('send', own);
    // Posted again without the step "send": it is removed.
    const again = await t.put(
      '/api/v1/workspaces/acme/projects/APP/builds/removed-1',
      {
        build: { title: 'Build removed-1', platform: 'web' },
        features: [
          { ...post.features[0]!, steps: [post.features[0]!.steps[0]!] },
          post.features[1]!,
        ],
      },
      w.owner,
    );
    expect(again.status).toBe(200);
    const mark = await t.put(`/api/v1/steps/${send.id}/mark`, { done: true }, w.owner);
    expect(mark.status).toBe(409);
    expect((await errorOf(mark)).code).toBe('step_removed');
    const note = await t.put(`/api/v1/steps/${send.id}/note`, { text: 'Late.' }, w.owner);
    expect(note.status).toBe(409);
    expect((await errorOf(note)).code).toBe('step_removed');
  });

  it('a note saved with a rev other than 0 when there is no note is a conflict, and nothing is written', async () => {
    const own = await ownBuild('APP', 'rev-1');
    const open = stepOf('open', own);
    const stale = await t.put(
      `/api/v1/steps/${open.id}/note`,
      { text: 'From a tab that saw a note.', rev: 3 },
      w.owner,
    );
    expect(stale.status).toBe(409);
    const body = (await stale.json()) as { error: { code: string }; current: unknown };
    expect(body.error.code).toBe('rev_mismatch');
    expect(body.current).toBeNull();
    const after = buildViewSchema.parse(
      await (await t.get(`/api/v1/builds/${own.build.id}`, w.owner)).json(),
    );
    expect(after.features[0]!.steps[0]!.notes).toEqual([]);
    expect(
      (await t.put(`/api/v1/steps/${open.id}/note`, { text: 'First.', rev: 0 }, w.owner)).status,
    ).toBe(200);
  });

  it('a note of only white space deletes the person’s note, so the step waits on them again', async () => {
    const own = await ownBuild('APP', 'blank-1');
    const open = stepOf('open', own);
    const toTest = async () =>
      turnAnswerSchema
        .parse(
          await (
            await t.get('/api/v1/workspaces/acme/turn?project=APP&list=mine', w.tester)
          ).json(),
        )
        .lines.find((entry) => entry.kind === 'steps' && entry.ref.id === own.build.id)?.count;
    expect(await toTest()).toBe(3);
    const written = await t.put(
      `/api/v1/steps/${open.id}/note`,
      { text: 'It closed.', rev: 0 },
      w.tester,
    );
    expect(written.status).toBe(200);
    expect(await toTest()).toBe(2);
    const events = (await eventsOf(t, 'acme')).length;
    const blank = await t.put(`/api/v1/steps/${open.id}/note`, { text: '  \n ', rev: 1 }, w.tester);
    expect(blank.status).toBe(200);
    expect(await blank.json()).toEqual({
      stepId: open.id,
      userId: w.ids.tester,
      deleted: true,
    });
    const view = buildViewSchema.parse(
      await (await t.get(`/api/v1/builds/${own.build.id}`, w.tester)).json(),
    );
    expect(view.features[0]!.steps[0]!.notes).toEqual([]);
    expect(await toTest()).toBe(3);
    const added = (await eventsOf(t, 'acme')).slice(events);
    expect(added.map((event) => [event.type, event.data])).toEqual([
      ['step.noted', { rev: [1, null], text: '' }],
    ]);
    // A blank note where there is none writes nothing.
    const again = await t.put(`/api/v1/steps/${open.id}/note`, { text: ' ', rev: 0 }, w.tester);
    expect(again.status).toBe(200);
    expect((await eventsOf(t, 'acme')).length).toBe(events + 1);
    // A note can be written again from nothing.
    expect(
      (await t.put(`/api/v1/steps/${open.id}/note`, { text: 'Back.', rev: 0 }, w.tester)).status,
    ).toBe(200);
  });

  it('a caller who reads only their own notes gets the testers as whether they are asked, and refs by kind alone', async () => {
    const own = await ownBuild('APP', 'masked-1');
    const send = stepOf('send', own);
    await t.put(`/api/v1/steps/${send.id}/note`, { text: 'Seen.' }, w.tester);
    expect(
      (await t.post(`/api/v1/steps/${send.id}/replies`, { text: 'Thank you.' }, w.owner)).status,
    ).toBe(201);
    const asTester = buildViewSchema.parse(
      await (await t.get(`/api/v1/builds/${own.build.id}`, w.tester)).json(),
    );
    expect(asTester.build.testers).toEqual([w.ids.tester]);
    for (const ref of [
      asTester.build.createdBy,
      asTester.build.updatedBy,
      asTester.build.postedBy,
    ]) {
      expect(ref).toEqual({ kind: 'user' });
    }
    const reply = asTester.features[0]!.steps.find((entry) => entry.step.id === send.id)!
      .replies[0]!;
    expect(reply.by).toEqual({ kind: 'user' });
    expect(JSON.stringify(asTester)).not.toContain(w.ids.owner);
    // Not asked: the list is empty.
    await t.put(`/api/v1/builds/${own.build.id}/testers`, { testers: [w.ids.member] }, w.owner);
    const notAsked = buildViewSchema.parse(
      await (await t.get(`/api/v1/builds/${own.build.id}`, w.tester)).json(),
    );
    expect(notAsked.build.testers).toEqual([]);
    expect(JSON.stringify(notAsked)).not.toContain(w.ids.member);
    // The list of builds is the same.
    const list = (await (
      await t.get('/api/v1/workspaces/acme/projects/APP/builds', w.tester)
    ).json()) as { items: { id: string; testers: string[]; postedBy: unknown }[] };
    const listed = list.items.find((item) => item.id === own.build.id)!;
    expect(listed.testers).toEqual([]);
    expect(listed.postedBy).toEqual({ kind: 'user' });
    expect(JSON.stringify(list)).not.toContain(w.ids.owner);
    // A Member reads every ref and every tester.
    const asMember = buildViewSchema.parse(
      await (await t.get(`/api/v1/builds/${own.build.id}`, w.member)).json(),
    );
    expect(asMember.build.testers).toEqual([w.ids.member]);
    expect(asMember.build.postedBy).toEqual({ kind: 'user', id: w.ids.owner });
  });

  it('a Tester’s stream carries a change of testers without who made it, and no feedback.read', async () => {
    const own = await ownBuild('APP', 'stream-1');
    const stream = await openStream(t, 'acme', w.tester);
    try {
      await t.put(`/api/v1/builds/${own.build.id}/testers`, { testers: [w.ids.owner] }, w.owner);
      const changed = JSON.parse((await stream.nextMessage()).data!) as {
        type: string;
        actor: Record<string, unknown>;
      };
      expect(changed.type).toBe('build.testers_changed');
      expect(changed.actor).toEqual({ kind: 'user' });
      await t.put(`/api/v1/steps/${stepOf('open', own).id}/note`, { text: 'A.' }, w.owner);
      expect(
        (await t.post(`/api/v1/builds/${own.build.id}/feedback/read`, {}, w.owner)).status,
      ).toBe(200);
      // The next message the Tester gets is the archive, not the read.
      await t.post(`/api/v1/builds/${own.build.id}/archive`, {}, w.owner);
      const next = JSON.parse((await stream.nextMessage()).data!) as { type: string };
      expect(next.type).toBe('build.archived');
    } finally {
      await stream.close();
    }
  });

  it('the list of builds gives the archived ones too with ?archived=true, to a Tester as well', async () => {
    const own = await ownBuild('APP', 'gone-1');
    expect((await t.post(`/api/v1/builds/${own.build.id}/archive`, {}, w.owner)).status).toBe(200);
    const keys = async (query: string, as: World['owner']) =>
      (
        (await (await t.get(`/api/v1/workspaces/acme/projects/APP/builds${query}`, as)).json()) as {
          items: { key: string; archivedAt: string | null }[];
        }
      ).items.map((item) => item.key);
    expect(await keys('', w.member)).not.toContain('gone-1');
    expect(await keys('?archived=true', w.member)).toContain('gone-1');
    expect(await keys('?archived=true', w.tester)).toContain('gone-1');
  });
});
