import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { CheckIcon, ChevronLeftIcon, ChevronRightIcon, TriangleAlertIcon } from 'lucide-react';
import type { PlanPost } from '@turnkeel/protocol';
import { useEffect, useId, type ReactNode } from 'react';
import { HolderMark } from '@/components/holder-mark';
import { DueMark, MilestoneMark } from '@/components/planning-tags';
import { EmptyState, ErrorState, LoadingRows } from '@/components/states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { PostStateTag } from '@/features/review/post-tags';
import {
  calendarRange,
  calendarWeeks,
  cellEntries,
  entriesByDay,
  listDays,
  monthName,
  monthNameAlone,
  monthOf,
  shiftMonth,
  type CalendarEntry,
} from '@/lib/board-views';
import { formatDate, formatTime } from '@/lib/dates';
import { holderOfAny } from '@/lib/holders';
import { calendarQuery } from '@/lib/planning';
import { cn } from '@/lib/utils';
import { messages } from '@/messages';
import { boardViewRoutes } from '../search';
import {
  CardLink,
  Choice,
  GateLink,
  GateState,
  holderOfCard,
  holderOfGate,
  KindLabel,
  type ViewContext,
} from './common';

const m = messages.boardViews;

/**
 * The Calendar: a month from Monday with the cards
 * and gates due on each day, the posts of each day, the milestones and the
 * launch date. From 1024 px a grid of
 * seven columns; below that, and whenever a person picks List, the same entries as a
 * list by day. It only shows: a date is changed in the open card or the Gantt.
 */
export function CalendarView({ context }: { context: ViewContext }) {
  const { search, setSearch } = context;
  const month = search.month ?? monthOf(context.today);
  const range = calendarRange(month);
  const calendar = useQuery(
    calendarQuery(context.slug, context.project, { ...context.query, ...range }),
  );
  const list = context.narrow || search.layout === 'list';
  const headingId = useId();
  const days = calendar.data ? entriesByDay(calendar.data) : null;

  return (
    <section aria-labelledby={headingId} className="px-6 pt-4 pb-10 max-sm:px-4">
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <h2 id={headingId} className="mr-2 text-line font-semibold">
          {monthName(month)}
        </h2>
        <Button
          variant="outline"
          size="icon"
          aria-label={m.calendar.previousMonth}
          title={m.calendar.previousMonth}
          onClick={() => void setSearch({ month: shiftMonth(month, -1) })}
        >
          <ChevronLeftIcon aria-hidden="true" />
        </Button>
        <Button
          variant="outline"
          size="icon"
          aria-label={m.calendar.nextMonth}
          title={m.calendar.nextMonth}
          onClick={() => void setSearch({ month: shiftMonth(month, 1) })}
        >
          <ChevronRightIcon aria-hidden="true" />
        </Button>
        <Button variant="outline" onClick={() => void setSearch({ month: undefined })}>
          {m.calendar.today}
        </Button>
        {context.narrow ? null : (
          <span className="ml-auto">
            <Choice
              label={m.calendar.form}
              value={list ? 'list' : 'month'}
              options={[
                { value: 'month', label: m.calendar.month },
                { value: 'list', label: m.calendar.list },
              ]}
              onChange={(value) =>
                void setSearch({ layout: value === 'list' ? 'list' : undefined })
              }
            />
          </span>
        )}
      </div>
      {calendar.isPending ? (
        <LoadingRows rows={5} />
      ) : calendar.isError || !days ? (
        <ErrorState
          what={m.calendar.what}
          error={calendar.error}
          onRetry={() => void calendar.refetch()}
        />
      ) : list ? (
        <CalendarList context={context} month={month} days={days} today={calendar.data.today} />
      ) : (
        <MonthGrid context={context} month={month} days={days} today={calendar.data.today} />
      )}
    </section>
  );
}

