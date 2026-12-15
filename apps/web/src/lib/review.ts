import { queryOptions, type QueryClient } from '@tanstack/react-query';
import {
  draftPostsResponseSchema,
  postAnalyticsSchema,
  appMetricsSchema,
  postSuggestionHiddenSchema,
  postSuggestionListSchema,
  type DraftPostsRequest,
  type DraftPostsResponse,
  type PostSuggestionHidden,
  assetListSchema,
  assetNoteSchema,
  assetViewSchema,
  completeFileResponseSchema,
  declareFileResponseSchema,
  postListSchema,
  postViewSchema,
  type AssetDecisionStatus,
  type AssetList,
  type AssetNote,
  type AssetView,
  type CreatePostRequest,
  type FilePurpose,
  type PostList,
  type PostView,
  type ProposeAssetRequest,
  type UpdatePostRequest,
} from '@turnkeel/protocol';
import { z } from 'zod';
import { API_BASE, api, ApiError, seg } from './api';
import { newIdempotencyKey } from './cards';
import { keys } from './queries';
import { messages } from '@/messages';
import type { TheirText } from './text-saver';

/*
 * The reads and writes of Review: a project's assets with the
 * viewer's ReviewSeen, its posts, and the writes of both views. Each write is the item's
 * ordinary endpoint, with its own check and event.
 */

const project_ = (ws: string, project: string) => `/workspaces/${seg(ws)}/projects/${seg(project)}`;

const projectKey = (ws: string, project: string) =>
  [...keys.review(ws), project.toUpperCase()] as const;

/** The assets of a project that are not archived, with their groups and the viewer's `seenAt`. */
export const assetsQuery = (ws: string, project: string) =>
  queryOptions({
    queryKey: [...projectKey(ws, project), 'assets'] as const,
    queryFn: ({ signal }) =>
      api('GET', `${project_(ws, project)}/assets`, assetListSchema, { signal }),
  });

/** One asset by its key, archived or not, for a link that names it (Your turn's pane). */
export const assetByKeyQuery = (ws: string, project: string, key: string) =>
  queryOptions({
    queryKey: [...projectKey(ws, project), 'asset', key.toLowerCase()] as const,
    queryFn: async ({ signal }) => {
      const query = new URLSearchParams({ asset: key });
      const live = await api(
        'GET',
        `${project_(ws, project)}/assets?${query.toString()}`,
        assetListSchema,
        {
          signal,
        },
      );
      if (live.items.length > 0) return live;
      query.set('archived', 'true');
      return api('GET', `${project_(ws, project)}/assets?${query.toString()}`, assetListSchema, {
        signal,
      });
    },
  });

/**
 * A project's posts, with whether it has an outbound webhook and the server's time: every
 * page of the list, 500 at a time, so the queue is whole (a project holds at most 5,000).
 */
export const postsQuery = (ws: string, project: string) =>
  queryOptions({
    queryKey: [...projectKey(ws, project), 'posts'] as const,
    queryFn: async ({ signal }): Promise<PostList> => {
      const path = `${project_(ws, project)}/posts`;
      const first = await api('GET', `${path}?limit=500`, postListSchema, { signal });
      const items = [...first.items];
      let after = first.nextAfter;
      while (after !== null) {
        const query = new URLSearchParams({ limit: '500', after });
        const page = await api('GET', `${path}?${query.toString()}`, postListSchema, { signal });
        items.push(...page.items);
        after = page.nextAfter;
      }
      return { ...first, items, nextAfter: null };
    },
  });

/** One post by its id, for a link that names it (Your turn's pane). */
export const postByIdQuery = (ws: string, project: string, id: string) =>
  queryOptions({
    queryKey: [...projectKey(ws, project), 'post', id.toLowerCase()] as const,
    queryFn: ({ signal }) =>
      api('GET', `${project_(ws, project)}/posts?post=${seg(id)}`, postListSchema, { signal }),
  });

// --- Assets -----------------------------------------------------------------------------

/** Each locale's version as the page drew the asset: what a decision covers. */
export function versionsOf(view: Pick<AssetView, 'variants'>): Record<string, number> {
  return Object.fromEntries(
    view.variants.map((variant) => [variant.locale.toLowerCase(), variant.version]),
  );
}

/**
 * Approve or Needs changes (`POST /assets/:id/decision`, `asset.decide`), with the versions
 * the person saw: an asset that changed since is refused with 409 and nothing is decided.
 */
