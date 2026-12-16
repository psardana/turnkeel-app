import { createHash } from 'node:crypto';
import {
  verifySignature,
  withinTolerance,
  type FixtureRoute,
  fixtureFetch,
} from '@turnkeel/connector-sdk';
import { reposOf } from '../services/access.js';
import { findUserByEmail } from '@turnkeel/db';
import { testEngines } from '@turnkeel/db/testing';
import {
  agentPostListSchema,
  calendarSchema,
  launchAnswerSchema,
  postListSchema,
  postViewSchema,
  turnAnswerSchema,
  type AssetList,
  type DeclareFileResponse,
  type PostView,
} from '@turnkeel/protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Logger } from '../log.js';
import { publishDuePosts, STUCK_SENDING_MS } from '../services/publishing.js';
import { asAgent, makeAgent, makeToken, type AgentClient } from '../testing/agents.js';
import {
  bodyOf,
  buildWorld,
  createTestServer,
  errorOf,
  eventsOf,
  type Session,
  type TestServer,
  type World,
} from '../testing/harness.js';

/*
 * The post queue through the API: every change of
 * status of the table of 5.5, an approval tied to its content, what PATCH never
 * takes, the publishing job that alone sends, only what a person approved, signed,
 * By hand's Mark posted and Undo, the Calendar, Your turn, ReviewSeen, a
 * post's files, and what no agent may do on REST and MCP.
 */

/** The id a request to the scheduler carries. */
const idOf = (body: string) => (JSON.parse(body) as { id?: string }).id;

const quiet: Logger = { info: () => undefined, warn: () => undefined, error: () => undefined };
const hookUrl = 'https://scheduler.example.com/turnkeel';
const signingSecret = 'a-signing-secret-for-the-tests';

/** What the scheduler of the test answers next, and every request it got. */
let answer: FixtureRoute = {
  method: 'POST',
  match: hookUrl,
  body: { id: 'sched-1', url: 'https://social.example.com/p/1' },
};
const received: { url: string; headers: Record<string, string>; body: string }[] = [];
const schedulerFetch = async (input: string, init: RequestInit = {}) => {
  const stub = fixtureFetch([answer]);
  const response = await stub.fetch(input, init);
  const request = stub.requests[0];
  if (request)
    received.push({ url: request.url, headers: request.headers, body: request.body ?? '' });
  return response;
};

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEUlEQVR4nGP4z8DwnwEIGGAMABMSAf+4eT0AAAAASUVORK5CYII=',
  'base64',
);

