import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type Announcements,
  type CollisionDetection,
  type DragEndEvent,
  type DragStartEvent,
  type KeyboardCoordinateGetter,
} from '@dnd-kit/core';
import { Link } from '@tanstack/react-router';
import type { BoardCard, CardColumn } from '@turnkeel/protocol';
import { useEffect, useRef, useState } from 'react';
import { HolderMark, holderName } from '@/components/holder-mark';
import { MoveToMenu } from '@/features/card/move-menu';
import { COLUMNS, planDrop, type Cell, type Place } from '@/lib/drop';
import { holderOfRow } from '@/lib/holders';
import { cn } from '@/lib/utils';
import { messages } from '@/messages';
import { holderKey, visibleGroups, type BoardContext } from './model';
import { ShowOlder } from './show-older';
import { TileBody } from './tile';

/*
 * The Board from 640 px up: rows by turn group, a
 * sub-row per holder, columns To do, In progress and Done. Tiles are dragged with
 * dnd-kit by pointer, touch and keyboard. Where a tile lands is worked out from the
 * cells and tiles on screen, by the pointer or by the place the arrow keys chose, so
 * the drop and its line between two tiles agree.
 */

interface CellData {
  cell: Cell;
}

interface TileData {
  entry: BoardCard;
  place: Place;
}

const cellId = (cell: Cell) => `cell|${cell.group}|${holderKey(cell.holder)}|${cell.column}`;

/** Where a dragged tile would land: a cell, and its place among the other tiles there. */
interface Landing {
  id: string;
  index: number;
}

/** The point the pointer is at, while a drag by pointer or touch runs. */
interface Pointer {
  x: number;
  y: number;
  active: boolean;
}

function trackPointer(pointer: Pointer, event: MouseEvent | TouchEvent) {
  const point = 'touches' in event ? event.touches[0] : event;
  if (!point) return;
  pointer.x = point.clientX;
  pointer.y = point.clientY;
}

const inside = (x: number, y: number, rect: DOMRect) =>
  x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;

/** The tiles of a cell other than the one being dragged, top to bottom. */
function otherTiles(cell: Element, activeId: string): HTMLElement[] {
  return [...cell.querySelectorAll<HTMLElement>('[data-tile]')].filter(
    (tile) => tile.dataset.tile !== activeId,
  );
}

/** The place in a cell that a point is at: before the first tile whose middle is under it. */
function indexAt(cell: Element, activeId: string, y: number): number {
  const tiles = otherTiles(cell, activeId);
  const index = tiles.findIndex((tile) => {
    const rect = tile.getBoundingClientRect();
    return y < rect.top + rect.height / 2;
  });
  return index === -1 ? tiles.length : index;
}

/** The point of a place in a cell: between two tiles, or the top of an empty cell. */
function pointOf(cell: Element, activeId: string, index: number): { x: number; y: number } {
  const rect = cell.getBoundingClientRect();
  const tiles = otherTiles(cell, activeId);
  const x = rect.left + rect.width / 2;
  if (tiles.length === 0) return { x, y: rect.top + Math.min(24, rect.height / 2) };
  if (index === 0) return { x, y: tiles[0]!.getBoundingClientRect().top - 2 };
  const above = tiles[index - 1]!.getBoundingClientRect();
  const below = tiles[index]?.getBoundingClientRect();
  return { x, y: below ? (above.bottom + below.top) / 2 : above.bottom + 2 };
}

