import {
  can,
  editResetsApproval,
  moveClearsApproval,
  postChanges,
  postEditable,
  postMoveActions,
  postMoveTarget,
  postResultsOf,
  principalRef,
  unpostAllowed,
  type Denied,
  type PostFields,
  type PostMove,
} from '@turnkeel/core';
import {
  toPost,
  type ConnectorInstallRow,
  type Executor,
  type PostListPlace,
  type PostPatch,
  type PostRow,
  type Repositories,
  type WorkspaceRow,
} from '@turnkeel/db';
import {
  HUMAN_TEXT_NOTICE,
  POST_PAGE_SIZE,
  POSTS_PER_PROJECT_MAX,
  postTrackingKey,
  type AgentPostList,
  type AgentPostView,
  type ApprovePostRequest,
  type AuthorMarker,
  type CreatePostRequest,
  type EventType,
  type OnWordInput,
  type PostList,
  type PostListQuery,
  type PostView,
  type SavePostInput,
  type SubmitPostRequest,
  type UpdatePostRequest,
} from '@turnkeel/protocol';
import { assertAllowed, HttpError, notFound } from '../http/errors.js';
import { messages } from '../messages.js';
import { authorize, openWorkspace, recordDenied, reposOf } from './access.js';
import { assertDraftUsable } from './assistant.js';
import {
  appendEvent,
  inTransaction,
  keptTransaction,
  requirePerson,
  stampOf,
  type ServiceContext,
  nowOf,
} from './context.js';
import { loadDirectory } from './directory.js';
import { projectsToList } from './gates.js';
import { projectOfCall } from './keys.js';
import { assertLiveProject, openPlace } from './places.js';
import { Labels } from './present.js';
import { postForAgent } from './present-items.js';

/*
 * The post queue: the list, a new post, an edit, and each change
 * of status of the table that `core.postMoveTarget` holds. An approval is a
 * person's and covers the content it was given on. The publishing job is in
 * `publishing.ts`; it alone sends.
 */

/** The connector of the outbound webhook. */
export const PUBLISHER_CONNECTOR = 'webhook-publisher';

type PostAnswer = PostView | AgentPostView;

/**
 * The project's outbound webhook: its enabled `webhook-publisher` install, or null. A
 * project has at most one. Without one, approved posts wait for Mark
 * posted.
 */
export async function publisherOf(
  repos: Repositories,
  projectId: string,
): Promise<ConnectorInstallRow | null> {
  const installs = await repos.connectorInstalls.ofProjects([projectId], PUBLISHER_CONNECTOR);
  return installs.find((install) => install.disabledAt === null) ?? null;
}

/** The projects of some ids that have an outbound webhook. */
export async function projectsWithPublisher(
  repos: Repositories,
  projectIds: readonly string[],
): Promise<Set<string>> {
  const installs = await repos.connectorInstalls.ofProjects(projectIds, PUBLISHER_CONNECTOR);
  return new Set(
    installs
      .filter((install) => install.disabledAt === null && install.projectId !== null)
      .map((install) => install.projectId as string),
  );
}

/** The most characters of a post's text that name a post with no title. */
const NAME_WORDS_MAX = 60;

function markerAfter(ctx: ServiceContext, current: AuthorMarker | null): AuthorMarker {
  const kind = ctx.caller.principal.kind;
  if (kind === 'user') return current === 'outside' ? 'outside' : 'user';
  if (current === 'user' || current === 'outside') return current;
  return kind === 'agent' ? 'agent' : 'system';
}

