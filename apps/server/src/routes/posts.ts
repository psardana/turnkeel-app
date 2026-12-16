import type { PostMove } from '@turnkeel/core';
import { postMoveActions } from '@turnkeel/core';
import {
  appMetricsQuerySchema,
  approvePostRequestSchema,
  createPostRequestSchema,
  markPostedRequestSchema,
  draftPostsRequestSchema,
  postAnalyticsQuerySchema,
  postSuggestionRequestSchema,
  postWordRequestSchema,
  postedUrlRequestSchema,
  postListQuerySchema,
  submitPostRequestSchema,
  updatePostRequestSchema,
} from '@turnkeel/protocol';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../http/context.js';
import { contextOf, type AppDeps } from '../http/deps.js';
import { runKeyed } from '../http/idempotency.js';
import { parseBody, parseQuery, readJson } from '../http/validate.js';
import type { KeyedWrite, ServiceContext } from '../services/context.js';
import { keptInProject, keptOnItem } from '../services/kept.js';
import * as posts from '../services/posts.js';

/*
 * The routes of the post queue and of ReviewSeen.
 *
 * | Route                                             | Action                 | Event                    |
 * |---------------------------------------------------|------------------------|--------------------------|
 * | GET  /workspaces/:ws/projects/:p/posts            | post.read              |                          |
 * | POST /workspaces/:ws/projects/:p/posts            | post.write             | post.created             |
 * | PATCH /posts/:id                                  | post.write             | post.updated             |
 * | POST /posts/:id/submit (with an edit, optional)   | post.write             | post.submitted           |
 * | POST /posts/:id/approve                           | post.approve           | post.approved            |
 * | POST /posts/:id/unapprove                         | post.approve           | post.unapproved          |
 * | POST /posts/:id/skip                              | post.skip              | post.skipped             |
 * | POST /posts/:id/restore                           | post.skip              | post.restored            |
 * | POST /posts/:id/posted                            | post.send              | post.posted              |
 * | POST /posts/:id/unpost                            | post.send              | post.unposted            |
 * | PUT  /posts/:id/posted-url                        | post.send              |
 * post.updated      |
 * | POST /posts/:id/send (Send now)                   | post.send              | post.sending, then the job's |
 * | POST /workspaces/:ws/projects/:p/review/seen      | asset.read, a person   | none
 *         |
 * | GET  /workspaces/:ws/projects/:p/post-suggestions | post.read, a person    |                          |
 * | POST .../post-suggestions/draft                   | post.write, a person   | post.created             |
 * | POST .../post-suggestions/not-now                 | post.read, a person    | none
 *         |
 * | POST /workspaces/:ws/projects/:p/posts/drafts     | post.write, a person   | post.created, each       |
 * | GET  /workspaces/:ws/projects/:p/post-analytics   | post.read              |                          |
 * | GET  /workspaces/:ws/projects/:p/app-metrics      | post.read      |                          |
 *
 * Every write takes an `Idempotency-Key`. A person makes each move; an agent with
 * the move's opt-in scope (posts:approve, posts:send) makes it only on the word of a
 * person who may, named in `onWordOf`. Send now runs
 * the publishing job's own path for one post; only that code calls `send()`.
 */

const emptyBodySchema = z.strictObject({});