function MonthGrid({
  context,
  month,
  days,
  today,
}: {
  context: ViewContext;
  month: string;
  days: Map<string, CalendarEntry[]>;
  today: string;
}) {
  const weeks = calendarWeeks(month);
  return (
    // The month scrolls inside its own area when it has less room than it needs.
    <div className="relative overflow-x-auto">
      <table className="w-full min-w-[720px] table-fixed border-collapse">
        <caption className="sr-only">{monthName(month)}</caption>
        <thead>
          <tr>
            {m.calendar.weekdays.map((day, index) => (
              <th
                key={day}
                scope="col"
                abbr={m.calendar.weekdayNames[index]}
                className="border-b px-2 pb-1.5 text-left text-small font-semibold text-muted-foreground"
              >
                {day}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {weeks.map((week) => (
            <tr key={week[0]!.date}>
              {week.map((day) => {
                const entries = days.get(day.date) ?? [];
                const { shown, more } = cellEntries(entries);
                const isToday = day.date === today;
                return (
                  <td
                    key={day.date}
                    data-day={day.date}
                    className="h-28 border-b border-l px-1.5 pt-1 pb-2 align-top first:border-l-0"
                  >
                    <div
                      className={cn(
                        'px-1 text-small',
                        day.inMonth ? 'text-foreground-soft' : 'text-muted-foreground',
                        isToday && 'font-semibold text-primary',
                      )}
                    >
                      <span aria-hidden="true">{Number(day.date.slice(8))}</span>
                      <span className="sr-only">
                        {formatDate(day.date)}
                        {isToday ? `, ${m.today}` : ''}
                      </span>
                    </div>
                    {shown.length > 0 ? (
                      <ul className="mt-1 grid gap-1">
                        {shown.map((entry) => (
                          <li key={entryKey(entry)} className="min-w-0">
                            <CellEntry context={context} entry={entry} />
                          </li>
                        ))}
                      </ul>
                    ) : null}
                    {more > 0 ? (
                      <Link
                        to={boardViewRoutes.calendar}
                        params={{ ws: context.slug }}
                        search={{
                          ...context.search,
                          month: monthOf(day.date),
                          layout: 'list',
                        }}
                        hash={`day-${day.date}`}
                        aria-label={m.calendar.moreLabel(more, formatDate(day.date))}
                        className="mt-1 inline-flex px-1 text-small text-muted-foreground underline hover:text-foreground"
                      >
                        {m.calendar.more(more)}
                      </Link>
                    ) : null}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const entryKey = (entry: CalendarEntry) =>
  entry.kind === 'card'
    ? `card:${entry.card.id}`
    : entry.kind === 'gate'
      ? `gate:${entry.gate.id}`
      : entry.kind === 'post'
        ? `post:${entry.post.id}`
        : entry.kind === 'milestone'
          ? `milestone:${entry.milestone.id}`
          : 'launch';

/** The mark of whoever holds a post's turn; none once nobody does. */
function holderOfPost(post: PlanPost, context: ViewContext) {
  return post.turn.holder === null
    ? null
    : holderOfAny(post.turn.holder, context.viewer, context.names);
}

/** A post opens in Marketing's Posts. */
function PostLink({
  context,
  post,
  className,
  children,
  title,
}: {
  context: ViewContext;
  post: PlanPost;
  className?: string;
  children: ReactNode;
  title?: string;
}) {
  return (
    <Link
      to="/w/$ws/marketing/posts"
      params={{ ws: context.slug }}
      search={{ project: context.project, post: post.id }}
      title={title}
      className={className}
    >
      {children}
    </Link>
  );
}

/** A post's state, when nobody holds its turn: posted, skipped, a draft, sending or approved. */
function PostDone({ post }: { post: PlanPost }) {
  return <PostStateTag status={post.status} canApprove={false} />;
}

const cellLink =
  'ring-inside block min-w-0 rounded-md px-1 py-0.5 text-[0.75rem] leading-[1.125rem] hover:bg-muted';

/** An entry in a cell of the month: a link of two rows at 12 / 18 px. */
function CellEntry({ context, entry }: { context: ViewContext; entry: CalendarEntry }) {
  if (entry.kind === 'launch' || entry.kind === 'milestone') {
    const name = entry.kind === 'launch' ? m.launch : entry.milestone.name;
    const hash = entry.kind === 'launch' ? undefined : `milestone-${entry.milestone.key}`;
    return (
      <Link
        to={boardViewRoutes.timeline}
        params={{ ws: context.slug }}
        search={{ project: context.project }}
        hash={hash}
        title={name}
        className={cn(cellLink, 'flex')}
      >
        <MilestoneMark name={name} />
      </Link>
    );
  }
  if (entry.kind === 'card') {
    const { card } = entry;
    const done = card.column === 'done';
    return (
      <CardLink
        context={context}
        cardKey={card.key}
        title={`${card.key} ${card.title}`}
        className={cn(
          cellLink,
          done && 'text-foreground-soft',
          context.openKey === card.key && 'bg-selected',
        )}
      >
        <span className="flex min-w-0 items-center gap-1">
          <KindLabel>{m.kinds.card}</KindLabel>
          <span className="shrink-0 font-mono text-muted-foreground">{card.key}</span>
          {done ? <CheckIcon aria-hidden="true" className="size-3 shrink-0" /> : null}
          <span className="truncate font-medium">{card.title}</span>
        </span>
        <span className="flex min-w-0 items-center gap-1.5 text-foreground-soft">
          <HolderMark holder={holderOfCard(card, context)} className="min-w-0" />
          {card.overdue ? <OverdueTag /> : null}
        </span>
      </CardLink>
    );
  }
  if (entry.kind === 'post') {
    const { post } = entry;
    const holder = holderOfPost(post, context);
    const title = post.title ?? post.channel;
    const posted = post.status === 'posted';
    return (
      <PostLink
        context={context}
        post={post}
        title={title}
        className={cn(cellLink, posted && 'text-foreground-soft')}
      >
        <span className="flex min-w-0 items-center gap-1">
          <KindLabel>{m.kinds.post}</KindLabel>
          {posted ? <CheckIcon aria-hidden="true" className="size-3 shrink-0" /> : null}
          <span className="truncate font-medium">{title}</span>
        </span>
        <span className="flex min-w-0 items-center gap-1.5 text-foreground-soft">
          {holder ? <HolderMark holder={holder} className="min-w-0" /> : <PostDone post={post} />}
          {entry.projected ? <Badge>{messages.review.projected}</Badge> : null}
        </span>
      </PostLink>
    );
  }
  const { gate } = entry;
  const holder = holderOfGate(gate, context);
  const passed = gate.state === 'passed' || gate.state === 'na';
  return (
    <GateLink
      context={context}
      gateKey={gate.key}
      title={`${gate.key} ${gate.title}`}
      className={cn(cellLink, passed && 'text-foreground-soft')}
    >
      <span className="flex min-w-0 items-center gap-1">
        <KindLabel>{m.kinds.gate}</KindLabel>
        <span className="shrink-0 font-mono text-muted-foreground">{gate.key}</span>
        {passed ? <CheckIcon aria-hidden="true" className="size-3 shrink-0" /> : null}
        <span className="truncate font-medium">{gate.title}</span>
      </span>
      <span className="flex min-w-0 items-center gap-1.5 text-foreground-soft">
        {holder ? (
          <HolderMark holder={holder} className="min-w-0" />
        ) : (
          <GateState state={gate.state} />
        )}
        {gate.overdue ? <OverdueTag /> : null}
      </span>
    </GateLink>
  );
}

function OverdueTag() {
  return (
    <span className="inline-flex shrink-0 items-center gap-0.5 text-state-changes">
      <TriangleAlertIcon aria-hidden="true" className="size-3" />
      {m.overdue}
    </span>
  );
}

/**
 * The List form: a head per day, then its entries as lines, with the mark
 * of whoever holds the turn. Days with nothing are left out.
 */
function CalendarList({
  context,
  month,
  days,
  today,
}: {
  context: ViewContext;
  month: string;
  days: Map<string, CalendarEntry[]>;
  today: string;
}) {
  const dates = listDays(days, month);
  // "N more" opens its day here: the day's head comes into view and takes the focus.
  useEffect(() => {
    const hash = window.location.hash.slice(1);
    if (!hash.startsWith('day-')) return;
    const heading = document.getElementById(hash)?.querySelector<HTMLElement>('h3');
    if (!heading) return;
    heading.scrollIntoView({ block: 'start' });
    heading.focus({ preventScroll: true });
  }, [dates.length]);

  if (dates.length === 0) {
    return (
      <EmptyState title={m.calendar.emptyTitle(monthNameAlone(month))}>
        {m.calendar.emptyBody}
      </EmptyState>
    );
  }
  return (
    // One column that never grows past the page: a long line wraps at 390 px.
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
      {dates.map((date) => {
        const entries = days.get(date) ?? [];
        return (
          <section key={date} id={`day-${date}`} aria-labelledby={`day-${date}-head`}>
            <h3
              id={`day-${date}-head`}
              tabIndex={-1}
              className="section-label focus-visible:outline-none"
            >
              {formatDate(date)}
              {date === today ? <span className="sr-only">, {m.today}</span> : null}
            </h3>
            <ul className="mt-2 border-t">
              {entries.map((entry) => (
                <li key={entryKey(entry)} className="border-b">
                  <ListEntry context={context} entry={entry} />
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

const lineLink = 'ring-inside flex min-w-0 flex-col gap-0.5 px-1 py-2.5 hover:bg-muted';

/** A list line, without "From": the mark is who holds the turn. */
function ListEntry({ context, entry }: { context: ViewContext; entry: CalendarEntry }) {
  if (entry.kind === 'launch' || entry.kind === 'milestone') {
    const name = entry.kind === 'launch' ? m.launch : entry.milestone.name;
    return (
      <Link
        to={boardViewRoutes.timeline}
        params={{ ws: context.slug }}
        search={{ project: context.project }}
        hash={entry.kind === 'launch' ? undefined : `milestone-${entry.milestone.key}`}
        className={lineLink}
      >
        <span className="flex min-w-0 items-center gap-2">
          <KindLabel>{m.kinds.milestone}</KindLabel>
          <MilestoneMark name={name} className="text-foreground" />
        </span>
      </Link>
    );
  }
  if (entry.kind === 'card') {
    const { card } = entry;
    const done = card.column === 'done';
    return (
      <CardLink
        context={context}
        cardKey={card.key}
        className={cn(
          lineLink,
          done && 'text-foreground-soft',
          context.openKey === card.key && 'bg-selected',
        )}
      >
        <span className="flex min-w-0 items-center gap-2">
          <KindLabel>{m.kinds.card}</KindLabel>
          <span className="shrink-0 font-mono text-meta text-muted-foreground">{card.key}</span>
          <span className="min-w-0 truncate font-medium" title={card.title}>
            {card.title}
          </span>
        </span>
        <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-meta text-foreground-soft">
          <HolderMark holder={holderOfCard(card, context)} className="min-w-0" />
          {!done && card.dueOn !== null ? (
            <DueMark dueOn={card.dueOn} overdue={card.overdue} />
          ) : null}
        </span>
      </CardLink>
    );
  }
  if (entry.kind === 'post') {
    const { post } = entry;
    const holder = holderOfPost(post, context);
    const title = post.title ?? post.channel;
    return (
      <PostLink context={context} post={post} className={lineLink}>
        <span className="flex min-w-0 items-center gap-2">
          <KindLabel>{m.kinds.post}</KindLabel>
          <span className="min-w-0 truncate font-medium" title={title}>
            {title}
          </span>
        </span>
        <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-meta text-foreground-soft">
          {holder ? <HolderMark holder={holder} className="min-w-0" /> : <PostDone post={post} />}
          <span>{post.channel}</span>
          {entry.projected ? (
            <Badge>{messages.review.projected}</Badge>
          ) : post.scheduledAt ? (
            <span>{formatTime(post.scheduledAt)}</span>
          ) : null}
        </span>
      </PostLink>
    );
  }
  const { gate } = entry;
  const holder = holderOfGate(gate, context);
  return (
    <GateLink context={context} gateKey={gate.key} className={lineLink}>
      <span className="flex min-w-0 items-center gap-2">
        <KindLabel>{m.kinds.gate}</KindLabel>
        <span className="shrink-0 font-mono text-meta text-muted-foreground">{gate.key}</span>
        <span className="min-w-0 truncate font-medium" title={gate.title}>
          {gate.title}
        </span>
      </span>
      <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-meta text-foreground-soft">
        {holder ? <HolderMark holder={holder} className="min-w-0" /> : null}
        <GateState state={gate.state} />
        {gate.overdue && gate.due !== null ? <DueMark dueOn={gate.due} overdue /> : null}
      </span>
    </GateLink>
  );
}
