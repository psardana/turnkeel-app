import { z } from 'zod';
import { authorMarkers, draftMarks } from './card.js';
import { commonFields } from './common.js';
import { agentText, noticeField, personText, type TextKinds } from './human-text.js';
import { dateSchema, idSchema, timestampSchema } from './ids.js';
import { postStatuses } from './post-status.js';
import { refSchema } from './ref.js';
import { httpUrlSchema, longText, oneLineText } from './text.js';

/*
 * The post queue. A post is approved by a person and then either
 * handed to the project's outbound webhook by the publishing job, or posted by hand and
 * marked posted. Turnkeel posts to no network directly.
 */

export { postStatuses, type PostStatus } from './post-status.js';

/** What a post can be created as (`draft` or `needs_ok`). */
export const postCreateStatuses = ['draft', 'needs_ok'] as const;

export const POST_TITLE_MAX = 140;
export const POST_CHANNEL_MAX = 60;
export const POST_TEXT_MAX = 10_000;
/** The parts of a thread after its first, which is the post's `text`. */
export const POST_THREAD_MAX = 25;
export const POST_POLL_MIN = 2;
export const POST_POLL_MAX = 10;
export const POST_POLL_OPTION_MAX = 100;
export const POST_FILES_MAX = 10;
export const POST_PLANNED_NOTE_MAX = 80;
export const POST_HOW_MAX = 4_000;
/** How long after a person's Mark posted the server takes its Undo. */
export const POST_UNPOST_WINDOW_MS = 10 * 60 * 1000;

/**
 * The fields that are sent. A change to any of them, or to `manual`, clears an
 * approval. `plannedAt`, `plannedNote` and `how` are not sent and do not.
 */
export const postSentFields = [
  'title',
  'text',
  'thread',
  'poll',
  'fileIds',
  'channel',
  'link',
  'scheduledAt',
] as const;

export type PostSentField = (typeof postSentFields)[number];

/**
 * A post's tracking key: `tk-` and the first twelve hex digits of its id,
 * such as `tk-1a2b3c4d5e6f`. It is the `utm_campaign` of the post's tracked link and what a
 * reading of clicks or sign-ups names. Worked out from the id, so it is stored nowhere,
 * never changes, and every post has one from the day it is made.
 */
export const POST_TRACKING_KEY_PATTERN = /^tk-[0-9a-f]{12}$/;

/** What the webhook answered, stored as the post's `result`. Outside text. */
function resultOf<Always extends z.ZodType>(always: Always) {
  return z.strictObject({ url: always.optional(), id: always.optional() });
}

function postOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  return z.strictObject({
    ...commonFields,
    projectId: idSchema,
    /** The asset the post goes with; its variants' files may be the post's media. */
    assetId: idSchema.nullable(),
    /** The heading of the post's card and of its By hand row. */
    title: text.marked.nullable(),
    /** Free text with suggestions, whose author is not recorded: always wrapped. */
    channel: text.always,
    /** The post itself, or the first part of a thread. */
    text: text.marked,
    /** The parts of a thread after the first, in order. */
    thread: z.array(text.marked).nullable(),
    /** The options of a poll; `text` is its question. */
    poll: z.array(text.marked).nullable(),
    fileIds: z.array(idSchema),
    scheduledAt: timestampSchema.nullable(),
    /** A projected date. */
    plannedAt: dateSchema.nullable(),
    /** A short text after the date, such as "on launch day". */
    plannedNote: text.marked.nullable(),
    /** Posted by a person, never by the publishing job. */
    manual: z.boolean(),
    /** How to post it by hand. */
    how: text.marked.nullable(),
    /**
     * The address the post points to, sent with it. A person or an agent typed
     * it, so an agent reads it marked like the text.
     */
    link: text.marked.nullable(),
    /**
     * The campaign it belongs to, such as "Launch week": a name a person or an agent typed,
     * for filtering and grouping. It is not sent and changes no approval.
     */
    campaign: text.marked.nullable(),
    status: z.enum(postStatuses),
    /**
     * When it was sent: when the job's webhook took it, or a person pressed Mark posted.
     * Null while it is not `posted`.
     */
    postedAt: timestampSchema.nullable(),
    /**
     * The post's own link on the network, given when it was marked posted or later.
     * Null while it is not posted. A person or an agent typed it, so an
     * agent reads it marked like the link.
     */
    postedUrl: text.marked.nullable(),
    /** Always a person. Cleared by any change of a field that is sent, or of `manual`. */
    approvedBy: refSchema.nullable(),
    approvedAt: timestampSchema.nullable(),
    /**
     * The agent that approved it on the word of the person in `approvedBy`, with
     * posts:approve. Null when the person approved it themselves.
     */
    approvedAgentId: idSchema.nullable(),
    /** What that person said, as the agent quoted it: always wrapped for an agent. */
    approvedQuote: text.always.nullable(),
    result: resultOf(text.always).nullable(),
    /** Why the webhook failed, in Turnkeel's own words. */
    error: z.string().nullable(),
    /**
     * What the webhook's receiver said when it refused the post, at most 300 characters,
     * cleaned of control characters. Outside text: always wrapped for an
     * agent, and drawn as plain text.
     */
    receiverSaid: text.always.nullable(),
    source: z.strictObject({ kind: z.string(), ref: z.string() }).nullable(),
    textBy: z.enum(authorMarkers),
    /** A draft mark: the text was replaced from Draft in <language>. */
    textDraft: z.enum(draftMarks).nullable(),
    rev: z.number().int().positive(),
  });
}

