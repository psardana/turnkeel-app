import {
  MILESTONE_DESCRIPTION_MAX,
  MILESTONE_NAME_MAX,
  milestoneKeySchema,
  milestoneNameSchema,
} from '@turnkeel/protocol';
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
import { Textarea } from '@/components/ui/textarea';
import { useReturnFocus } from '@/lib/return-focus';
import { slugFrom } from '@/lib/slug';
import { messages } from '@/messages';

export interface MilestoneValues {
  key: string;
  name: string;
  on: string;
  description: string | null;
}

type MilestoneField = 'key' | 'name' | 'on';

/** A key from a name: lower-case letters, digits and single hyphens, at most 40. */
export function milestoneKeyFrom(name: string): string {
  return slugFrom(name).slice(0, 40).replace(/-+$/, '');
}

/**
 * New milestone and Edit milestone: its key, in mono, suggested from the
 * name; its name; its date; and its description. The date of the launch milestone is the
 * project's launch date, which only `project.update` changes: without it the date is
 * read-only. `onSave` answers the server's sentence when it refuses.
 */
export function MilestoneDialog({
  open,
  initial,
  dateLocked,
  onClose,
  onSave,
  returnFocus,
}: {
  open: boolean;
  /** The milestone being edited; null for a new one. */
  initial: MilestoneValues | null;
  /** The launch milestone, for a person without `project.update`. */
  dateLocked: boolean;
  onClose: () => void;
  onSave: (values: MilestoneValues) => Promise<string | null>;
  returnFocus?: () => HTMLElement | null;
}) {
  const focus = useReturnFocus(returnFocus);
  const [values, setValues] = useState<MilestoneValues>({
    key: '',
    name: '',
    on: '',
    description: null,
  });
  const [keyTouched, setKeyTouched] = useState(false);
  const [errors, setErrors] = useState<Partial<Record<MilestoneField, string>>>({});
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setValues(initial ?? { key: '', name: '', on: '', description: null });
      setKeyTouched(initial !== null);
      setErrors({});
      setError(null);
    }
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const next: Partial<Record<MilestoneField, string>> = {};
    if (!milestoneKeySchema.safeParse(values.key).success)
      next.key = messages.planning.milestoneKeyHint;
    if (!milestoneNameSchema.safeParse(values.name).success)
      next.name = messages.validation.required;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(values.on)) next.on = messages.planning.dateNeeded;
    setErrors(next);
    if (Object.keys(next).length > 0) return;
    setError(null);
    setPending(true);
    try {
      const refused = await onSave({
        ...values,
        name: values.name.trim(),
        description:
          values.description === null || values.description.trim() === ''
            ? null
            : values.description,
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
              {initial === null ? messages.planning.newMilestone : messages.planning.editMilestone}
            </DialogTitle>
          </DialogHeader>
          <Field label={messages.planning.milestoneName} error={errors.name}>
            {(control) => (
              <Input
                {...control}
                value={values.name}
                maxLength={MILESTONE_NAME_MAX}
                autoComplete="off"
                onChange={(event) => {
                  const name = event.target.value;
                  setValues((now) => ({
                    ...now,
                    name,
                    ...(keyTouched ? {} : { key: milestoneKeyFrom(name) }),
                  }));
                }}
              />
            )}
          </Field>
          <Field
            label={messages.planning.milestoneKey}
            hint={messages.planning.milestoneKeyHint}
            error={errors.key}
          >
            {(control) => (
              <Input
                {...control}
                className="font-mono"
                autoCapitalize="none"
                spellCheck={false}
                maxLength={40}
                value={values.key}
                onChange={(event) => {
                  setKeyTouched(true);
                  setValues((now) => ({ ...now, key: event.target.value.toLowerCase() }));
                }}
              />
            )}
          </Field>
          <Field label={messages.planning.milestoneOn} error={errors.on}>
            {(control) => (
              <Input
                {...control}
                type="date"
                className="w-fit"
                readOnly={dateLocked}
                value={values.on}
                onChange={(event) => setValues((now) => ({ ...now, on: event.target.value }))}
              />
            )}
          </Field>
          <Field label={messages.planning.milestoneDescription} optional>
            {(control) => (
              <Textarea
                {...control}
                rows={3}
                maxLength={MILESTONE_DESCRIPTION_MAX}
                value={values.description ?? ''}
                onChange={(event) =>
                  setValues((now) => ({ ...now, description: event.target.value }))
                }
              />
            )}
          </Field>
          <FormError message={error} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={pending}>
              {messages.common.cancel}
            </Button>
            <Button type="submit" pending={pending}>
              {initial === null ? messages.planning.addMilestone : messages.common.save}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
