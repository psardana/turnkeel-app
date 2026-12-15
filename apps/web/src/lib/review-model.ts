import { draftSourceOf as draftSourceIn, postMoveTarget, sentByJob } from '@turnkeel/core';
import type { AssetDecision, AssetView, Post, PostStatus, Ref } from '@turnkeel/protocol';
import { dayKey } from '@/lib/dates';

/*
 * What the Review tab works out, as pure functions so they are
 * tested on their own: where an asset stands and what its card says, which locales
 * changed since its decision (Show differences), the filters and counts of the Review
 * view, and a post's buttons, date line and day.
 */

// --- Assets -----------------------------------------------------------------------------

/**
 * Where an asset stands for its card: no decision yet; approved, or needs
 * changes, and unchanged since; or changed since that decision, which reads "Changed
 * since … approved" after an approval and "Redone since …'s note" after Needs changes.
 */
export type AssetStanding =
  | { kind: 'open' }
  | { kind: 'approved'; decision: AssetDecision }
  | { kind: 'changes'; decision: AssetDecision }
  | { kind: 'changed'; decision: AssetDecision }
  | { kind: 'redone'; decision: AssetDecision };

export function standingOf(
  view: Pick<AssetView, 'decision' | 'changedSinceDecision'>,
): AssetStanding {
  const { decision } = view;
  if (decision === null) return { kind: 'open' };
  if (decision.status === 'approved') {
    return view.changedSinceDecision
      ? { kind: 'changed', decision }
      : { kind: 'approved', decision };
  }
  return view.changedSinceDecision ? { kind: 'redone', decision } : { kind: 'changes', decision };
}

/**
 * Which of Approve and Needs changes is pressed: the decision that counts, never one
 * that was given on content that has changed since.
 */
export function pressedDecision(standing: AssetStanding): 'approved' | 'changes' | null {
  if (standing.kind === 'approved') return 'approved';
  if (standing.kind === 'changes') return 'changes';
  return null;
}

/** How one locale stands against the asset's decision (Show differences). */
export type LocaleDiff =
  | { locale: string; kind: 'same' }
  | { locale: string; kind: 'changed'; at: string }
  | { locale: string; kind: 'added'; at: string }
  | { locale: string; kind: 'removed' };

const lower = (value: string) => value.toLowerCase();

/**
 * Each locale of the asset and of its decision, compared by content hash with what the
 * decision recorded: the same content, changed content, a locale added
 * since, or one removed since. There is no picture of what was decided on: the decision
 * keeps hashes, so a changed figure is outlined whole, never in part. In the order of
 * `locales` (the project's), then any other locale in the order the asset has them.
 */
export function localeDiffs(
  view: Pick<AssetView, 'decision' | 'variants'>,
  locales: readonly string[],
): LocaleDiff[] {
  const decision = view.decision;
  if (decision === null) return [];
  const hashes = new Map(
    Object.entries(decision.hashes).map(([locale, hash]) => [lower(locale), hash]),
  );
  const variants = new Map(view.variants.map((variant) => [lower(variant.locale), variant]));
  const order = [
    ...locales.map(lower),
    ...view.variants.map((variant) => lower(variant.locale)),
    ...hashes.keys(),
  ].filter((locale, index, all) => all.indexOf(locale) === index);
  const result: LocaleDiff[] = [];
  for (const locale of order) {
    const variant = variants.get(locale);
    const hash = hashes.get(locale);
    if (variant && hash !== undefined) {
      result.push(
        variant.sha256.toLowerCase() === hash.toLowerCase()
          ? { locale: variant.locale, kind: 'same' }
          : { locale: variant.locale, kind: 'changed', at: variant.changedAt },
      );
    } else if (variant) {
      result.push({ locale: variant.locale, kind: 'added', at: variant.changedAt });
    } else if (hash !== undefined) {
      result.push({ locale, kind: 'removed' });
    }
  }
  return result;
}

/** The filters of the Review view, in the order the page offers them. */
export const assetFilters = ['needs_ok', 'new', 'changes', 'approved', 'all'] as const;

export type AssetFilter = (typeof assetFilters)[number];

/**
 * The filters a viewer is offered, and the one that holds when the URL names none:
 * "Needs your OK" holds the assets whose turn is `asset.decide`, for a viewer who may
 * decide; anyone else has no such filter and starts on All.
 */
export function filtersFor(canDecide: boolean): { filters: AssetFilter[]; initial: AssetFilter } {
  return canDecide
    ? { filters: [...assetFilters], initial: 'needs_ok' }
    : { filters: assetFilters.filter((filter) => filter !== 'needs_ok'), initial: 'all' };
}