function postFileOf<Always extends z.ZodType>(always: Always) {
  return z.strictObject({
    id: idSchema,
    /** A file name: always wrapped for an agent. */
    name: always,
    mime: z.string(),
    width: z.number().int().nullable(),
    height: z.number().int().nullable(),
  });
}

function postViewOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  return z.strictObject({
    post: postOf(text),
    /** The asset it names, when it names one the reader may read. */
    asset: z.strictObject({ id: idSchema, key: z.string(), title: text.marked }).nullable(),
    /** The files of `fileIds`, in their order, as far as they can be read. */
    files: z.array(postFileOf(text.always)),
    /** Whether the project has an outbound webhook (`webhook-publisher`) that sends it. */
    publisher: z.boolean(),
    /** The post's tracking key, its link's `utm_campaign`. */
    trackingKey: z.string(),
    /** How it did since it was sent; null while it is not posted. */
    results: postResultsSchema.nullable(),
    /**
     * The network's reference of the post, worked out from `postedUrl`, or from the
     * webhook's answer's `url` (`x:1858…`), which social connectors match their figures
     * to; null when neither names a post on a network Turnkeel reads.
     */
    networkRef: z.string().nullable(),
  });
}

export const postSchema = postOf(personText);
export type Post = z.infer<typeof postSchema>;
export const agentPostSchema = postOf(agentText);
export type AgentPost = z.infer<typeof agentPostSchema>;

/** One post with its asset and files. Every write to a post answers with it. */
export const postViewSchema = postViewOf(personText);
export type PostView = z.infer<typeof postViewSchema>;
export const agentPostViewSchema = z.strictObject({
  ...postViewOf(agentText).shape,
  ...noticeField,
});
export type AgentPostView = z.infer<typeof agentPostViewSchema>;

function postListOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  return z.strictObject({
    items: z.array(postViewOf(text)),
    /** Whether the project has an outbound webhook. The same for every item. */
    publisher: z.boolean(),
    /** Channels the project's posts have used, for the suggestions of the channel field. */
    channels: z.array(text.always),
    /** The server's time, which the ten minutes of an Undo count from. */
    now: timestampSchema,
    /** `after` of the next page, or null on the last one. */
    nextAfter: z.string().nullable(),
  });
}

/** `GET /workspaces/:ws/projects/:p/posts`. */
export const postListSchema = postListOf(personText);
export type PostList = z.infer<typeof postListSchema>;
export const agentPostListSchema = z.strictObject({
  ...postListOf(agentText).shape,
  ...noticeField,
});
export type AgentPostList = z.infer<typeof agentPostListSchema>;

/**
 * The query of the post list: the statuses to keep, one post by id, and the page: at most
 * `limit` posts (100 unless given, at most 500) after `after`, the `nextAfter` of the page
 * before. The statuses and the id are applied before the page is cut.
 */
export const postListQuerySchema = z.strictObject({
  status: z
    .string()
    .transform((value) => value.split(',').map((part) => part.trim()))
    .pipe(z.array(z.enum(postStatuses)).min(1))
    .optional(),
  post: idSchema.optional(),
  limit: z.coerce.number().int().min(1).max(POST_PAGE_MAX).optional(),
  after: z.string().min(1).max(200).optional(),
});

export type PostListQuery = z.infer<typeof postListQuerySchema>;