export function decideAsset(
  id: string,
  status: AssetDecisionStatus,
  versions: Record<string, number>,
): Promise<AssetView> {
  return api('POST', `/assets/${seg(id)}/decision`, assetViewSchema, {
    body: { status, versions },
    idempotencyKey: newIdempotencyKey(),
  });
}

/** Pressing the chosen decision again clears it (`DELETE /assets/:id/decision`). */
export function clearDecision(id: string): Promise<AssetView> {
  return api('DELETE', `/assets/${seg(id)}/decision`, assetViewSchema, {
    idempotencyKey: newIdempotencyKey(),
  });
}

/** The viewer's own note, saved as they type with the `rev` it was based on. */
export function putAssetNote(id: string, text: string, rev: number): Promise<AssetNote> {
  return api('PUT', `/assets/${seg(id)}/note`, assetNoteSchema, {
    body: rev > 0 ? { text, rev } : { text },
  });
}

const noteConflictSchema = z.object({ current: assetNoteSchema.nullable() });

/** The note as it is now, from a 409 `rev_mismatch`, or null for any other error. */
export function assetNoteOfConflict(error: unknown, userId: string): TheirText | null {
  if (!(error instanceof ApiError) || error.code !== 'rev_mismatch') return null;
  const parsed = noteConflictSchema.safeParse(error.body);
  if (!parsed.success) return null;
  const note = parsed.data.current;
  if (note === null) {
    return { text: '', rev: 0, by: { kind: 'user', id: userId }, at: new Date().toISOString() };
  }
  return { text: note.text, rev: note.rev, by: { kind: 'user', id: note.userId }, at: note.at };
}

/** Archive, after a confirm (`POST /assets/:id/archive`, a person only). */
export function archiveAsset(id: string): Promise<AssetView> {
  return api('POST', `/assets/${seg(id)}/archive`, assetViewSchema, {
    body: {},
    idempotencyKey: newIdempotencyKey(),
  });
}

/** The ordinary propose (`PUT .../assets/:key`), which Save as <language> text uses. */
export function proposeAsset(
  ws: string,
  project: string,
  key: string,
  body: ProposeAssetRequest,
): Promise<AssetView> {
  return api('PUT', `${project_(ws, project)}/assets/${seg(key)}`, assetViewSchema, {
    body,
    idempotencyKey: newIdempotencyKey(),
  });
}

/** Moves the viewer's ReviewSeen (`POST .../review/seen`): on Mark all seen. */
export function markReviewSeen(ws: string, project: string): Promise<{ seenAt: string }> {
  return api('POST', `${project_(ws, project)}/review/seen`, z.object({ seenAt: z.string() }), {
    body: {},
  });
}

/**
 * Moves the viewer's ReviewSeen as the page leaves the Review view. The
 * request outlives the page, so a visit that ends with the tab closing counts too.
 */
export function markReviewSeenOnLeave(ws: string, project: string): void {
  try {
    void fetch(`${API_BASE}${project_(ws, project)}/review/seen`, {
      method: 'POST',
      credentials: 'same-origin',
      keepalive: true,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: '{}',
    }).catch(() => undefined);
  } catch {
    // A page that is going away has nobody to tell.
  }
}

/** Puts an asset the server answered with into every list of assets that holds it. */
export function storeAsset(client: QueryClient, ws: string, view: AssetView): void {
  client.setQueriesData<AssetList>({ queryKey: keys.review(ws) }, (data) => {
    if (!data || !Array.isArray(data.items) || !('groups' in data)) return data;
    if (!data.items.some((one) => one.asset.id === view.asset.id)) return data;
    return {
      ...data,
      items: data.items.map((one) => (one.asset.id === view.asset.id ? view : one)),
    };
  });
}

/** After a write: Review's answers, the lines of Your turn and Launch are read again. */
export function refreshReview(client: QueryClient, ws: string): void {
  void client.invalidateQueries({ queryKey: keys.review(ws) });
  void client.invalidateQueries({ queryKey: keys.turn(ws) });
}

// --- Posts ------------------------------------------------------------------------------

export function createPost(
  ws: string,
  project: string,
  body: CreatePostRequest,
  idempotencyKey: string,
): Promise<PostView> {
  return api('POST', `${project_(ws, project)}/posts`, postViewSchema, { body, idempotencyKey });
}

// --- Suggestions, Ask and Analytics -----------------------------

/** The suggestions of Posts for the viewer, without what they put away with Not now. */
export const postSuggestionsQuery = (ws: string, project: string) =>
  queryOptions({
    queryKey: [...projectKey(ws, project), 'post-suggestions'] as const,
    queryFn: ({ signal }) =>
      api('GET', `${project_(ws, project)}/post-suggestions`, postSuggestionListSchema, {
        signal,
      }),
  });