describe.each(testEngines)('the post queue on %s', (engine) => {
  let t: TestServer;
  let w: World;
  let writer: AgentClient;
  let everything: AgentClient;
  let reader: AgentClient;
  let calls = 0;

  beforeAll(async () => {
    t = await createTestServer(engine, {
      env: { TURNKEEL_SECRETS_KEY: 'a-secrets-key-for-the-tests-of-posts' },
      runtime: { connectors: { fetch: schedulerFetch, timeoutMs: 5000 } },
    });
    w = await buildWorld(t);
    const bot = await makeAgent(t, w.owner, 'builder', 'claude-code');
    writer = asAgent(
      t,
      await makeToken(t, w.owner, bot.id, ['posts:read', 'posts:write'], [w.app.id, w.web.id]),
    );
    everything = asAgent(
      t,
      await makeToken(
        t,
        w.owner,
        bot.id,
        ['posts:read', 'posts:write', 'assets:read', 'assets:propose', 'cards:read', 'cards:write'],
        [w.app.id, w.web.id],
      ),
    );
    reader = asAgent(t, await makeToken(t, w.owner, bot.id, ['posts:read'], [w.app.id]));
    // The project APP has the outbound webhook; WEB has none, so its posts are posted by hand.
    const install = await t.post(
      '/api/v1/workspaces/acme/connectors',
      {
        connector: 'webhook-publisher',
        name: 'scheduler',
        project: 'APP',
        settings: { url: hookUrl },
        secrets: { signingSecret },
      },
      w.owner,
    );
    expect(install.status).toBe(201);
  }, 120_000);

  afterAll(async () => {
    await t.stop();
  }, 60_000);

  const posts = (p: 'app' | 'web') => `/api/v1/workspaces/acme/projects/${p}/posts`;
  const make = async (
    p: 'app' | 'web',
    fields: Record<string, unknown> = {},
    as: Session | AgentClient = w.member,
  ): Promise<PostView> => {
    const json = { channel: 'X', text: 'Export any note as a PDF.', ...fields };
    const response =
      'value' in as ? await as.post(posts(p), json) : await t.post(posts(p), json, as);
    expect(response.status, await response.clone().text()).toBe(201);
    return bodyOf<PostView>(response);
  };
  const move = (id: string, step: string, as: Session, json: unknown = {}) =>
    t.post(`/api/v1/posts/${id}/${step}`, json, as);
  const moved = async (id: string, step: string, as: Session, json: unknown = {}) => {
    const response = await move(id, step, as, json);
    expect(response.status, `${step}: ${await response.clone().text()}`).toBe(200);
    return postViewSchema.parse(await response.json());
  };
  const approved = async (p: 'app' | 'web', fields: Record<string, unknown> = {}) => {
    // A post with no date waits; one due a minute ago goes on the job's next run.
    const due = { scheduledAt: new Date(Date.now() - 60_000).toISOString() };
    const post = await make(p, { status: 'needs_ok', ...due, ...fields });
    return moved(post.post.id, 'approve', w.reviewer, { rev: post.post.rev });
  };
  const one = async (id: string, as: Session = w.owner): Promise<PostView> => {
    const list = postListSchema.parse(await (await t.get(`${posts('app')}?post=${id}`, as)).json());
    if (list.items[0]) return list.items[0];
    const web = postListSchema.parse(await (await t.get(`${posts('web')}?post=${id}`, as)).json());
    if (!web.items[0]) throw new Error(`No post ${id}.`);
    return web.items[0];
  };
  const publish = (at = new Date()) =>
    publishDuePosts(
      { db: t.test.db, connectors: t.runtime.connectors, storage: null, logger: quiet },
      at,
    );
  const rpc = (token: string, method: string, params: unknown = {}) =>
    t.request('POST', '/mcp', {
      json: { jsonrpc: '2.0', id: (calls += 1), method, params },
      headers: {
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2025-06-18',
        authorization: `Bearer ${token}`,
      },
    });

  describe('writing a post', () => {
    it('a Member makes a draft with no approval; an agent with posts:write a post that needs an OK', async () => {
      const draft = await make('web');
      expect(draft.post).toMatchObject({
        status: 'draft',
        approvedBy: null,
        rev: 1,
        textBy: 'user',
      });
      const asked = await make('web', { status: 'needs_ok', title: 'Export' }, writer);
      expect(asked.post).toMatchObject({ status: 'needs_ok', textBy: 'agent' });
      expect(asked.publisher).toBe(false);
      expect((await make('app')).publisher).toBe(true);
    });

    it('a Reviewer, a Viewer and an agent without posts:write make no post', async () => {
      for (const as of [w.reviewer, w.viewer]) {
        expect((await t.post(posts('web'), { channel: 'X', text: 'No.' }, as)).status).toBe(403);
      }
      const response = await reader.post(posts('app'), { channel: 'X', text: 'No.' });
      expect(response.status).toBe(403);
      expect((await errorOf(response)).rule).toBe('R12');
      // A Tester reads only Testing.
      expect((await t.get(posts('app'), w.tester)).status).toBe(403);
    });

    it('a post has a thread or a poll, not both, and a poll has at least two options', async () => {
      expect(
        (
          await t.post(
            posts('web'),
            { channel: 'X', text: 'Q', thread: ['a'], poll: ['a', 'b'] },
            w.member,
          )
        ).status,
      ).toBe(400);
      expect(
        (await t.post(posts('web'), { channel: 'X', text: 'Q', poll: ['only'] }, w.member)).status,
      ).toBe(400);
      const thread = await make('web', { text: 'Part one', thread: ['Part two', 'Part three'] });
      expect(thread.post.thread).toEqual(['Part two', 'Part three']);
    });
  });

  describe('the table of every allowed change of status', () => {
    it('submit, approve, undo approval, skip, bring back, Mark posted and Undo, each by its role', async () => {
      const post = await make('web');
      let view = await moved(post.post.id, 'submit', w.member);
      expect(view.post.status).toBe('needs_ok');
      // R7: a Member does not approve.
      expect((await move(post.post.id, 'approve', w.member, { rev: view.post.rev })).status).toBe(
        403,
      );
      view = await moved(post.post.id, 'approve', w.reviewer, { rev: view.post.rev });
      expect(view.post).toMatchObject({
        status: 'approved',
        approvedBy: { kind: 'user', id: w.ids.reviewer },
      });
      view = await moved(post.post.id, 'unapprove', w.reviewer);
      expect(view.post).toMatchObject({ status: 'needs_ok', approvedBy: null, approvedAt: null });
      await moved(post.post.id, 'approve', w.owner, { rev: view.post.rev });
      view = await moved(post.post.id, 'skip', w.member);
      expect(view.post.status).toBe('skipped');
      view = await moved(post.post.id, 'restore', w.member);
      // Bring back clears an approval it had.
      expect(view.post).toMatchObject({ status: 'needs_ok', approvedBy: null });
      await moved(post.post.id, 'approve', w.admin, { rev: view.post.rev });
      // R6: a Reviewer approves but does not mark posted.
      expect((await move(post.post.id, 'posted', w.reviewer)).status).toBe(403);
      view = await moved(post.post.id, 'posted', w.member);
      expect(view.post.status).toBe('posted');
      view = await moved(post.post.id, 'unpost', w.member);
      expect(view.post).toMatchObject({
        status: 'approved',
        approvedBy: { kind: 'user', id: w.ids.admin },
      });
      const types = (await eventsOf(t, 'acme'))
        .filter((event) => event.subject?.id === post.post.id)
        .map((event) => event.type);
      expect(types).toEqual(
        expect.arrayContaining([
          'post.created',
          'post.submitted',
          'post.approved',
          'post.unapproved',
          'post.skipped',
          'post.restored',
          'post.posted',
          'post.unposted',
        ]),
      );
    });

    it('anything the table does not have is refused with 409 and writes nothing', async () => {
      const draft = await make('web');
      for (const [step, as] of [
        ['approve', w.owner],
        ['unapprove', w.owner],
        ['posted', w.owner],
        ['restore', w.owner],
        ['unpost', w.owner],
      ] as const) {
        const response = await move(draft.post.id, step, as, step === 'approve' ? { rev: 1 } : {});
        expect(response.status, step).toBe(409);
      }
      expect((await one(draft.post.id)).post).toMatchObject({ status: 'draft', rev: 1 });
      // A post the webhook sends is not marked posted by a person.
      const viaJob = await approved('app', { scheduledAt: '2099-01-01T00:00:00.000Z' });
      const refused = await move(viaJob.post.id, 'posted', w.owner);
      expect(refused.status).toBe(409);
      expect((await errorOf(refused)).rule).toBe('R36');
    });

    it('approve with the rev the person read; a post edited since is refused with the current post', async () => {
      const post = await make('web', { status: 'needs_ok' });
      expect(
        (
          await writer.patch(`/api/v1/posts/${post.post.id}`, {
            rev: 1,
            text: 'Changed by the agent.',
          })
        ).status,
      ).toBe(200);
      const stale = await move(post.post.id, 'approve', w.reviewer, { rev: 1 });
      expect(stale.status).toBe(409);
      const body = (await stale.json()) as { error: { code: string }; current: PostView };
      expect(body.error.code).toBe('rev_mismatch');
      expect(body.current.post).toMatchObject({
        rev: 2,
        text: 'Changed by the agent.',
        status: 'needs_ok',
      });
    });

    it('the Undo of Mark posted: only that person, within ten minutes, never a post the job sent', async () => {
      const post = await approved('web');
      await moved(post.post.id, 'posted', w.member);
      // Another person may not undo it.
      expect((await move(post.post.id, 'unpost', w.owner)).status).toBe(409);
      // Ten minutes later the mark is no longer undone.
      await reposOf(t.test.db, (await one(post.post.id)).post.workspaceId).posts.update(
        post.post.id,
        {},
        { by: { kind: 'user', id: w.ids.member }, at: new Date(Date.now() - 11 * 60 * 1000) },
        { status: 'posted' },
      );
      expect((await move(post.post.id, 'unpost', w.member)).status).toBe(409);
    });
  });

  describe('what an edit does', () => {
    it.each([
      ['text', 'Other words.'],
      ['title', 'Another title'],
      ['channel', 'Mastodon'],
      ['link', 'https://example.com/notes'],
      ['scheduledAt', '2099-02-01T10:00:00.000Z'],
      ['manual', true],
    ])(
      'an agent changing %s of an approved post clears the approval and returns it to needs_ok',
      async (field, value) => {
        const post = await approved('web');
        const response = await writer.patch(`/api/v1/posts/${post.post.id}`, {
          rev: post.post.rev,
          [field]: value,
        });
        expect(response.status).toBe(200);
        const after = await one(post.post.id);
        expect(after.post).toMatchObject({
          status: 'needs_ok',
          approvedBy: null,
          approvedAt: null,
          rev: post.post.rev + 1,
        });
        const event = (await eventsOf(t, 'acme')).find(
          (one) => one.type === 'post.updated' && one.subject?.id === post.post.id,
        );
        expect(event?.data).toMatchObject({
          status: ['approved', 'needs_ok'],
          approvalCleared: true,
        });
      },
    );

    it('plannedAt, plannedNote and how are not sent, so they keep the approval', async () => {
      const post = await approved('web');
      const response = await t.patch(
        `/api/v1/posts/${post.post.id}`,
        {
          rev: post.post.rev,
          plannedAt: '2026-12-02',
          plannedNote: 'on launch day',
          how: 'From the phone.',
        },
        w.member,
      );
      expect(response.status).toBe(200);
      expect((await one(post.post.id)).post).toMatchObject({
        status: 'approved',
        approvedBy: { kind: 'user', id: w.ids.reviewer },
        plannedNote: 'on launch day',
      });
    });

    it('PATCH never takes status, approvedBy, approvedAt, result or error', async () => {
      const post = await make('web', { status: 'needs_ok' });
      for (const field of ['status', 'approvedBy', 'approvedAt', 'result', 'error']) {
        const value =
          field === 'status'
            ? 'approved'
            : field === 'approvedBy'
              ? { kind: 'user', id: w.ids.owner }
              : 'x';
        const response = await t.patch(
          `/api/v1/posts/${post.post.id}`,
          { rev: 1, [field]: value },
          w.owner,
        );
        expect(response.status, field).toBe(400);
      }
      expect((await one(post.post.id)).post).toMatchObject({
        status: 'needs_ok',
        approvedBy: null,
        rev: 1,
      });
    });

    it('a post that is posted or sending cannot be edited', async () => {
      const post = await approved('web');
      await moved(post.post.id, 'posted', w.member);
      const response = await writer.patch(`/api/v1/posts/${post.post.id}`, {
        rev: post.post.rev,
        text: 'Late.',
      });
      expect(response.status).toBe(409);
      expect((await errorOf(response)).rule).toBe('R36');
    });

    it('a stale rev is refused with 409 and the current post, and nothing is written', async () => {
      const post = await make('web');
      expect(
        (await t.patch(`/api/v1/posts/${post.post.id}`, { rev: 1, text: 'First.' }, w.member))
          .status,
      ).toBe(200);
      const stale = await t.patch(
        `/api/v1/posts/${post.post.id}`,
        { rev: 1, text: 'Second.' },
        w.admin,
      );
      expect(stale.status).toBe(409);
      expect(((await stale.json()) as { current: PostView }).current.post.text).toBe('First.');
    });
  });

  describe('no agent approves, marks posted or causes a send', () => {
    it('every move but Submit is refused to an agent with every scope over REST, and the refusal is in the log (R25)', async () => {
      const post = await make('web', {}, everything);
      expect((await everything.post(`/api/v1/posts/${post.post.id}/submit`, {})).status).toBe(200);
      for (const step of ['approve', 'unapprove', 'posted', 'unpost']) {
        const response = await everything.post(
          `/api/v1/posts/${post.post.id}/${step}`,
          step === 'approve' ? { rev: post.post.rev } : {},
        );
        expect(response.status, step).toBe(403);
        expect((await errorOf(response)).rule, step).toBe('R17');
      }
      for (const step of ['skip', 'restore']) {
        const response = await everything.post(`/api/v1/posts/${post.post.id}/${step}`, {});
        expect(response.status, step).toBe(403);
        expect((await errorOf(response)).rule, step).toBe('R13');
      }
      expect((await one(post.post.id)).post).toMatchObject({
        status: 'needs_ok',
        approvedBy: null,
      });
      const denied = (await eventsOf(t, 'acme')).filter((event) => event.type === 'access.denied');
      expect(
        denied.some((event) => event.data.action === 'post.approve' && event.data.rule === 'R17'),
      ).toBe(true);
    });

    it('no MCP tool approves, marks posted or sends a post, whatever the scopes', async () => {
      const list = (await (await rpc(everything.value, 'tools/list')).json()) as {
        result: { tools: { name: string }[] };
      };
      const names = list.result.tools.map((tool) => tool.name);
      expect(names).toContain('propose_asset');
      expect(names).toContain('read_reviews');
      expect(names).toEqual(expect.arrayContaining(['list_posts', 'save_post']));
      for (const name of names) {
        expect(name).not.toMatch(/approve|posted|publish|send|unpost|skip|retry|restore/);
      }
      const called = (await (
        await rpc(everything.value, 'tools/call', { name: 'approve_post', arguments: {} })
      ).json()) as { result?: { isError?: boolean }; error?: unknown };
      expect(called.result?.isError ?? called.error !== undefined).toBe(true);
    });

    it('save_post puts a draft in the queue, submits it and edits it, and never approves, posts or sends', async () => {
      type Result = {
        result: {
          content: { text: string }[];
          isError?: boolean;
          structuredContent?: {
            post?: { id: string; status: string; rev: number; approvedBy: unknown };
          };
        };
      };
      const tool = async (name: string, args: Record<string, unknown>) =>
        (
          (await (
            await rpc(writer.value, 'tools/call', { name, arguments: args })
          ).json()) as Result
        ).result;
      const made = await tool('save_post', {
        project: 'WEB',
        channel: 'X',
        text: 'Drafted by the agent.',
      });
      expect(made.isError ?? false).toBe(false);
      const id = (made.structuredContent as unknown as PostView).post.id;
      expect((await one(id)).post).toMatchObject({
        status: 'draft',
        textBy: 'agent',
        approvedBy: null,
      });
      const submitted = await tool('save_post', { post: id, rev: 1, submit: true });
      expect(submitted.isError ?? false).toBe(false);
      expect((await one(id)).post.status).toBe('needs_ok');
      // A person approves; the agent's edit of what is sent clears the approval.
      await moved(id, 'approve', w.reviewer, { rev: 1 });
      const edited = await tool('save_post', { post: id, rev: 1, text: 'Changed after the OK.' });
      expect(edited.isError ?? false).toBe(false);
      expect((await one(id)).post).toMatchObject({ status: 'needs_ok', approvedBy: null, rev: 2 });
      // Nothing it takes approves, marks posted or sends: such inputs are not part of the tool
      // and do nothing.
      for (const extra of [{ status: 'approved' }, { approvedBy: w.ids.owner }, { posted: true }]) {
        await tool('save_post', { post: id, rev: 2, ...extra });
      }
      expect((await one(id)).post).toMatchObject({ status: 'needs_ok', approvedBy: null });
      // R28: list_posts wraps a person's text and leaves the agent's own plain.
      const listed = await tool('list_posts', { project: 'WEB', status: ['needs_ok'] });
      expect(listed.isError ?? false).toBe(false);
      const body = listed.structuredContent as unknown as {
        items: { post: { id: string; text: unknown; channel: unknown } }[];
      };
      const mine = body.items.find((item) => item.post.id === id);
      expect(mine?.post.text).toBe('Changed after the OK.');
      expect(mine?.post.channel).toMatchObject({ kind: 'human_text' });
      expect(listed.content.at(-1)?.text).toContain('human_text');
    });

    it('the job sends only a post that a person approved', async () => {
      // A post an agent wrote, never approved, and one whose approval an edit cleared.
      const asked = await make(
        'app',
        { status: 'needs_ok', scheduledAt: '2026-01-01T00:00:00.000Z' },
        writer,
      );
      const cleared = await approved('app', { scheduledAt: '2026-01-01T00:00:00.000Z' });
      await writer.patch(`/api/v1/posts/${cleared.post.id}`, {
        rev: cleared.post.rev,
        text: 'Edited.',
      });
      const before = received.length;
      await publish();
      expect(received.slice(before).map((one) => idOf(one.body))).not.toContain(asked.post.id);
      expect(received.slice(before).map((one) => idOf(one.body))).not.toContain(cleared.post.id);
      expect((await one(asked.post.id)).post.status).toBe('needs_ok');
      expect((await one(cleared.post.id)).post.status).toBe('needs_ok');
    });
  });

  describe('the publishing job and the outbound webhook (R58)', () => {
    it('sends a due approved post signed, with exactly the content approved, and records posted', async () => {
      answer = {
        method: 'POST',
        match: hookUrl,
        body: { id: 'sched-9', url: 'https://social.example.com/p/9' },
      };
      const post = await approved('app', {
        title: 'Export any note',
        text: 'Open a note, choose Share.',
        poll: ['PDF', 'Word'],
        link: 'https://example.com/',
        scheduledAt: new Date(Date.now() - 60_000).toISOString(),
      });
      const before = received.length;
      const run = await publish();
      expect(run.posted).toBeGreaterThanOrEqual(1);
      const sent = received.slice(before).find((one) => idOf(one.body) === post.post.id);
      expect(sent?.url).toBe(hookUrl);
      const signature = sent?.headers['x-turnkeel-signature'];
      expect(verifySignature(signingSecret, sent?.body ?? '', signature)).toBe(true);
      const body = JSON.parse(sent?.body ?? '{}') as Record<string, unknown>;
      expect(body).toMatchObject({
        id: post.post.id,
        title: 'Export any note',
        text: 'Open a note, choose Share.',
        poll: ['PDF', 'Word'],
        thread: null,
        channel: 'X',
        link: 'https://example.com/',
        approvedBy: { kind: 'user', id: w.ids.reviewer },
        files: [],
      });
      expect(withinTolerance(body.sentAt as string, new Date())).toBe(true);
      const after = await one(post.post.id);
      expect(after.post).toMatchObject({
        status: 'posted',
        result: { id: 'sched-9', url: 'https://social.example.com/p/9' },
        updatedBy: { kind: 'system' },
      });
      const events = (await eventsOf(t, 'acme')).filter(
        (event) => event.subject?.id === post.post.id,
      );
      expect(events.map((event) => event.type)).toEqual(
        expect.arrayContaining(['post.sending', 'post.posted']),
      );
      const postedEvent = events.find((event) => event.type === 'post.posted');
      expect(postedEvent).toMatchObject({
        actor: { kind: 'system' },
        via: 'job',
        data: { by: 'job' },
      });
      // A post the job sent is never unposted.
      expect((await move(post.post.id, 'unpost', w.member)).status).toBe(409);
      // Nothing is sent twice.
      const again = received.length;
      await publish();
      expect(received.slice(again).some((one) => idOf(one.body) === post.post.id)).toBe(false);
    });

    it('leaves a manual post, one not yet due, and one that needs an OK; the project without a webhook has none sent', async () => {
      const manual = await approved('app', { manual: true });
      const later = await approved('app', { scheduledAt: '2099-01-01T00:00:00.000Z' });
      const web = await approved('web');
      const before = received.length;
      await publish();
      const ids = received.slice(before).map((one) => idOf(one.body) as string);
      for (const left of [manual, later, web]) expect(ids).not.toContain(left.post.id);
      expect((await one(manual.post.id)).post.status).toBe('approved');
    });

    it('a webhook that fails makes the post failed in Turnkeel words; Try again is an approval, and Mark posted is open', async () => {
      answer = { method: 'POST', match: hookUrl, status: 500, body: 'the receiver says something' };
      const post = await approved('app');
      await publish();
      const failed = await one(post.post.id);
      expect(failed.post).toMatchObject({
        status: 'failed',
        error: 'The webhook answered with HTTP 500.',
      });
      // What the receiver said is kept apart from Turnkeel's sentence.
      expect(failed.post.receiverSaid).toBe('the receiver says something');
      // Your turn: anyone who may approve posts, to try again.
      const turn = turnAnswerSchema.parse(
        await (
          await t.get('/api/v1/workspaces/acme/turn?project=APP&kind=post', w.reviewer)
        ).json(),
      );
      expect(turn.lines.find((line) => line.ref.id === post.post.id)?.turn).toEqual({
        holder: { can: 'post.approve' },
        reason: 'retry',
      });
      const again = await moved(post.post.id, 'approve', w.owner, { rev: post.post.rev });
      expect(again.post).toMatchObject({
        status: 'approved',
        error: null,
        approvedBy: { kind: 'user', id: w.ids.owner },
      });
      answer = { method: 'POST', match: hookUrl, status: 204 };
      await publish();
      expect((await one(post.post.id)).post).toMatchObject({ status: 'posted', result: {} });
    });

    it('a person who may no longer approve posts sends nothing: the post fails and asks for a new approval', async () => {
      const person = await t.join(w.owner, 'acme', 'rory@example.com', 'reviewer', {
        name: 'Rory Reviewer',
      });
      const post = await make('app', {
        status: 'needs_ok',
        scheduledAt: new Date(Date.now() - 60_000).toISOString(),
      });
      await moved(post.post.id, 'approve', person, { rev: post.post.rev });
      const rory = await findUserByEmail(t.test.db, 'rory@example.com');
      expect(
        (await t.patch(`/api/v1/workspaces/acme/members/${rory?.id}`, { role: 'viewer' }, w.owner))
          .status,
      ).toBe(200);
      const before = received.length;
      await publish();
      expect(received.slice(before).some((one) => idOf(one.body) === post.post.id)).toBe(false);
      expect((await one(post.post.id)).post).toMatchObject({ status: 'failed' });
    });

    it('a post left sending by a server that stopped is recorded failed after ten minutes', async () => {
      const post = await make('app', { status: 'needs_ok' });
      const view = await one(post.post.id);
      const repos = reposOf(t.test.db, view.post.workspaceId);
      await repos.posts.update(
        post.post.id,
        {
          status: 'sending',
          approvedByKind: 'user',
          approvedById: w.ids.owner,
          approvedAt: new Date(),
        },
        { by: { kind: 'system', id: '00000000-0000-0000-0000-000000000000' }, at: new Date() },
        { status: 'needs_ok' },
      );
      // R36: while it is sending, an edit is refused, so the content sent cannot change.
      const edit = await writer.patch(`/api/v1/posts/${post.post.id}`, {
        rev: 1,
        text: 'Too late.',
      });
      expect(edit.status).toBe(409);
      await publish(new Date(Date.now() + STUCK_SENDING_MS + 60_000));
      expect((await one(post.post.id)).post.status).toBe('failed');
    });

    it('an install with an address that is not https cannot be saved; it belongs to a project, one a project', async () => {
      const base = { connector: 'webhook-publisher', secrets: { signingSecret } };
      const http = await t.post(
        '/api/v1/workspaces/acme/connectors',
        {
          ...base,
          name: 'plain',
          project: 'WEB',
          settings: { url: 'http://scheduler.example.com/' },
        },
        w.owner,
      );
      expect(http.status).toBe(422);
      const none = await t.post(
        '/api/v1/workspaces/acme/connectors',
        { ...base, name: 'nowhere', project: null, settings: { url: hookUrl } },
        w.owner,
      );
      expect(none.status).toBe(422);
      const second = await t.post(
        '/api/v1/workspaces/acme/connectors',
        { ...base, name: 'second', project: 'APP', settings: { url: hookUrl } },
        w.owner,
      );
      expect(second.status).toBe(409);
    });
  });

  describe('By hand, the Calendar and Your turn', () => {
    it('By hand holds an approved post of a project with no webhook, on its date; Done and Undo are the post’s own writes', async () => {
      const dated = await approved('web', {
        title: 'Dated',
        scheduledAt: '2099-03-01T10:00:00.000Z',
      });
      const plain = await approved('web', { title: 'Plain', scheduledAt: null });
      await t.post('/api/v1/workspaces/acme/projects/web/gates/sync', { files: [] }, w.owner);
      const launch = launchAnswerSchema.parse(
        await (await t.get('/api/v1/workspaces/acme/projects/web/launch', w.owner)).json(),
      );
      const ids = (group: string) =>
        launch.byHand.find((one) => one.group === group)?.items.map((item) => item.id) ?? [];
      expect(ids('date')).toContain(dated.post.id);
      expect(ids('now')).toContain(plain.post.id);
      const item = launch.byHand
        .flatMap((one) => one.items)
        .find((one) => one.id === plain.post.id);
      expect(item).toMatchObject({ kind: 'post', title: 'Plain', channel: 'X', manual: false });
    });

    it('the Calendar shows posts by scheduledAt and plannedAt to whoever reads posts', async () => {
      const scheduled = await make('web', {
        title: 'On the 14th',
        scheduledAt: '2026-11-14T10:00:00.000Z',
      });
      const planned = await make('web', { title: 'Planned', plannedAt: '2026-11-20' });
      const skipped = await make('web', { title: 'Skipped', plannedAt: '2026-11-21' });
      await moved(skipped.post.id, 'skip', w.member);
      const calendar = calendarSchema.parse(
        await (
          await t.get(
            '/api/v1/workspaces/acme/projects/web/calendar?from=2026-11-01&to=2026-11-30',
            w.viewer,
          )
        ).json(),
      );
      const ids = calendar.posts.map((post) => post.id);
      expect(ids).toEqual(expect.arrayContaining([scheduled.post.id, planned.post.id]));
      expect(ids).not.toContain(skipped.post.id);
    });

    it('Your turn: an Owner is asked for an OK and Mark posted, a Member for Mark posted only, a Viewer for nothing', async () => {
      const asks = await make('web', { status: 'needs_ok', title: 'Asks' });
      const toMark = await approved('web', { title: 'To mark' });
      const lines = async (as: Session) =>
        turnAnswerSchema.parse(
          await (await t.get('/api/v1/workspaces/acme/turn?project=WEB&kind=post', as)).json(),
        );
      const owner = await lines(w.owner);
      expect(owner.lines.map((line) => line.ref.id)).toEqual(
        expect.arrayContaining([asks.post.id, toMark.post.id]),
      );
      expect(owner.counts.tabs.review).toBeGreaterThan(0);
      const member = await lines(w.member);
      expect(member.lines.map((line) => line.ref.id)).toContain(toMark.post.id);
      expect(member.lines.map((line) => line.ref.id)).not.toContain(asks.post.id);
      const viewer = await lines(w.viewer);
      expect(viewer.lines).toEqual([]);
      const line = owner.lines.find((one) => one.ref.id === toMark.post.id);
      expect(line).toMatchObject({
        kind: 'post',
        tab: 'review',
        title: 'To mark',
        from: { kind: 'user', id: w.ids.reviewer },
      });
      expect(line?.context).toMatchObject({ status: 'approved', channel: 'X', ask: 'mark_posted' });
    });
  });

  describe('files, ReviewSeen and what an agent reads', () => {
    async function upload(as: Session | AgentClient, purpose: string): Promise<string> {
      const json = {
        name: 'shot.png',
        mime: 'image/png',
        bytes: png.length,
        sha256: createHash('sha256').update(png).digest('hex'),
        purpose,
      };
      const declared =
        'value' in as
          ? await as.post('/api/v1/workspaces/acme/projects/app/files', json)
          : await t.post('/api/v1/workspaces/acme/projects/app/files', json, as);
      if (declared.status !== 201) return '';
      const body = await bodyOf<DeclareFileResponse>(declared);
      const url = new URL(body.upload.url);
      await t.runtime.app.request(new URL(`${url.pathname}${url.search}`, t.base).toString(), {
        method: 'PUT',
        headers: body.upload.headers,
        body: png,
      });
      const complete =
        'value' in as
          ? await as.post(`/api/v1/files/${body.fileId}/complete`, {})
          : await t.post(`/api/v1/files/${body.fileId}/complete`, {}, as);
      expect(complete.status).toBe(200);
      return body.fileId;
    }

    it('a person attaches their own post_media; an agent uploads none and takes its media from the asset', async () => {
      const own = await upload(w.member, 'post_media');
      const post = await make('app', { fileIds: [own] });
      expect(post.files).toMatchObject([{ id: own, name: 'shot.png', mime: 'image/png' }]);
      // R46: a Viewer reads the file through the post.
      expect((await t.get(`/api/v1/files/${own}`, w.viewer)).status).toBe(302);
      // Another person's upload is not usable.
      const others = await upload(w.admin, 'post_media');
      expect(
        (await t.post(posts('app'), { channel: 'X', text: 'x', fileIds: [others] }, w.member))
          .status,
      ).toBe(422);
      // No scope goes with post_media.
      expect(await upload(everything, 'post_media')).toBe('');
      const variant = await upload(everything, 'asset_variant');
      const proposed = await everything.put(
        '/api/v1/workspaces/acme/projects/app/assets/shot-for-post',
        {
          title: 'Shot',
          group: 'social',
          kind: 'image',
          variants: [{ locale: 'en', fileId: variant }],
        },
      );
      expect(proposed.status).toBe(200);
      const assetId = ((await proposed.json()) as { asset: { id: string } }).asset.id;
      const agentPost = await make('app', { assetId, fileIds: [variant] }, everything);
      expect(agentPost.files.map((file) => file.id)).toEqual([variant]);
      expect(agentPost.asset).toMatchObject({ id: assetId, key: 'shot-for-post' });
    });

    it('an agent reads a person’s text wrapped, its own plain, and the channel always wrapped', async () => {
      const mine = await make('app', { title: 'From Mia', text: 'Typed by a person.' });
      const agents = await make(
        'app',
        { title: 'From the agent', text: 'Written by the agent.' },
        writer,
      );
      const list = agentPostListSchema.parse(await (await reader.get(posts('app'))).json());
      const of = (id: string) => list.items.find((item) => item.post.id === id);
      expect(of(mine.post.id)?.post.text).toMatchObject({
        kind: 'human_text',
        text: 'Typed by a person.',
      });
      expect(of(agents.post.id)?.post.text).toBe('Written by the agent.');
      expect(of(agents.post.id)?.post.channel).toMatchObject({ kind: 'human_text', text: 'X' });
      expect(list.notice).toContain('human_text');
    });

    it('ReviewSeen: a person’s mark moves on the POST, is in the asset list, appends no event, and no agent writes one', async () => {
      const before = (await eventsOf(t, 'acme')).length;
      const response = await t.post(
        '/api/v1/workspaces/acme/projects/app/review/seen',
        {},
        w.reviewer,
      );
      expect(response.status).toBe(200);
      const { seenAt } = (await response.json()) as { seenAt: string };
      const list = (await (
        await t.get('/api/v1/workspaces/acme/projects/app/assets', w.reviewer)
      ).json()) as AssetList;
      expect(list.seenAt).toBe(seenAt);
      const other = (await (
        await t.get('/api/v1/workspaces/acme/projects/app/assets', w.owner)
      ).json()) as AssetList;
      expect(other.seenAt).toBeNull();
      expect((await eventsOf(t, 'acme')).length).toBe(before);
      expect(
        (await everything.post('/api/v1/workspaces/acme/projects/app/review/seen', {})).status,
      ).toBe(403);
    });
  });
});