const postTitleSchema = oneLineText(POST_TITLE_MAX);
const postChannelSchema = oneLineText(POST_CHANNEL_MAX);
const postTextSchema = longText(POST_TEXT_MAX).refine((value) => value.trim().length > 0, {
  message: 'Write the post.',
  params: { unprocessable: true },
});
const postThreadSchema = z.array(postTextSchema).min(1).max(POST_THREAD_MAX);
const postPollSchema = z
  .array(oneLineText(POST_POLL_OPTION_MAX))
  .min(POST_POLL_MIN)
  .max(POST_POLL_MAX);
const postFileIdsSchema = z
  .array(idSchema)
  .max(POST_FILES_MAX)
  .refine(
    (ids) => new Set(ids.map((id) => id.toLowerCase())).size === ids.length,
    'Give each file once.',
  );

/** The fields a post is written with, at its creation and in an edit. */
const postFields = {
  title: postTitleSchema.nullable(),
  channel: postChannelSchema,
  text: postTextSchema,
  thread: postThreadSchema.nullable(),
  poll: postPollSchema.nullable(),
  fileIds: postFileIdsSchema,
  scheduledAt: timestampSchema.nullable(),
  plannedAt: dateSchema.nullable(),
  plannedNote: oneLineText(POST_PLANNED_NOTE_MAX).nullable(),
  manual: z.boolean(),
  how: longText(POST_HOW_MAX).nullable(),
  link: httpUrlSchema.nullable(),
  campaign: oneLineText(POST_CAMPAIGN_MAX).nullable(),
} as const;

const notBoth = (value: { thread?: unknown; poll?: unknown }) =>
  !(Array.isArray(value.thread) && Array.isArray(value.poll));

/**
 * `POST /workspaces/:ws/projects/:p/posts`, under `post.write`. A post is created as
 * `draft` (unless `status` says `needs_ok`), with no approval. A post has a thread or a
 * poll, not both. Its files were uploaded by the same person with the purpose
 * `post_media`, or are attached to a variant of `assetId`.
 */
export const createPostRequestSchema = z
  .strictObject({
    channel: postFields.channel,
    text: postFields.text,
    title: postFields.title.optional(),
    thread: postFields.thread.optional(),
    poll: postFields.poll.optional(),
    fileIds: postFields.fileIds.optional(),
    scheduledAt: postFields.scheduledAt.optional(),
    plannedAt: postFields.plannedAt.optional(),
    plannedNote: postFields.plannedNote.optional(),
    manual: postFields.manual.optional(),
    how: postFields.how.optional(),
    link: postFields.link.optional(),
    campaign: postFields.campaign.optional(),
    assetId: idSchema.nullable().optional(),
    status: z.enum(postCreateStatuses).optional(),
  })
  .refine(notBoth, 'A post has a thread or a poll, not both.');

export type CreatePostRequest = z.infer<typeof createPostRequestSchema>;

/**
 * `PATCH /posts/:id`, under `post.write`. It carries the `rev` it was
 * based on. It never takes `status`, `approvedBy`, `approvedAt`, `result` or
 * `error`: a body that names one is refused. A change of a field that is sent, or
 * of `manual`, clears an approval. `draft` names the assistant call that a new
 * `text` came from.
 */
export const updatePostRequestSchema = z
  .strictObject({
    rev: z.number().int().positive(),
    channel: postFields.channel.optional(),
    text: postFields.text.optional(),
    title: postFields.title.optional(),
    thread: postFields.thread.optional(),
    poll: postFields.poll.optional(),
    fileIds: postFields.fileIds.optional(),
    scheduledAt: postFields.scheduledAt.optional(),
    plannedAt: postFields.plannedAt.optional(),
    plannedNote: postFields.plannedNote.optional(),
    manual: postFields.manual.optional(),
    how: postFields.how.optional(),
    link: postFields.link.optional(),
    campaign: postFields.campaign.optional(),
    draft: idSchema.optional(),
  })
  .refine((value) => Object.keys(value).length > 1, 'Say what to change.')
  .refine(notBoth, 'A post has a thread or a poll, not both.');

export type UpdatePostRequest = z.infer<typeof updatePostRequestSchema>;

/**
 * The input of the MCP tool `save_post` and of `turnkeel post save`:
 * without `post` it creates a post, as a draft or, with `submit`, asking for an OK; with
 * `post` and the `rev` it was based on it edits that post (R22 and R36 hold as for PATCH),
 * and `submit` then asks for an OK of a draft. It never approves, marks posted or sends.
 */
