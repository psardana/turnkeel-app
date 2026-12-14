import { randomUUID } from 'node:crypto';
import type { Executor } from '../database.js';
import { created, updated, type PostRow, type ReviewSeenRow, type Stamp } from '../rows.js';
import type { WorkspaceScope } from '../scope.js';

type AuditKeys =
  | 'id'
  | 'workspaceId'
  | 'createdAt'
  | 'createdByKind'
  | 'createdById'
  | 'updatedAt'
  | 'updatedByKind'
  | 'updatedById';

/** A new post. `status` is `draft` or `needs_ok`; it has no approval yet. */
export type NewPost = Omit<typeof posts.$inferInsert, AuditKeys | 'rev'>;

/** What a write may change of a post. The service decides what is allowed. */
export type PostPatch = Partial<Omit<PostRow, AuditKeys | 'projectId'>>;

/** The most posts one page of the list answers with, newest date first. */
export const POST_LIST_MAX = POST_PAGE_MAX;

/**
 * The posts of one workspace: the queue. Changes of status go through
 * `update`, with the status the post had when it was read, so that two writes at once
 * cannot both move it (`expectStatus`).
 */
export function postsRepository(executor: Executor, scope: WorkspaceScope) {
  const inWorkspace = eq(posts.workspaceId, scope.workspaceId);
  return {
    async get(id: string): Promise<PostRow | null> {
      const rows = await executor
        .select()
        .from(posts)
        .where(and(inWorkspace, eq(posts.id, id)));
      return rows[0] ?? null;
    },

    /** The post, locked for the rest of the transaction, so a change of status is decided once. */
    async getForUpdate(id: string): Promise<PostRow | null> {
      const rows = await executor
        .select()
        .from(posts)
        .where(and(inWorkspace, eq(posts.id, id)))
        .for('update');
      return rows[0] ?? null;
    },

    /**
     * A page of the posts of some projects, by their date (`scheduledAt`, else `plannedAt`,
     * else when made), newest first, then by when made and by id. The statuses and the id
     * are kept in SQL, before the page is cut. Each row comes with
     * the place it sorts at, for the cursor of the next page.
     */
    async list(
      projectIds: readonly string[],
      filter: PostListFilter = {},
    ): Promise<{ row: PostRow; place: PostListPlace }[]> {
      if (projectIds.length === 0) return [];
      if (filter.statuses !== undefined && filter.statuses.length === 0) return [];
      const after = filter.after;
      const rows = await executor
        .select({
          post: posts,
          sortAt: sql<string>`(${sortAt})::text`,
          createdAt: sql<string>`${posts.createdAt}::text`,
        })
        .from(posts)
        .where(
          and(
            inWorkspace,
            inArray(posts.projectId, [...projectIds]),
            filter.statuses === undefined ? undefined : inArray(posts.status, [...filter.statuses]),
            filter.id === undefined ? undefined : eq(posts.id, filter.id),
            after === undefined
              ? undefined
              : sql`(${sortAt}, ${posts.createdAt}, ${posts.id}) < (${after.sortAt}::timestamptz, ${after.createdAt}::timestamptz, ${after.id}::uuid)`,
          ),
        )
        .orderBy(desc(sortAt), desc(posts.createdAt), desc(posts.id))
        .limit(Math.min(filter.limit ?? POST_LIST_MAX, POST_LIST_MAX + 1));
      return rows.map(({ post, sortAt: at, createdAt }) => ({
        row: post,
        place: { sortAt: at, createdAt, id: post.id },
      }));
    },

    /** How many posts a project holds, whatever their status. */
    async countInProject(projectId: string): Promise<number> {
      const rows = await executor
        .select({ n: sql<number>`count(*)::int` })
        .from(posts)
        .where(and(inWorkspace, eq(posts.projectId, projectId)));
      return Number(rows[0]?.n ?? 0);
    },

    /** The posts of some projects that may wait on someone: those that need an OK, are approved or failed. */
    async listOpen(projectIds: readonly string[]): Promise<PostRow[]> {
      if (projectIds.length === 0) return [];
      return executor
        .select()
        .from(posts)
        .where(
          and(
            inWorkspace,
            inArray(posts.projectId, [...projectIds]),
            inArray(posts.status, ['needs_ok', 'approved', 'failed']),
          ),
        )
        .orderBy(asc(posts.createdAt));
    },

    /**
     * The posts of a project on the Calendar: `scheduledAt` from `from` to `to` (times), or
     * `plannedAt` from `fromDate` to `toDate`. Skipped posts are left out.
     */
    async onDates(
      projectId: string,
      range: { from: Date; to: Date; fromDate: string; toDate: string },
    ): Promise<PostRow[]> {
      return executor
        .select()
        .from(posts)
        .where(
          and(
            inWorkspace,
            eq(posts.projectId, projectId),
            sql`${posts.status} <> 'skipped'`,
            or(
              and(
                sql`${posts.scheduledAt} >= ${range.from.toISOString()}::timestamptz`,
                sql`${posts.scheduledAt} < ${range.to.toISOString()}::timestamptz`,
              ),
              and(
                isNull(posts.scheduledAt),
                sql`${posts.plannedAt} >= ${range.fromDate}::date`,
                sql`${posts.plannedAt} <= ${range.toDate}::date`,
              ),
            ),
          ),
        )
        .orderBy(asc(posts.scheduledAt), asc(posts.plannedAt));
    },

    /**
     * Every post of a project, without its media or thread, for the suggestions of Posts and
     * for Analytics. A project holds at most 5,000.
     */
    async ofProject(projectId: string) {
      return executor
        .select({
          id: posts.id,
          title: posts.title,
          text: posts.text,
          channel: posts.channel,
          status: posts.status,
          scheduledAt: posts.scheduledAt,
          plannedAt: posts.plannedAt,
          postedAt: posts.postedAt,
          source: posts.source,
        })
        .from(posts)
        .where(and(inWorkspace, eq(posts.projectId, projectId)));
    },

    /** The channels the project's posts have used, most used first, for the suggestions. */
    async channels(projectIds: readonly string[]): Promise<string[]> {
      if (projectIds.length === 0) return [];
      const rows = await executor
        .select({ channel: posts.channel, n: sql<number>`count(*)::int` })
        .from(posts)
        .where(and(inWorkspace, inArray(posts.projectId, [...projectIds])))
        .groupBy(posts.channel)
        .orderBy(desc(sql`count(*)`), asc(posts.channel))
        .limit(50);
      return rows.map((row) => row.channel);
    },

    async create(input: NewPost, stamp: Stamp): Promise<PostRow> {
      const rows = await executor
        .insert(posts)
        .values({
          ...input,
          // A post made as posted (the importer's) was sent when it was last changed.
          postedAt: input.status === 'posted' ? (input.postedAt ?? stamp.at ?? new Date()) : null,
          id: randomUUID(),
          workspaceId: scope.workspaceId,
          rev: 1,
          ...created(stamp),
        })
        .returning();
      return rows[0]!;
    },

    /**
     * The post of a project whose tracking key is `key`: the post whose
     * id starts with the key's twelve hex digits, read as a range of the primary key. Null
     * when none does, or when two do (a chance of about one in twenty million for a project's
     * 5,000 posts): a reading never counts for a post it might not mean.
     */
    async byTrackingKey(projectId: string, key: string): Promise<PostRow | null> {
      const match = /^tk-([0-9a-f]{8})([0-9a-f]{4})$/.exec(key.toLowerCase());
      if (!match) return null;
      const head = `${match[1]}-${match[2]}`;
      const rows = await executor
        .select()
        .from(posts)
        .where(
          and(
            inWorkspace,
            eq(posts.projectId, projectId),
            sql`${posts.id} >= ${`${head}-0000-0000-000000000000`}::uuid`,
            sql`${posts.id} <= ${`${head}-ffff-ffff-ffffffffffff`}::uuid`,
          ),
        )
        .limit(2);
      return rows.length === 1 ? rows[0]! : null;
    },

    /**
     * The links of the posted posts of a project that have one: the link a
     * person gave on the network, and the webhook's answer's `url`, the most recently sent
     * first, at most `POSTED_LINKS_MAX`. Social connectors' figures are matched to them.
     */
    async postedLinks(
      projectId: string,
    ): Promise<{ id: string; postedUrl: string | null; resultUrl: string | null }[]> {
      const resultUrl = sql<string | null>`${posts.result}->>'url'`;
      const rows = await executor
        .select({ id: posts.id, postedUrl: posts.postedUrl, resultUrl })
        .from(posts)
        .where(
          and(
            inWorkspace,
            eq(posts.projectId, projectId),
            eq(posts.status, 'posted'),
            or(isNotNull(posts.postedUrl), sql`${resultUrl} is not null`),
          ),
        )
        .orderBy(desc(posts.postedAt), asc(posts.id))
        .limit(POSTED_LINKS_MAX);
      return rows;
    },

    /**
     * Writes a change when the post is still in `expectStatus` (and at `expectRev` when
     * given). Null when it is not, so the caller answers 409 and writes nothing. A change of
     * status sets `postedAt` when the post becomes posted and clears it, and `postedUrl`,
     * when it no longer is.
     */
    async update(
      id: string,
      patch: PostPatch,
      stamp: Stamp,
      expect: { status: PostRow['status']; rev?: number },
    ): Promise<PostRow | null> {
      const sent =
        patch.status === undefined || patch.status === expect.status
          ? {}
          : patch.status === 'posted'
            ? { postedAt: stamp.at ?? new Date() }
            : // The link on the network goes with the post's being posted.
              { postedAt: null, postedUrl: null };
      const rows = await executor
        .update(posts)
        .set({ ...patch, ...sent, ...updated(stamp) })
        .where(
          and(
            inWorkspace,
            eq(posts.id, id),
            eq(posts.status, expect.status),
            expect.rev === undefined ? undefined : eq(posts.rev, expect.rev),
          ),
        )
        .returning();
      return rows[0] ?? null;
    },
  };
}