/** The views of some posts: the asset each names when the reader may read it, and its files. */
async function viewsOf(
  ctx: ServiceContext,
  executor: Executor,
  workspaceId: string,
  rows: readonly PostRow[],
): Promise<PostView[]> {
  const repos = reposOf(executor, workspaceId);
  const projectIds = [...new Set(rows.map((row) => row.projectId))];
  const assetIds = [...new Set(rows.flatMap((row) => (row.assetId ? [row.assetId] : [])))];
  const fileIds = [...new Set(rows.flatMap((row) => row.fileIds))];
  const sentIds = rows.filter((row) => row.status === 'posted').map((row) => row.id);
  const [publishers, assets, files, readings] = await Promise.all([
    projectsWithPublisher(repos, projectIds),
    Promise.all(assetIds.map((id) => repos.assets.get(id))),
    Promise.all(fileIds.map((id) => repos.files.get(id))),
    repos.signals.resultsOfPosts(sentIds),
  ]);
  // What the readings that name each sent post add up to since it was sent.
  const results = postResultsOf(sentIds, readings);
  const assetById = new Map(assets.flatMap((asset) => (asset ? [[asset.id, asset]] : [])));
  const fileById = new Map(files.flatMap((file) => (file ? [[file.id, file]] : [])));
  return rows.map((row) => {
    const asset = row.assetId ? assetById.get(row.assetId) : undefined;
    const readsAsset =
      asset !== undefined &&
      can(ctx.caller.principal, 'asset.read', { workspaceId, projectId: asset.projectId }).allowed;
    return {
      post: toPost(row),
      asset: asset && readsAsset ? { id: asset.id, key: asset.key, title: asset.title } : null,
      files: row.fileIds.flatMap((id) => {
        const file = fileById.get(id);
        return file
          ? [
              {
                id: file.id,
                name: file.name,
                mime: file.mime,
                width: file.width,
                height: file.height,
              },
            ]
          : [];
      }),
      publisher: publishers.has(row.projectId),
      trackingKey: postTrackingKey(row.id),
      results: row.status === 'posted' ? (results.get(row.id) ?? null) : null,
      networkRef: row.status === 'posted' ? postNetworkRef(row) : null,
    };
  });
}

async function answerOf(
  ctx: ServiceContext,
  executor: Executor,
  row: PostRow,
): Promise<PostAnswer> {
  const [view] = await viewsOf(ctx, executor, row.workspaceId, [row]);
  if (!view) throw notFound();
  if (ctx.caller.principal.kind !== 'agent') return view;
  const labels = new Labels(await loadDirectory(executor, row.workspaceId));
  return { ...postForAgent(view, labels), notice: HUMAN_TEXT_NOTICE };
}

/**
 * `GET /workspaces/:ws/projects/:p/posts`, under `post.read`: the posts of the project, by
 * their date, with whether it has an outbound webhook and the channels its posts used.
 */
export async function listPosts(
  ctx: ServiceContext,
  slug: string,
  project: string | undefined,
  query: PostListQuery,
): Promise<PostList | AgentPostList> {
  const workspace = await openWorkspace(ctx, slug);
  // Without a project (the tool `list_posts`), every project on the token that it reads.
  const listed = await projectsToList(ctx, workspace, project, 'post.read');
  if (project !== undefined && listed.length === 0) throw notFound();
  const projectIds = listed.map((one) => one.id);
  const repos = reposOf(ctx.db, workspace.id);
  // The statuses and the id are kept in SQL, before the page is cut.
  const limit = query.limit ?? POST_PAGE_SIZE;
  const found = await repos.posts.list(projectIds, {
    statuses: query.status,
    id: query.post?.toLowerCase(),
    after: query.after === undefined ? undefined : placeOf(query.after),
    limit: limit + 1,
  });
  const page = found.slice(0, limit);
  const rows = page.map((one) => one.row);
  const last = page.at(-1);
  const [items, publishers, channels] = await Promise.all([
    viewsOf(ctx, ctx.db, workspace.id, rows),
    projectsWithPublisher(repos, projectIds),
    repos.posts.channels(projectIds),
  ]);
  const list: PostList = {
    items,
    // Of several projects, true when each has one; each item says it for its own.
    publisher: projectIds.length > 0 && projectIds.every((id) => publishers.has(id)),
    channels,
    now: new Date().toISOString(),
    nextAfter: found.length > limit && last ? cursorOf(last.place) : null,
  };
  if (ctx.caller.principal.kind !== 'agent') return list;
  const labels = new Labels(await loadDirectory(ctx.db, workspace.id));
  return {
    ...list,
    items: list.items.map((item) => postForAgent(item, labels)),
    channels: list.channels.map((channel) => ({
      kind: 'human_text' as const,
      by: 'unknown author',
      text: channel,
    })),
    notice: HUMAN_TEXT_NOTICE,
  };
}

