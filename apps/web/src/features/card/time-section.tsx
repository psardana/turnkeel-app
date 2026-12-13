import { useQueryClient } from '@tanstack/react-query';
import type { CardTime, CardView, Ref, TimeEntry } from '@turnkeel/protocol';
import { EllipsisIcon } from 'lucide-react';
import { useCallback, useRef, useState } from 'react';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { HolderMark } from '@/components/holder-mark';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { errorMessage } from '@/lib/api';
import { formatDate } from '@/lib/dates';
import { holderOfRef, type Names } from '@/lib/holders';
import { formatMinutes, planningKeys, recordTime, removeTime, updateTime } from '@/lib/planning';
import { keys } from '@/lib/queries';
import { toastFailure } from '@/lib/toast';
import { messages } from '@/messages';
import { TimeDialog, type TimeValues } from './time-dialog';

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Newest first: by date, then by when it was entered. */
export function entriesNewestFirst(entries: readonly TimeEntry[]): TimeEntry[] {
  return [...entries].sort((a, b) =>
    a.on === b.on ? b.createdAt.localeCompare(a.createdAt) : b.on.localeCompare(a.on),
  );
}

function withEntries(time: CardTime | null, entries: TimeEntry[]): CardTime {
  return {
    everyone: time?.everyone ?? false,
    entries,
    totalMinutes: entries.reduce((sum, entry) => sum + entry.minutes, 0),
  };
}

/**
 * The writes of a card's time: each answers with the entry, which goes into the open
 * card at once; the card is then read again, so its total is the server's.
 */
export function useTimeWrites(slug: string, cardId: string) {
  const queryClient = useQueryClient();
  const settle = useCallback(
    (change: (entries: TimeEntry[]) => TimeEntry[]) => {
      const key = keys.card(slug, cardId);
      queryClient.setQueryData<CardView>(key, (view) =>
        view === undefined
          ? view
          : { ...view, time: withEntries(view.time, change(view.time?.entries ?? [])) },
      );
      void queryClient.invalidateQueries({ queryKey: key });
      void queryClient.invalidateQueries({ queryKey: planningKeys.time(slug) });
    },
    [queryClient, slug, cardId],
  );
  return {
    add: async (values: TimeValues): Promise<string | null> => {
      try {
        const entry = await recordTime(cardId, values);
        settle((entries) => [entry, ...entries]);
        toast(messages.planning.timeAdded);
        return null;
      } catch (error) {
        return errorMessage(error);
      }
    },
    edit: async (id: string, values: TimeValues): Promise<string | null> => {
      try {
        const entry = await updateTime(id, values);
        settle((entries) => entries.map((one) => (same(one.id, id) ? entry : one)));
        toast(messages.planning.timeSaved);
        return null;
      } catch (error) {
        return errorMessage(error);
      }
    },
    remove: async (id: string): Promise<boolean> => {
      try {
        await removeTime(id);
        settle((entries) => entries.filter((one) => !same(one.id, id)));
        toast(messages.planning.timeRemoved);
        return true;
      } catch (error) {
        toastFailure(messages.errors.rolledBack(errorMessage(error)));
        return false;
      }
    },
  };
}

/**
 * Time on the open card: the card's total, "3 h 20 min", then the entries,
 * newest first, each with its date, whose it is, its time and its note; Edit and Remove on
 * one's own entries, and on any for whoever has `time.manage`. The server sends everyone's
 * entries for `time.read`, and the viewer's own otherwise.
 */
export function TimeSection({
  slug,
  cardId,
  time,
  today,
  viewer,
  names,
  writeTime,
  manageTime,
}: {
  slug: string;
  cardId: string;
  time: CardTime;
  today: string;
  viewer: Ref;
  names: Names;
  writeTime: boolean;
  manageTime: boolean;
}) {
  const writes = useTimeWrites(slug, cardId);
  const [editing, setEditing] = useState<TimeEntry | null>(null);
  const [removing, setRemoving] = useState<TimeEntry | null>(null);
  const [pending, setPending] = useState(false);
  const menus = useRef(new Map<string, HTMLButtonElement>());
  const back = useRef<string | null>(null);
  const returnFocus = () => (back.current ? (menus.current.get(back.current) ?? null) : null);
  return (
    <div className="grid gap-1.5" data-time>
      <p className="font-medium tabular-nums">{formatMinutes(time.totalMinutes)}</p>
      <ul className="grid gap-1.5">
        {entriesNewestFirst(time.entries).map((entry) => {
          const own = same(entry.userId, viewer.id);
          const may = (own && writeTime) || manageTime;
          const date = formatDate(entry.on);
          return (
            <li key={entry.id} className="grid gap-0.5 text-meta" data-entry={entry.id}>
              <div className="flex min-w-0 flex-wrap items-center gap-x-2">
                <span className="text-muted-foreground">{date}</span>
                <HolderMark
                  holder={holderOfRef({ kind: 'user', id: entry.userId }, viewer, names)}
                  className="min-w-0 text-foreground-soft"
                />
                <span className="tabular-nums">{formatMinutes(entry.minutes)}</span>
                {may ? (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        ref={(element) => {
                          if (element) menus.current.set(entry.id, element);
                          else menus.current.delete(entry.id);
                        }}
                        variant="ghost"
                        size="icon-sm"
                        className="ms-auto"
                        aria-label={messages.planning.entryOptions(date)}
                      >
                        <EllipsisIcon aria-hidden="true" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem
                        onSelect={() => {
                          back.current = entry.id;
                          setEditing(entry);
                        }}
                      >
                        {messages.common.edit}
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onSelect={() => {
                          back.current = entry.id;
                          setRemoving(entry);
                        }}
                      >
                        {messages.common.remove}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                ) : null}
              </div>
              {entry.note ? (
                <p className="break-words text-muted-foreground">{entry.note}</p>
              ) : null}
            </li>
          );
        })}
      </ul>
      <TimeDialog
        open={editing !== null}
        today={today}
        initial={
          editing ? { on: editing.on, minutes: editing.minutes, note: editing.note } : undefined
        }
        onClose={() => setEditing(null)}
        returnFocus={returnFocus}
        onSubmit={async (values) => {
          if (!editing) return null;
          const refused = await writes.edit(editing.id, values);
          if (refused === null) setEditing(null);
          return refused;
        }}
      />
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => (open ? undefined : setRemoving(null))}
        title={messages.planning.removeTimeTitle}
        confirmLabel={messages.common.remove}
        pending={pending}
        returnFocus={returnFocus}
        onConfirm={() => {
          if (!removing) return;
          setPending(true);
          void writes.remove(removing.id).finally(() => {
            setPending(false);
            setRemoving(null);
          });
        }}
      >
        {removing
          ? messages.planning.removeTimeBody(
              formatMinutes(removing.minutes),
              formatDate(removing.on),
            )
          : null}
      </ConfirmDialog>
    </div>
  );
}