export function BoardGrid({ context }: { context: BoardContext }) {
  const { board, people, viewer, names } = context;
  const groups = visibleGroups(board, people);
  const [active, setActive] = useState<TileData | null>(null);
  const [landing, setLandingState] = useState<Landing | null>(null);
  const landingRef = useRef<Landing | null>(null);
  const setLanding = (next: Landing | null | ((previous: Landing | null) => Landing | null)) => {
    const value = typeof next === 'function' ? next(landingRef.current) : next;
    landingRef.current = value;
    setLandingState(value);
  };
  const keyboardLanding = useRef<Landing | null>(null);
  const pointerRef = useRef<Pointer>({ x: 0, y: 0, active: false });
  const cells = useRef(new Map<string, HTMLElement>());
  // A dropped tile keeps the focus in its new place, which is a new element.
  const refocus = useRef<{ key: string; until: number } | null>(null);
  useEffect(() => {
    const wanted = refocus.current;
    if (!wanted) return;
    if (Date.now() > wanted.until) {
      refocus.current = null;
      return;
    }
    const link = document.querySelector<HTMLElement>(`[data-key="${wanted.key}"] a`);
    if (link && document.activeElement !== link) link.focus({ preventScroll: false });
  }, [board]);

  // A drag by pointer or touch follows the pointer through the cells on screen.
  useEffect(() => {
    if (active === null) return;
    const pointer = pointerRef.current;
    const onMove = (event: MouseEvent | TouchEvent) => {
      trackPointer(pointer, event);
      if (!pointer.active) return;
      for (const [id, element] of cells.current) {
        if (inside(pointer.x, pointer.y, element.getBoundingClientRect())) {
          const index = indexAt(element, active.entry.card.id, pointer.y);
          setLanding((previous) =>
            previous?.id === id && previous.index === index ? previous : { id, index },
          );
          return;
        }
      }
      setLanding(null);
    };
    window.addEventListener('mousemove', onMove, true);
    window.addEventListener('touchmove', onMove, true);
    return () => {
      window.removeEventListener('mousemove', onMove, true);
      window.removeEventListener('touchmove', onMove, true);
    };
  }, [active]);

  const collision: CollisionDetection = ({ droppableContainers }) => {
    const id = pointerRef.current.active ? landingRef.current?.id : keyboardLanding.current?.id;
    if (!id) return [];
    return droppableContainers.some((container) => container.id === id) ? [{ id }] : [];
  };

  /**
   * The arrow keys move a picked-up tile from place to place: up and down between the
   * places of its column, through every row; left and right to the same height in the
   * next column.
   */
  const coordinates: KeyboardCoordinateGetter = (
    event,
    { active: dragged, currentCoordinates },
  ) => {
    const activeId = String(dragged);
    const current = keyboardLanding.current;
    const currentCell = current ? cells.current.get(current.id) : undefined;
    const column = currentCell?.dataset.column;
    const all = [...cells.current.entries()].map(([id, element]) => ({ id, element }));
    let next: Landing | null = null;
    if (!current || !currentCell) return currentCoordinates;
    if (event.code === 'ArrowUp' || event.code === 'ArrowDown') {
      // Every place of this column, top to bottom.
      const places = all
        .filter(({ element }) => element.dataset.column === column)
        .sort(
          (a, b) => a.element.getBoundingClientRect().top - b.element.getBoundingClientRect().top,
        )
        .flatMap(({ id, element }) =>
          element.dataset.column === 'done'
            ? [{ id, index: 0 }]
            : Array.from({ length: otherTiles(element, activeId).length + 1 }, (_, index) => ({
                id,
                index,
              })),
        );
      const at = places.findIndex(
        (place) => place.id === current.id && place.index === current.index,
      );
      const step = event.code === 'ArrowUp' ? -1 : 1;
      next = places[Math.max(0, Math.min(places.length - 1, (at === -1 ? 0 : at) + step))] ?? null;
    } else if (event.code === 'ArrowLeft' || event.code === 'ArrowRight') {
      const order = COLUMNS.indexOf(column as CardColumn);
      const target = COLUMNS[order + (event.code === 'ArrowLeft' ? -1 : 1)];
      const row = currentCell.dataset.row;
      const cell = all.find(
        ({ element }) => element.dataset.row === row && element.dataset.column === target,
      );
      if (cell) {
        const y = pointOf(currentCell, activeId, current.index).y;
        next = { id: cell.id, index: target === 'done' ? 0 : indexAt(cell.element, activeId, y) };
      }
    } else {
      return undefined;
    }
    if (!next) return currentCoordinates;
    const element = cells.current.get(next.id);
    if (!element) return currentCoordinates;
    element.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    keyboardLanding.current = next;
    setLanding(next);
    const point = pointOf(element, activeId, next.index);
    const size = document.querySelector(`[data-tile="${activeId}"]`)?.getBoundingClientRect();
    return { x: point.x - (size?.width ?? 0) / 2, y: point.y - (size?.height ?? 0) / 2 };
  };

  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 6 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: coordinates,
      keyboardCodes: { start: ['Space'], cancel: ['Escape'], end: ['Space'] },
    }),
  );

  const placeName = (id: string | undefined) => {
    if (!id) return '';
    const element = cells.current.get(id);
    return element?.getAttribute('aria-label') ?? '';
  };
  const keyOfActive = (id: string | number) => {
    for (const group of board.groups) {
      for (const row of group.rows) {
        for (const entry of [...row.todo, ...row.doing, ...row.done]) {
          if (entry.card.id === id) return entry.card.key;
        }
      }
    }
    return '';
  };
  const announcements: Announcements = {
    onDragStart: ({ active: dragged }) => messages.board.dnd.pickedUp(keyOfActive(dragged.id)),
    onDragOver: ({ active: dragged, over }) =>
      over
        ? messages.board.dnd.over(keyOfActive(dragged.id), placeName(String(over.id)))
        : undefined,
    onDragEnd: ({ active: dragged, over }) =>
      over
        ? messages.board.dnd.dropped(keyOfActive(dragged.id), placeName(String(over.id)))
        : messages.board.dnd.cancelled(keyOfActive(dragged.id)),
    onDragCancel: ({ active: dragged }) => messages.board.dnd.cancelled(keyOfActive(dragged.id)),
  };

  const onDragStart = (event: DragStartEvent) => {
    const data = event.active.data.current as TileData | undefined;
    if (!data) return;
    const keyboard = !(
      event.activatorEvent instanceof MouseEvent ||
      (typeof TouchEvent !== 'undefined' && event.activatorEvent instanceof TouchEvent)
    );
    pointerRef.current.active = !keyboard;
    if (!keyboard)
      trackPointer(pointerRef.current, event.activatorEvent as MouseEvent | TouchEvent);
    const start = {
      id: cellId(data.place),
      index: data.place.column === 'done' ? 0 : indexOfTile(data),
    };
    keyboardLanding.current = keyboard ? start : null;
    setLanding(start);
    setActive(data);
  };

  const indexOfTile = (data: TileData) => {
    const element = cells.current.get(cellId(data.place));
    if (!element) return 0;
    const tiles = [...element.querySelectorAll<HTMLElement>('[data-tile]')];
    return Math.max(
      0,
      tiles.findIndex((tile) => tile.dataset.tile === data.entry.card.id),
    );
  };

  const finish = () => {
    setActive(null);
    setLanding(null);
    keyboardLanding.current = null;
    pointerRef.current.active = false;
  };

  const onDragEnd = (event: DragEndEvent) => {
    const data = active;
    const keyboard = !pointerRef.current.active;
    const target = keyboard ? keyboardLanding.current : landingRef.current;
    finish();
    if (data && keyboard) {
      const key = data.entry.card.key;
      refocus.current = { key, until: Date.now() + 3000 };
      requestAnimationFrame(() =>
        document.querySelector<HTMLElement>(`[data-key="${key}"] a`)?.focus(),
      );
    }
    if (!data || !target || !event.over) return;
    const cell = (event.over.data.current as CellData | undefined)?.cell;
    if (!cell) return;
    const element = cells.current.get(target.id);
    const others = element
      ? otherTiles(element, data.entry.card.id).map((tile) => tile.dataset.tile!)
      : [];
    const index = cell.column === 'done' ? null : target.index;
    const after = index === null ? null : (others[index - 1] ?? null);
    const before = index === null ? null : (others[index] ?? null);
    const plan = planDrop(
      data.entry.card,
      data.entry.turn,
      data.place,
      { ...cell, after, before },
      viewer,
    );
    context.run(plan, {
      card: data.entry.card,
      turn: data.entry.turn,
      today: board.today,
      place: data.place,
      blockerKey: data.entry.turn.via ? context.keyOf(data.entry.turn.via) : null,
      index,
      returnFocus: () =>
        document.querySelector<HTMLElement>(`[data-key="${data.entry.card.key}"] a`),
    });
  };

  const register = (id: string) => (element: HTMLElement | null) => {
    if (element) cells.current.set(id, element);
    else cells.current.delete(id);
  };

  const columnCount = (column: CardColumn) =>
    board.groups.reduce(
      (sum, group) => sum + group.rows.reduce((rows, row) => rows + row[column].length, 0),
      0,
    );
  const hidden = board.doneTotal - board.doneShown;

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={collision}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragCancel={finish}
      accessibility={{
        announcements,
        screenReaderInstructions: { draggable: messages.board.dnd.instructions },
      }}
      autoScroll={{ threshold: { x: 0.1, y: 0.1 } }}
    >
      <div
        className={cn(
          'grid min-w-[860px] grid-cols-[168px_repeat(3,minmax(0,1fr))]',
          active !== null && 'select-none',
        )}
        role="group"
        aria-label={messages.board.title}
      >
        {/* The column head row: sticks to the top of the board's scroll area. */}
        <div className="sticky top-0 left-0 z-30 border-b bg-background px-3 py-2 text-small font-semibold">
          {messages.board.whoseTurn}
        </div>
        {COLUMNS.map((column) => (
          <div
            key={column}
            className="sticky top-0 z-20 border-b border-l bg-background px-3 py-2 text-small font-semibold"
          >
            {messages.board.column(column)}{' '}
            <span className="font-normal text-muted-foreground tabular-nums">
              {column === 'done'
                ? messages.board.doneCount(board.doneTotal, board.doneShown)
                : columnCount(column)}
            </span>
          </div>
        ))}

        {groups.map((group) => {
          const yours = group.group === 'your_turn';
          const label = messages.board.group(group.group);
          return (
            <section key={group.group} className="contents" aria-label={label}>
              <h2
                className={cn(
                  'col-span-4 border-t px-3 py-1.5 text-small font-semibold',
                  yours ? 'bg-selected text-primary' : 'bg-muted',
                )}
              >
                <span className="sticky left-3">
                  {label} <span className="font-normal tabular-nums">{group.count}</span>
                </span>
              </h2>
              {group.rows.map((row) => {
                const holder = holderOfRow(row.holder, viewer, names);
                const rowKey = `${group.group}|${holderKey(row.holder)}`;
                const empty = row.todo.length + row.doing.length + row.done.length === 0;
                return (
                  <div key={rowKey} className="contents">
                    <div className="sticky left-0 z-10 grid content-start gap-0.5 border-t bg-background px-3 py-2.5">
                      <HolderMark holder={holder} className="font-medium" />
                      <span className="text-small text-muted-foreground">
                        {messages.board.cards(row.count)}
                      </span>
                    </div>
                    {COLUMNS.map((column) => {
                      const cell: Cell = { group: group.group, holder: row.holder, column };
                      const id = cellId(cell);
                      return (
                        <DropCell
                          key={column}
                          id={id}
                          cell={cell}
                          rowKey={rowKey}
                          label={messages.board.cell(label, holderName(holder), column)}
                          register={register(id)}
                          dragging={active !== null}
                          landing={landing?.id === id ? landing.index : null}
                          entries={row[column]}
                          context={context}
                          activeId={active?.entry.card.id ?? null}
                          empty={empty && yours && column === 'todo'}
                        />
                      );
                    })}
                  </div>
                );
              })}
            </section>
          );
        })}

        {hidden > 0 ? (
          <>
            <div className="col-span-3" />
            <div className="border-t border-l p-2">
              <ShowOlder context={context} />
            </div>
          </>
        ) : null}
      </div>
      <DragOverlay dropAnimation={null}>
        {active ? (
          <div className="grid gap-1 rounded-lg border border-primary bg-card px-2.5 py-2 shadow-raised">
            <TileBody
              entry={active.entry}
              viewer={viewer}
              names={names}
              keyOf={context.keyOf}
              title={<span className="line-clamp-2 font-medium">{active.entry.card.title}</span>}
            />
          </div>
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}

function DropCell({
  id,
  cell,
  rowKey,
  label,
  register,
  dragging,
  landing,
  entries,
  context,
  activeId,
  empty,
}: {
  id: string;
  cell: Cell;
  rowKey: string;
  label: string;
  register: (element: HTMLElement | null) => void;
  dragging: boolean;
  landing: number | null;
  entries: BoardCard[];
  context: BoardContext;
  activeId: string | null;
  empty: boolean;
}) {
  const { setNodeRef, isOver } = useDroppable({
    id,
    data: { cell } satisfies CellData,
    disabled: !context.can.move,
  });
  const target = dragging && landing !== null;
  const others = entries.filter((entry) => entry.card.id !== activeId);
  // The line where the tile will land, between two tiles. Done is sorted by date.
  const lineAt = target && cell.column !== 'done' ? landing : null;
  return (
    <div
      ref={(element) => {
        setNodeRef(element);
        register(element);
      }}
      aria-label={label}
      data-column={cell.column}
      data-row={rowKey}
      className={cn(
        'min-h-14 border-t border-l p-2',
        (target || isOver) &&
          'bg-selected outline-1 -outline-offset-1 outline-primary outline-dashed',
      )}
    >
      {empty ? (
        <p className="px-1 py-1 text-meta text-muted-foreground">{messages.board.nothingForYou}</p>
      ) : null}
      <ul className="grid gap-2">
        {entries.map((entry, index) => {
          const position = others.indexOf(entry);
          return (
            <Tile
              key={entry.card.id}
              entry={entry}
              place={{
                ...cell,
                previous: entries[index - 1]?.card.id ?? null,
                next: entries[index + 1]?.card.id ?? null,
              }}
              context={context}
              lineBefore={lineAt !== null && position === lineAt}
            />
          );
        })}
        {lineAt !== null && lineAt >= others.length ? (
          <li aria-hidden="true" className="h-0.5 rounded-full bg-primary" />
        ) : null}
      </ul>
    </div>
  );
}

function Tile({
  entry,
  place,
  context,
  lineBefore,
}: {
  entry: BoardCard;
  place: Place;
  context: BoardContext;
  lineBefore: boolean;
}) {
  const { card } = entry;
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: card.id,
    data: { entry, place } satisfies TileData,
    disabled: !context.can.move,
  });
  const selected = context.openKey === card.key;
  const blockerKey = entry.turn.via ? context.keyOf(entry.turn.via) : null;
  // Its role stays a link: the title opens the card and is the handle.
  const handle = {
    'aria-describedby': attributes['aria-describedby'],
    'aria-roledescription': attributes['aria-roledescription'],
  };
  return (
    <>
      {lineBefore ? <li aria-hidden="true" className="h-0.5 rounded-full bg-primary" /> : null}
      <li
        data-tile={card.id}
        data-key={card.key}
        className={cn(
          'group/tile relative grid gap-1 rounded-lg border border-border-strong bg-background px-2.5 py-2 transition-colors hover:border-input',
          selected && 'border-primary bg-selected hover:border-primary',
          isDragging && 'border-dashed border-input bg-muted [&>*]:invisible',
        )}
      >
        <TileBody
          entry={entry}
          viewer={context.viewer}
          names={context.names}
          keyOf={context.keyOf}
          title={
            <Link
              ref={setNodeRef}
              to="/w/$ws/board"
              params={{ ws: context.slug }}
              search={{ ...context.search, card: card.key }}
              className="line-clamp-2 rounded-sm font-medium break-words text-foreground ring-inside after:absolute after:inset-0 after:content-[''] focus-visible:outline-none focus-visible:after:rounded-lg focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-ring"
              title={card.title}
              {...handle}
              {...listeners}
            >
              {card.title}
            </Link>
          }
          action={
            context.can.move ? (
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
                  className="opacity-100 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-focus-within/tile:opacity-100 [@media(hover:hover)]:group-hover/tile:opacity-100 [@media(hover:hover)]:aria-expanded:opacity-100"
                  onChoose={(choice, plan) =>
                    context.run(plan, {
                      card,
                      turn: entry.turn,
                      today: context.board.today,
                      place,
                      blockerKey,
                      index:
                        choice.kind === 'up'
                          ? Math.max(0, indexIn(context, place, card.id) - 1)
                          : choice.kind === 'down'
                            ? indexIn(context, place, card.id) + 1
                            : null,
                    })
                  }
                />
              </span>
            ) : null
          }
        />
      </li>
    </>
  );
}

/** A card's place in its cell. */
function indexIn(context: BoardContext, place: Cell, cardId: string): number {
  for (const group of context.board.groups) {
    if (group.group !== place.group) continue;
    for (const row of group.rows) {
      if (holderKey(row.holder) !== holderKey(place.holder)) continue;
      return row[place.column].findIndex((entry) => entry.card.id === cardId);
    }
  }
  return 0;
}