/**
 * R47 for a post's media: each file is ready, in the project, and either uploaded by the
 * caller with the purpose `post_media`, already on this post, or attached to a variant of
 * the asset the post names. An agent uploads no `post_media`, so its media comes from the
 * asset.
 */
async function usableMedia(
  ctx: ServiceContext,
  repos: Repositories,
  fileIds: readonly string[],
  place: { projectId: string; assetId: string | null; current: readonly string[] },
): Promise<string[]> {
  const variants = place.assetId ? await repos.assets.variants([place.assetId]) : [];
  const fromAsset = new Set(
    variants.flatMap((variant) =>
      [variant.fileId, variant.posterFileId].filter((id): id is string => id !== null),
    ),
  );
  const self = principalRef(ctx.caller.principal);
  const out: string[] = [];
  for (const raw of fileIds) {
    const id = raw.toLowerCase();
    const file = await repos.files.get(id);
    if (!file) throw new HttpError('file_not_usable', messages.items.fileNotUsable, 'R47');
    if (file.readyAt === null)
      throw new HttpError('file_not_ready', messages.items.fileNotReady, 'R47');
    const own =
      file.purpose === 'post_media' &&
      file.uploadedByKind === self.kind &&
      file.uploadedById === self.id.toLowerCase();
    const usable =
      file.projectId === place.projectId &&
      (own || place.current.includes(id) || fromAsset.has(id));
    if (!usable) throw new HttpError('file_not_usable', messages.items.fileNotUsable, 'R47');
    out.push(id);
  }
  return out;
}

async function assetOfPost(
  repos: Repositories,
  assetId: string | null | undefined,
  projectId: string,
): Promise<string | null> {
  if (assetId === null || assetId === undefined) return null;
  const asset = await repos.assets.get(assetId.toLowerCase());
  if (!asset) throw notFound();
  if (asset.projectId !== projectId)
    throw new HttpError('unprocessable', messages.posts.assetOfOtherProject);
  return asset.id;
}

/**
 * Where a new post came from, for the posts Marketing drafts: the
 * suggestion it was drafted from, kept as its `source`, or the assistant's call whose text
 * it holds, which sets its draft mark. Neither is open to a request's body.
 */
export interface PostMadeFrom {
  readonly source?: { kind: string; ref: string };
  readonly draft?: string;
}

/**
 * `POST /workspaces/:ws/projects/:p/posts`, under `post.write`: a post is made as `draft`,
 * or `needs_ok` when asked, with no approval. Appends `post.created`.
 */
export async function createPost(
  ctx: ServiceContext,
  slug: string,
  project: string | undefined,
  input: CreatePostRequest,
  made: PostMadeFrom = {},
): Promise<PostAnswer> {
  const workspace = await openWorkspace(ctx, slug);
  const opened = await projectOfCall(ctx, workspace, project, 'post.write');
  await authorize(ctx, 'post.write', { workspaceId: workspace.id, projectId: opened.id });
  return keptTransaction(ctx, workspace.id, async (tx) => {
    const repos = reposOf(tx, workspace.id);
    await repos.workspace.lock();
    await assertLiveProject(repos, opened.id);
    // A project holds at most POSTS_PER_PROJECT_MAX posts, under the workspace's lock.
    if ((await repos.posts.countInProject(opened.id)) >= POSTS_PER_PROJECT_MAX) {
      throw new HttpError('conflict', messages.posts.tooMany(POSTS_PER_PROJECT_MAX));
    }
    const assetId = await assetOfPost(repos, input.assetId, opened.id);
    const fileIds = await usableMedia(ctx, repos, input.fileIds ?? [], {
      projectId: opened.id,
      assetId,
      current: [],
    });
    const row = await repos.posts.create(
      {
        projectId: opened.id,
        assetId,
        title: input.title ?? null,
        channel: input.channel,
        text: input.text,
        thread: input.thread ?? null,
        poll: input.poll ?? null,
        fileIds,
        scheduledAt: input.scheduledAt ? new Date(input.scheduledAt) : null,
        plannedAt: input.plannedAt ?? null,
        plannedNote: input.plannedNote ?? null,
        manual: input.manual ?? false,
        how: input.how ?? null,
        link: input.link ?? null,
        campaign: campaignOf(input.campaign),
        status: input.status ?? 'draft',
        textBy: markerAfter(ctx, null),
        source: made.source ?? null,
        textDraft: made.draft === undefined ? null : 'assistant',
      },
      stampOf(ctx),
    );
    await appendEvent(ctx, repos, {
      type: 'post.created',
      subject: { type: 'post', id: row.id },
      projectId: row.projectId,
      data: {
        status: row.status,
        ...postNameOf(row),
        text: row.text,
        manual: row.manual,
        scheduledAt: row.scheduledAt?.toISOString() ?? null,
        plannedAt: row.plannedAt,
        ...(row.campaign === null ? {} : { campaign: row.campaign }),
        ...(made.source === undefined ? {} : { source: made.source }),
        ...(made.draft === undefined ? {} : { draft: made.draft.toLowerCase() }),
        ...(row.assetId ? { assetId: row.assetId } : {}),
        ...(row.fileIds.length > 0 ? { fileIds: row.fileIds } : {}),
      },
    });
    return answerOf(ctx, tx, row);
  });
}

