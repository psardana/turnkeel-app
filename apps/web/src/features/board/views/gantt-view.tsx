import {
  DndContext,
  MouseSensor,
  TouchSensor,
  useDraggable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragMoveEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import type { Gantt, PlanCard, PlanCardRequest, PlanViewQuery } from '@turnkeel/protocol';
import {
  CalendarRangeIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  TriangleAlertIcon,
} from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { HolderMark, holderName } from '@/components/holder-mark';
import { DueMark } from '@/components/planning-tags';
import { EmptyState, ErrorState, LoadingRows } from '@/components/states';
import { Button } from '@/components/ui/button';
import { ApiError, errorMessage } from '@/lib/api';
import {
  arrowPath,
  arrowsOf,
  barOf,
  BAR_HEIGHT,
  DAY_WIDTH,
  daysBetween,
  daysOfPixels,
  datesInWords,
  draggedDates,
  ganttDays,
  ganttShift,
  ganttWeeks,
  ganttWindow,
  ROW_HEIGHT,
  type DragPart,
  type PlanDates,
} from '@/lib/board-views';
import { formatDate } from '@/lib/dates';
import { ganttQuery, planCard, planningKeys } from '@/lib/planning';
import { keys, meQuery } from '@/lib/queries';
import { toastFailure } from '@/lib/toast';
import { cn } from '@/lib/utils';
import { messages } from '@/messages';
import { boardViewRoutes, type GanttZoom } from '../search';
import { CardLink, Choice, holderOfCard, StateTag, type ViewContext } from './common';
import { DatesDialog } from './dates-dialog';

const m = messages.boardViews;

type GanttRow = Gantt['rows'][number];

/** How long a dropped bar keeps the focus while its rows come back. */
const soon = () => Date.now() + 5000;

/** A card as the Gantt writes its dates: its id and key. */
interface Subject {
  id: string;
  key: string;
}

/**
 * The Gantt, while the workspace's switch is on: the
 * cards with a start and a due date as bars, the arrows of their blockers, and "Not on
 * the chart". A bar is dragged by pointer, touch or keyboard; a drag writes the card's
 * start and due dates through its plan and nothing else, shows at once and is put
 * back with a toast when the server refuses it. The Table is the same rows, and the whole
 * Gantt below 640 px.
 */
export function GanttView({ context }: { context: ViewContext }) {
  const { search, setSearch } = context;
  const zoom: GanttZoom = search.zoom ?? 'week';
  const window_ = ganttWindow(context.today, search.from, zoom);
  const query: PlanViewQuery = { ...context.query, from: window_.from, to: window_.to };
  const gantt = useQuery(ganttQuery(context.slug, context.project, query));
  const table = context.phone || search.layout === 'table';
  const write = usePlanWrite(context, query);
  const [dates, setDates] = useState<PlanCard | null>(null);
  const datesOpener = useRef<HTMLElement | null>(null);

  // The switch was turned off while the page was open: the session is read again,
  // and the page then shows Lanes.
  const off = gantt.error instanceof ApiError && gantt.error.code === 'feature_off';
  const queryClient = useQueryClient();
  useEffect(() => {
    if (off) void queryClient.invalidateQueries({ queryKey: meQuery.queryKey });
  }, [off, queryClient]);

  const openDates = (card: PlanCard, opener: HTMLElement) => {
    datesOpener.current = opener;
    setDates(card);
  };

  return (
    <div className="pt-4 pb-10">
      <div className="mb-4 flex flex-wrap items-center gap-2 px-6 max-sm:px-4">
        {table ? null : (
          <Choice
            label={m.gantt.zoom}
            value={zoom}
            options={[
              { value: 'week', label: m.gantt.week },
              { value: 'month', label: m.gantt.month },
            ]}
            onChange={(value) =>
              void setSearch({ zoom: value === 'month' ? 'month' : undefined, from: undefined })
            }
          />
        )}
        <Button
          variant="outline"
          size="icon"
          aria-label={m.gantt.previous}
          title={m.gantt.previous}
          onClick={() => void setSearch({ from: ganttShift(window_.from, zoom, -1) })}
        >
          <ChevronLeftIcon aria-hidden="true" />
        </Button>
        <Button
          variant="outline"
          size="icon"
          aria-label={m.gantt.next}
          title={m.gantt.next}
          onClick={() => void setSearch({ from: ganttShift(window_.from, zoom, 1) })}
        >
          <ChevronRightIcon aria-hidden="true" />
        </Button>
        <Button variant="outline" onClick={() => void setSearch({ from: undefined })}>
          {m.gantt.today}
        </Button>
        <span className="text-meta text-muted-foreground">
          {formatDate(window_.from)} – {formatDate(window_.to)}
        </span>
        {context.phone ? null : (
          <span className="ml-auto">
            <Choice
              label={m.gantt.form}
              value={table ? 'table' : 'chart'}
              options={[
                { value: 'chart', label: m.gantt.chart },
                { value: 'table', label: m.gantt.table },
              ]}
              onChange={(value) =>
                void setSearch({ layout: value === 'table' ? 'table' : undefined })
              }
            />
          </span>
        )}
      </div>
      {gantt.isPending || off ? (
        <LoadingRows rows={5} className="px-6" />
      ) : gantt.isError ? (
        <ErrorState
          what={m.gantt.what}
          error={gantt.error}
          onRetry={() => void gantt.refetch()}
          className="px-6"
        />
      ) : (
        <>
          {gantt.data.rows.length === 0 ? (
            <EmptyState title={m.gantt.emptyTitle} className="px-6 max-sm:px-4">
              {m.gantt.emptyBody}
            </EmptyState>
          ) : table ? (
            <GanttTable context={context} gantt={gantt.data} onDates={openDates} />
          ) : (
            <GanttChart
              context={context}
              gantt={gantt.data}
              zoom={zoom}
              days={window_.days}
              write={write.run}
              onDates={openDates}
            />
          )}
          <NotOnChart context={context} cards={gantt.data.notOnChart} onDates={openDates} />
        </>
      )}
      <p role="status" className="sr-only">
        {write.said}
      </p>
      {dates ? (
        <DatesDialog
          card={dates}
          onClose={() => setDates(null)}
          returnFocus={() => datesOpener.current}
          onSave={async (change) => {
            const ok = await write.run(dates, change);
            if (ok) setDates(null);
            return ok;
          }}
        />
      ) : null}
    </div>
  );
}

/**
 * A write of a card's dates through its plan: shown at once in the Gantt's answer,
 * put back with the toast of a rolled-back write when the server refuses it.
 */
function usePlanWrite(context: ViewContext, query: PlanViewQuery) {
  const queryClient = useQueryClient();
  const [said, setSaid] = useState('');
  const { slug, project } = context;
  const run = useCallback(
    async (card: Subject, change: Pick<PlanCardRequest, 'startOn' | 'dueOn'>) => {
      const key = planningKeys.view(slug, project, 'gantt', query);
      await queryClient.cancelQueries({ queryKey: key });
      const before = queryClient.getQueryData<Gantt>(key);
      const apply = <Row extends PlanCard>(row: Row): Row =>
        row.id === card.id
          ? {
              ...row,
              ...(change.startOn === undefined ? {} : { startOn: change.startOn }),
              ...(change.dueOn === undefined ? {} : { dueOn: change.dueOn }),
            }
          : row;
      if (before) {
        queryClient.setQueryData<Gantt>(key, {
          ...before,
          rows: before.rows.map(apply),
          notOnChart: before.notOnChart.map(apply),
        });
      }
      try {
        const view = await planCard(card.id, change);
        const { startOn, dueOn } = view.card;
        if (startOn !== null && dueOn !== null) {
          setSaid(m.live(card.key, formatDate(startOn), formatDate(dueOn)));
        }
        return true;
      } catch (failure) {
        if (before) queryClient.setQueryData(key, before);
        toastFailure(m.gantt.notSaved(errorMessage(failure)));
        return false;
      } finally {
        void queryClient.invalidateQueries({ queryKey: planningKeys.all(slug) });
        void queryClient.invalidateQueries({ queryKey: keys.board(slug) });
      }
    },
    [queryClient, slug, project, query],
  );
  return { run, said };
}

/** A bar being moved: by the pointer, by the number of days dragged, or picked up by the keyboard. */
interface Moving {
  id: string;
  part: DragPart;
  dates: PlanDates;
  /** True while the keyboard holds it. */
  keyboard: boolean;
}

function GanttChart({
  context,
  gantt,
  zoom,
  days,
  write,
  onDates,
}: {
  context: ViewContext;
  gantt: Gantt;
  zoom: GanttZoom;
  days: number;
  write: (card: Subject, change: PlanDates) => Promise<boolean>;
  onDates: (card: PlanCard, opener: HTMLElement) => void;
}) {
  const dayWidth = DAY_WIDTH[zoom];
  const width = days * dayWidth;
  const editable = context.can.planCards;
  const [moving, setMoving] = useState<Moving | null>(null);
  const [said, setSaid] = useState('');
  // A bar keeps the focus in its new place once the rows come back.
  const refocus = useRef<{ key: string; until: number } | null>(null);
  // A drag by the pointer ends in a click on the bar, which must not open the card.
  const dragged = useRef(false);
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 4 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 8 } }),
  );

  useEffect(() => {
    const wanted = refocus.current;
    if (wanted === null) return;
    if (Date.now() > wanted.until) {
      refocus.current = null;
      return;
    }
    const bar = document.querySelector<HTMLElement>(`[data-bar="${wanted.key}"]`);
    if (bar && document.activeElement !== bar) bar.focus({ preventScroll: true });
  }, [gantt]);

  const rowOf = (id: string) => gantt.rows.find((row) => row.id === id);
  const datesOf = (row: GanttRow): PlanDates =>
    moving?.id === row.id ? moving.dates : { startOn: row.startOn!, dueOn: row.dueOn! };

  const drop = (row: GanttRow, next: PlanDates) => {
    setMoving(null);
    if (next.startOn === row.startOn && next.dueOn === row.dueOn) return;
    // Only a bar that had the focus keeps it, while its write and its rows come back.
    refocus.current =
      document.activeElement?.getAttribute('data-bar') === row.key
        ? { key: row.key, until: soon() }
        : null;
    void write(row, next);
  };

  const onDragStart = (event: DragStartEvent) => {
    const [part, id] = String(event.active.id).split(':') as [DragPart, string];
    const row = rowOf(id);
    if (!row) return;
    dragged.current = true;
    setMoving({ id, part, dates: { startOn: row.startOn!, dueOn: row.dueOn! }, keyboard: false });
  };
  const onDragMove = (event: DragMoveEvent) => {
    const [part, id] = String(event.active.id).split(':') as [DragPart, string];
    const row = rowOf(id);
    if (!row) return;
    const next = draggedDates(
      { startOn: row.startOn!, dueOn: row.dueOn! },
      part,
      daysOfPixels(event.delta.x, dayWidth),
    );
    setMoving((previous) =>
      previous && previous.dates.startOn === next.startOn && previous.dates.dueOn === next.dueOn
        ? previous
        : { id, part, dates: next, keyboard: false },
    );
  };
  const onDragEnd = (event: DragEndEvent) => {
    const [part, id] = String(event.active.id).split(':') as [DragPart, string];
    const row = rowOf(id);
    setTimeout(() => {
      dragged.current = false;
    }, 0);
    if (!row) {
      setMoving(null);
      return;
    }
    drop(
      row,
      draggedDates(
        { startOn: row.startOn!, dueOn: row.dueOn! },
        part,
        daysOfPixels(event.delta.x, dayWidth),
      ),
    );
  };

  const keyboard = (row: GanttRow, event: React.KeyboardEvent<HTMLButtonElement>) => {
    const held = moving?.id === row.id && moving.keyboard ? moving : null;
    if (event.key === ' ') {
      event.preventDefault();
      if (held) {
        drop(row, held.dates);
        return;
      }
      setMoving({
        id: row.id,
        part: 'move',
        dates: { startOn: row.startOn!, dueOn: row.dueOn! },
        keyboard: true,
      });
      setSaid(m.gantt.pickedUp(row.key));
      return;
    }
    if (!held) return;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      const step = (event.shiftKey ? 7 : 1) * (event.key === 'ArrowLeft' ? -1 : 1);
      const next = draggedDates(held.dates, 'move', step);
      setMoving({ ...held, dates: next });
      setSaid(m.live(row.key, formatDate(next.startOn), formatDate(next.dueOn)));
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setMoving(null);
      setSaid(m.gantt.putBack(row.key));
    } else if (event.key === 'Enter') {
      event.preventDefault();
    }
  };

  const shown = gantt.rows.map((row) => ({ ...row, ...datesOf(row) }));
  const arrows = arrowsOf(
    shown.map((row) => ({
      id: row.id,
      key: row.key,
      startOn: row.startOn,
      dueOn: row.dueOn,
      blockedBy: row.blockedBy,
      startsBeforeDue: row.startsBeforeDue,
    })),
    gantt.from,
    dayWidth,
  );
  const todayAt = daysBetween(gantt.from, gantt.today);
  const todayShown = todayAt >= 0 && todayAt < days;
  const height = gantt.rows.length * ROW_HEIGHT;

  return (
    <DndContext
      sensors={sensors}
      autoScroll={false}
      onDragStart={onDragStart}
      onDragMove={onDragMove}
      onDragEnd={onDragEnd}
      onDragCancel={() => setMoving(null)}
      accessibility={{
        announcements: {
          onDragStart: () => undefined,
          onDragMove: () => undefined,
          onDragOver: () => undefined,
          onDragEnd: () => undefined,
          onDragCancel: () => undefined,
        },
      }}
    >
      <div className="flex border-y">
        <div className={cn('shrink-0 border-r', context.narrow ? 'w-60' : 'w-80')}>
          <div className="h-12 border-b" />
          <ul aria-label={m.gantt.rows}>
            {gantt.rows.map((row) => {
              const holder = holderOfCard(row, context);
              // A blocked card says so under its title, so that the row keeps room for the
              // name of whoever holds it next.
              const blocked = holder.kind === 'blocked' && holder.key !== null ? holder : null;
              const shownHolder = blocked?.then ?? holder;
              return (
                <li
                  key={row.id}
                  data-key={row.key}
                  className={cn(
                    'flex h-9 min-w-0 items-center gap-2 border-b px-3 last:border-b-0',
                    context.openKey === row.key && 'bg-selected',
                  )}
                >
                  <span className="shrink-0 font-mono text-small text-muted-foreground">
                    {row.key}
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col justify-center">
                    <span
                      className={cn('truncate text-meta font-medium', blocked && 'leading-4')}
                      title={row.title}
                    >
                      {row.title}
                    </span>
                    {blocked ? (
                      <span className="truncate text-micro leading-3.5 text-foreground-soft">
                        {messages.holder.blockedBy} <span className="font-mono">{blocked.key}</span>
                      </span>
                    ) : null}
                  </span>
                  {/* One row of 36 px: a mark that does not fit is cut, and named in full in its title. */}
                  <span
                    className="flex h-5 max-w-32 shrink-0 items-center overflow-hidden text-small [&>span]:flex-nowrap!"
                    title={holderName(holder)}
                  >
                    {blocked !== null && !blocked.then ? null : <HolderMark holder={shownHolder} />}
                  </span>
                  {editable ? (
                    <DatesButton cardKey={row.key} onClick={(opener) => onDates(row, opener)} />
                  ) : null}
                </li>
              );
            })}
          </ul>
        </div>
        {/* The chart scrolls sideways in its own area. */}
        <div className="relative min-w-0 flex-1 overflow-x-auto">
          <div className="relative" style={{ width }}>
            <ChartHead from={gantt.from} days={days} dayWidth={dayWidth} zoom={zoom} />
            <div className="relative overflow-x-clip" style={{ height }}>
              {gantt.rows.map((row, index) => {
                const dates = datesOf(row);
                return (
                  <div
                    key={row.id}
                    className="absolute inset-x-0 h-9 border-b last:border-b-0"
                    style={{ top: index * ROW_HEIGHT }}
                  >
                    <Bar
                      context={context}
                      row={row}
                      dates={dates}
                      from={gantt.from}
                      dayWidth={dayWidth}
                      editable={editable}
                      moving={moving?.id === row.id ? moving : null}
                      dragged={() => dragged.current}
                      onKeyDown={(event) => keyboard(row, event)}
                    />
                  </div>
                );
              })}
              <svg
                aria-hidden="true"
                className="pointer-events-none absolute inset-0"
                width={width}
                height={height}
              >
                <defs>
                  <marker
                    id="gantt-arrow"
                    viewBox="0 0 6 6"
                    refX="6"
                    refY="3"
                    markerWidth="6"
                    markerHeight="6"
                    orient="auto"
                  >
                    <path d="M 0 0 L 6 3 L 0 6 z" className="fill-muted-foreground" />
                  </marker>
                  <marker
                    id="gantt-arrow-early"
                    viewBox="0 0 6 6"
                    refX="6"
                    refY="3"
                    markerWidth="6"
                    markerHeight="6"
                    orient="auto"
                  >
                    <path d="M 0 0 L 6 3 L 0 6 z" className="fill-state-changes" />
                  </marker>
                </defs>
                {arrows.map((arrow) => (
                  <path
                    key={`${arrow.from}>${arrow.to}`}
                    d={arrowPath(arrow)}
                    fill="none"
                    strokeWidth={1}
                    className={arrow.early ? 'stroke-state-changes' : 'stroke-muted-foreground'}
                    strokeDasharray={arrow.early ? '4 3' : undefined}
                    markerEnd={arrow.early ? 'url(#gantt-arrow-early)' : 'url(#gantt-arrow)'}
                  />
                ))}
              </svg>
            </div>
            {todayShown ? (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute top-0 bottom-0 w-px bg-primary"
                style={{ left: todayAt * dayWidth + dayWidth / 2 }}
              >
                <span className="absolute top-0 left-1 bg-background px-0.5 text-micro font-semibold text-primary">
                  {m.today}
                </span>
              </div>
            ) : null}
          </div>
        </div>
      </div>
      <p role="status" className="sr-only">
        {said}
      </p>
    </DndContext>
  );
}

