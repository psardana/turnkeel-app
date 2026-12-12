import {
  CHECKLIST_ITEMS_MAX,
  CHECKLIST_TEXT_MAX,
  type ChecklistItem,
  type Ref,
} from '@turnkeel/protocol';
import { CheckIcon, CircleXIcon, EllipsisIcon } from 'lucide-react';
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { HolderMark } from '@/components/holder-mark';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { formatDay } from '@/lib/dates';
import { holderOfRef, type Names } from '@/lib/holders';
import { addChecklistItems, removeChecklistItem, updateChecklistItem } from '@/lib/planning';
import { cn } from '@/lib/utils';
import { messages } from '@/messages';
import { usePlanWrite } from './plan-writes';

/** An item shown before the server has it: it has no menu until it has an id. */
const PENDING = 'pending:';
const isPending = (item: ChecklistItem) => item.id.startsWith(PENDING);

/**
 * A card's checklist: the head with "3 of 5" and the meter, the
 * items as labelled checkboxes, each with who ticked it and when and, for whoever may edit
 * the card, its options; then "Add an item", where Enter adds the item and keeps the field
 * for the next. A tick shows at once and is put back with a toast when it is refused. For a
 * viewer who may not edit the card the items are text, with the tick drawn and said.
 */
export function Checklist({
  slug,
  cardId,
  items,
  editable,
  viewer,
  names,
  focusAdd = false,
  onFocusTaken,
  onEmptied,
  headingLevel = 'h3',
}: {
  slug: string;
  cardId: string;
  items: readonly ChecklistItem[];
  /** `card.update` on a card that is not archived. */
  editable: boolean;
  viewer: Ref;
  names: Names;
  /** "Add checklist" was chosen: the field takes the focus once. */
  focusAdd?: boolean;
  onFocusTaken?: () => void;
  /** The last item was removed: the open card keeps the section, with "Add an item" in focus. */
  onEmptied?: () => void;
  headingLevel?: 'h3' | 'h4';
}) {
  const labelId = useId();
  const run = usePlanWrite(slug, cardId);
  const addRef = useRef<HTMLInputElement>(null);
  const boxes = useRef(new Map<string, HTMLButtonElement>());
  // Where the focus goes once a removed item has left the list.
  const focusNext = useRef<string | null>(null);
  const done = items.filter((item) => item.done).length;
  const Heading = headingLevel;

  useEffect(() => {
    if (!focusAdd) return;
    addRef.current?.focus();
    onFocusTaken?.();
  }, [focusAdd, onFocusTaken]);

  useEffect(() => {
    const wanted = focusNext.current;
    if (wanted === null) return;
    focusNext.current = null;
    const target = wanted === 'add' ? addRef.current : boxes.current.get(wanted);
    target?.focus();
  }, [items]);

  const tick = (item: ChecklistItem, on: boolean) =>
    void run({
      show: (view) => ({
        ...view,
        checklist: view.checklist.map((one) =>
          one.id === item.id
            ? {
                ...one,
                done: on,
                doneBy: on ? viewer : null,
                doneAt: on ? new Date().toISOString() : null,
              }
            : one,
        ),
      }),
      write: () => updateChecklistItem(item.id, { done: on }),
      failure: (message) => `${messages.planning.tickNotSaved} ${message}`,
    });

  const move = (item: ChecklistItem, by: -1 | 1) => {
    const index = items.findIndex((one) => one.id === item.id);
    const other = items[index + by];
    if (!other) return;
    void run({
      show: (view) => {
        const list = [...view.checklist];
        const from = list.findIndex((one) => one.id === item.id);
        const [moved] = list.splice(from, 1);
        if (moved) list.splice(from + by, 0, moved);
        return { ...view, checklist: list };
      },
      write: () =>
        updateChecklistItem(item.id, by === -1 ? { before: other.id } : { after: other.id }),
    });
  };

  const remove = (item: ChecklistItem) => {
    const index = items.findIndex((one) => one.id === item.id);
    const next = items[index + 1] ?? items[index - 1];
    focusNext.current = next && !isPending(next) ? next.id : 'add';
    if (next === undefined) onEmptied?.();
    void run({
      show: (view) => ({
        ...view,
        checklist: view.checklist.filter((one) => one.id !== item.id),
      }),
      write: () => removeChecklistItem(item.id),
    });
  };

  return (
    <section aria-labelledby={labelId} className="grid gap-2" data-checklist>
      <div className="flex min-w-0 items-center gap-3">
        <Heading id={labelId} className="section-label shrink-0">
          {messages.planning.checklist}
        </Heading>
        {items.length > 0 ? (
          <>
            <span className="shrink-0 text-meta text-muted-foreground tabular-nums">
              {messages.planning.count(done, items.length)}
            </span>
            <Meter done={done} of={items.length} items={items} />
          </>
        ) : null}
      </div>
      {items.length > 0 ? (
        <ul className="grid">
          {items.map((item, index) =>
            editable ? (
              <EditableItem
                key={item.id}
                item={item}
                n={index + 1}
                first={index === 0}
                last={index === items.length - 1}
                viewer={viewer}
                names={names}
                boxRef={(element) => {
                  if (element) boxes.current.set(item.id, element);
                  else boxes.current.delete(item.id);
                }}
                onTick={(on) => tick(item, on)}
                onMove={(by) => move(item, by)}
                onRemove={() => remove(item)}
                onEdit={(text) =>
                  run({
                    show: (view) => ({
                      ...view,
                      checklist: view.checklist.map((one) =>
                        one.id === item.id ? { ...one, text } : one,
                      ),
                    }),
                    write: () => updateChecklistItem(item.id, { text }),
                    failure: false,
                  })
                }
              />
            ) : (
              <ReadOnlyItem key={item.id} item={item} viewer={viewer} names={names} />
            ),
          )}
        </ul>
      ) : null}
      {editable ? (
        items.length >= CHECKLIST_ITEMS_MAX ? (
          <p className="text-meta text-muted-foreground">{messages.planning.checklistFull}</p>
        ) : (
          <AddItem
            inputRef={addRef}
            onAdd={async (text) => {
              const pending: ChecklistItem = {
                id: `${PENDING}${crypto.randomUUID()}`,
                cardId,
                text,
                rank: '~',
                done: false,
                doneBy: null,
                doneAt: null,
                textBy: 'user',
              };
              const result = await run({
                show: (view) => ({ ...view, checklist: [...view.checklist, pending] }),
                write: () => addChecklistItems(cardId, { texts: [text] }),
                failure: false,
              });
              return result.ok ? null : result.message;
            }}
          />
        )
      ) : null}
    </section>
  );
}

