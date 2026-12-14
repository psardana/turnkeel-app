import {
  POST_UNPOST_WINDOW_MS,
  postSentFields,
  type PostSentField,
  type PostStatus,
  type Ref,
  type Turn,
} from '@turnkeel/protocol';

/*
 * The post queue: whose turn a post is, the table of every
 * allowed change of status, what an edit does to an approval, and when the
 * publishing job may take a post. Pure functions; the server's services and its job ask
 * them, so a REST call, the page and the job cannot disagree about what is allowed.
 */

/** What a post's turn needs. */
export interface PostForTurn {
  readonly status: PostStatus;
  readonly manual: boolean;
  /** Whether the project has an outbound webhook (an enabled `webhook-publisher` install). */
  readonly publisher: boolean;
  /**
   * When it goes out. An approved post the job sends that has none waits for a date or
   * Send now; left out, the post is taken to have one.
   */
  readonly scheduledAt?: string | Date | null;
}

/** Whether the job sends an approved post, or a person marks it posted. */
export function sentByJob(post: Pick<PostForTurn, 'manual' | 'publisher'>): boolean {
  return !post.manual && post.publisher;
}

/**
 * Whose turn a post is: anyone who may approve posts while it needs an OK; anyone
 * who may mark it posted while it is approved and either `manual` or in a project without
 * an outbound webhook; anyone who may send posts while it is approved for the webhook with
 * no date, to set one or press Send now; anyone who may approve posts
 * when it failed, because trying again is an approval. Otherwise nobody: a draft, a post
 * the job will send at its time, one being sent, posted or skipped.
 */
export function postTurn(post: PostForTurn): Turn {
  switch (post.status) {
    case 'needs_ok':
      return { holder: { can: 'post.approve' }, reason: 'approve' };
    case 'approved':
      if (!sentByJob(post)) return { holder: { can: 'post.send' }, reason: 'send' };
      return post.scheduledAt === null
        ? { holder: { can: 'post.send' }, reason: 'schedule' }
        : { holder: null, reason: 'none' };
    case 'failed':
      return { holder: { can: 'post.approve' }, reason: 'retry' };
    default:
      return { holder: null, reason: 'none' };
  }
}

/** A change of status a person or an agent asks for, by its endpoint. */
export type PostMove =
  'submit' | 'approve' | 'unapprove' | 'skip' | 'restore' | 'posted' | 'unpost';

/** The action each change of status needs. */
export const postMoveActions = {
  submit: 'post.write',
  approve: 'post.approve',
  unapprove: 'post.approve',
  skip: 'post.skip',
  restore: 'post.skip',
  posted: 'post.send',
  unpost: 'post.send',
} as const satisfies Record<PostMove, string>;

/** What a change of status reads of a post. */
export interface PostForMove extends PostForTurn {
  readonly approvedBy: Ref | null;
  /**
   * The status a person's Mark posted took the post from, which its Undo puts back
   * Null or left out: `approved`, as for a post marked before this was recorded.
   */
  readonly postedFrom?: 'approved' | 'failed' | null;
}

/**
 * The status a change leads to, or null when the table below does not have it (the
 * server answers 409). The Undo of Mark posted is checked further by `unpostAllowed`.
 *
 * | From                                   | Move      | To         |
 * |----------------------------------------|-----------|------------|
 * | draft                                  | submit    | needs_ok   |
 * | needs_ok, failed                       | approve   | approved   |
 * | approved                               | unapprove | needs_ok   |
 * | approved, sent by a person             | posted    | posted     |
 * | failed with its approval               | posted    | posted     |
 * | draft, needs_ok, approved, failed      | skip      | skipped    |
 * | skipped                                | restore   | needs_ok   |
 * | posted, marked from approved           | unpost    | approved   |
 * | posted, marked from failed             | unpost    | failed     |
 *
 * `sending` allows nothing: only the job moves a post out of it. `posted` is final apart
 * from the Undo, which puts back the status Mark posted took the post from: a failed post
 * goes back to `failed`, with its error, so that only a person who may approve can have
 * it sent again (Try again), never Mark posted and its Undo.
 */
export function postMoveTarget(move: PostMove, post: PostForMove): PostStatus | null {
  const from = post.status;
  switch (move) {
    case 'submit':
      return from === 'draft' ? 'needs_ok' : null;
    case 'approve':
      return from === 'needs_ok' || from === 'failed' ? 'approved' : null;
    case 'unapprove':
      return from === 'approved' ? 'needs_ok' : null;
    case 'posted':
      // R36: an approved post, when a person posts it; a failed one while its approval is on it.
      if (from === 'approved') return sentByJob(post) ? null : 'posted';
      return from === 'failed' && post.approvedBy !== null ? 'posted' : null;
    case 'skip':
      return from === 'draft' || from === 'needs_ok' || from === 'approved' || from === 'failed'
        ? 'skipped'
        : null;
    case 'restore':
      return from === 'skipped' ? 'needs_ok' : null;
    case 'unpost':
      return from === 'posted' ? (post.postedFrom ?? 'approved') : null;
  }
}

/** Whether a change of status clears the approval a post has. */
export function moveClearsApproval(move: PostMove): boolean {
  return move === 'unapprove' || move === 'restore';
}

/**
 * The Undo of Mark posted: only a post that a person marked posted,
 * only that person, within ten minutes of the mark. A posted post cannot be edited, so
 * its `updatedBy` and `updatedAt` are the mark; a post the job sent was last written by
 * the system and is never unposted.
 */