/** The chart's head: a head per week, and with the zoom Week each day under it. */
function ChartHead({
  from,
  days,
  dayWidth,
  zoom,
}: {
  from: string;
  days: number;
  dayWidth: number;
  zoom: GanttZoom;
}) {
  const weeks = ganttWeeks(from, days, dayWidth);
  return (
    <div aria-hidden="true" className="relative h-12 border-b text-micro text-muted-foreground">
      {weeks.map((week) => (
        <span
          key={week.date}
          className={cn(
            'absolute top-0 flex items-center overflow-hidden border-l px-1 whitespace-nowrap first:border-l-0',
            zoom === 'week' ? 'h-6' : 'h-12',
          )}
          style={{ left: week.left, width: week.width }}
        >
          {formatDate(week.date)}
        </span>
      ))}
      {zoom === 'week'
        ? ganttDays(from, days, dayWidth).map((day) => (
            <span
              key={day.date}
              className="absolute top-6 flex h-6 items-center justify-center border-t"
              style={{ left: day.left, width: day.width }}
            >
              {Number(day.date.slice(8))}
            </span>
          ))
        : null}
    </div>
  );
}

function Bar({
  context,
  row,
  dates,
  from,
  dayWidth,
  editable,
  moving,
  dragged,
  onKeyDown,
}: {
  context: ViewContext;
  row: GanttRow;
  dates: PlanDates;
  from: string;
  dayWidth: number;
  editable: boolean;
  moving: Moving | null;
  /** Whether a drag by the pointer has just ended, whose click must not open the card. */
  dragged: () => boolean;
  onKeyDown: (event: React.KeyboardEvent<HTMLButtonElement>) => void;
}) {
  const { setNodeRef: bodyRef, listeners: bodyListeners } = useDraggable({
    id: `move:${row.id}`,
    disabled: !editable,
  });
  const { setNodeRef: startRef, listeners: startListeners } = useDraggable({
    id: `start:${row.id}`,
    disabled: !editable,
  });
  const { setNodeRef: endRef, listeners: endListeners } = useDraggable({
    id: `end:${row.id}`,
    disabled: !editable,
  });
  const { left, width } = barOf(dates.startOn, dates.dueOn, from, dayWidth);
  const holder = holderName(holderOfCard(row, context));
  const start_ = formatDate(dates.startOn);
  const due_ = formatDate(dates.dueOn);
  const name = [
    m.gantt.bar(row.key, start_, due_, holder),
    ...row.startsBeforeDue.map(m.gantt.startsBefore),
  ].join(', ');
  const done = row.column === 'done';
  const open = context.openKey === row.key;
  const look = cn(
    'ring-inside flex h-full w-full items-center gap-1 overflow-hidden rounded-[4px] border border-border-strong bg-background px-1.5 text-left font-mono text-small',
    done && 'text-foreground-soft',
    open && 'border-primary bg-selected',
    moving && 'border-primary shadow-md',
  );
  const inside = (
    <>
      {done ? <CheckIcon aria-hidden="true" className="size-3 shrink-0" /> : null}
      {width >= 56 ? <span className="truncate">{row.key}</span> : null}
      {row.overdue ? (
        <TriangleAlertIcon
          aria-hidden="true"
          className="ml-auto size-3 shrink-0 text-state-changes"
        />
      ) : null}
    </>
  );
  return (
    <>
      <div
        className="absolute"
        style={{ left, width, top: (ROW_HEIGHT - BAR_HEIGHT) / 2 - 1, height: BAR_HEIGHT }}
      >
        {moving ? (
          <span className="absolute -top-5 left-0 z-10 rounded-sm bg-background px-1 text-small whitespace-nowrap text-foreground">
            {start_} – {due_}
          </span>
        ) : null}
        {editable ? (
          <>
            <button
              ref={bodyRef}
              type="button"
              data-bar={row.key}
              data-open-card
              aria-label={name}
              aria-pressed={moving?.keyboard ? true : undefined}
              title={name}
              className={cn(look, 'cursor-grab touch-manipulation')}
              {...bodyListeners}
              onKeyDown={onKeyDown}
              onKeyUp={(event) => {
                // Space picks the bar up and drops it; it never presses the button.
                if (event.key === ' ') event.preventDefault();
              }}
              onClick={() => {
                if (dragged()) return;
                void context.setSearch({ card: row.key }, false);
              }}
            >
              {inside}
            </button>
            <span
              ref={startRef}
              aria-hidden="true"
              data-handle="start"
              className="absolute inset-y-0 left-0 w-2 cursor-ew-resize touch-none"
              {...startListeners}
            />
            <span
              ref={endRef}
              aria-hidden="true"
              data-handle="end"
              className="absolute inset-y-0 right-0 w-2 cursor-ew-resize touch-none"
              {...endListeners}
            />
          </>
        ) : (
          <Link
            to={boardViewRoutes.gantt}
            params={{ ws: context.slug }}
            search={{ ...context.search, card: row.key }}
            data-bar={row.key}
            data-open-card
            aria-label={name}
            title={name}
            className={look}
          >
            {inside}
          </Link>
        )}
      </div>
      {row.startsBeforeDue.length > 0 ? (
        <span
          className="absolute flex items-center text-small whitespace-nowrap"
          style={{ left: left + width + 8, top: 0, height: ROW_HEIGHT }}
        >
          <StateTag state="changes">
            {row.startsBeforeDue.map((key) => m.gantt.startsBefore(key)).join(', ')}
          </StateTag>
        </span>
      ) : null}
    </>
  );
}