/**
 * A meter 4 px high, drawn like Testing's: up to 24 items one segment
 * each, filled when ticked; above that one bar. The count beside it says the same.
 */
function Meter({ done, of, items }: { done: number; of: number; items: readonly ChecklistItem[] }) {
  if (of > 24) {
    return (
      <div
        aria-hidden="true"
        className="h-1 min-w-0 flex-1 overflow-hidden rounded-full border border-input"
      >
        <div className="h-full bg-state-passed" style={{ width: `${(done / of) * 100}%` }} />
      </div>
    );
  }
  return (
    <div aria-hidden="true" className="flex h-1 min-w-0 flex-1 gap-[3px]" data-meter>
      {items.map((item) => (
        <span
          key={item.id}
          className={cn(
            'h-full flex-1 rounded-full',
            item.done ? 'bg-state-passed' : 'border border-input',
          )}
        />
      ))}
    </div>
  );
}

/** Who ticked an item and when: the holder mark and "12 Nov". */
function TickedBy({ item, viewer, names }: { item: ChecklistItem; viewer: Ref; names: Names }) {
  if (!item.done || item.doneBy === null) return null;
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 text-meta text-muted-foreground">
      <HolderMark holder={holderOfRef(item.doneBy, viewer, names)} />
      {item.doneAt !== null ? <time dateTime={item.doneAt}>{formatDay(item.doneAt)}</time> : null}
    </span>
  );
}

function ReadOnlyItem({ item, viewer, names }: { item: ChecklistItem; viewer: Ref; names: Names }) {
  return (
    <li className="flex min-w-0 flex-wrap items-start gap-x-3 gap-y-0.5 py-1.5">
      <span className="flex min-w-0 flex-1 items-start gap-3">
        <span className="flex h-[21px] shrink-0 items-center" aria-hidden="true">
          {item.done ? (
            <span className="flex size-[18px] items-center justify-center rounded-[4px] bg-state-passed text-background">
              <CheckIcon className="size-3.5" />
            </span>
          ) : (
            <span className="size-[18px] rounded-[4px] border border-input" />
          )}
        </span>
        <span className="min-w-0 break-words">
          {item.text}
          <span className="sr-only">
            {', '}
            {item.done ? messages.planning.itemDone : messages.planning.itemNotDone}
          </span>
        </span>
      </span>
      <TickedBy item={item} viewer={viewer} names={names} />
    </li>
  );
}