/** The most posted posts whose links one run of a social connector matches. */
export const POSTED_LINKS_MAX = 5_000;

/**
 * The approved posts of every workspace that may be due by `now`, for the publishing job:
 * `approved`, not `manual`, approved by a person, with a `scheduledAt` that has come (one
 * with none waits for a date or Send now), in a project that is not
 * archived, has an outbound webhook that is not disabled, and is in a workspace that is
 * not deleted. A post the job cannot send (posted by hand,
 * or its webhook disabled) is never read, so such posts cannot fill the run (H1). The
 * workspaces take turns: the first post of each, earliest first, then the
 * second of each, and at most `perWorkspace` of one. The job reads each again, locked, in
 * its own transaction before it moves it.
 */
export async function duePosts(
  executor: Executor,
  now: Date,
  limit = DUE_POSTS_MAX,
  perWorkspace = DUE_POSTS_PER_WORKSPACE,
): Promise<{ id: string; workspaceId: string; projectId: string }[]> {
  const dueAt = sql`${posts.scheduledAt}`;
  const ranked = executor
    .select({
      id: posts.id,
      workspaceId: posts.workspaceId,
      projectId: posts.projectId,
      dueAt: sql<Date>`${dueAt}`.as('due_at'),
      turn: sql<number>`row_number() over (partition by ${posts.workspaceId} order by ${dueAt}, ${posts.id})`.as(
        'turn',
      ),
    })
    .from(posts)
    .innerJoin(projects, eq(projects.id, posts.projectId))
    .innerJoin(workspaces, eq(workspaces.id, posts.workspaceId))
    .where(
      and(
        eq(posts.status, 'approved'),
        eq(posts.manual, false),
        eq(posts.approvedByKind, 'user'),
        // A post with no date waits for one, or for Send now; it is never due.
        lte(posts.scheduledAt, now),
        isNull(projects.archivedAt),
        isNull(workspaces.deletedAt),
        exists(
          executor
            .select({ one: sql`1` })
            .from(connectorInstalls)
            .where(
              and(
                eq(connectorInstalls.projectId, posts.projectId),
                eq(connectorInstalls.connector, 'webhook-publisher'),
                isNull(connectorInstalls.disabledAt),
              ),
            ),
        ),
      ),
    )
    .as('ranked');
  return executor
    .select({ id: ranked.id, workspaceId: ranked.workspaceId, projectId: ranked.projectId })
    .from(ranked)
    .where(lte(ranked.turn, perWorkspace))
    .orderBy(asc(ranked.turn), asc(ranked.dueAt), asc(ranked.id))
    .limit(limit);
}

