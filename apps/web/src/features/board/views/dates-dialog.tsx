import type { PlanCard, PlanCardRequest } from '@turnkeel/protocol';
import { useState, type FormEvent } from 'react';
import { Field } from '@/components/form';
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

const m = messages.boardViews.gantt.dialog;

/**
 * Dates…: a form dialog with Start date and Due date, which is how one date
 * alone changes from the keyboard, and where a card's first start date is set. Each date
 * field has a quiet button beside it that clears it. Only what changed is
 * sent.
 */
export function DatesDialog({
  card,
  onClose,
  onSave,
  returnFocus,
}: {
  card: Pick<PlanCard, 'key' | 'startOn' | 'dueOn'>;
  onClose: () => void;
  onSave: (change: Pick<PlanCardRequest, 'startOn' | 'dueOn'>) => Promise<boolean>;
  returnFocus: () => HTMLElement | null;
}) {
  const focus = useReturnFocus(returnFocus);
  const [startOn, setStartOn] = useState(card.startOn ?? '');
  const [dueOn, setDueOn] = useState(card.dueOn ?? '');
  const [pending, setPending] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const change: Pick<PlanCardRequest, 'startOn' | 'dueOn'> = {};
    const start = startOn === '' ? null : startOn;
    const due = dueOn === '' ? null : dueOn;
    if (start !== card.startOn) change.startOn = start;
    if (due !== card.dueOn) change.dueOn = due;
    if (Object.keys(change).length === 0) {
      onClose();
      return;
    }
    setPending(true);
    try {
      await onSave(change);
    } finally {
      setPending(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) onClose();
      }}
    >
      <DialogContent {...focus}>
        <form className="grid gap-4" onSubmit={(event) => void submit(event)} noValidate>
          <DialogHeader>
            <DialogTitle>{m.title(card.key)}</DialogTitle>
          </DialogHeader>
          <DateField
            label={m.start}
            clear={m.noStart}
            value={startOn}
            onChange={setStartOn}
            autoFocus
          />
          <DateField label={m.due} clear={m.noDue} value={dueOn} onChange={setDueOn} />
          <DialogFooter>
            <Button type="button" variant="outline" disabled={pending} onClick={onClose}>
              {messages.common.cancel}
            </Button>
            <Button type="submit" pending={pending}>
              {m.save}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** A date field: the browser's own picker, and a quiet button that clears it. */
function DateField({
  label,
  clear,
  value,
  onChange,
  autoFocus,
}: {
  label: string;
  clear: string;
  value: string;
  onChange: (value: string) => void;
  autoFocus?: boolean;
}) {
  return (
    <Field label={label}>
      {(control) => (
        <span className="flex flex-wrap items-center gap-2">
          <Input
            {...control}
            type="date"
            className="w-44"
            value={value}
            autoFocus={autoFocus}
            onChange={(event) => onChange(event.target.value)}
          />
          <Button
            type="button"
            variant="outline"
            disabled={value === ''}
            onClick={() => onChange('')}
          >
            {clear}
          </Button>
        </span>
      )}
    </Field>
  );
}