/**
 * Whether an asset is new for the viewer: proposed, or a variant changed,
 * after their `seenAt` for the project. With no `seenAt` yet, every asset is new.
 */
export function isNewSince(
  view: Pick<AssetView, 'asset' | 'variants'>,
  seenAt: string | null,
): boolean {
  if (seenAt === null) return true;
  const seen = Date.parse(seenAt);
  if (Date.parse(view.asset.createdAt) > seen) return true;
  return view.variants.some((variant) => Date.parse(variant.changedAt) > seen);
}

export function matchesFilter(
  view: AssetView,
  filter: AssetFilter,
  seenAt: string | null,
): boolean {
  switch (filter) {
    case 'needs_ok':
      return view.status === 'waiting';
    case 'new':
      return isNewSince(view, seenAt);
    case 'changes':
      return view.status === 'changes';
    case 'approved':
      return view.status === 'approved';
    case 'all':
      return true;
  }
}

/** The head's counts: open, approved, needs changes. */
export function assetCounts(items: readonly Pick<AssetView, 'status'>[]) {
  return {
    open: items.filter((item) => item.status === 'waiting').length,
    approved: items.filter((item) => item.status === 'approved').length,
    changes: items.filter((item) => item.status === 'changes').length,
  };
}

/** When an asset was last proposed or changed: the newest of its variants' changes. */
export function proposedAt(view: Pick<AssetView, 'asset' | 'variants'>): string {
  return view.variants.reduce(
    (newest, variant) => (variant.changedAt > newest ? variant.changedAt : newest),
    view.asset.createdAt,
  );
}

/**
 * Whether a locale of a text asset may be drafted by the assistant: the asset
 * is text, and another locale of the project has text. The source is `core.draftSourceOf`,
 * which the server asks too: a locale that is not the project's is never the source.
 */
export function draftSourceOf(
  view: Pick<AssetView, 'asset' | 'variants'>,
  locale: string,
  locales: readonly string[],
): { locale: string; text: string } | null {
  if (view.asset.kind !== 'text') return null;
  return draftSourceIn(locales, locale, view.variants);
}

/**
 * The body of a propose that keeps every variant as it stands and puts `text` in one
 * locale (Save as <language> text): the ordinary propose, with `draft` naming the call.
 */
export function proposeWithText(
  view: Pick<AssetView, 'asset' | 'group' | 'variants'>,
  locale: string,
  text: string,
  callId: string,
) {
  const others = view.variants
    .filter((variant) => lower(variant.locale) !== lower(locale))
    .map((variant) =>
      variant.fileId !== null
        ? { locale: variant.locale, fileId: variant.fileId }
        : { locale: variant.locale, text: variant.text ?? '' },
    );
  return {
    title: view.asset.title,
    group: view.group.key,
    kind: view.asset.kind,
    ...(view.asset.note !== null ? { note: view.asset.note } : {}),
    flags: [...view.asset.flags],
    variants: [...others, { locale, text, draft: callId }],
  };
}

/** A language's name from the browser, or the tag itself when it has none. */
export function languageName(locale: string): string {
  try {
    const names = new Intl.DisplayNames(['en'], { type: 'language' });
    return names.of(locale) ?? locale;
  } catch {
    return locale;
  }
}

// --- Posts ------------------------------------------------------------------------------

/** What a person may do with the posts of a project. */
export interface PostAbilities {
  /** Create, edit, submit (`post.write`). */
  write: boolean;
  /** Skip and Bring back (`post.skip`). */
  skip: boolean;
  /** Approve, Undo approval, Try again (`post.approve`). */
  approve: boolean;
  /** Mark posted and its Undo (`post.send`). */
  send: boolean;
  /** Draft in… (`assistant.draft` and `post.write`); whether the assistant is on is asked apart. */
  translate: boolean;
}

/** A button of a post, in the order it is drawn. */
export type PostAction =
  | 'submit'
  | 'approve'
  | 'retry'
  | 'unapprove'
  | 'posted'
  | 'send_now'
  | 'restore'
  | 'edit'
  | 'draft'
  | 'copy'
  | 'skip';

/**
 * The buttons a post shows to a viewer (the table of every change of status; a control
 * the role may not use is not drawn). The changes of status are
 * asked of `postMoveTarget`, the same function the server asks. Copy text is on manual
 * posts, failed ones, and approved posts in a project with no outbound webhook. The
 * post's `link` is part of what is sent, shown with the post, and no button
 * opens it as a channel. Draft in… is on a post that can be edited
 * and has no thread and no poll. Send now is on an approved post the webhook sends that has
 * no date, which waits for a date or for it.
 */
