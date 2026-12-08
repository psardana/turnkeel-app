import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { BuildView } from '@turnkeel/protocol';
import { useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { FormError } from '@/components/form';
import { ErrorState, LoadingRows } from '@/components/states';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { errorMessage } from '@/lib/api';
import { peopleQuery } from '@/lib/cards';
import { keys } from '@/lib/queries';
import { useReturnFocus } from '@/lib/return-focus';
import { buildQuery, setTesters } from '@/lib/testing';
import { messages } from '@/messages';

/**
 * Who is asked to test a build, for a Member, Admin or Owner
 * (`build.testers`). Only people who may write notes in the project are offered, as the
 * server's people answer says for this project.
 */
export function TestersDialog({
  open,
  onOpenChange,
  ws,
  projectKey,
  view,
  returnFocus,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  ws: string;
  projectKey: string;
  view: BuildView;
  /** The build's More button, which opened it from its menu: the focus goes back there. */
  returnFocus: () => HTMLElement | null;
}) {
  const queryClient = useQueryClient();
  const focus = useReturnFocus(returnFocus);
  const people = useQuery({ ...peopleQuery(ws, projectKey), enabled: open });
  const [chosen, setChosen] = useState<Set<string> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const current = new Set(view.build.testers.map((id) => id.toLowerCase()));
  const picked = chosen ?? current;
  const candidates = (people.data?.people ?? []).filter((person) => person.tests === true);

  const close = (next: boolean) => {
    if (!next) {
      setChosen(null);
      setError(null);
    }
    onOpenChange(next);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setPending(true);
    setError(null);
    try {
      const answer = await setTesters(view.build.id, [...picked]);
      queryClient.setQueryData(buildQuery(ws, view.build.id).queryKey, answer);
      void queryClient.invalidateQueries({ queryKey: keys.turn(ws) });
      toast(messages.testing.testersSaved);
      close(false);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setPending(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="sm:max-w-md" {...focus}>
        <form onSubmit={(event) => void submit(event)} className="grid gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>{messages.testing.testersTitle}</DialogTitle>
            <DialogDescription>{messages.testing.testersIntro}</DialogDescription>
          </DialogHeader>
          {people.isPending ? (
            <LoadingRows rows={3} />
          ) : people.isError ? (
            <ErrorState
              what={messages.testing.whatPeople}
              error={people.error}
              onRetry={() => void people.refetch()}
            />
          ) : candidates.length === 0 ? (
            <p className="text-muted-foreground">{messages.testing.testersNone}</p>
          ) : (
            <ul className="grid">
              {candidates.map((person) => {
                const id = person.userId.toLowerCase();
                return (
                  <li key={id} className="border-b last:border-b-0">
                    <label data-touch className="flex min-h-11 items-center gap-3 py-1">
                      <Checkbox
                        checked={picked.has(id)}
                        onCheckedChange={(on) => {
                          const next = new Set(picked);
                          if (on === true) next.add(id);
                          else next.delete(id);
                          setChosen(next);
                        }}
                      />
                      <span className="truncate">{person.name}</span>
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
          <FormError message={error} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => close(false)}>
              {messages.common.cancel}
            </Button>
            <Button type="submit" pending={pending}>
              {messages.common.save}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