function DatesButton({
  cardKey,
  onClick,
}: {
  cardKey: string;
  onClick: (opener: HTMLElement) => void;
}) {
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={m.gantt.datesOf(cardKey)}
      title={m.gantt.datesOf(cardKey)}
      onClick={(event) => onClick(event.currentTarget)}
    >
      <CalendarRangeIcon aria-hidden="true" />
    </Button>
  );
}

/**
 * The Table: the same rows as the chart, with Card, Holder, Start, Due,
 * Blocked by and Dates…. It is the full alternative of the chart, and the whole Gantt
 * below 640 px.
 */
function GanttTable({
  context,
  gantt,
  onDates,
}: {
  context: ViewContext;
  gantt: Gantt;
  onDates: (card: PlanCard, opener: HTMLElement) => void;
}) {
  const editable = context.can.planCards;
  const c = m.gantt.columns;
  return (
    <>
      <GanttList context={context} gantt={gantt} onDates={onDates} />
      <div className="relative overflow-x-auto px-6 max-sm:hidden">
        <table className="w-full min-w-[560px] border-collapse text-meta">
          <thead>
            <tr className="border-b text-left text-small text-muted-foreground">
              <th scope="col" className="py-2 pr-3 font-semibold">
                {c.card}
              </th>
              <th scope="col" className="py-2 pr-3 font-semibold">
                {c.holder}
              </th>
              <th scope="col" className="py-2 pr-3 font-semibold">
                {c.start}
              </th>
              <th scope="col" className="py-2 pr-3 font-semibold">
                {c.due}
              </th>
              <th scope="col" className="py-2 pr-3 font-semibold">
                {c.blockedBy}
              </th>
              {editable ? (
                <th scope="col" className="py-2 font-semibold">
                  <span className="sr-only">{c.dates}</span>
                </th>
              ) : null}
            </tr>
          </thead>
          <tbody>
            {gantt.rows.map((row) => {
              const blockers = row.blockedBy
                .map((id) => context.keyOf(id))
                .filter((key): key is string => key !== null);
              return (
                <tr
                  key={row.id}
                  data-key={row.key}
                  className={cn('border-b align-top', context.openKey === row.key && 'bg-selected')}
                >
                  <th scope="row" className="max-w-72 py-2 pr-3 text-left font-normal">
                    <CardLink
                      context={context}
                      cardKey={row.key}
                      className="ring-inside flex min-w-0 items-baseline gap-2 hover:underline"
                      title={row.title}
                    >
                      <span className="shrink-0 font-mono text-small text-muted-foreground">
                        {row.key}
                      </span>
                      <span className="min-w-0 truncate font-medium">{row.title}</span>
                    </CardLink>
                  </th>
                  <td className="py-2 pr-3">
                    <HolderMark holder={holderOfCard(row, context)} className="max-w-40" />
                  </td>
                  <td className="py-2 pr-3 whitespace-nowrap">{formatDate(row.startOn!)}</td>
                  <td className="py-2 pr-3 whitespace-nowrap">
                    {row.overdue ? <DueMark dueOn={row.dueOn!} overdue /> : formatDate(row.dueOn!)}
                  </td>
                  <td className="py-2 pr-3">
                    <span className="flex flex-wrap gap-x-2 gap-y-1">
                      {blockers.length === 0 ? (
                        <span className="text-muted-foreground">{m.gantt.nothing}</span>
                      ) : (
                        blockers.map((key) => (
                          <span key={key} className="font-mono text-small">
                            {key}
                          </span>
                        ))
                      )}
                      {row.startsBeforeDue.map((key) => (
                        <StateTag key={key} state="changes">
                          {m.gantt.startsBefore(key)}
                        </StateTag>
                      ))}
                    </span>
                  </td>
                  {editable ? (
                    <td className="py-1 text-right">
                      <DatesButton cardKey={row.key} onClick={(opener) => onDates(row, opener)} />
                    </td>
                  ) : null}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}

/**
 * The Table on a phone: each row stacked, so that its dates are on
 * the screen and nothing scrolls sideways: the key and title; then the start and due
 * dates, the holder, and what blocks it.
 */
function GanttList({
  context,
  gantt,
  onDates,
}: {
  context: ViewContext;
  gantt: Gantt;
  onDates: (card: PlanCard, opener: HTMLElement) => void;
}) {
  return (
    <ul aria-label={m.gantt.rows} className="border-t px-4 sm:hidden" data-gantt-list>
      {gantt.rows.map((row) => {
        const blockers = row.blockedBy
          .map((id) => context.keyOf(id))
          .filter((key): key is string => key !== null);
        const holder = holderOfCard(row, context);
        return (
          <li
            key={row.id}
            data-key={row.key}
            className={cn('grid gap-1 border-b py-2', context.openKey === row.key && 'bg-selected')}
          >
            <div className="flex min-w-0 items-start gap-2">
              <CardLink
                context={context}
                cardKey={row.key}
                className="ring-inside flex min-h-11 min-w-0 flex-1 items-baseline gap-2 py-2 hover:underline"
                title={row.title}
              >
                <span className="shrink-0 font-mono text-small text-muted-foreground">
                  {row.key}
                </span>
                <span className="min-w-0 font-medium break-words">{row.title}</span>
              </CardLink>
              {context.can.planCards ? (
                <DatesButton cardKey={row.key} onClick={(opener) => onDates(row, opener)} />
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-meta">
              <span className="whitespace-nowrap">
                {m.gantt.startsOn(formatDate(row.startOn!))}
              </span>
              {row.overdue ? (
                <DueMark dueOn={row.dueOn!} overdue />
              ) : (
                <span className="whitespace-nowrap">{m.gantt.dueOn(formatDate(row.dueOn!))}</span>
              )}
              {holder.kind === 'blocked' ? null : (
                <HolderMark holder={holder} className="max-w-48" />
              )}
            </div>
            {holder.kind === 'blocked' || blockers.length > 0 || row.startsBeforeDue.length > 0 ? (
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-meta">
                {holder.kind === 'blocked' ? (
                  <HolderMark holder={holder} />
                ) : blockers.length > 0 ? (
                  <span className="text-muted-foreground">{blockedByWords(blockers)}</span>
                ) : null}
                {row.startsBeforeDue.map((key) => (
                  <StateTag key={key} state="changes">
                    {m.gantt.startsBefore(key)}
                  </StateTag>
                ))}
              </div>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

/** "Blocked by APP-1, APP-2", for a card whose blockers no longer hold its turn. */
const blockedByWords = (keys: readonly string[]) =>
  `${m.gantt.columns.blockedBy} ${keys.join(', ')}`;

/**
 * Not on the chart: the open cards that lack a start or a due date, or
 * whose start is after the due date, each with what it has in words and Dates…, which is
 * where a card's first start date is set.
 */
function NotOnChart({
  context,
  cards,
  onDates,
}: {
  context: ViewContext;
  cards: readonly PlanCard[];
  onDates: (card: PlanCard, opener: HTMLElement) => void;
}) {
  const headingId = useId();
  if (cards.length === 0) return null;
  return (
    <section aria-labelledby={headingId} className="mt-8 px-6 max-sm:px-4">
      <h2 id={headingId} className="section-label">
        {m.gantt.notOnChart}
      </h2>
      <ul className="mt-2 border-t">
        {/* On a phone the title takes its own line, and the rest wraps under it. */}
        {cards.map((card) => (
          <li
            key={card.id}
            data-key={card.key}
            className={cn(
              'flex min-h-11 min-w-0 flex-wrap items-center gap-x-3 gap-y-1 border-b py-1.5',
              context.openKey === card.key && 'bg-selected',
            )}
          >
            <CardLink
              context={context}
              cardKey={card.key}
              className="ring-inside flex min-w-0 flex-1 items-baseline gap-2 hover:underline max-sm:basis-full"
              title={card.title}
            >
              <span className="shrink-0 font-mono text-small text-muted-foreground">
                {card.key}
              </span>
              <span className="min-w-0 truncate font-medium">{card.title}</span>
            </CardLink>
            <Words>{datesInWords(card)}</Words>
            <HolderMark holder={holderOfCard(card, context)} className="max-w-40 text-meta" />
            {context.can.planCards ? (
              <DatesButton cardKey={card.key} onClick={(opener) => onDates(card, opener)} />
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Words({ children }: { children: ReactNode }) {
  return <span className="text-meta text-muted-foreground">{children}</span>;
}