export function postActions(
  post: Pick<Post, 'status' | 'manual' | 'approvedBy' | 'thread' | 'poll'> &
    Partial<Pick<Post, 'scheduledAt'>>,
  publisher: boolean,
  can: PostAbilities,
): PostAction[] {
  const subject = { ...post, publisher };
  const allows = (move: Parameters<typeof postMoveTarget>[0]) =>
    postMoveTarget(move, subject) !== null;
  const editable = post.status !== 'sending' && post.status !== 'posted';
  const actions: PostAction[] = [];
  if (can.write && allows('submit')) actions.push('submit');
  if (can.approve && allows('approve'))
    actions.push(post.status === 'failed' ? 'retry' : 'approve');
  if (can.approve && allows('unapprove')) actions.push('unapprove');
  if (can.send && allows('posted')) actions.push('posted');
  if (
    can.send &&
    post.status === 'approved' &&
    post.scheduledAt === null &&
    sentByJob({ manual: post.manual, publisher })
  ) {
    actions.push('send_now');
  }
  if (can.skip && allows('restore')) actions.push('restore');
  if (can.write && editable) actions.push('edit');
  if (can.translate && editable && post.thread === null && post.poll === null) {
    actions.push('draft');
  }
  const byHand =
    post.manual || post.status === 'failed' || (post.status === 'approved' && !publisher);
  if (byHand) actions.push('copy');
  if (can.skip && allows('skip')) actions.push('skip');
  return actions;
}

/** Whether the publishing job sends this post once it is approved. */
export function sentByWebhook(post: Pick<Post, 'manual'>, publisher: boolean): boolean {
  return sentByJob({ manual: post.manual, publisher });
}

/**
 * A post's date line: `scheduledAt`; else `plannedAt`, marked Projected; else
 * "No date yet"; then `plannedNote` when there is one.
 */
export type PostDate =
  { kind: 'scheduled'; at: string } | { kind: 'planned'; date: string } | { kind: 'none' };

export function postDateOf(post: Pick<Post, 'scheduledAt' | 'plannedAt'>): PostDate {
  if (post.scheduledAt !== null) return { kind: 'scheduled', at: post.scheduledAt };
  if (post.plannedAt !== null) return { kind: 'planned', date: post.plannedAt };
  return { kind: 'none' };
}

/** The day a post is on, in the viewer's time zone for a time: its group in the queue. Null for none. */
export function postDay(
  post: Pick<Post, 'scheduledAt' | 'plannedAt'>,
  timeZone?: string,
): string | null {
  if (post.scheduledAt !== null) return dayKey(post.scheduledAt, timeZone);
  return post.plannedAt;
}

/**
 * The queue grouped by date: one group per day, earliest first, each in the
 * order of its time, and the posts with no date at the end.
 */
export function postsByDay<
  P extends { post: Pick<Post, 'scheduledAt' | 'plannedAt' | 'createdAt'> },
>(items: readonly P[], timeZone?: string): { day: string | null; items: P[] }[] {
  const days = new Map<string | null, P[]>();
  for (const item of items) {
    const day = postDay(item.post, timeZone);
    const list = days.get(day);
    if (list) list.push(item);
    else days.set(day, [item]);
  }
  const sortKey = (item: P) => item.post.scheduledAt ?? `${item.post.plannedAt ?? ''}T99`;
  return [...days.entries()]
    .sort(([a], [b]) => (a === null ? 1 : b === null ? -1 : a < b ? -1 : a > b ? 1 : 0))
    .map(([day, list]) => ({
      day,
      items: [...list].sort((a, b) => {
        const first = sortKey(a);
        const second = sortKey(b);
        if (first !== second) return first < second ? -1 : 1;
        return a.post.createdAt < b.post.createdAt ? -1 : 1;
      }),
    }));
}

/** What a post's state tag says and how it is drawn. */
export function postStateTone(status: PostStatus): 'passed' | 'open' | 'failed' | 'aside' {
  switch (status) {
    case 'approved':
    case 'posted':
      return 'passed';
    case 'needs_ok':
    case 'sending':
      return 'open';
    case 'failed':
      return 'failed';
    case 'draft':
    case 'skipped':
      return 'aside';
  }
}

/** The text Copy text puts on the clipboard: the post, its parts or its options, as written. */
export function postCopyText(post: Pick<Post, 'text' | 'thread' | 'poll'>): string {
  if (post.thread) return [post.text, ...post.thread].join('\n\n');
  if (post.poll) return [post.text, ...post.poll.map((option) => `- ${option}`)].join('\n');
  return post.text;
}

/** Whether a ref is the viewer. */
export const isViewer = (ref: Ref | null | undefined, viewer: Ref) =>
  !!ref && ref.kind === viewer.kind && ref.id.toLowerCase() === viewer.id.toLowerCase();