export function unpostAllowed(
  post: { readonly status: PostStatus; readonly updatedBy: Ref | { kind: 'system' } },
  caller: Ref,
  updatedAt: Date,
  now: Date,
): boolean {
  if (post.status !== 'posted') return false;
  const by = post.updatedBy;
  if (by.kind !== 'user' || caller.kind !== 'user') return false;
  if (by.id.toLowerCase() !== caller.id.toLowerCase()) return false;
  const age = now.getTime() - updatedAt.getTime();
  return age >= 0 && age <= POST_UNPOST_WINDOW_MS;
}

/** The statuses in which a post can be edited. */
export function postEditable(status: PostStatus): boolean {
  return status !== 'sending' && status !== 'posted';
}

/** A post's fields as an edit compares them. */
export interface PostFields {
  readonly title: string | null;
  readonly channel: string;
  readonly text: string;
  readonly thread: readonly string[] | null;
  readonly poll: readonly string[] | null;
  readonly fileIds: readonly string[];
  readonly scheduledAt: string | null;
  readonly plannedAt: string | null;
  readonly plannedNote: string | null;
  readonly manual: boolean;
  readonly how: string | null;
  readonly link: string | null;
  /** Not sent, so a change of it clears no approval. */
  readonly campaign: string | null;
}

const sameValue = (a: unknown, b: unknown): boolean => {
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((value, index) => sameValue(value, b[index]));
  }
  if (typeof a === 'string' && typeof b === 'string' && isTime(a) && isTime(b)) {
    return Date.parse(a) === Date.parse(b);
  }
  return a === b;
};

const isTime = (value: string) => /^\d{4}-\d{2}-\d{2}T/.test(value);

/** What an edit changes, field by field, as `[before, after]`. A field it does not name is left. */
export function postChanges(
  before: PostFields,
  patch: Partial<PostFields>,
): Partial<Record<keyof PostFields, [unknown, unknown]>> {
  const changes: Partial<Record<keyof PostFields, [unknown, unknown]>> = {};
  for (const field of Object.keys(patch) as (keyof PostFields)[]) {
    const after = patch[field];
    if (after === undefined) continue;
    if (!sameValue(before[field], after)) changes[field] = [before[field], after];
  }
  return changes;
}

/**
 * Whether an edit clears the approval: it changes a field that is sent, or `manual`,
 * of a post that is `approved`, or `failed` with its approval. Such a post returns to
 * `needs_ok`. The fields that are not sent (`plannedAt`, `plannedNote`, `how`) do not.
 */
export function editResetsApproval(
  post: {
    readonly status: PostStatus;
    readonly approvedBy: Ref | null;
    readonly scheduledAt?: string | Date | null;
  },
  changed: readonly (keyof PostFields)[],
): boolean {
  // The first date of an approved post that has none keeps its approval:
  // the approval said "whenever", and the content is the same. A later change of it does not.
  if (
    post.status === 'approved' &&
    post.scheduledAt === null &&
    changed.length > 0 &&
    changed.every((field) => field === 'scheduledAt' || !isSentOrManual(field))
  ) {
    return false;
  }
  const resets = changed.some(
    (field) => field === 'manual' || (postSentFields as readonly string[]).includes(field),
  );
  if (!resets) return false;
  if (post.status === 'approved') return true;
  return post.status === 'failed';
}

function isSentOrManual(field: keyof PostFields): boolean {
  return field === 'manual' || (postSentFields as readonly string[]).includes(field);
}

/** The fields that are sent, for a place that names them. */
export const sentFields: readonly PostSentField[] = postSentFields;

/**
 * Whether the publishing job may take a post now: it is `approved`,
 * not `manual`, approved by a person, due, and the project has the outbound webhook. A
 * post is due when its `scheduledAt` has come. One with no `scheduledAt` is never due by
 * itself: it waits for a date or for Send now, which passes `sendNow`.
 */
export function readyToSend(
  post: PostForTurn & {
    readonly approvedBy: Ref | null;
    readonly scheduledAt: Date | string | null;
  },
  now: Date,
  sendNow = false,
): boolean {
  if (post.status !== 'approved' || !sentByJob(post)) return false;
  if (post.approvedBy === null || post.approvedBy.kind !== 'user') return false;
  if (post.scheduledAt === null) return sendNow;
  return new Date(post.scheduledAt).getTime() <= now.getTime();
}

/** What Your turn asks of the viewer on a Post line (the context column). */
export function postAsk(turn: Turn): 'approve' | 'mark_posted' | 'try_again' | 'set_date' | null {
  switch (turn.reason) {
    case 'approve':
      return 'approve';
    case 'schedule':
      return 'set_date';
    case 'send':
      return 'mark_posted';
    case 'retry':
      return 'try_again';
    default:
      return null;
  }
}

/**
 * The source of Draft in <language> on a text asset: the first locale in the
 * project's `locales[]`, other than the one asked for, whose variant has text. Null when
 * there is none: the request does not fit the item (422), and the page draws no control.
 * The server and the page both ask this, so they cannot pick differently.
 */
export function draftSourceOf<Variant extends { locale: string; text: string | null }>(
  projectLocales: readonly string[],
  target: string,
  variants: readonly Variant[],
): { locale: string; text: string } | null {
  const lower = (value: string) => value.toLowerCase();
  for (const locale of projectLocales) {
    if (lower(locale) === lower(target)) continue;
    const variant = variants.find(
      (one) => lower(one.locale) === lower(locale) && one.text !== null && one.text.trim() !== '',
    );
    if (variant && variant.text !== null) return { locale: variant.locale, text: variant.text };
  }
  return null;
}
