import type { BoardCard, Ref } from '@turnkeel/protocol';
import type { ReactNode } from 'react';
import { HolderMark } from '@/components/holder-mark';
import { ChecklistCount, DueMark, LabelTag } from '@/components/planning-tags';
import { Badge } from '@/components/ui/badge';
import { formatDateTime, formatDay } from '@/lib/dates';
import { holderOfTurn, waits, type Names } from '@/lib/holders';
import { cn } from '@/lib/utils';
import { messages } from '@/messages';

/**
 * What a tile and a phone row show of a card: the key, the pill that names whom it waits on
 * when it waits, the title, the newest status line in full up to three lines, priority
 * when High or Low, the area, and the date of the newest status line. Also
 * its label tags (two at most, then "+N"), the checklist's "3 of 5" and its due date, each
 * only when the card has one: a card with none of them looks as it did.
 */
export function TileBody({
  entry,
  viewer,
  names,
  keyOf,
  title,
  action,
  statusLines = 3,
  chip,
}: {
  entry: BoardCard;
  viewer: Ref;
  names: Names;
  keyOf: (id: string) => string | null;
  /** The title, drawn by the caller: a link that is the drag handle, or plain text. */
  title: ReactNode;
  /** Move to…, beside the pill. */
  action?: ReactNode;
  /** How many lines of the status line are shown. */
  statusLines?: 2 | 3;
  /** The column as a chip, on a phone row. */
  chip?: ReactNode;
}) {
  const { card, turn, statusLine } = entry;
  const labels = entry.labels;
  const planned = labels.length > 0 || entry.checklist.total > 0 || card.dueOn !== null;
  const pill =
    card.column === 'done' && card.doneAt ? (
      <HolderMark holder={{ kind: 'done', date: formatDay(card.doneAt) }} className="text-small" />
    ) : waits(turn) ? (
      <HolderMark holder={holderOfTurn(card, turn, viewer, names, keyOf)} className="text-small" />
    ) : null;
  return (
    <>
      <div className="flex min-h-6 items-center gap-2">
        <span className="font-mono text-small text-muted-foreground">{card.key}</span>
        {chip}
        <span className="ml-auto flex min-w-0 items-center gap-1">
          {pill}
          {action}
        </span>
      </div>
      {title}
      {statusLine ? (
        <p
          className={cn(
            'text-meta leading-[1.125rem] break-words text-foreground-soft',
            statusLines === 3 ? 'line-clamp-3' : 'line-clamp-2',
          )}
          title={statusLine.text}
        >
          {statusLine.text}
        </p>
      ) : null}
      {card.priority !== 'normal' || card.area || statusLine || planned ? (
        <div
          className={cn(
            'flex min-w-0 items-center gap-1.5 text-small',
            planned && 'flex-wrap gap-y-1',
          )}
        >
          {card.priority !== 'normal' ? (
            <Badge>{messages.card.priorityName(card.priority)}</Badge>
          ) : null}
          {card.area ? (
            <Badge className="min-w-0 truncate" title={card.area}>
              {card.area}
            </Badge>
          ) : null}
          {labels.slice(0, 2).map((label) => (
            <LabelTag key={label.id} name={label.name} colour={label.colour} className="max-w-32" />
          ))}
          {labels.length > 2 ? (
            <span
              className="text-muted-foreground"
              title={messages.boardViews.labelsTitle(labels.map((label) => label.name))}
            >
              {messages.boardViews.moreLabels(labels.length - 2)}
            </span>
          ) : null}
          {entry.checklist.total > 0 ? (
            <ChecklistCount done={entry.checklist.done} total={entry.checklist.total} />
          ) : null}
          {card.dueOn !== null || statusLine ? (
            <span className="ml-auto flex shrink-0 items-center gap-1.5">
              {card.dueOn !== null ? <DueMark dueOn={card.dueOn} overdue={entry.overdue} /> : null}
              {statusLine ? (
                <time
                  dateTime={statusLine.at}
                  title={formatDateTime(statusLine.at)}
                  className="shrink-0 text-muted-foreground"
                >
                  {formatDay(statusLine.at)}
                </time>
              ) : null}
            </span>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