async function openPost(
  ctx: ServiceContext,
  idParam: string,
  action: 'post.read' | 'post.write' | 'post.approve' | 'post.skip' | 'post.send',
): Promise<{ workspace: WorkspaceRow; post: PostRow }> {
  const place = await openPlace(ctx, 'post', idParam, action);
  const post = await reposOf(ctx.db, place.workspace.id).posts.get(place.id);
  if (!post) throw notFound();
  // A post is read under post.read: one the caller may not read is the one 404.
  if (
    !can(ctx.caller.principal, 'post.read', {
      workspaceId: place.workspace.id,
      projectId: post.projectId,
    }).allowed
  ) {
    throw notFound();
  }
  await authorize(ctx, action, { workspaceId: place.workspace.id, projectId: post.projectId });
  return { workspace: place.workspace, post };
}

/**
 * A post opened for a move that a person takes directly and an agent with the move's
 * opt-in scope on the word of a person who may take it there: posts:approve for Approve,
 * Undo approval, Skip and Bring back, posts:send for
 * Mark posted, its Undo and Send now. The answer names that person for an agent.
 */
async function openPostOnWord(
  ctx: ServiceContext,
  idParam: string,
  action: 'post.approve' | 'post.skip' | 'post.send',
  input: OnWordInput,
): Promise<{ workspace: WorkspaceRow; post: PostRow; onWord: OnWord | null }> {
  const place = await openPlace(ctx, 'post', idParam, action);
  const post = await reposOf(ctx.db, place.workspace.id).posts.get(place.id);
  if (!post) throw notFound();
  if (
    !can(ctx.caller.principal, 'post.read', {
      workspaceId: place.workspace.id,
      projectId: post.projectId,
    }).allowed
  ) {
    throw notFound();
  }
  const onWord = await authorizeOnWord(
    ctx,
    action,
    { workspaceId: place.workspace.id, projectId: post.projectId },
    input,
  );
  return { workspace: place.workspace, post, onWord };
}

function revConflict(ctx: ServiceContext, current: PostAnswer): HttpError {
  return new HttpError('rev_mismatch', messages.posts.revMismatch, 'R51', {
    current,
    ...(ctx.caller.principal.kind === 'agent' ? { notice: HUMAN_TEXT_NOTICE } : {}),
  });
}

const iso = (value: Date | null) => (value === null ? null : value.toISOString());

/** A post's fields as an edit compares them (`core.postChanges`). */
function fieldsOf(row: PostRow): PostFields {
  return {
    title: row.title,
    channel: row.channel,
    text: row.text,
    thread: row.thread,
    poll: row.poll,
    fileIds: row.fileIds,
    scheduledAt: iso(row.scheduledAt),
    plannedAt: row.plannedAt,
    plannedNote: row.plannedNote,
    manual: row.manual,
    how: row.how,
    link: row.link,
    campaign: row.campaign,
  };
}