export function postRoutes(v1: Hono<AppEnv>, deps: AppDeps) {
  const ctx = (c: Parameters<typeof contextOf>[0]) => contextOf(c, deps);
  const keyed = (
    c: Context<AppEnv>,
    input: { status?: 200 | 201; raw: unknown; check: (workspaceId: string) => Promise<void> },
    run: (ctx: ServiceContext) => Promise<unknown>,
  ) =>
    runKeyed(
      c,
      deps.db,
      { status: input.status ?? 200, body: input.raw, check: input.check },
      (written: KeyedWrite | null) => run(contextOf(c, deps, written)),
    );

  v1.get('/workspaces/:ws/projects/:p/posts', async (c) => {
    const query = parseQuery(postListQuerySchema, c);
    return c.json(await posts.listPosts(ctx(c), c.req.param('ws'), c.req.param('p'), query));
  });
  v1.post('/workspaces/:ws/projects/:p/posts', async (c) => {
    const raw = await readJson(c);
    const body = parseBody(createPostRequestSchema, raw);
    return keyed(
      c,
      { status: 201, raw, check: keptInProject(ctx(c), c.req.param('p'), 'post.write') },
      (written) => posts.createPost(written, c.req.param('ws'), c.req.param('p'), body),
    );
  });
  v1.patch('/posts/:id', async (c) => {
    const raw = await readJson(c);
    const body = parseBody(updatePostRequestSchema, raw);
    return keyed(
      c,
      { raw, check: keptOnItem(ctx(c), 'post', c.req.param('id'), 'post.write') },
      (written) => posts.updatePost(written, c.req.param('id'), body),
    );
  });

  const moves: PostMove[] = [
    'submit',
    'approve',
    'unapprove',
    'skip',
    'restore',
    'posted',
    'unpost',
  ];
  for (const move of moves) {
    v1.post(`/posts/:id/${move}`, async (c) => {
      const raw = await readJson(c);
      // Approve names the rev the person read. Submit may carry an edit.
      if (move === 'submit') {
        const body = parseBody(submitPostRequestSchema, raw);
        return keyed(
          c,
          { raw, check: keptOnItem(ctx(c), 'post', c.req.param('id'), postMoveActions[move]) },
          (written) =>
            Object.keys(body).length > 0
              ? posts.submitPost(written, c.req.param('id'), body)
              : posts.movePost(written, c.req.param('id'), move),
        );
      }
      const body =
        move === 'approve'
          ? parseBody(approvePostRequestSchema, raw)
          : move === 'posted'
            ? parseBody(markPostedRequestSchema, raw)
            : parseBody(postWordRequestSchema, raw);
      return keyed(
        c,
        {
          raw,
          check: (workspaceId) =>
            posts.checkKeptPostMove(ctx(c), c.req.param('id'), move, body, workspaceId),
        },
        (written) => posts.movePost(written, c.req.param('id'), move, body),
      );
    });
  }

  // The post's link on the network, which social connectors match.
  v1.put('/posts/:id/posted-url', async (c) => {
    const raw = await readJson(c);
    const body = parseBody(postedUrlRequestSchema, raw);
    return keyed(
      c,
      {
        raw,
        check: (workspaceId) =>
          posts.checkKeptPostMove(ctx(c), c.req.param('id'), 'posted', body, workspaceId),
      },
      (written) => posts.setPostedUrl(written, c.req.param('id'), body),
    );
  });

  // Send now: the publishing job's path for this one post, at once.
  v1.post('/posts/:id/send', async (c) => {
    const raw = await readJson(c);
    const body = parseBody(postWordRequestSchema, raw);
    return keyed(
      c,
      {
        raw,
        check: (workspaceId) =>
          posts.checkKeptPostMove(ctx(c), c.req.param('id'), 'send', body, workspaceId),
      },
      (written) => posts.sendPostNow(written, c.req.param('id'), body),
    );
  });

  // Marketing's suggestions, Ask's drafts and Analytics.
  v1.get('/workspaces/:ws/projects/:p/post-suggestions', async (c) =>
    c.json(await insights.listPostSuggestions(ctx(c), c.req.param('ws'), c.req.param('p'))),
  );
  v1.post('/workspaces/:ws/projects/:p/post-suggestions/draft', async (c) => {
    const raw = await readJson(c);
    const body = parseBody(postSuggestionRequestSchema, raw);
    return keyed(
      c,
      { status: 201, raw, check: keptInProject(ctx(c), c.req.param('p'), 'post.write') },
      (written) =>
        insights.draftFromSuggestion(written, c.req.param('ws'), c.req.param('p'), body.key),
    );
  });
  v1.post('/workspaces/:ws/projects/:p/post-suggestions/not-now', async (c) => {
    const body = parseBody(postSuggestionRequestSchema, await readJson(c));
    return c.json(
      await insights.notNowSuggestion(ctx(c), c.req.param('ws'), c.req.param('p'), body.key),
    );
  });
  v1.post('/workspaces/:ws/projects/:p/posts/drafts', async (c) => {
    const raw = await readJson(c);
    const body = parseBody(draftPostsRequestSchema, raw);
    return keyed(
      c,
      { status: 201, raw, check: keptInProject(ctx(c), c.req.param('p'), 'post.write') },
      (written) => insights.saveAskedDrafts(written, c.req.param('ws'), c.req.param('p'), body),
    );
  });
  v1.get('/workspaces/:ws/projects/:p/post-analytics', async (c) => {
    const query = parseQuery(postAnalyticsQuerySchema, c);
    return c.json(await insights.postAnalytics(ctx(c), c.req.param('ws'), c.req.param('p'), query));
  });
  v1.get('/workspaces/:ws/projects/:p/app-metrics', async (c) => {
    const query = parseQuery(appMetricsQuerySchema, c);
    return c.json(await insights.appMetrics(ctx(c), c.req.param('ws'), c.req.param('p'), query));
  });

  v1.post('/workspaces/:ws/projects/:p/review/seen', async (c) => {
    parseBody(emptyBodySchema, await readJson(c));
    return c.json(await posts.markReviewSeen(ctx(c), c.req.param('ws'), c.req.param('p')));
  });
}
