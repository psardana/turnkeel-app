import { useQueryClient } from '@tanstack/react-query';
import {
  MILESTONE_DESCRIPTION_MAX,
  MILESTONE_NAME_MAX,
  milestoneKeySchema,
  type UpdateMilestoneRequest,
} from '@turnkeel/protocol';
import { useState, type FormEvent } from 'react';
import { toast } from 'sonner';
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
import { errorMessage } from '@/lib/api';
import { milestoneKeyFrom } from '@/lib/board-views';
import { createMilestone, planningKeys, updateMilestone } from '@/lib/planning';
import { keys } from '@/lib/queries';
import { useReturnFocus } from '@/lib/return-focus';
import { messages } from '@/messages';

const m = messages.boardViews.timeline;

export interface MilestoneDraft {
  id: string;
  key: string;
  name: string;
  on: string;
  description: string | null;
}

/**
 * New milestone and Edit: a form dialog with Name, Key (suggested from the
 * name until the person types one), Date and Description.
 */
export function MilestoneDialog({
  open,
  onOpenChange,
  slug,
  project,
  milestone,
  returnFocus,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  slug: string;
  project: string;
  /** The milestone to edit, or null for a new one. */
  milestone: MilestoneDraft | null;
  returnFocus?: () => HTMLElement | null;
}) {
  const queryClient = useQueryClient();
  const focus = useReturnFocus(returnFocus);
  const [name, setName] = useState(milestone?.name ?? '');
  const [key, setKey] = useState(milestone?.key ?? '');
  const [keyTouched, setKeyTouched] = useState(milestone !== null);
  const [on, setOn] = useState(milestone?.on ?? '');
  const [description, setDescription] = useState(milestone?.description ?? '');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<{ name?: string; key?: string; on?: string }>({});

  const shownKey = keyTouched ? key : milestoneKeyFrom(name);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const errors: typeof fieldErrors = {};
    if (name.trim() === '') errors.name = messages.validation.required;
    if (!milestoneKeySchema.safeParse(shownKey).success) errors.key = m.dialog.needKey;
    if (on === '') errors.on = m.dialog.needDate;
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) return;
    const text = description.trim() === '' ? null : description;
    setPending(true);
    setError(null);
    try {
      if (milestone === null) {
        const made = await createMilestone(slug, project, {
          key: shownKey,
          name: name.trim(),
          on,
          description: text,
        });
        toast(m.made(made.name));
      } else {
        const change: UpdateMilestoneRequest = {};
        if (name.trim() !== milestone.name) change.name = name.trim();
        if (shownKey !== milestone.key) change.key = shownKey;
        if (on !== milestone.on) change.on = on;
        if (text !== milestone.description) change.description = text;
        if (Object.keys(change).length > 0) {
          const saved = await updateMilestone(milestone.id, change);
          toast(m.saved(saved.name));
        }
      }
      void queryClient.invalidateQueries({ queryKey: planningKeys.all(slug) });
      void queryClient.invalidateQueries({ queryKey: keys.board(slug) });
      onOpenChange(false);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setPending(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!pending) onOpenChange(next);
      }}
    >
      <DialogContent {...focus}>
        <form className="grid gap-4" onSubmit={(event) => void submit(event)} noValidate>
          <DialogHeader>
            <DialogTitle>{milestone === null ? m.dialog.newTitle : m.dialog.editTitle}</DialogTitle>
          </DialogHeader>
          <Field label={m.dialog.name} error={fieldErrors.name}>
            {(control) => (
              <Input
                {...control}
                value={name}
                maxLength={MILESTONE_NAME_MAX}
                autoFocus
                onChange={(event) => setName(event.target.value)}
              />
            )}
          </Field>
          <Field label={m.dialog.key} hint={m.dialog.keyHint} error={fieldErrors.key}>
            {(control) => (
              <Input
                {...control}
                className="font-mono"
                value={shownKey}
                maxLength={40}
                onChange={(event) => {
                  setKeyTouched(true);
                  setKey(event.target.value);
                }}
              />
            )}
          </Field>
          <Field label={m.dialog.date} error={fieldErrors.on}>
            {(control) => (
              <Input
                {...control}
                type="date"
                className="w-44"
                value={on}
                onChange={(event) => setOn(event.target.value)}
              />
            )}
          </Field>
          <Field label={m.dialog.description} optional>
            {(control) => (
              <Textarea
                {...control}
                rows={3}
                maxLength={MILESTONE_DESCRIPTION_MAX}
                value={description}
                onChange={(event) => setDescription(event.target.value)}
              />
            )}
          </Field>
          <FormError message={error} />
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={() => onOpenChange(false)}
            >
              {messages.common.cancel}
            </Button>
            <Button type="submit" pending={pending}>
              {milestone === null ? m.dialog.create : m.dialog.save}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