/** A campaign as stored: trimmed, and none when nothing is left. */
function campaignOf(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? '';
  return trimmed === '' ? null : trimmed;
}

/**
 * `PATCH /posts/:id`, under `post.write`. It carries `rev` and
 * never takes `status`, `approvedBy`, `approvedAt`, `result` or `error` (the schema
 * refuses them). A post that is `sending` or `posted` is refused with 409. A change of a
 * field that is sent, or of `manual`, on a post that is `approved`, or `failed` with its
 * approval, clears the approval and returns it to `needs_ok`, in the same event.
 * `draft` names the call of Draft in… that the new text came from.
 */
export async function updatePost(
  ctx: ServiceContext,
  idParam: string,
  input: UpdatePostRequest,
): Promise<PostAnswer> {
  const { workspace, post: opened } = await openPost(ctx, idParam, 'post.write');
  if (input.draft !== undefined && ctx.caller.principal.kind === 'agent') {
    const decision: Denied = {
      allowed: false,
      kind: 'forbidden',
      reason: messages.assistant.draftByAgent,
      rule: 'R67',
    };
    await recordDenied(ctx, 'post.write', decision, { projectId: opened.projectId });
    assertAllowed(decision);
  }
  return keptTransaction(ctx, workspace.id, async (tx) => {
    const repos = reposOf(tx, workspace.id);
    await repos.workspace.lock();
    await assertLiveProject(repos, opened.projectId);
    const post = await repos.posts.getForUpdate(opened.id);
    if (!post) throw notFound();
    if (!postEditable(post.status))
      throw new HttpError('conflict', messages.posts.notEditable, 'R36');
    if (post.rev !== input.rev) throw revConflict(ctx, await answerOf(ctx, tx, post));

    const thread = input.thread !== undefined ? input.thread : post.thread;
    const poll = input.poll !== undefined ? input.poll : post.poll;
    if (Array.isArray(thread) && Array.isArray(poll)) {
      throw new HttpError('unprocessable', messages.posts.threadAndPoll);
    }
    if (input.draft !== undefined) {
      if (input.text === undefined)
        throw new HttpError('unprocessable', messages.posts.draftNeedsText);
      if (thread !== null || poll !== null)
        throw new HttpError('unprocessable', messages.posts.draftNeedsSinglePost);
      await assertDraftUsable(repos, input.draft, {
        userId: ctx.caller.principal.kind === 'user' ? ctx.caller.principal.userId : '',
        subjectId: post.id,
        feature: 'translate_post',
      });
    }
    const fileIds =
      input.fileIds === undefined
        ? undefined
        : await usableMedia(ctx, repos, input.fileIds, {
            projectId: post.projectId,
            assetId: post.assetId,
            current: post.fileIds,
          });
    const patchFields: Partial<PostFields> = {
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.channel !== undefined ? { channel: input.channel } : {}),
      ...(input.text !== undefined ? { text: input.text } : {}),
      ...(input.thread !== undefined ? { thread: input.thread } : {}),
      ...(input.poll !== undefined ? { poll: input.poll } : {}),
      ...(fileIds !== undefined ? { fileIds } : {}),
      ...(input.scheduledAt !== undefined
        ? {
            scheduledAt:
              input.scheduledAt === null ? null : new Date(input.scheduledAt).toISOString(),
          }
        : {}),
      ...(input.plannedAt !== undefined ? { plannedAt: input.plannedAt } : {}),
      ...(input.plannedNote !== undefined ? { plannedNote: input.plannedNote } : {}),
      ...(input.manual !== undefined ? { manual: input.manual } : {}),
      ...(input.how !== undefined ? { how: input.how } : {}),
      ...(input.link !== undefined ? { link: input.link } : {}),
      ...(input.campaign !== undefined ? { campaign: campaignOf(input.campaign) } : {}),
    };
    const changes = postChanges(fieldsOf(post), patchFields);
    const changed = Object.keys(changes) as (keyof PostFields)[];
    // An edit that changes nothing writes nothing; a draft names a text that changed.
    if (changed.length === 0) return answerOf(ctx, tx, post);

    const textChanged = changed.includes('text');
    const textAuthored = changed.some((field) =>
      ['title', 'text', 'thread', 'poll', 'plannedNote', 'how', 'link', 'campaign'].includes(field),
    );
    const resets = editResetsApproval(
      {
        status: post.status,
        scheduledAt: post.scheduledAt,
        approvedBy: post.approvedById ? { kind: 'user', id: post.approvedById } : null,
      },
      changed,
    );
    const patch: PostPatch = {
      ...Object.fromEntries(changed.map((field) => [field, changes[field]?.[1]])),
      ...(patchFields.scheduledAt !== undefined && changed.includes('scheduledAt')
        ? {
            scheduledAt:
              patchFields.scheduledAt === null ? null : new Date(patchFields.scheduledAt),
          }
        : {}),
      rev: post.rev + 1,
      ...(textAuthored ? { textBy: markerAfter(ctx, post.textBy) } : {}),
      ...(input.draft !== undefined && textChanged ? { textDraft: 'assistant' as const } : {}),
      ...(resets
        ? {
            status: 'needs_ok' as const,
            approvedByKind: null,
            approvedById: null,
            approvedAt: null,
            approvedAgentId: null,
            approvedQuote: null,
          }
        : {}),
    };
    const row = await repos.posts.update(post.id, patch, stampOf(ctx), {
      status: post.status,
      rev: post.rev,
    });
    if (!row) throw revConflict(ctx, await answerOf(ctx, tx, post));
    await appendEvent(ctx, repos, {
      type: 'post.updated',
      subject: { type: 'post', id: post.id },
      projectId: post.projectId,
      data: {
        ...postNameOf(row),
        ...changes,
        rev: [post.rev, row.rev],
        ...(resets
          ? {
              status: [post.status, row.status],
              approvedBy: [{ kind: 'user', id: post.approvedById }, null],
              approvalCleared: true,
            }
          : {}),
        ...(input.draft !== undefined ? { draft: input.draft.toLowerCase() } : {}),
      },
    });
    return answerOf(ctx, tx, row);
  });
}