export const savePostInputSchema = z
  .strictObject({
    post: idSchema.optional(),
    rev: z.number().int().positive().optional(),
    submit: z.boolean().optional(),
    channel: postFields.channel.optional(),
    text: postFields.text.optional(),
    title: postFields.title.optional(),
    thread: postFields.thread.optional(),
    poll: postFields.poll.optional(),
    fileIds: postFields.fileIds.optional(),
    scheduledAt: postFields.scheduledAt.optional(),
    plannedAt: postFields.plannedAt.optional(),
    plannedNote: postFields.plannedNote.optional(),
    manual: postFields.manual.optional(),
    how: postFields.how.optional(),
    link: postFields.link.optional(),
    campaign: postFields.campaign.optional(),
    assetId: idSchema.nullable().optional(),
  })
  .refine(
    (value) => value.post === undefined || value.rev !== undefined,
    'Give the rev of the post you edit.',
  )
  .refine(
    (value) =>
      value.post !== undefined || (value.channel !== undefined && value.text !== undefined),
    'A new post needs a channel and a text.',
  )
  .refine(
    (value) => value.post === undefined || value.assetId === undefined,
    'The asset a post goes with is set when it is made.',
  )
  .refine(notBoth, 'A post has a thread or a poll, not both.');

export type SavePostInput = z.infer<typeof savePostInputSchema>;

/**
 * `POST /posts/:id/approve` (and Try again on a failed post). `rev` is the revision the
 * person read, and is required: an approval covers the content it
 * was given on, so a post edited since is refused with 409 `rev_mismatch` and the
 * current post.
 */
export const approvePostRequestSchema = z.strictObject({
  rev: z.number().int().positive(),
  /** An agent with posts:approve names the person whose word it is. */
  ...onWordFields,
});

/** `approve_post` takes the `rev` read with `list_posts` too. */
export const approvePostInputSchema = postOnWordInputSchema.extend({
  rev: z.number().int().positive(),
});

export type ApprovePostRequest = z.infer<typeof approvePostRequestSchema>;

/**
 * `POST /posts/:id/submit`: asks for an OK of a draft. It may carry an edit with the `rev`
 * it was based on, which is saved with the Submit in one transaction, as `save_post` does
 * (`turnkeel post save <id> --submit`). A post that is not a draft is refused with 409
 * before anything is written.
 */
export const submitPostRequestSchema = z
  .strictObject({
    rev: z.number().int().positive().optional(),
    channel: postFields.channel.optional(),
    text: postFields.text.optional(),
    title: postFields.title.optional(),
    thread: postFields.thread.optional(),
    poll: postFields.poll.optional(),
    fileIds: postFields.fileIds.optional(),
    scheduledAt: postFields.scheduledAt.optional(),
    plannedAt: postFields.plannedAt.optional(),
    plannedNote: postFields.plannedNote.optional(),
    manual: postFields.manual.optional(),
    how: postFields.how.optional(),
    link: postFields.link.optional(),
    campaign: postFields.campaign.optional(),
  })
  .refine(
    (value) => Object.keys(value).length === 0 || value.rev !== undefined,
    'Give the rev of the post you edit.',
  )
  .refine(notBoth, 'A post has a thread or a poll, not both.');

/** The answer of a PATCH whose `rev` was out of date: the error, and the post as it is now. */
export const postRevConflictSchema = z.strictObject({
  error: z.strictObject({
    code: z.literal('rev_mismatch'),
    message: z.string(),
    rule: z.string().optional(),
  }),
  current: postViewSchema,
});

export type PostRevConflict = z.infer<typeof postRevConflictSchema>;

/**
 * The body the outbound webhook posts: the post's id,
 * the fields that are sent, short-lived URLs for its files, who approved it and when, and
 * `sentAt`. The receiver checks `X-Turnkeel-Signature` and `sentAt`.
 */
export const webhookPostBodySchema = z.strictObject({
  id: idSchema,
  title: z.string().nullable(),
  text: z.string(),
  thread: z.array(z.string()).nullable(),
  poll: z.array(z.string()).nullable(),
  channel: z.string(),
  link: z.string().nullable(),
  scheduledAt: timestampSchema.nullable(),
  files: z.array(z.strictObject({ url: z.string(), name: z.string(), mime: z.string() })),
  approvedBy: refSchema,
  approvedAt: timestampSchema,
  sentAt: timestampSchema,
});

export type WebhookPostBody = z.infer<typeof webhookPostBodySchema>;
