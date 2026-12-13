import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { VIEW_NAME_MAX, type BoardView, type Plan, type SavedView } from '@turnkeel/protocol';
import { CheckIcon, ChevronDownIcon, EllipsisIcon } from 'lucide-react';
import { useId, useRef, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { Field, FormError } from '@/components/form';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { errorMessage } from '@/lib/api';
import { mayChangeView, openingOf, queryOfSearch } from '@/lib/board-views';
import { createView, planningKeys, removeView, updateView } from '@/lib/planning';
import { useReturnFocus } from '@/lib/return-focus';
import { toastFailure } from '@/lib/toast';
import { messages } from '@/messages';
import { boardViewRoutes, hasFilter, type BoardSearch } from './search';

const m = messages.boardViews.views;

export interface SavedViewsContext {
  slug: string;
  project: string;
  view: BoardView;
  search: BoardSearch;
  views: readonly SavedView[];
  plan: Plan | undefined;
  userId: string;
  shareViews: boolean;
  gantt: boolean;
}

/** Where a saved view opens, with the labels and milestones the project has now. */
function useOpenView(context: SavedViewsContext) {
  const navigate = useNavigate();
  return (view: SavedView) => {
    const plan = context.plan;
    const opening = openingOf(view, context.project, {
      gantt: context.gantt,
      labels: plan
        ? new Set(
            plan.labels
              .filter((label) => label.removedAt === null)
              .map((label) => label.id.toLowerCase()),
          )
        : null,
      milestones: plan
        ? new Set(plan.milestones.filter((one) => one.removedAt === null).map((one) => one.key))
        : null,
    });
    void navigate({
      to: boardViewRoutes[opening.view],
      params: { ws: context.slug },
      search: opening.search,
    });
  };
}

/**
 * Views: one quiet button in the head, drawn once a filter is set, the view
 * is not Lanes, or there is a view to open. Its menu holds Save this view… when there is
 * something to save, then the person's own views and the project's shared ones, the open
 * one with a tick.
 */
export function ViewsMenu({ context }: { context: SavedViewsContext }) {
  const open = useOpenView(context);
  const button = useRef<HTMLButtonElement>(null);
  const [saving, setSaving] = useState(false);
  const own = context.views.filter(
    (view) => view.ownerUserId.toLowerCase() === context.userId.toLowerCase(),
  );
  const shared = context.views.filter(
    (view) => view.shared && view.ownerUserId.toLowerCase() !== context.userId.toLowerCase(),
  );
  const savable = hasFilter(context.search) || context.view !== 'lanes';
  const item = (view: SavedView) => (
    <DropdownMenuItem key={view.id} onSelect={() => open(view)}>
      <span className="min-w-0 flex-1 truncate">{view.name}</span>
      {view.id === context.search.saved ? (
        <CheckIcon aria-hidden="true" className="ml-auto" />
      ) : null}
    </DropdownMenuItem>
  );
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button ref={button} variant="outline">
            {m.button}
            <ChevronDownIcon aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-64">
          {savable ? (
            <DropdownMenuItem onSelect={() => setSaving(true)}>{m.save}</DropdownMenuItem>
          ) : null}
          {own.length > 0 ? (
            <>
              {savable ? <DropdownMenuSeparator /> : null}
              <DropdownMenuGroup>
                <DropdownMenuLabel>{m.yours}</DropdownMenuLabel>
                {own.map(item)}
              </DropdownMenuGroup>
            </>
          ) : null}
          {shared.length > 0 ? (
            <>
              {savable || own.length > 0 ? <DropdownMenuSeparator /> : null}
              <DropdownMenuGroup>
                <DropdownMenuLabel>{m.shared}</DropdownMenuLabel>
                {shared.map(item)}
              </DropdownMenuGroup>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      {saving ? (
        <SaveViewDialog
          context={context}
          onClose={() => setSaving(false)}
          returnFocus={() => button.current}
        />
      ) : null}
    </>
  );
}

/** Save this view…: Name, and for whoever has `view.share`, Share with the project. */
function SaveViewDialog({
  context,
  onClose,
  returnFocus,
}: {
  context: SavedViewsContext;
  onClose: () => void;
  returnFocus: () => HTMLElement | null;
}) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const focus = useReturnFocus(returnFocus);
  const shareId = useId();
  const [name, setName] = useState('');
  const [shared, setShared] = useState(false);
  const [nameError, setNameError] = useState<string | undefined>();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (name.trim() === '') {
      setNameError(messages.validation.required);
      return;
    }
    setPending(true);
    setError(null);
    try {
      const saved = await createView(context.slug, context.project, {
        name: name.trim(),
        shared: context.shareViews && shared,
        view: context.view,
        query: queryOfSearch(context.search),
      });
      queryClient.setQueryData<{ items: SavedView[] }>(
        planningKeys.saved(context.slug, context.project),
        (old) => (old ? { items: [...old.items, saved] } : old),
      );
      void queryClient.invalidateQueries({
        queryKey: planningKeys.saved(context.slug, context.project),
      });
      toast(m.saved(saved.name));
      onClose();
      void navigate({
        to: boardViewRoutes[context.view],
        params: { ws: context.slug },
        search: { ...context.search, saved: saved.id },
        replace: true,
      });
    } catch (failure) {
      setError(errorMessage(failure));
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
            <DialogTitle>{m.dialogTitle}</DialogTitle>
          </DialogHeader>
          <Field label={m.name} error={nameError}>
            {(control) => (
              <Input
                {...control}
                value={name}
                maxLength={VIEW_NAME_MAX}
                autoFocus
                onChange={(event) => setName(event.target.value)}
              />
            )}
          </Field>
          {context.shareViews ? (
            <label data-touch htmlFor={shareId} className="flex items-center gap-2">
              <Checkbox
                id={shareId}
                checked={shared}
                onCheckedChange={(value) => setShared(value === true)}
              />
              {m.share}
            </label>
          ) : null}
          <FormError message={error} />
          <DialogFooter>
            <Button type="button" variant="outline" disabled={pending} onClick={onClose}>
              {messages.common.cancel}
            </Button>
            <Button type="submit" pending={pending}>
              {m.saveButton}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The open view: its name after the `h1`, in `text-line`, quiet, with
 * Rename, Share and Remove in an overflow menu for whoever may change it.
 */
export function OpenView({
  context,
  setSearch,
}: {
  context: SavedViewsContext;
  setSearch: (change: Partial<BoardSearch>) => unknown;
}) {
  const queryClient = useQueryClient();
  const menu = useRef<HTMLButtonElement>(null);
  const [renaming, setRenaming] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [pending, setPending] = useState(false);
  const view = context.views.find((one) => one.id === context.search.saved);
  if (!view) return null;
  const mayChange = mayChangeView(view, context.userId, context.shareViews);
  const own = view.ownerUserId.toLowerCase() === context.userId.toLowerCase();
  const mayShare = context.shareViews && (own || view.shared);
  const savedKey = planningKeys.saved(context.slug, context.project);

  const share = async (shared: boolean) => {
    try {
      const next = await updateView(view.id, { shared });
      toast(shared ? m.sharedNow(next.name) : m.unsharedNow(next.name));
    } catch (failure) {
      toastFailure(errorMessage(failure));
    } finally {
      void queryClient.invalidateQueries({ queryKey: savedKey });
    }
  };
  const remove = async () => {
    setPending(true);
    try {
      await removeView(view.id);
      toast(m.removed(view.name));
      setRemoving(false);
      void setSearch({ saved: undefined });
      void queryClient.invalidateQueries({ queryKey: savedKey });
    } catch (failure) {
      toastFailure(errorMessage(failure));
    } finally {
      setPending(false);
    }
  };

  return (
    <span className="flex min-w-0 items-center gap-1">
      <span className="truncate text-line text-muted-foreground" title={view.name}>
        {view.name}
      </span>
      {mayChange || mayShare ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              ref={menu}
              variant="ghost"
              size="icon-sm"
              aria-label={m.options(view.name)}
              title={m.options(view.name)}
            >
              <EllipsisIcon aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            {mayChange ? (
              <DropdownMenuItem onSelect={() => setRenaming(true)}>{m.rename}</DropdownMenuItem>
            ) : null}
            {mayShare ? (
              <DropdownMenuItem onSelect={() => void share(!view.shared)}>
                {view.shared ? m.unshare : m.shareItem}
              </DropdownMenuItem>
            ) : null}
            {mayChange ? (
              <DropdownMenuItem onSelect={() => setRemoving(true)}>{m.remove}</DropdownMenuItem>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
      {renaming ? (
        <RenameDialog
          view={view}
          onClose={() => {
            setRenaming(false);
          }}
          onSaved={() => void queryClient.invalidateQueries({ queryKey: savedKey })}
          returnFocus={() => menu.current}
        />
      ) : null}
      <ConfirmDialog
        open={removing}
        onOpenChange={setRemoving}
        title={m.removeTitle(view.name)}
        confirmLabel={m.removeConfirm}
        onConfirm={() => void remove()}
        pending={pending}
        returnFocus={() => document.querySelector<HTMLElement>('main h1')}
      >
        {m.removeBody}
      </ConfirmDialog>
    </span>
  );
}

function RenameDialog({
  view,
  onClose,
  onSaved,
  returnFocus,
}: {
  view: SavedView;
  onClose: () => void;
  onSaved: () => void;
  returnFocus: () => HTMLElement | null;
}) {
  const focus = useReturnFocus(returnFocus);
  const [name, setName] = useState(view.name);
  const [nameError, setNameError] = useState<string | undefined>();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (name.trim() === '') {
      setNameError(messages.validation.required);
      return;
    }
    setPending(true);
    setError(null);
    try {
      if (name.trim() !== view.name) await updateView(view.id, { name: name.trim() });
      onSaved();
      onClose();
    } catch (failure) {
      setError(errorMessage(failure));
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
            <DialogTitle>{m.renameTitle}</DialogTitle>
          </DialogHeader>
          <Field label={m.name} error={nameError}>
            {(control) => (
              <Input
                {...control}
                value={name}
                maxLength={VIEW_NAME_MAX}
                autoFocus
                onChange={(event) => setName(event.target.value)}
              />
            )}
          </Field>
          <FormError message={error} />
          <DialogFooter>
            <Button type="button" variant="outline" disabled={pending} onClick={onClose}>
              {messages.common.cancel}
            </Button>
            <Button type="submit" pending={pending}>
              {m.renameButton}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