const moveEvents: Record<PostMove, EventType> = {
  submit: 'post.submitted',
  approve: 'post.approved',
  unapprove: 'post.unapproved',
  skip: 'post.skipped',
  restore: 'post.restored',
  posted: 'post.posted',
  unpost: 'post.unposted',
};

/**
 * A change of status: Submit, Approve (and Try again on a failed
 * post), Undo approval, Skip, Bring back, Mark posted and By hand's Undo. Each is asked of
 * `core.can` with its action, so an agent is refused all but Submit, and of the
 * table of moves (`core.postMoveTarget`), so anything it does not have is 409. Approve sets `approvedBy` to the
 * person and may carry the `rev` they read. Appends the move's event.
 */
export async function movePost(
  ctx: ServiceContext,
  idParam: string,
  move: PostMove,
  input: Partial<ApprovePostRequest> & OnWordInput & { url?: string | null } = {},
): Promise<PostAnswer> {
  const action = postMoveActions[move];
  // Every move but Submit is a person's, or an agent's with the move's opt-in scope on
  // the word of a person who may make it. On a word the move is
  // that person's: an approval names them in approvedBy, and the agent beside them.
  const opened_ =
    action === 'post.write'
      ? { ...(await openPost(ctx, idParam, action)), onWord: null }
      : await openPostOnWord(ctx, idParam, action, input);
  const { workspace, post: opened, onWord } = opened_;
  const person =
    move === 'submit' ? null : onWord === null ? requirePerson(ctx).user : { id: onWord.userId };
  const agent = onWordAgent(ctx, onWord);
  return keptTransaction(ctx, workspace.id, async (tx) => {
    const repos = reposOf(tx, workspace.id);
    await repos.workspace.lock();
    await assertLiveProject(repos, opened.projectId);
    const post = await repos.posts.getForUpdate(opened.id);
    if (!post) throw notFound();
    // An approval names the rev the person read; the route requires it.
    if (move === 'approve' && input.rev !== post.rev) {
      throw revConflict(ctx, await answerOf(ctx, tx, post));
    }
    const publisher = (await publisherOf(repos, post.projectId)) !== null;
    const to = postMoveTarget(move, {
      status: post.status,
      manual: post.manual,
      publisher,
      approvedBy: post.approvedById ? { kind: 'user', id: post.approvedById } : null,
      postedFrom: post.postedFrom,
    });
    if (to === null) {
      const sentByWebhook =
        move === 'posted' && post.status === 'approved' && !post.manual && publisher;
      throw new HttpError(
        'conflict',
        sentByWebhook ? messages.posts.sentByWebhook : messages.posts.move(post.status, move),
        move === 'posted' ? 'R36' : undefined,
      );
    }
    const now = nowOf(ctx);
    if (move === 'unpost') {
      const by =
        post.updatedByKind === 'system'
          ? ({ kind: 'system' } as const)
          : { kind: post.updatedByKind, id: post.updatedById };
      if (
        !person ||
        !unpostAllowed(
          { status: post.status, updatedBy: by },
          { kind: 'user', id: person.id },
          post.updatedAt,
          now,
        )
      ) {
        throw new HttpError('conflict', messages.posts.unpostNotAllowed);
      }
    }
    const patch: PostPatch = { status: to };
    // Mark posted keeps the status it came from, and its Undo puts that one back, so a
    // failed post goes back to failed and is never sent by Mark posted and Undo.
    if (move === 'posted') patch.postedFrom = post.status === 'failed' ? 'failed' : 'approved';
    // The post's link on the network, when the person has it.
    if (move === 'posted' && typeof input.url === 'string') patch.postedUrl = input.url;
    if (move === 'unpost') patch.postedFrom = null;
    if (move === 'approve' && person) {
      Object.assign(patch, {
        approvedByKind: 'user',
        approvedById: person.id,
        approvedAt: now,
        approvedAgentId: agent.agentId,
        approvedQuote: agent.quote,
        error: null,
        receiverSaid: null,
      });
    }
    if (moveClearsApproval(move)) {
      Object.assign(patch, {
        approvedByKind: null,
        approvedById: null,
        approvedAt: null,
        approvedAgentId: null,
        approvedQuote: null,
      });
    }
    const row = await repos.posts.update(post.id, patch, stampOf(ctx, now), {
      status: post.status,
    });
    if (!row) throw new HttpError('conflict', messages.posts.move(post.status, move));
    await appendEvent(ctx, repos, {
      type: moveEvents[move],
      subject: { type: 'post', id: post.id },
      projectId: post.projectId,
      data: {
        ...postNameOf(row),
        status: [post.status, row.status],
        ...(move === 'approve'
          ? { approvedBy: { kind: 'user', id: person?.id }, rev: row.rev }
          : {}),
        ...(moveClearsApproval(move) && post.approvedById
          ? { approvedBy: [{ kind: 'user', id: post.approvedById }, null] }
          : {}),
        // post.posted says whether the job sent it or a person marked it.
        ...(move === 'posted' ? { by: 'person' } : {}),
        ...(move === 'approve' && post.status === 'failed' ? { tryAgain: true } : {}),
        ...onWordEvent(onWord),
      },
    });
    return answerOf(ctx, tx, row);
  });
}

