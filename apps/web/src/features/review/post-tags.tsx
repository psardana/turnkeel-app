import type { PostStatus, PostView } from '@turnkeel/protocol';
import { Badge } from '@/components/ui/badge';
import { StateTag } from '@/features/board/views/common';
import { formatDate, formatDateTime } from '@/lib/dates';
import { postDateOf, postStateTone } from '@/lib/review-model';
import { cn } from '@/lib/utils';
import { messages } from '@/messages';

const m = messages.review;

/** A post's state as its state tag. */
export function PostStateTag({
  status,
  canApprove,
  className,
}: {
  status: PostStatus;
  canApprove: boolean;
  className?: string;
}) {
  return (
    <StateTag state={postStateTone(status)} className={className}>
      {m.postState(status, canApprove)}
    </StateTag>
  );
}

/**
 * A post's date line: a sent post's "Posted" and when, from `postedAt`; else `scheduledAt` in the viewer's time zone; else
 * `plannedAt` with "Projected"; else "No date yet"; then `plannedNote` when there is one.
 */
export function PostDateLine({
  post,
  className,
}: {
  post: Pick<PostView['post'], 'scheduledAt' | 'plannedAt' | 'plannedNote'> &
    Partial<Pick<PostView['post'], 'status' | 'postedAt'>>;
  className?: string;
}) {
  if (post.status === 'posted' && post.postedAt) {
    return (
      <span className={cn('inline-flex items-center gap-x-1.5', className)} data-date-line>
        {m.postedOn} <time dateTime={post.postedAt}>{formatDateTime(post.postedAt)}</time>
      </span>
    );
  }
  const date = postDateOf(post);
  return (
    <span
      className={cn('inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5', className)}
      data-date-line
    >
      {date.kind === 'scheduled' ? (
        <time dateTime={date.at}>{formatDateTime(date.at)}</time>
      ) : date.kind === 'planned' ? (
        <>
          <time dateTime={date.date}>{formatDate(date.date)}</time>
          <Badge>{m.projected}</Badge>
        </>
      ) : (
        <span>{m.noDate}</span>
      )}
      {post.plannedNote ? <span>{post.plannedNote}</span> : null}
    </span>
  );
}