/**
 * Posts that have been `sending` since before `before`: the server stopped between moving
 * one to `sending` and recording what the webhook answered. The job records them `failed`.
 */
export async function stuckSendingPosts(
  executor: Executor,
  before: Date,
): Promise<{ id: string; workspaceId: string }[]> {
  return executor
    .select({ id: posts.id, workspaceId: posts.workspaceId })
    .from(posts)
    .where(and(eq(posts.status, 'sending'), lt(posts.updatedAt, before)))
    .limit(100);
}

/**
 * The suggestions of Posts a person put away with Not now, each until a time. One person's
 * view state: no event.
 */
export function postSuggestionsHiddenRepository(executor: Executor, scope: WorkspaceScope) {
  const inWorkspace = eq(postSuggestionsHidden.workspaceId, scope.workspaceId);
  return {
    /** The keys the person put away in the project that are still away at `now`. */
    async keys(projectId: string, userId: string, now: Date): Promise<string[]> {
      const rows = await executor
        .select({ key: postSuggestionsHidden.key })
        .from(postSuggestionsHidden)
        .where(
          and(
            inWorkspace,
            eq(postSuggestionsHidden.projectId, projectId),
            eq(postSuggestionsHidden.userId, userId),
            sql`${postSuggestionsHidden.hiddenUntil} > ${now.toISOString()}::timestamptz`,
          ),
        );
      return rows.map((row) => row.key);
    },
    /** Puts one key away until `until`, replacing an earlier time. */
    async hide(projectId: string, userId: string, key: string, until: Date): Promise<void> {
      await executor
        .insert(postSuggestionsHidden)
        .values({ workspaceId: scope.workspaceId, projectId, userId, key, hiddenUntil: until })
        .onConflictDoUpdate({
          target: [
            postSuggestionsHidden.projectId,
            postSuggestionsHidden.userId,
            postSuggestionsHidden.key,
          ],
          set: { hiddenUntil: until },
        });
    },
  };
}

/** A person's ReviewSeen marks. One person's view state: no event. */
export function reviewSeenRepository(executor: Executor, scope: WorkspaceScope) {
  const inWorkspace = eq(reviewSeen.workspaceId, scope.workspaceId);
  return {
    async get(projectId: string, userId: string): Promise<ReviewSeenRow | null> {
      const rows = await executor
        .select()
        .from(reviewSeen)
        .where(
          and(inWorkspace, eq(reviewSeen.projectId, projectId), eq(reviewSeen.userId, userId)),
        );
      return rows[0] ?? null;
    },
    /** Moves the person's mark for the project to `at`. */
    async mark(projectId: string, userId: string, at: Date): Promise<ReviewSeenRow> {
      const rows = await executor
        .insert(reviewSeen)
        .values({ workspaceId: scope.workspaceId, projectId, userId, seenAt: at })
        .onConflictDoUpdate({
          target: [reviewSeen.projectId, reviewSeen.userId],
          set: { seenAt: at },
        })
        .returning();
      return rows[0]!;
    },
  };
}