/**
 * `PUT /posts/:id/posted-url`: sets or clears the link on the network of
 * a post that is posted, under the action of Mark posted (`post.send`): a person, or an
 * agent with posts:send on a person's word. Social connectors match their figures of the
 * post to it from their next run. A post that is not posted is 409. Appends `post.updated`
 * naming the field, not the link.
 */
export async function setPostedUrl(
  ctx: ServiceContext,
  idParam: string,
  input: OnWordInput & { url: string | null },
): Promise<PostAnswer> {
  const {
    workspace,
    post: opened,
    onWord,
  } = await openPostOnWord(ctx, idParam, 'post.send', input);
  if (onWord === null) requirePerson(ctx);
  return keptTransaction(ctx, workspace.id, async (tx) => {
    const repos = reposOf(tx, workspace.id);
    await repos.workspace.lock();
    await assertLiveProject(repos, opened.projectId);
    const post = await repos.posts.getForUpdate(opened.id);
    if (!post) throw notFound();
    if (post.status !== 'posted') {
      throw new HttpError('conflict', messages.posts.postedUrlNotPosted);
    }
    if (post.postedUrl === input.url) return answerOf(ctx, tx, post);
    const row = await repos.posts.update(post.id, { postedUrl: input.url }, stampOf(ctx), {
      status: 'posted',
    });
    if (!row) throw new HttpError('conflict', messages.posts.postedUrlNotPosted);
    await appendEvent(ctx, repos, {
      type: 'post.updated',
      subject: { type: 'post', id: post.id },
      projectId: post.projectId,
      data: { ...postNameOf(row), changed: ['postedUrl'], ...onWordEvent(onWord) },
    });
    return answerOf(ctx, tx, row);
  });
}