function EditableItem({
  item,
  n,
  first,
  last,
  viewer,
  names,
  boxRef,
  onTick,
  onMove,
  onRemove,
  onEdit,
}: {
  item: ChecklistItem;
  n: number;
  first: boolean;
  last: boolean;
  viewer: Ref;
  names: Names;
  boxRef: (element: HTMLButtonElement | null) => void;
  onTick: (on: boolean) => void;
  onMove: (by: -1 | 1) => void;
  onRemove: () => void;
  onEdit: (text: string) => Promise<{ ok: true } | { ok: false; message: string }>;
}) {
  const textId = useId();
  const [editing, setEditing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fieldRef = useRef<HTMLInputElement>(null);
  const optionsRef = useRef<HTMLButtonElement>(null);
  // The menu gives the focus back to its button, unless an entry sends it elsewhere.
  const keepFocus = useRef(false);
  const pending = isPending(item);

  useEffect(() => {
    if (editing !== null) fieldRef.current?.focus();
    // Only when the field opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing !== null]);

  const save = async () => {
    if (editing === null) return;
    const text = editing.trim();
    if (text === '' || text === item.text) {
      setEditing(null);
      setError(null);
      return;
    }
    const result = await onEdit(text);
    if (result.ok) {
      setEditing(null);
      setError(null);
    } else {
      // A refused text stays in its field, with the server's sentence under it.
      setError(result.message);
    }
  };

  if (editing !== null) {
    return (
      <li className="grid gap-1 py-1.5">
        <Input
          ref={fieldRef}
          aria-label={messages.planning.itemText(n)}
          aria-invalid={error !== null ? true : undefined}
          value={editing}
          maxLength={CHECKLIST_TEXT_MAX}
          onChange={(event) => setEditing(event.target.value)}
          onBlur={() => void save()}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void save();
            }
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              setEditing(null);
              setError(null);
              requestAnimationFrame(() => optionsRef.current?.focus());
            }
          }}
        />
        <FieldError message={error} />
      </li>
    );
  }

  return (
    <li className="flex min-w-0 flex-wrap items-start gap-x-3 gap-y-0.5 py-1.5">
      <label data-touch className="flex min-w-0 flex-1 cursor-pointer items-start gap-3">
        <span className="flex h-[21px] shrink-0 items-center">
          <Checkbox
            ref={boxRef}
            checked={item.done}
            disabled={pending}
            aria-labelledby={textId}
            onCheckedChange={(on) => onTick(on === true)}
          />
        </span>
        <span id={textId} className="min-w-0 break-words">
          {item.text}
        </span>
      </label>
      <span className="ms-auto flex shrink-0 items-center gap-2">
        <TickedBy item={item} viewer={viewer} names={names} />
        {pending ? (
          <span className="size-7" />
        ) : (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                ref={optionsRef}
                variant="ghost"
                size="icon-sm"
                aria-label={messages.planning.itemOptions(n)}
              >
                <EllipsisIcon aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              onCloseAutoFocus={(event) => {
                if (keepFocus.current) {
                  event.preventDefault();
                  keepFocus.current = false;
                }
              }}
            >
              <DropdownMenuItem
                onSelect={() => {
                  keepFocus.current = true;
                  setError(null);
                  setEditing(item.text);
                }}
              >
                {messages.common.edit}
              </DropdownMenuItem>
              {first ? null : (
                <DropdownMenuItem onSelect={() => onMove(-1)}>
                  {messages.planning.moveUp}
                </DropdownMenuItem>
              )}
              {last ? null : (
                <DropdownMenuItem onSelect={() => onMove(1)}>
                  {messages.planning.moveDown}
                </DropdownMenuItem>
              )}
              <DropdownMenuItem
                onSelect={() => {
                  keepFocus.current = true;
                  onRemove();
                }}
              >
                {messages.common.remove}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </span>
    </li>
  );
}

function FieldError({ message }: { message: string | null }) {
  if (message === null) return null;
  return (
    <p role="alert" className="flex items-start gap-1.5 text-meta text-state-failed">
      <CircleXIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
      <span>{message}</span>
    </p>
  );
}

/** "Add an item": Enter adds it and leaves the field empty, with the focus, for the next. */
function AddItem({
  inputRef,
  onAdd,
}: {
  inputRef: React.RefObject<HTMLInputElement | null>;
  /** Answers the server's sentence when it refuses the text, or null. */
  onAdd: (text: string) => Promise<string | null>;
}) {
  const id = useId();
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
    event.preventDefault();
    const value = text.trim();
    if (value === '') return;
    setText('');
    setError(null);
    void onAdd(value).then((refused) => {
      if (refused === null) return;
      // The refused text comes back to the field, unless a new one was typed meanwhile.
      setText((now) => (now === '' ? value : now));
      setError(refused);
    });
  };
  return (
    <div className="grid gap-1.5 pt-1">
      <Label htmlFor={id} className="text-meta text-muted-foreground">
        {messages.planning.addItem}
      </Label>
      <Input
        ref={inputRef}
        id={id}
        value={text}
        maxLength={CHECKLIST_TEXT_MAX}
        autoComplete="off"
        aria-invalid={error !== null ? true : undefined}
        onChange={(event) => {
          setText(event.target.value);
          if (error !== null) setError(null);
        }}
        onKeyDown={onKeyDown}
      />
      <FieldError message={error} />
    </div>
  );
}
