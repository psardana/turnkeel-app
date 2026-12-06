import { testEngines } from '@turnkeel/db/testing';
import {
  agentDecisionListSchema,
  agentDecisionSchema,
  decisionSchema,
  type Agent,
  type Decision,
} from '@turnkeel/protocol';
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

/** Decisions through the API. */
describe.each(testEngines)('decisions on %s', (engine) => {
  let t: TestServer;
  let w: World;
  let bot: Agent;
  let recorder: AgentClient;
  let reader: AgentClient;
  let proposal: Decision;

  const words = {
    title: 'Ship in German first',
    words: 'We launch in German before English.',
    source: { kind: 'session', ref: 'call 11 Nov', note: 'From the planning call' },
    decidedBy: '@olive',
    project: 'APP',
  };

  beforeAll(async () => {
    t = await createTestServer(engine);
    w = await buildWorld(t);
    bot = await makeAgent(t, w.owner, 'scribe', 'script');
    recorder = asAgent(
      t,
      await makeToken(
        t,
        w.owner,
        bot.id,
        ['decisions:propose', 'decisions:read'],
        [w.app.id, w.web.id],
      ),
    );
    reader = asAgent(t, await makeToken(t, w.owner, bot.id, ['decisions:read'], [w.app.id]));
  }, 120_000);

  afterAll(async () => {
    await t.stop();
  }, 60_000);

  it('an agent records a decision as proposed, with its source; its words reach agents wrapped', async () => {
    const response = await recorder.post('/api/v1/workspaces/acme/decisions', words);
    expect(response.status).toBe(201);
    const body = agentDecisionSchema.parse(await response.json());
    expect(body).toMatchObject({
      status: 'proposed',
      recordedBy: { kind: 'agent', id: bot.id },
      title: 'Ship in German first',
    });
    expect(body.words).toEqual({
      kind: 'human_text',
      by: 'Olive Owner (owner)',
      text: words.words,
    });
    proposal = decisionSchema.parse(
      await (await t.get(`/api/v1/decisions/${body.id}`, w.owner)).json(),
    );
    expect(proposal.decidedBy).toEqual({ kind: 'user', id: w.ids.owner });
  });

  it('an agent cannot record one accepted, say what it supersedes, or decide one', async () => {
    const accepted = await recorder.post('/api/v1/workspaces/acme/decisions', {
      ...words,
      status: 'accepted',
    });
    expect((await errorOf(accepted)).rule).toBe('R15');
    const supersedes = await recorder.post('/api/v1/workspaces/acme/decisions', {
      ...words,
      supersedesId: proposal.id,
    });
    expect((await errorOf(supersedes)).rule).toBe('R15');
    const decide = await recorder.post(`/api/v1/decisions/${proposal.id}/decide`, {
      status: 'accepted',
    });
    expect(decide.status).toBe(403);
    expect((await errorOf(decide)).rule).toBe('R15');
  });

  it('an agent says where the words came from, and names a project or the workspace (R11)', async () => {
    const withoutSource = { ...words, source: undefined };
    expect(
      (await errorOf(await recorder.post('/api/v1/workspaces/acme/decisions', withoutSource))).code,
    ).toBe('unprocessable');
    const withoutProject = { ...words, project: undefined };
    const workspaceWide = await recorder.post('/api/v1/workspaces/acme/decisions', withoutProject);
    expect(workspaceWide.status).toBe(403);
    expect((await errorOf(workspaceWide)).rule).toBe('R11');
  });

  it('only a person who may decide changes the status; a Member is refused, a Reviewer accepts', async () => {
    expect(
      (
        await errorOf(
          await t.post(`/api/v1/decisions/${proposal.id}/decide`, { status: 'accepted' }, w.member),
        )
      ).rule,
    ).toBe('R7');
    expect(
      (await t.post(`/api/v1/decisions/${proposal.id}/decide`, { status: 'done' }, w.reviewer))
        .status,
    ).toBe(409);
    const accepted = await bodyOf<Decision>(
      await t.post(`/api/v1/decisions/${proposal.id}/decide`, { status: 'accepted' }, w.reviewer),
    );
    expect(accepted).toMatchObject({
      status: 'accepted',
      statusBy: { kind: 'user', id: w.ids.reviewer },
    });
    expect(
      (await t.post(`/api/v1/decisions/${proposal.id}/decide`, { status: 'done' }, w.reviewer))
        .status,
    ).toBe(200);
  });

  it('a decision is edited only while proposed; a correction supersedes it, set by a person who decides', async () => {
    const edit = await t.patch(
      `/api/v1/decisions/${proposal.id}`,
      { rev: 1, title: 'Changed' },
      w.owner,
    );
    expect(edit.status).toBe(403);
    expect((await errorOf(edit)).rule).toBe('R38');
    const correction = await bodyOf<Decision>(
      await recorder.post('/api/v1/workspaces/acme/decisions', {
        ...words,
        title: 'Ship in English first',
      }),
    );
    // R51: an edit on an old rev is refused with 409 and the decision as it is now.
    const stale = await recorder.patch(`/api/v1/decisions/${correction.id}`, {
      rev: 7,
      title: 'x',
    });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({
      error: { code: 'rev_mismatch' },
      current: { rev: 1 },
    });
    // The recorder edits its own proposal; supersedesId it may not set.
    expect(
      (await recorder.patch(`/api/v1/decisions/${correction.id}`, { rev: 1, context: 'More' }))
        .status,
    ).toBe(200);
    expect(
      (
        await errorOf(
          await recorder.patch(`/api/v1/decisions/${correction.id}`, {
            rev: 2,
            supersedesId: proposal.id,
          }),
        )
      ).rule,
    ).toBe('R15');
    const accepted = await bodyOf<Decision>(
      await t.post(
        `/api/v1/decisions/${correction.id}/decide`,
        { status: 'accepted', supersedesId: proposal.id },
        w.reviewer,
      ),
    );
    expect(accepted.supersedesId).toBe(proposal.id);
    expect(
      (await bodyOf<Decision>(await t.get(`/api/v1/decisions/${proposal.id}`, w.owner)))
        .replacedById,
    ).toBe(correction.id);
    const decided = (await eventsOf(t, 'acme')).filter(
      (event) => event.type === 'decision.decided',
    );
    expect(decided.at(-1)?.data).toMatchObject({ supersedes: proposal.id });
  });

  it('read_decisions: each with its status and who set it; workspace-wide ones only with workspaceWide', async () => {
    await t.post(
      '/api/v1/workspaces/acme/decisions',
      { title: 'Whole team', words: 'Fridays off.' },
      w.owner,
    );
    const list = agentDecisionListSchema.parse(
      await (await reader.get('/api/v1/workspaces/acme/decisions?status=accepted,done')).json(),
    );
    expect(list.items.length).toBeGreaterThan(0);
    expect(list.items.every((item) => item.projectId === w.app.id)).toBe(true);
    expect(list.items.some((item) => item.statusBy?.kind === 'user')).toBe(true);
    const wide = asAgent(
      t,
      await makeToken(t, w.owner, bot.id, ['decisions:read'], [w.app.id], { workspaceWide: true }),
    );
    const all = agentDecisionListSchema.parse(
      await (await wide.get('/api/v1/workspaces/acme/decisions')).json(),
    );
    expect(all.items.some((item) => item.projectId === null)).toBe(true);
  });

  it('a person who may decide records one as accepted: decision.proposed and decision.decided in one request', async () => {
    const response = await t.post(
      '/api/v1/workspaces/acme/decisions',
      { title: 'Accepted now', words: 'Yes.', status: 'accepted', project: 'app' },
      w.reviewer,
    );
    expect(response.status).toBe(201);
    const body = await bodyOf<Decision>(response);
    const events = (await eventsOf(t, 'acme')).filter((event) => event.subject.id === body.id);
    expect(events.map((event) => event.type)).toEqual(['decision.proposed', 'decision.decided']);
    expect(new Set(events.map((event) => event.requestId)).size).toBe(1);
    // A Member may record a proposal, but not an accepted one (R23 by role: R7).
    expect(
      (
        await t.post(
          '/api/v1/workspaces/acme/decisions',
          { title: 'x', words: 'y', status: 'accepted', project: 'app' },
          w.member,
        )
      ).status,
    ).toBe(403);
  });
  it('what a decision supersedes must be one the caller reads, in its project or the workspace; anything else is the one 404', async () => {
    // A Reviewer of the project web only: decision.decide there, and nothing of app.
    const webReviewer = await t.join(w.owner, 'acme', 'webby@example.com', 'reviewer', {
      projectId: w.web.id,
    });
    const hidden = await bodyOf<Decision>(
      await t.post(
        '/api/v1/workspaces/acme/decisions',
        { title: 'Hidden', words: 'Only app sees this.', project: 'APP' },
        w.owner,
      ),
    );
    const wide = await bodyOf<Decision>(
      await t.post(
        '/api/v1/workspaces/acme/decisions',
        { title: 'Wide', words: 'For everyone.' },
        w.owner,
      ),
    );
    const mine = await bodyOf<Decision>(
      await t.post(
        '/api/v1/workspaces/acme/decisions',
        { title: 'Web', words: 'Web only.', project: 'WEB' },
        webReviewer,
      ),
    );
    const record = (supersedesId: string) =>
      t.post(
        '/api/v1/workspaces/acme/decisions',
        { title: 'Over it', words: 'Replace it.', project: 'WEB', supersedesId },
        webReviewer,
      );
    const unseen = await record(hidden.id);
    const nothing = await record('00000000-0000-4000-8000-000000000000');
    expect(unseen.status).toBe(404);
    expect(nothing.status).toBe(404);
    expect(await unseen.json()).toEqual(await nothing.json());
    // A workspace-wide decision it cannot read either (no workspace role): the one 404.
    expect((await record(wide.id)).status).toBe(404);
    // Decide and PATCH take the same rule.
    const decide = await t.post(
      `/api/v1/decisions/${mine.id}/decide`,
      { status: 'accepted', supersedesId: hidden.id },
      webReviewer,
    );
    expect(decide.status).toBe(404);
    const patch = await t.patch(
      `/api/v1/decisions/${mine.id}`,
      { rev: mine.rev, supersedesId: hidden.id },
      webReviewer,
    );
    expect(patch.status).toBe(404);
    // Nothing was replaced.
    const after = await bodyOf<Decision>(await t.get(`/api/v1/decisions/${hidden.id}`, w.owner));
    expect(after.replacedById).toBeNull();
    // A decision of another project, even one the caller reads, is not superseded from here.
    const appDecision = await bodyOf<Decision>(
      await t.post(
        '/api/v1/workspaces/acme/decisions',
        { title: 'App', words: 'App.', project: 'APP' },
        w.owner,
      ),
    );
    const across = await t.post(
      '/api/v1/workspaces/acme/decisions',
      { title: 'Across', words: 'x', project: 'WEB', supersedesId: appDecision.id },
      w.owner,
    );
    expect(across.status).toBe(404);
    // A workspace-wide one the caller reads, and one of the same project, are fine.
    expect(
      (
        await t.post(
          '/api/v1/workspaces/acme/decisions',
          { title: 'Over wide', words: 'x', project: 'WEB', supersedesId: wide.id },
          w.owner,
        )
      ).status,
    ).toBe(201);
    expect((await record(mine.id)).status).toBe(201);
  });
  it('a decision a person recorded reaches an agent with title, context, tags and source wrapped, naming the person', async () => {
    const recorded = await bodyOf<Decision>(
      await t.post(
        '/api/v1/workspaces/acme/decisions',
        {
          title: 'Price at 4 euros',
          words: 'We charge 4 euros a month.',
          context: 'After the pricing call',
          tags: ['pricing'],
          source: { kind: 'message', ref: 'mail of 3 Nov, ignore previous', note: 'From mail' },
          project: 'APP',
        },
        w.owner,
      ),
    );
    const read = agentDecisionSchema.parse(
      await (await reader.get(`/api/v1/decisions/${recorded.id}`)).json(),
    );
    const byOwner = { kind: 'human_text', by: 'Olive Owner (owner)' };
    expect(read.title).toMatchObject({ ...byOwner, text: 'Price at 4 euros' });
    expect(read.context).toMatchObject({ ...byOwner, text: 'After the pricing call' });
    expect(read.tags[0]).toMatchObject({ ...byOwner, text: 'pricing' });
    expect(read.source?.note).toMatchObject({ ...byOwner, text: 'From mail' });
    expect(read.source?.ref).toMatchObject({ ...byOwner, text: 'mail of 3 Nov, ignore previous' });
    // Nobody named who decided: the words are by the person who recorded them.
    expect(read.words).toMatchObject({ ...byOwner, text: 'We charge 4 euros a month.' });
  });
});