/**
 * `POST /workspaces/:ws/projects/:p/review/seen`: moves the caller's own ReviewSeen of the
 * project to the server's time. A person's session only; nothing beyond
 * `asset.read` in the project. View state: it appends no event.
 */
export async function markReviewSeen(
  ctx: ServiceContext,
  slug: string,
  project: string,
): Promise<{ seenAt: string }> {
  const workspace = await openWorkspace(ctx, slug);
  const [opened] = await projectsToList(ctx, workspace, project, 'asset.read');
  if (!opened) throw notFound();
  const { user } = requirePerson(ctx);
  const row = await reposOf(ctx.db, workspace.id).reviewSeen.mark(opened.id, user.id, new Date());
  return { seenAt: row.seenAt.toISOString() };
}

/**
 * An edit and Submit in one transaction: the post is read locked
 * first, and one that is not a draft is refused with 409 before anything is written. Then
 * the ordinary edit, with its `rev`, and the ordinary Submit, each with
 * its own check and event. `POST /posts/:id/submit` with an edit, and `save_post` with
 * `post` and `submit`.
 */
export async function submitPost(
  ctx: ServiceContext,
  idParam: string,
  input: SubmitPostRequest = {},
): Promise<PostAnswer> {
  const { rev, ...fields } = input;
  const changes = Object.fromEntries(
    Object.entries(fields).filter((entry) => entry[1] !== undefined),
  );
  const { workspace, post: opened } = await openPost(ctx, idParam, 'post.write');
  return keptTransaction(ctx, workspace.id, async (tx) => {
    const repos = reposOf(tx, workspace.id);
    await repos.workspace.lock();
    const current = await repos.posts.getForUpdate(opened.id);
    if (!current) throw notFound();
    if (current.status !== 'draft') {
      throw new HttpError('conflict', messages.posts.submitNotDraft(current.status));
    }
    const inner = inTransaction(ctx, tx);
    if (Object.keys(changes).length > 0) {
      await updatePost(inner, opened.id, { rev: rev ?? 0, ...changes });
    }
    return movePost(inner, opened.id, 'submit');
  });
}

/**
 * The MCP tool `save_post`: a new post, as a draft or asking for an OK,
 * or an edit of a post by its id and `rev`, then Submit when asked, in one transaction
 * (`submitPost`). Each step is the ordinary write with its own check and event; nothing
 * here approves, marks posted or sends. `null` clears a field, as in PATCH.
 */
export async function savePost(
  ctx: ServiceContext,
  slug: string,
  project: string | undefined,
  input: SavePostInput,
): Promise<PostAnswer> {
  const { post, rev, submit, assetId, ...fields } = input;
  if (post === undefined) {
    return createPost(ctx, slug, project, {
      ...fields,
      channel: fields.channel ?? '',
      text: fields.text ?? '',
      ...(assetId === undefined ? {} : { assetId }),
      status: submit === true ? 'needs_ok' : 'draft',
    });
  }
  if (submit === true)
    return submitPost(ctx, post, { ...(rev === undefined ? {} : { rev }), ...fields });
  const changes = Object.fromEntries(
    Object.entries(fields).filter((entry) => entry[1] !== undefined),
  );
  if (Object.keys(changes).length > 0) {
    return updatePost(ctx, post, { rev: rev ?? 0, ...changes });
  }
  // Nothing to change: the post as it is, read under post.read.
  const { post: row } = await openPost(ctx, post, 'post.read');
  return answerOf(ctx, ctx.db, row);
}
