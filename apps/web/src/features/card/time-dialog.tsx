import { TIME_MINUTES_MAX, TIME_NOTE_MAX } from '@turnkeel/protocol';
import { useState, type FormEvent } from 'react';
import { Field, FormError } from '@/components/form';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useReturnFocus } from '@/lib/return-focus';
import { messages } from '@/messages';

export interface TimeValues {
  on: string;
  minutes: number;
  note: string | null;
}

/** Hours and minutes as typed, as minutes; null when they are not 1 minute to 24 hours. */
export function minutesOf(hours: string, minutes: string): number | null {
  const read = (value: string) => (value.trim() === '' ? 0 : Number(value.trim()));
  const h = read(hours);
  const m = read(minutes);
  if (!Number.isInteger(h) || !Number.isInteger(m) || h < 0 || m < 0) return null;
  const total = h * 60 + m;
  return total >= 1 && total <= TIME_MINUTES_MAX ? total : null;
}

/**
 * Add time, and Edit time: Date, today by default; Hours and Minutes as two
 * number fields; and Note. An entry is always the viewer's own. `onSubmit` answers the
 * server's sentence when it refuses, and the dialog stays open.
 */
export function TimeDialog({
  open,
  today,
  initial,
  onClose,
  onSubmit,
  returnFocus,
}: {
  open: boolean;
  /** The workspace's date. */
  today: string;
  /** The entry being edited; a new one otherwise. */
  initial?: TimeValues | undefined;
  onClose: () => void;
  onSubmit: (values: TimeValues) => Promise<string | null>;
  returnFocus?: () => HTMLElement | null;
}) {
  const focus = useReturnFocus(returnFocus);
  const [on, setOn] = useState(today);
  const [hours, setHours] = useState('');
  const [minutes, setMinutes] = useState('');
  const [note, setNote] = useState('');
  const [timeError, setTimeError] = useState<string | undefined>(undefined);
  const [dateError, setDateError] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setOn(initial?.on ?? today);
      setHours(initial ? String(Math.floor(initial.minutes / 60)) : '');
      setMinutes(initial ? String(initial.minutes % 60) : '');
      setNote(initial?.note ?? '');
      setTimeError(undefined);
      setDateError(undefined);
      setError(null);
    }
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const total = minutesOf(hours, minutes);
    const dateOk = /^\d{4}-\d{2}-\d{2}$/.test(on);
    setTimeError(total === null ? messages.planning.timeRange : undefined);
    setDateError(dateOk ? undefined : messages.planning.dateNeeded);
    if (total === null || !dateOk) return;
    setError(null);
    setPending(true);
    try {
      const refused = await onSubmit({
        on,
        minutes: total,
        note: note.trim() === '' ? null : note.trim(),
      });
      if (refused !== null) setError(refused);
    } finally {
      setPending(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(value) => (value ? undefined : onClose())}>
      <DialogContent {...focus}>
        <form onSubmit={(event) => void submit(event)} className="grid gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>
              {initial ? messages.planning.editTime : messages.planning.addTime}
            </DialogTitle>
          </DialogHeader>
          <Field label={messages.planning.date} error={dateError}>
            {(control) => (
              <Input
                {...control}
                type="date"
                className="w-fit"
                value={on}
                onChange={(event) => setOn(event.target.value)}
              />
            )}
          </Field>
          <div className="flex flex-wrap gap-4">
            <Field label={messages.planning.hours}>
              {(control) => (
                <Input
                  {...control}
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={24}
                  className="w-24"
                  aria-invalid={timeError ? true : undefined}
                  value={hours}
                  onChange={(event) => setHours(event.target.value)}
                />
              )}
            </Field>
            <Field label={messages.planning.minutes}>
              {(control) => (
                <Input
                  {...control}
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={59}
                  className="w-24"
                  aria-invalid={timeError ? true : undefined}
                  value={minutes}
                  onChange={(event) => setMinutes(event.target.value)}
                />
              )}
            </Field>
          </div>
          {timeError ? <p className="text-meta text-state-failed">{timeError}</p> : null}
          <Field label={messages.planning.note} optional>
            {(control) => (
              <Input
                {...control}
                value={note}
                maxLength={TIME_NOTE_MAX}
                autoComplete="off"
                onChange={(event) => setNote(event.target.value)}
              />
            )}
          </Field>
          <FormError message={error} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={pending}>
              {messages.common.cancel}
            </Button>
            <Button type="submit" pending={pending}>
              {initial ? messages.common.save : messages.planning.addTime}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