/** An edit (`PATCH /posts/:id`), with the `rev` it was based on. */
export function updatePost(id: string, body: UpdatePostRequest): Promise<PostView> {
  return api('PATCH', `/posts/${seg(id)}`, postViewSchema, { body });
}

/**
 * Send now (`POST /posts/:id/send`, `post.send`): an approved post goes to the outbound
 * webhook at once, which is how one with no date goes out without one.
 */
export function sendPostNow(id: string): Promise<PostView> {
  return api('POST', `/posts/${seg(id)}/send`, postViewSchema, {
    body: {},
    idempotencyKey: newIdempotencyKey(),
  });
}

/** A change of status by its endpoint. */
export type PostMoveEndpoint =
  'submit' | 'approve' | 'unapprove' | 'skip' | 'restore' | 'posted' | 'unpost';

/** `POST /posts/:id/<move>`. Approve sends the `rev` the person saw. */
export function movePost(
  id: string,
  move: PostMoveEndpoint,
  body: { rev?: number } = {},
): Promise<PostView> {
  return api('POST', `/posts/${seg(id)}/${move}`, postViewSchema, {
    body,
    idempotencyKey: newIdempotencyKey(),
  });
}

/**
 * `PUT /posts/:id/posted-url`: the post's own link on the network, which
 * social connectors match their figures to; null clears it.
 */
export function setPostedUrl(id: string, url: string | null): Promise<PostView> {
  return api('PUT', `/posts/${seg(id)}/posted-url`, postViewSchema, {
    body: { url },
    idempotencyKey: newIdempotencyKey(),
  });
}

const postConflictSchema = z.object({ current: postViewSchema });

/** The post as it is now, from a 409 `rev_mismatch`, or null for any other error. */
export function postOfConflict(error: unknown): PostView | null {
  if (!(error instanceof ApiError) || error.code !== 'rev_mismatch') return null;
  const parsed = postConflictSchema.safeParse(error.body);
  return parsed.success ? parsed.data.current : null;
}

/** Puts a post the server answered with into every list of posts that holds it. */
export function storePost(client: QueryClient, ws: string, view: PostView): void {
  client.setQueriesData<PostList>({ queryKey: keys.review(ws) }, (data) => {
    if (!data || !Array.isArray(data.items) || !('channels' in data)) return data;
    if (!data.items.some((one) => one.post.id === view.post.id)) return data;
    return {
      ...data,
      items: data.items.map((one) => (one.post.id === view.post.id ? view : one)),
    };
  });
}

/** After a write to a post: Review, Your turn, Launch's By hand and the Calendar. */
export function refreshPosts(client: QueryClient, ws: string): void {
  refreshReview(client, ws);
  void client.invalidateQueries({ queryKey: keys.launch(ws) });
  void client.invalidateQueries({ queryKey: [...keys.workspace(ws), 'planning'] });
}

// --- Files ------------------------------------------------------------------------------

/** The SHA-256 of a file's bytes, in hex, as the declaration names it. */
async function sha256Of(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Uploads a file in the three calls of the files API: declare it, PUT its bytes to the
 * address the declaration gave, and complete it. Answers with its id.
 */
export async function uploadFile(
  ws: string,
  project: string,
  file: File,
  purpose: FilePurpose,
): Promise<string> {
  const bytes = await file.arrayBuffer();
  const declared = await api('POST', `${project_(ws, project)}/files`, declareFileResponseSchema, {
    body: {
      name: file.name.slice(0, 255) || 'file',
      mime: file.type || 'application/octet-stream',
      bytes: bytes.byteLength,
      sha256: await sha256Of(bytes),
      purpose,
    },
  });
  let put: Response;
  try {
    put = await fetch(declared.upload.url, {
      method: 'PUT',
      headers: declared.upload.headers,
      body: bytes,
      credentials: 'same-origin',
    });
  } catch {
    throw new ApiError({ status: 0, code: 'network', message: messages.review.uploadFailed });
  }
  if (!put.ok) {
    throw new ApiError({
      status: put.status,
      code: 'internal',
      message: messages.review.uploadRefused(put.status),
    });
  }
  await api('POST', `/files/${seg(declared.fileId)}/complete`, completeFileResponseSchema, {
    body: {},
  });
  return declared.fileId;
}

/** Where a file's bytes are read: the server redirects to them. */
export const fileUrl = (id: string) => `${API_BASE}/files/${seg(id)}`;
