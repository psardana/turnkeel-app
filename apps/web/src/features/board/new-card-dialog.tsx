import { useQueryClient } from '@tanstack/react-query';
import {
  CARD_AREA_MAX,
  CARD_TITLE_MAX,
  cardPriorities,
  type CardColumn,
  type CardPriority,
  type CreateCardRequest,
  type People,
  type Ref,
} from '@turnkeel/protocol';
import { PlusIcon } from 'lucide-react';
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
  DialogTrigger,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Textarea } from '@/components/ui/textarea';
import { errorMessage } from '@/lib/api';
import { createCard, newIdempotencyKey } from '@/lib/cards';
import { COLUMNS } from '@/lib/drop';
import { keys } from '@/lib/queries';
import { messages } from '@/messages';

/**
 * New card: a title, and the optional fields a card is
 * often made with. The card goes to the end of the project's order. One key is made per
 * dialog, so a second press while the first is on its way makes no second card.
 */
export function NewCardDialog({
  slug,
  project,
  viewer,
  people,
  onCreated,
}: {
  slug: string;
  project: string;
  viewer: Ref;
  people: People | undefined;
  onCreated: (key: string) => void;
}) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [owner, setOwner] = useState(`user:${viewer.id}`);
  const [column, setColumn] = useState<CardColumn>('todo');
  const [priority, setPriority] = useState<CardPriority>('normal');
  const [area, setArea] = useState('');
  const [key, setKey] = useState(newIdempotencyKey);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [titleError, setTitleError] = useState<string | undefined>();

  const reset = () => {
    setTitle('');
    setBody('');
    setOwner(`user:${viewer.id}`);
    setColumn('todo');
    setPriority('normal');
    setArea('');
    setKey(newIdempotencyKey());
    setError(null);
    setTitleError(undefined);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (title.trim() === '') {
      setTitleError(messages.validation.required);
      return;
    }
    const [kind, id] = owner.split(':') as ['user' | 'agent', string];
    const request: Partial<CreateCardRequest> & { title: string } = {
      title: title.trim(),
      body,
      owner: owner === 'none' ? null : { kind, id },
      column,
      priority,
      area: area.trim() === '' ? null : area.trim(),
    };
    setPending(true);
    setError(null);
    try {
      const view = await createCard(slug, project, request, key);
      void queryClient.invalidateQueries({ queryKey: keys.board(slug) });
      void queryClient.invalidateQueries({ queryKey: keys.turn(slug) });
      queryClient.setQueryData(keys.card(slug, view.card.id), view);
      toast(messages.newCard.created(view.card.key));
      setOpen(false);
      reset();
      onCreated(view.card.key);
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
        if (pending) return;
        setOpen(next);
        if (!next) reset();
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline">
          <PlusIcon aria-hidden="true" />
          {messages.board.newCard}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form className="grid gap-4" onSubmit={(event) => void submit(event)} noValidate>
          <DialogHeader>
            <DialogTitle>{messages.newCard.title}</DialogTitle>
          </DialogHeader>
          <Field label={messages.newCard.titleLabel} error={titleError}>
            {(control) => (
              <Input
                {...control}
                value={title}
                maxLength={CARD_TITLE_MAX}
                autoFocus
                onChange={(event) => setTitle(event.target.value)}
              />
            )}
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={messages.newCard.owner}>
              {(control) => (
                <NativeSelect
                  {...control}
                  value={owner}
                  onChange={(event) => setOwner(event.target.value)}
                >
                  <NativeSelectOption value={`user:${viewer.id}`}>
                    {messages.newCard.you}
                  </NativeSelectOption>
                  <NativeSelectOption value="none">
                    {messages.newCard.unassigned}
                  </NativeSelectOption>
                  {(people?.people ?? [])
                    .filter((person) => person.userId !== viewer.id && person.role !== 'tester')
                    .map((person) => (
                      <NativeSelectOption key={person.userId} value={`user:${person.userId}`}>
                        {person.name}
                      </NativeSelectOption>
                    ))}
                  {(people?.agents ?? [])
                    .filter((agent) => !agent.disabled)
                    .map((agent) => (
                      <NativeSelectOption key={agent.id} value={`agent:${agent.id}`}>
                        {agent.name}
                      </NativeSelectOption>
                    ))}
                </NativeSelect>
              )}
            </Field>
            <Field label={messages.newCard.column}>
              {(control) => (
                <NativeSelect
                  {...control}
                  value={column}
                  onChange={(event) => setColumn(event.target.value as CardColumn)}
                >
                  {COLUMNS.map((value) => (
                    <NativeSelectOption key={value} value={value}>
                      {messages.board.column(value)}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              )}
            </Field>
            <Field label={messages.newCard.priority}>
              {(control) => (
                <NativeSelect
                  {...control}
                  value={priority}
                  onChange={(event) => setPriority(event.target.value as CardPriority)}
                >
                  {cardPriorities.map((value) => (
                    <NativeSelectOption key={value} value={value}>
                      {messages.card.priorityName(value)}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              )}
            </Field>
            <Field label={messages.newCard.area} optional>
              {(control) => (
                <Input
                  {...control}
                  value={area}
                  maxLength={CARD_AREA_MAX}
                  onChange={(event) => setArea(event.target.value)}
                />
              )}
            </Field>
          </div>
          <Field label={messages.newCard.bodyLabel} optional>
            {(control) => (
              <Textarea
                {...control}
                rows={3}
                value={body}
                onChange={(event) => setBody(event.target.value)}
              />
            )}
          </Field>
          <FormError message={error} />
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={() => setOpen(false)}
            >
              {messages.common.cancel}
            </Button>
            <Button type="submit" pending={pending}>
              {messages.newCard.create}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
