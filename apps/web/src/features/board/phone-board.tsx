import {
  DndContext,
  DragOverlay,
  MouseSensor,
  TouchSensor,
  closestCenter,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import { Link } from '@tanstack/react-router';
import type { BoardCard, BoardGroupName, BoardRowHolder, CardColumn } from '@turnkeel/protocol';
import { useState } from 'react';
import { HolderMark } from '@/components/holder-mark';
import { Badge } from '@/components/ui/badge';
import { MoveToMenu } from '@/features/card/move-menu';
import { planDrop, type Place } from '@/lib/drop';
import { holderOfRow, waits } from '@/lib/holders';
import { cn } from '@/lib/utils';
import { messages } from '@/messages';
import { phoneRows, visibleGroups, type BoardContext } from './model';
import { ShowOlder } from './show-older';
import { TileBody } from './tile';

/*
 * The Board on a phone, and in the narrow column beside an open card on a wide screen.
 * Groups stack as sections; each row
 * shows its column as a chip, and the holder mark or the waiting pill on the right.
 * Rows are by column, In progress then To do, each by rank, and Done last, with Show older
 * at the end when older done cards are hidden. A long press reorders among rows of the
 * same column; everything else is in Move to….
 */

interface RowData {
  entry: BoardCard;
  group: BoardGroupName;
  holder: BoardRowHolder;
  column: CardColumn;
  place: Place;
}

export function PhoneBoard({ context, draggable }: { context: BoardContext; draggable: boolean }) {
  const { board, people, viewer, names } = context;
  const groups = visibleGroups(board, people);
  const [active, setActive] = useState<RowData | null>(null);
  const sensors = useSensors(
    useSensor(TouchSensor, { activationConstraint: { delay: 400, tolerance: 8 } }),
    useSensor(MouseSensor, { activationConstraint: { delay: 400, tolerance: 8 } }),
  );

  // Only rows of the same group and column take the drop.
  const collision: CollisionDetection = (args) => {
    const data = args.active.data.current as RowData | undefined;
    return closestCenter({
      ...args,
      droppableContainers: args.droppableContainers.filter((container) => {
        const other = container.data.current as RowData | undefined;
        return (
          other !== undefined &&
          data !== undefined &&
          other.group === data.group &&
          other.column === data.column
        );
      }),
    });
  };

  const onDragEnd = (event: DragEndEvent) => {
    setActive(null);
    const data = event.active.data.current as RowData | undefined;
    const over = event.over?.data.current as RowData | undefined;
    if (!data || !over || over.entry.card.id === data.entry.card.id || data.column === 'done')
      return;
    const group = board.groups.find((candidate) => candidate.group === data.group);
    if (!group) return;
    const list = phoneRows(group)
      .filter((row) => row.column === data.column)
      .map((row) => row.entry.card.id);
    const from = list.indexOf(data.entry.card.id);
    const to = list.indexOf(over.entry.card.id);
    const rest = list.filter((id) => id !== data.entry.card.id);
    const at = rest.indexOf(over.entry.card.id) + (to > from ? 1 : 0);
    const plan = planDrop(
      data.entry.card,
      data.entry.turn,
      data.place,
      { ...data.place, after: rest[at - 1] ?? null, before: rest[at] ?? null },
      viewer,
    );
    context.run(plan, {
      card: data.entry.card,
      turn: data.entry.turn,
      today: board.today,
      place: data.place,
      blockerKey: null,
    });
  };

  const content = (
    <div className="grid">
      {groups.map((group) => {
        const rows = phoneRows(group);
        const yours = group.group === 'your_turn';
        return (
          <section key={group.group} aria-label={messages.board.group(group.group)}>
            <h2
              className={cn(
                'flex h-8 items-center gap-1.5 border-b px-4 text-small font-semibold',
                yours ? 'bg-selected text-primary' : 'bg-muted',
              )}
            >
              {messages.board.group(group.group)}
              <span className="font-normal tabular-nums">{group.count}</span>
            </h2>
            {rows.length === 0 && yours ? (
              <p className="border-b px-4 py-3 text-meta text-muted-foreground">
                {messages.board.nothingForYou}
              </p>
            ) : null}
            <ul>
              {rows.map(({ entry, holder, column }) => {
                const cellRows = group.rows.find((row) => row.holder === holder)?.[column] ?? [];
                const index = cellRows.findIndex((other) => other.card.id === entry.card.id);
                const place: Place = {
                  group: group.group,
                  holder,
                  column,
                  previous: cellRows[index - 1]?.card.id ?? null,
                  next: cellRows[index + 1]?.card.id ?? null,
                };
                return (
                  <PhoneRow
                    key={entry.card.id}
                    data={{ entry, group: group.group, holder, column, place }}
                    context={context}
                    draggable={draggable && column !== 'done' && context.can.move}
                    rowHolder={holderOfRow(holder, viewer, names)}
                  />
                );
              })}
            </ul>
          </section>
        );
      })}
      <div className="px-4 py-3 empty:hidden">
        <ShowOlder context={context} />
      </div>
    </div>
  );

  if (!draggable) return content;
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={collision}
      onDragStart={(event: DragStartEvent) =>
        setActive((event.active.data.current as RowData | undefined) ?? null)
      }
      onDragEnd={onDragEnd}
      onDragCancel={() => setActive(null)}
    >
      {content}
      <DragOverlay dropAnimation={null}>
        {active ? (
          <div className="grid gap-1 rounded-lg border border-primary bg-card px-4 py-2.5 shadow-raised">
            <TileBody
              entry={active.entry}
              viewer={viewer}
              names={names}
              keyOf={context.keyOf}
              statusLines={2}
              title={<span className="font-medium">{active.entry.card.title}</span>}
            />
          </div>
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}

function PhoneRow({
  data,
  context,
  draggable,
  rowHolder,
}: {
  data: RowData;
  context: BoardContext;
  draggable: boolean;
  rowHolder: ReturnType<typeof holderOfRow>;
}) {
  const { entry, place } = data;
  const { card } = entry;
  const {
    setNodeRef: dragRef,
    listeners,
    isDragging,
  } = useDraggable({
    id: card.id,
    data,
    disabled: !draggable,
  });
  const { setNodeRef: dropRef, isOver } = useDroppable({
    id: `row|${card.id}`,
    data,
    disabled: !draggable,
  });
  const selected = context.openKey === card.key;
  const blockerKey = entry.turn.via ? context.keyOf(entry.turn.via) : null;
  return (
    <li
      ref={dropRef}
      data-tile={card.id}
      data-key={card.key}
      className={cn(
        'relative grid min-h-14 gap-1 border-b px-4 py-2.5',
        selected && 'border-l-[3px] border-l-primary bg-selected pl-[13px]',
        isDragging && 'bg-muted [&>*]:invisible',
        isOver && !isDragging && 'shadow-[inset_0_2px_0_var(--primary)]',
      )}
    >
      <TileBody
        entry={entry}
        viewer={context.viewer}
        names={context.names}
        keyOf={context.keyOf}
        statusLines={2}
        chip={<Badge>{messages.board.column(card.column)}</Badge>}
        title={
          <Link
            ref={dragRef}
            to="/w/$ws/board"
            params={{ ws: context.slug }}
            search={{ ...context.search, card: card.key }}
            className="rounded-sm text-body font-medium break-words text-foreground after:absolute after:inset-0 after:content-[''] focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-ring"
            {...listeners}
          >
            {card.title}
          </Link>
        }
        action={
          <>
            {!waits(entry.turn) && card.column !== 'done' ? (
              <HolderMark holder={rowHolder} className="text-small" />
            ) : null}
            {context.can.move ? (
              <span className="relative z-10">
                <MoveToMenu
                  card={card}
                  turn={entry.turn}
                  place={place}
                  viewer={context.viewer}
                  holders={{
                    people: context.people?.people ?? [],
                    agents: context.people?.agents ?? [],
                  }}
                  blockerKey={blockerKey}
                  onChoose={(_choice, plan) =>
                    context.run(plan, {
                      card,
                      turn: entry.turn,
                      today: context.board.today,
                      place,
                      blockerKey,
                    })
                  }
                />
              </span>
            ) : null}
          </>
        }
      />
    </li>
  );
}
