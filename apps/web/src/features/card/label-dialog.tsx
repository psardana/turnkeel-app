import {
  labelColours,
  labelNameSchema,
  LABEL_NAME_MAX,
  type LabelColour,
} from '@turnkeel/protocol';
import { useState, type FormEvent } from 'react';
import { Field, FormError } from '@/components/form';
import { LabelTag } from '@/components/planning-tags';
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

/**
 * New label… and Edit label: a form dialog with Name and Colour, six radio
 * items, each a label tag with its colour's name, so the colour is never the only sign.
 * `onSave` answers the server's sentence when it refuses, and the dialog stays open.
 */
export function LabelDialog({
  open,
  initial,
  onClose,
  onSave,
  returnFocus,
}: {
  open: boolean;
  /** The label being edited; null for a new one. */
  initial: { name: string; colour: LabelColour } | null;
  onClose: () => void;
  onSave: (label: { name: string; colour: LabelColour }) => Promise<string | null>;
  returnFocus?: () => HTMLElement | null;
}) {
  const focus = useReturnFocus(returnFocus);
  const [name, setName] = useState('');
  const [colour, setColour] = useState<LabelColour>('blue');
  const [nameError, setNameError] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  // Each opening starts from the label, or from nothing (as the waiting dialog does).
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setName(initial?.name ?? '');
      setColour(initial?.colour ?? 'blue');
      setNameError(undefined);
      setError(null);
    }
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const parsed = labelNameSchema.safeParse(name);
    if (!parsed.success) {
      setNameError(messages.validation.required);
      return;
    }
    setNameError(undefined);
    setError(null);
    setPending(true);
    try {
      const refused = await onSave({ name: parsed.data, colour });
      if (refused !== null) setError(refused);
    } finally {
      setPending(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent {...focus}>
        <form onSubmit={(event) => void submit(event)} className="grid gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>
              {initial === null ? messages.planning.newLabel : messages.planning.editLabel}
            </DialogTitle>
          </DialogHeader>
          <Field label={messages.planning.labelName} error={nameError}>
            {(control) => (
              <Input
                {...control}
                value={name}
                maxLength={LABEL_NAME_MAX}
                autoComplete="off"
                onChange={(event) => setName(event.target.value)}
              />
            )}
          </Field>
          <fieldset className="grid gap-1.5">
            <legend className="mb-1.5 text-body font-medium">
              {messages.planning.labelColour}
            </legend>
            <div className="grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-3">
              {labelColours.map((option) => (
                <label key={option} data-touch className="flex items-center gap-2 py-1">
                  <input
                    type="radio"
                    name="label-colour"
                    value={option}
                    checked={colour === option}
                    onChange={() => setColour(option)}
                    className="size-4 accent-[var(--primary)]"
                  />
                  <LabelTag name={messages.planning.colourNames[option]} colour={option} />
                </label>
              ))}
            </div>
          </fieldset>
          <FormError message={error} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={pending}>
              {messages.common.cancel}
            </Button>
            <Button type="submit" pending={pending}>
              {initial === null ? messages.planning.addLabel : messages.common.save}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
