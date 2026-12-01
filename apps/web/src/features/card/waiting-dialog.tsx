import { NEW_PARTY_PREFIX, WAITING_NOTE_MAX, type WaitingForInput } from '@turnkeel/protocol';
import { useId, useState, type FormEvent } from 'react';
import { Field, FormError } from '@/components/form';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import type { WaitingPreset } from '@/lib/drop';
import { useReturnFocus } from '@/lib/return-focus';
import { messages } from '@/messages';

/**
 * "Waiting on whom, or until when?": a party, a date and a note, for a card
 * dropped on Waiting on someone else or moved there with Move to…. A party or a date
 * is needed; both can be given. Cancel puts the card back where it was and writes
 * nothing. A party's name that is new adds the party, sent as `party:Name`.
 */
export function WaitingDialog({
  open,
  preset,
  parties,
  onCancel,
  onSubmit,
  returnFocus,
}: {
  open: boolean;
  /**
   * Where the focus goes when the dialog closes, when that is not what opened it: after
   * a drag, the tile of the card, found again by its key.
   */
  returnFocus?: (() => HTMLElement | null) | undefined;
  preset: WaitingPreset | null;
  parties: readonly { id: string; name: string }[];
  onCancel: () => void;
  onSubmit: (waitingFor: WaitingForInput) => void;
}) {
  const focus = useReturnFocus();
  const listId = useId();
  const [party, setParty] = useState('');
  const [until, setUntil] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  // Each opening starts from the preset (the row it was dropped on, or what it waits on),
  // and only an opening: a page drawn again while the dialog is open keeps what was typed.
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) setWasOpen(open);
  if (open && !wasOpen) {
    const known = parties.find((candidate) => candidate.id === preset?.partyId);
    setParty(known?.name ?? '');
    setUntil(preset?.until ?? '');
    setNote(preset?.note ?? '');
    setError(null);
  }

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const name = party.trim();
    if (name === '' && until === '') {
      setError(messages.waiting.needOne);
      return;
    }
    const known = parties.find((candidate) => candidate.name.toLowerCase() === name.toLowerCase());
    const waitingFor: WaitingForInput = {
      // A party the workspace has goes by its id; a new name is sent as `party:Name`,
      // the one form that makes a party.
      ...(name === ''
        ? {}
        : known
          ? { partyId: known.id }
          : { party: `${NEW_PARTY_PREFIX}${name}` }),
      ...(until === '' ? {} : { until }),
      note: note.trim() === '' ? null : note.trim(),
    };
    onSubmit(waitingFor);
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : onCancel())}>
      <DialogContent
        {...focus}
        onCloseAutoFocus={(event) => {
          const target = returnFocus?.();
          if (target) {
            event.preventDefault();
            target.focus();
          } else focus.onCloseAutoFocus(event);
        }}
      >
        <form onSubmit={submit} className="grid gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>{messages.waiting.title}</DialogTitle>
            <DialogDescription>{messages.waiting.intro}</DialogDescription>
          </DialogHeader>
          <Field label={messages.waiting.party} hint={messages.waiting.partyHint}>
            {(control) => (
              <Input
                {...control}
                list={listId}
                value={party}
                autoComplete="off"
                maxLength={80}
                onChange={(event) => setParty(event.target.value)}
              />
            )}
          </Field>
          <datalist id={listId}>
            {parties.map((candidate) => (
              <option key={candidate.id} value={candidate.name} />
            ))}
          </datalist>
          <Field label={messages.waiting.until}>
            {(control) => (
              <Input
                {...control}
                type="date"
                value={until}
                onChange={(event) => setUntil(event.target.value)}
              />
            )}
          </Field>
          <Field label={messages.waiting.note} optional>
            {(control) => (
              <Input
                {...control}
                value={note}
                maxLength={WAITING_NOTE_MAX}
                onChange={(event) => setNote(event.target.value)}
              />
            )}
          </Field>
          <FormError message={error} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onCancel}>
              {messages.common.cancel}
            </Button>
            <Button type="submit">{messages.waiting.save}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
