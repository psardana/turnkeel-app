import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import {
  cardPriorities,
  type Card,
  type CardView as CardViewData,
  type People,
  type Ref,
  type UpdateCardRequest,
} from '@turnkeel/protocol';
import {
  CheckIcon,
  CircleXIcon,
  EllipsisIcon,
  MinusIcon,
  TriangleAlertIcon,
  XIcon,
} from 'lucide-react';
import {
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref as ReactRef,
} from 'react';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { Field } from '@/components/form';
import { HolderMark, holderName, type Holder } from '@/components/holder-mark';
import { ErrorState, LoadingRows } from '@/components/states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { useCatchUp } from '@/features/assistant/catch-up';
import { SuggestionBox } from '@/features/assistant/suggestion-box';
import { useSession, useWorkspace } from '@/features/session/session';
import { errorMessage, isNotFound } from '@/lib/api';
import { historyOf } from '@/lib/card-history';
import { beginCardWrite } from '@/lib/card-writes';
import {
  archiveCard,
  boardQuery,
  cardQuery,
  currentOfConflict,
  peopleQuery,
  updateCard,
} from '@/lib/cards';
import { formatDateTime, formatDay, formatDate, formatTime } from '@/lib/dates';
import { placeOfCard, type Place } from '@/lib/drop';
import { holderOfRef, holderOfTurn, namesOf, type Names } from '@/lib/holders';
import { createRule, planningAbilities, planningKeys, planningOf, planQuery } from '@/lib/planning';
import { fetchEvents, keys } from '@/lib/queries';
import { toastFailure } from '@/lib/toast';
import { useWidth } from '@/lib/use-width';
import { cn } from '@/lib/utils';
import { messages } from '@/messages';
import { Checklist } from './checklist';
import { MoreEntries, MoreMenu, moreItems, type MoreItem } from './more-menu';
import { MoveToMenu } from './move-menu';
import { useMoveRunner } from './move-runner';
import { PlanFields, type CardPlanning } from './plan-fields';
import { RepeatDialog } from './repeat-dialog';
import { StatusBox } from './status-box';
import { TimeDialog } from './time-dialog';
import { TimeSection, useTimeWrites } from './time-section';
import { useSavedText, type SaveState } from './use-saved-text';
import { WaitingDialog } from './waiting-dialog';

/** The project key in a card's key: `APP` of `APP-12`. */
export const projectOfKey = (key: string) => key.slice(0, key.lastIndexOf('-'));

/** What every part of the open card needs. */
interface Context {
  view: CardViewData;
  viewer: Ref;
  names: Names;
  people: People | undefined;
  can: CardAbilities;
  slug: string;
  /** The keys of cards the page knows, by id, for a blocker. */
  keyOf: (id: string) => string | null;
  /** Catch me up on this card. */
  catchUp: ReturnType<typeof useCatchUp>;
  /** The viewer may open the assistant's settings. */
  manageAssistant: boolean;
  /** Planning on the card. */
  planning: CardPlanning;
  /** "Add checklist" drew the section before the card has items. */
  checklistOpen: boolean;
  openChecklist: () => void;
}

/**
 * The open card: one view, drawn in the
 * Board's pane, in the Your turn pane and in a sheet. It lays itself out by the width
 * of its container: two columns from 700 px, the fields under the main column below
 * that, and the item bar's actions in an overflow menu under 560 px.
 */
export function CardView({
  cardId,
  level = 'h2',
  titleRef,
  titleId,
  onArchived,
}: {
  cardId: string;
  /** `h1` on the card's own page, `h2` in a pane or a sheet. */
  level?: 'h1' | 'h2';
  /** The title, which takes focus when a line is opened. */
  titleRef?: ReactRef<HTMLHeadingElement>;
  /** The id of the title, which names the pane that holds the view. */
  titleId?: string;
  onArchived?: () => void;
}) {
  const workspace = useWorkspace();
  const { me } = useSession();
  const query = useQuery(cardQuery(workspace.slug, cardId));
  const view = query.data;
  const project = view ? projectOfKey(view.card.key) : null;
  const can = view ? cardAbilities(me, workspace.entry.workspace.id, view.card.projectId) : null;
  const people = useQuery({
    ...peopleQuery(workspace.slug, null),
    enabled: project !== null && can?.readPeople === true,
  });
  const [articleRef, width] = useWidth<HTMLElement>();
  const statusBoxId = `${cardId}-status-text`;
  const workspaceId = workspace.entry.workspace.id;
  const plan = useQuery({
    ...planQuery(workspace.slug, project ?? ''),
    enabled: project !== null && can?.read === true,
  });
  const epics = useQuery({
    ...epicsQuery(workspace.slug, project ?? ''),
    enabled: project !== null && can?.read === true,
  });
  // "Add checklist" draws the section with its field in focus, once.
  const [checklistOpen, setChecklistOpen] = useState<string | null>(null);
  const [focusChecklist, setFocusChecklist] = useState(false);
  const openChecklist = useCallback(() => {
    setChecklistOpen(cardId);
    setFocusChecklist(true);
  }, [cardId]);
  const checklistFocused = useCallback(() => setFocusChecklist(false), []);
  const catchUp = useCatchUp({
    ws: workspace.slug,
    cardId,
    allowed: can?.catchUp === true,
    archived: view ? view.card.archivedAt !== null : true,
    statusBoxId,
  });

  if (query.isPending) {
    return (
      <div aria-busy="true" className="grid gap-4">
        <p className="sr-only motion-reduce:not-sr-only text-meta text-muted-foreground">
          {messages.common.loading}
        </p>
        <Skeleton className="h-7 w-2/3" />
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-16 w-5/6" />
      </div>
    );
  }
  if (query.isError) {
    if (isNotFound(query.error)) {
      return <p className="py-6 text-muted-foreground">{messages.card.nothingHere}</p>;
    }
    return (
      <ErrorState
        what={messages.card.what}
        error={query.error}
        onRetry={() => void query.refetch()}
      />
    );
  }
  if (!view || !can) return null;

  const viewer: Ref = { kind: 'user', id: me.user.id };
  const archived = view.card.archivedAt !== null;
  const abilities = planningAbilities(me, workspaceId, view.card.projectId);
  const planning: CardPlanning = {
    switches: planningOf(me, workspaceId),
    can: archived
      ? { ...abilities, planCards: false, writeRules: false, writeTime: false, writeLabels: false }
      : abilities,
    plan: plan.data,
    epics: epics.data?.items,
    project: projectOfKey(view.card.key),
  };
  const known = new Map<string, string>();
  for (const brief of [...view.blockers, ...view.unblocks]) known.set(brief.id, brief.key);
  known.set(view.card.id, view.card.key);
  const context: Context = {
    view,
    viewer,
    names: namesOf(people.data),
    people: people.data,
    can:
      view.card.archivedAt === null
        ? can
        : {
            ...can,
            create: false,
            update: false,
            move: false,
            archive: false,
            addStatus: false,
            catchUp: false,
          },
    slug: workspace.slug,
    keyOf: (id) => known.get(id) ?? null,
    catchUp,
    manageAssistant: workspace.abilities.manageAssistant,
    planning,
    checklistOpen: checklistOpen === cardId,
    openChecklist,
  };
  const showChecklist = view.checklist.length > 0 || context.checklistOpen;
  const twoColumns = (width ?? 0) >= 700;
  const narrow = width !== null && width < 560;
  return (
    <article ref={articleRef} className="max-w-[56rem] min-w-0" data-card={view.card.key}>
      <ItemBar context={context} narrow={narrow} onArchived={onArchived} />
      <div
        className={cn(
          'mt-3.5 grid gap-8',
          twoColumns && 'grid-cols-[minmax(440px,1fr)_220px] gap-x-10',
        )}
      >
        <div className="grid min-w-0 content-start gap-8">
          <TitleField context={context} level={level} titleRef={titleRef} titleId={titleId} />
          <WhereItStands context={context} narrow={narrow} />
          {catchUp.showBox ? (
            <SuggestionBox
              suggestionKey={catchUp.key}
              names={context.names}
              accept={{ label: messages.assistant.addAsStatusLine, run: catchUp.accept }}
              onAskAgain={catchUp.ask}
              manage={context.manageAssistant}
              ws={workspace.slug}
              returnFocus={catchUp.returnFocus}
            />
          ) : null}
          <BodySection context={context} />
          {showChecklist ? (
            <Checklist
              key={view.card.id}
              slug={workspace.slug}
              cardId={view.card.id}
              items={view.checklist}
              editable={planning.can.planCards}
              viewer={viewer}
              names={context.names}
              focusAdd={focusChecklist}
              onFocusTaken={checklistFocused}
              onEmptied={openChecklist}
            />
          ) : null}
          <Related context={context} />
          {context.can.addStatus ? (
            <section aria-labelledby={`${cardId}-add`}>
              <h3 id={`${cardId}-add`} className="section-label mb-2">
                {messages.card.addStatus}
              </h3>
              <StatusBox key={view.card.id} cardId={view.card.id} textId={statusBoxId} />
            </section>
          ) : null}
          <History context={context} />
        </div>
        <Fields context={context} />
      </div>
    </article>
  );
}

// --- The item bar --------------------------------------------------------------------

function ItemBar({
  context,
  narrow,
  onArchived,
}: {
  context: Context;
  narrow: boolean;
  onArchived: (() => void) | undefined;
}) {
  const { view, viewer, names, can } = context;
  const { card, turn } = view;
  const { me } = useSession();
  const workspace = useWorkspace();
  // A card made from an inbox item links back to it, for whoever reads the inbox.
  const fromInbox =
    card.source?.kind === 'inbox' &&
    inboxAbilities(me, workspace.entry.workspace.id, card.projectId).read
      ? card.source.ref
      : null;
  const queryClient = useQueryClient();
  const [confirm, setConfirm] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const turnHolder = holderOfTurn(card, turn, viewer, names, context.keyOf);
  const { planning } = context;
  const more = moreItems({
    switches: planning.switches,
    can: planning.can,
    checklistItems: view.checklist.length,
    checklistOpen: context.checklistOpen,
    fromRule: view.recurrence !== null,
  });
  const [repeating, setRepeating] = useState(false);
  const [timing, setTiming] = useState(false);
  const moreRef = useRef<HTMLButtonElement>(null);
  const overflowRef = useRef<HTMLButtonElement | null>(null);
  // Add checklist sends the focus to "Add an item", not back to the menu's button.
  const toChecklist = useRef(false);
  const time = useTimeWrites(context.slug, card.id);
  const menuButton = () => (narrow ? overflowRef.current : moreRef.current);
  const choose = (item: MoreItem) => {
    if (item === 'checklist') {
      toChecklist.current = true;
      context.openChecklist();
    }
    if (item === 'repeat') setRepeating(true);
    if (item === 'time') setTiming(true);
  };
  const keepChecklistFocus = (event: Event) => {
    if (!toChecklist.current) return;
    toChecklist.current = false;
    event.preventDefault();
  };

  const copy = async () => {
    const newest = view.statusLines[0];
    const text = [
      `${card.key} ${card.title}`,
      card.body,
      newest ? `${messages.card.whereItStands}: ${newest.text}` : null,
    ]
      .filter((part) => part !== null && part !== '')
      .join('\n\n');
    try {
      await navigator.clipboard.writeText(text);
      toast(messages.card.copied);
    } catch {
      toastFailure(messages.card.copyFailed);
    }
  };

  const archive = async () => {
    setArchiving(true);
    try {
      const answer = await archiveCard(card.id);
      queryClient.setQueryData(keys.card(context.slug, card.id), answer);
      void queryClient.invalidateQueries({ queryKey: keys.board(context.slug) });
      void queryClient.invalidateQueries({ queryKey: keys.turn(context.slug) });
      setConfirm(false);
      toast(messages.card.archived(card.key));
      onArchived?.();
    } catch (error) {
      toastFailure(messages.errors.rolledBack(errorMessage(error)));
      setConfirm(false);
    } finally {
      setArchiving(false);
    }
  };

  const actions = (
    <>
      <Button variant="outline" onClick={() => void copy()}>
        {messages.card.copyText}
      </Button>
      {can.move ? <CardMoveMenu context={context} /> : null}
      {can.archive ? (
        <Button variant="outline" onClick={() => setConfirm(true)}>
          {messages.card.archive}
        </Button>
      ) : null}
      <MoreMenu
        ref={moreRef}
        items={more}
        onChoose={choose}
        onCloseAutoFocus={keepChecklistFocus}
      />
    </>
  );

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <span className="text-micro font-semibold tracking-[0.06em] text-muted-foreground uppercase">
        {messages.card.kind}
      </span>
      <span className="font-mono text-meta text-muted-foreground">{card.key}</span>
      <Badge>{messages.board.column(card.column)}</Badge>
      {card.titleDraft !== null || card.bodyDraft !== null ? (
        // A card made with Draft a card carries the draft mark here.
        <Badge>{messages.assistant.draftedMark}</Badge>
      ) : null}
      {fromInbox !== null ? (
        <Link
          to="/w/$ws/inbox"
          params={{ ws: context.slug }}
          search={{
            project: card.key.slice(0, card.key.lastIndexOf('-')),
            filter: 'all',
            item: fromInbox.toLowerCase(),
          }}
          className="link text-meta"
        >
          {messages.card.fromInbox}
        </Link>
      ) : null}
      {planning.switches.recurring && view.recurrence !== null ? (
        <Badge>{messages.planning.fromRule}</Badge>
      ) : null}
      {card.archivedAt !== null ? (
        <span className="inline-flex items-center gap-1 text-meta font-medium text-muted-foreground">
          <MinusIcon className="size-3.5" aria-hidden="true" />
          {messages.card.archivedTag}
        </span>
      ) : null}
      {card.archivedAt === null ? (
        <span className="inline-flex min-w-0 items-center gap-1.5 text-meta">
          <span className="text-muted-foreground">{messages.card.turn}</span>
          <HolderMark holder={turnHolder} className="font-medium" />
        </span>
      ) : null}
      <span className="flex-1" />
      {/* Under 560 px Move to… and the overflow button stay together on one row, so the
          overflow button never wraps alone. */}
      <div className={cn('flex items-center gap-2', !narrow && 'flex-wrap')}>
        {narrow ? can.move ? <CardMoveMenu context={context} /> : null : actions}
        {narrow ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                ref={(element: HTMLButtonElement | null) => {
                  overflowRef.current = element;
                  if (context.catchUp.showControl) context.catchUp.attachControl(element);
                }}
                variant="outline"
                size="icon"
                aria-label={messages.card.more(card.key)}
              >
                <EllipsisIcon aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" onCloseAutoFocus={keepChecklistFocus}>
              <DropdownMenuItem onSelect={() => void copy()}>
                {messages.card.copyText}
              </DropdownMenuItem>
              {can.archive ? (
                <DropdownMenuItem onSelect={() => setConfirm(true)}>
                  {messages.card.archive}
                </DropdownMenuItem>
              ) : null}
              {context.catchUp.showControl ? (
                <DropdownMenuItem onSelect={context.catchUp.ask}>
                  {messages.assistant.catchUp}
                </DropdownMenuItem>
              ) : null}
              {/* Under 560 px the entries of More join the overflow menu. */}
              {more.length > 0 ? <DropdownMenuSeparator /> : null}
              <MoreEntries items={more} onChoose={choose} />
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title={messages.card.archiveTitle(card.key)}
        confirmLabel={messages.card.archive}
        onConfirm={() => void archive()}
        pending={archiving}
      >
        {messages.card.archiveBody}
      </ConfirmDialog>
      <RepeatDialog
        open={repeating}
        today={view.planToday}
        onClose={() => setRepeating(false)}
        returnFocus={menuButton}
        onSubmit={async (rule) => {
          try {
            await createRule(context.slug, planning.project, { fromCard: card.id, rule });
            void queryClient.invalidateQueries({
              queryKey: planningKeys.rules(context.slug, planning.project),
            });
            setRepeating(false);
            toast(messages.planning.ruleMade);
            return null;
          } catch (error) {
            return errorMessage(error);
          }
        }}
      />
      <TimeDialog
        open={timing}
        today={view.planToday}
        onClose={() => setTiming(false)}
        returnFocus={menuButton}
        onSubmit={async (values) => {
          const refused = await time.add(values);
          if (refused === null) setTiming(false);
          return refused;
        }}
      />
    </div>
  );
}

/** Move to… on the open card: the same entries as on a tile. */
function CardMoveMenu({ context }: { context: Context }) {
  const { view, viewer, people } = context;
  const runner = useMoveRunner({ viewer, parties: people?.parties ?? [] });
  const cell = placeOfCard(view.card, view.turn, viewer);
  const neighbours = useNeighbours(context, cell);
  const place: Place = { ...cell, column: view.card.column, ...neighbours };
  const blockerKey = view.turn.via ? context.keyOf(view.turn.via) : null;
  return (
    <>
      <MoveToMenu
        card={view.card}
        turn={view.turn}
        place={place}
        viewer={viewer}
        holders={{ people: people?.people ?? [], agents: people?.agents ?? [] }}
        blockerKey={blockerKey}
        trigger={<Button variant="outline">{messages.moveTo.button}</Button>}
        onChoose={(_entry, plan) =>
          runner.run(plan, {
            card: view.card,
            turn: view.turn,
            today: view.today,
            place,
            blockerKey,
          })
        }
      />
      {runner.dialog}
    </>
  );
}

/** The cards above and under this one in its cell of the Board, when the Board is read. */
function useNeighbours(
  context: Context,
  cell: Pick<Place, 'group' | 'holder'>,
): Pick<Place, 'previous' | 'next'> {
  const { view } = context;
  const board = useQuery({
    ...boardQuery(context.slug, projectOfKey(view.card.key), {}),
    enabled: view.card.column !== 'done' && view.card.archivedAt === null,
  });
  for (const group of board.data?.groups ?? []) {
    if (group.group !== cell.group) continue;
    for (const row of group.rows) {
      const list = row[view.card.column];
      const index = list.findIndex((entry) => entry.card.id === view.card.id);
      if (index === -1) continue;
      return {
        previous: list[index - 1]?.card.id ?? null,
        next: list[index + 1]?.card.id ?? null,
      };
    }
  }
  return { previous: null, next: null };
}

// --- Title and body -------------------------------------------------------------------

/**
 * Sends a PATCH of the title or the body of the card it names, and puts the answer in
 * the cache. The saver passes its own card, so a text can only reach the card it was
 * typed in.
 */
function usePatch(slug: string) {
  const queryClient = useQueryClient();
  return async (cardId: string, body: UpdateCardRequest) => {
    const answer = await updateCard(cardId, body);
    queryClient.setQueryData(keys.card(slug, answer.card.id), answer);
    void queryClient.invalidateQueries({ queryKey: keys.board(slug) });
    void queryClient.invalidateQueries({ queryKey: keys.turn(slug) });
    return answer;
  };
}

/** The save line. */
export function SaveLine({ state, className }: { state: SaveState; className?: string }) {
  let content: ReactNode = null;
  if (state.kind === 'saving')
    content = <span className="text-muted-foreground">{messages.card.saving}</span>;
  if (state.kind === 'saved') {
    content = (
      <span className="text-muted-foreground">{messages.card.saved(formatTime(state.at))}</span>
    );
  }
  if (state.kind === 'retrying' || state.kind === 'paused') {
    content = (
      <span className="inline-flex items-start gap-1.5 text-state-changes">
        <TriangleAlertIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
        {state.kind === 'paused' ? messages.card.signInToSave : messages.card.notSaved}
      </span>
    );
  }
  if (state.kind === 'refused') {
    content = (
      <span className="inline-flex items-start gap-1.5 text-state-failed">
        <CircleXIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
        {messages.card.refusedSave(state.message)}
      </span>
    );
  }
  return (
    <p role="status" aria-live="polite" className={cn('text-meta', className)}>
      {content}
    </p>
  );
}

/** Who wrote the other text of a conflict, as a mark. */
function conflictAuthor(state: Extract<SaveState, { kind: 'conflict' }>, context: Context): Holder {
  return state.by.kind === 'system'
    ? { kind: 'system' }
    : holderOfRef({ kind: state.by.kind, id: state.by.id }, context.viewer, context.names);
}

/** Both texts, when someone else changed the text meanwhile. */
export function ConflictBox({
  state,
  by,
  onKeepMine,
  onUseTheirs,
  words = {
    label: messages.card.theirs,
    intro: messages.card.conflictIntro,
    keepMine: messages.card.keepMine,
    useTheirs: messages.card.useTheirs,
  },
  className,
}: {
  state: Extract<SaveState, { kind: 'conflict' }>;
  /** Who wrote the other text. */
  by: Holder;
  onKeepMine: () => void;
  onUseTheirs: () => void;
  /**
   * The box's words. A card's text was changed by someone else; a note is one person's,
   * changed in another tab or on another device of theirs.
   */
  words?: { label: string; intro: string; keepMine: string; useTheirs: string };
  className?: string;
}) {
  return (
    <div
      className={cn('grid gap-2 rounded-xl border border-border-strong p-3', className)}
      role="group"
      aria-label={words.label}
    >
      <p className="flex flex-wrap items-center gap-1.5 text-meta text-muted-foreground">
        <TriangleAlertIcon className="size-3.5 text-state-changes" aria-hidden="true" />
        {words.intro}
      </p>
      <p className="flex items-center gap-1.5 text-meta font-medium">
        <HolderMark holder={by} />
        <span className="text-muted-foreground">{formatDateTime(state.at)}</span>
      </p>
      <p className="text-reading whitespace-pre-wrap">{state.theirs}</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" onClick={onKeepMine}>
          {words.keepMine}
        </Button>
        <Button variant="outline" onClick={onUseTheirs}>
          {words.useTheirs}
        </Button>
      </div>
    </div>
  );
}

/** True while a text has something the server does not have: a draft, both texts, a refusal. */
export const unsavedText = (saved: { dirty: boolean; state: SaveState }) =>
  saved.dirty ||
  saved.state.kind === 'conflict' ||
  saved.state.kind === 'refused' ||
  saved.state.kind === 'retrying' ||
  saved.state.kind === 'paused';

/**
 * Under a text that may not be saved: when the card can no longer be changed here, or
 * the server refused the text, the text stays on the screen and can be copied, so it is
 * not lost.
 */
export function KeepYourText({
  text,
  editable,
  state,
}: {
  text: string;
  editable: boolean;
  state: SaveState;
}) {
  if (editable && state.kind !== 'refused') return null;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      toast(messages.card.copiedMine);
    } catch {
      toastFailure(messages.card.copyFailed);
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      {!editable && state.kind !== 'refused' ? (
        <p className="text-meta text-state-changes">{messages.card.readOnlyNow}</p>
      ) : null}
      <Button variant="outline" size="sm" onClick={() => void copy()}>
        {messages.card.copyMine}
      </Button>
    </div>
  );
}

function TitleField({
  context,
  level,
  titleRef,
  titleId,
}: {
  context: Context;
  level: 'h1' | 'h2';
  titleRef: ReactRef<HTMLHeadingElement> | undefined;
  titleId: string | undefined;
}) {
  const { view, can } = context;
  const patch = usePatch(context.slug);
  const saved = useSavedText({
    cardId: view.card.id,
    field: 'title',
    userId: context.viewer.id,
    stored: view.card.title,
    rev: view.card.rev,
    save: (cardId, text, rev) => patch(cardId, { rev, title: text }),
  });
  const box = useRef<HTMLTextAreaElement>(null);
  // The field grows with its text, so a long title is seen whole.
  useLayoutEffect(() => {
    const element = box.current;
    if (!element || (typeof CSS !== 'undefined' && CSS.supports('field-sizing', 'content'))) return;
    element.style.height = 'auto';
    element.style.height = `${element.scrollHeight}px`;
  }, [saved.text]);
  const Heading = level;
  // A viewer who may not edit gets a heading, unless a text of theirs is not saved yet:
  // then the field stays, read-only, with its save line.
  if (!can.update && !unsavedText(saved)) {
    return (
      <Heading
        ref={titleRef}
        id={titleId}
        tabIndex={-1}
        className="text-item break-words focus-visible:outline-none"
      >
        {view.card.title}
      </Heading>
    );
  }
  return (
    <div className="grid gap-1">
      {/* The heading names the pane and takes focus; the field beside it edits the title. */}
      <Heading ref={titleRef} id={titleId} tabIndex={-1} className="sr-only">
        {saved.text}
      </Heading>
      {saved.state.kind === 'conflict' && can.update ? (
        <ConflictBox
          state={saved.state}
          by={conflictAuthor(saved.state, context)}
          onKeepMine={saved.keepMine}
          onUseTheirs={saved.useTheirs}
        />
      ) : null}
      <textarea
        ref={box}
        aria-label={messages.card.titleLabel}
        value={saved.text}
        maxLength={140}
        rows={1}
        readOnly={!can.update}
        onChange={(event) => saved.setText(event.target.value.replace(/[\r\n]+/g, ' '))}
        onBlur={saved.flush}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            saved.flush();
          }
        }}
        className="-mx-1.5 field-sizing-content w-[calc(100%+0.75rem)] resize-none overflow-hidden rounded-lg border border-transparent bg-transparent px-1.5 py-0.5 text-item font-semibold break-words text-foreground hover:border-input focus-visible:border-input"
      />
      <SaveLine state={saved.state} />
      <KeepYourText text={saved.text} editable={can.update} state={saved.state} />
    </div>
  );
}

function BodySection({ context }: { context: Context }) {
  const { view, can } = context;
  const [editing, setEditing] = useState(false);
  const patch = usePatch(context.slug);
  const saved = useSavedText({
    cardId: view.card.id,
    field: 'body',
    userId: context.viewer.id,
    stored: view.card.body,
    rev: view.card.rev,
    save: (cardId, text, rev) => patch(cardId, { rev, body: text }),
  });
  const labelId = useId();
  // A draft that waits on the device, both texts or a refusal keep the box open, also
  // after the card can no longer be changed here.
  const open = (editing && can.update) || unsavedText(saved);
  return (
    <section aria-labelledby={labelId} className="grid gap-2">
      <div className="flex items-center justify-between gap-2">
        <h3 id={labelId} className="section-label">
          {messages.card.body}
        </h3>
        {can.update ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              if (open) saved.flush();
              setEditing(!open);
            }}
          >
            {open ? messages.card.doneEditing : messages.card.editBody}
          </Button>
        ) : null}
      </div>
      {open ? (
        <>
          {saved.state.kind === 'conflict' && can.update ? (
            <ConflictBox
              state={saved.state}
              by={conflictAuthor(saved.state, context)}
              onKeepMine={saved.keepMine}
              onUseTheirs={saved.useTheirs}
            />
          ) : null}
          <Textarea
            aria-labelledby={labelId}
            value={saved.text}
            rows={6}
            autoFocus={editing}
            readOnly={!can.update}
            onChange={(event) => saved.setText(event.target.value)}
            onBlur={saved.flush}
            className="text-reading"
          />
          <SaveLine state={saved.state} />
          <KeepYourText text={saved.text} editable={can.update} state={saved.state} />
        </>
      ) : view.card.body.trim() === '' ? (
        <p className="text-muted-foreground">{messages.card.noBody}</p>
      ) : (
        <CardBody text={view.card.body} />
      )}
    </section>
  );
}

/**
 * A card's body. It is Markdown, shown here as its text with its line breaks: no HTML
 * is made from it until the one Markdown pipeline exists.
 */
function CardBody({ text }: { text: string }) {
  return <div className="max-w-[64ch] text-reading break-words whitespace-pre-wrap">{text}</div>;
}

// --- Where it stands, Waits for, Unblocks, History ----------------------------------

/** Catch me up, which takes focus again when its box closes. */
function CatchUpControl({
  attach,
  onPress,
}: {
  attach: (element: HTMLElement | null) => void;
  onPress: () => void;
}) {
  return (
    <Button ref={attach} variant="outline" size="sm" onClick={onPress}>
      {messages.assistant.catchUp}
    </Button>
  );
}

function WhereItStands({ context, narrow }: { context: Context; narrow: boolean }) {
  const newest = context.view.statusLines[0];
  const labelId = useId();
  return (
    <section aria-labelledby={labelId} className="grid gap-2 border-y py-4">
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-2">
        <h3 id={labelId} className="section-label">
          {messages.card.whereItStands}
        </h3>
        {/* Catch me up: at the right end of the label's row, or in the overflow menu
            under 560 px. */}
        {context.catchUp.showControl && !narrow ? (
          <CatchUpControl attach={context.catchUp.attachControl} onPress={context.catchUp.ask} />
        ) : null}
      </div>
      {newest ? (
        <>
          <p className="text-lead break-words whitespace-pre-wrap">{newest.text}</p>
          <p className="flex flex-wrap items-center gap-1.5 text-meta text-muted-foreground">
            <HolderMark
              holder={holderOfRef(newest.by, context.viewer, context.names)}
              className="text-foreground-soft"
            />
            <time dateTime={newest.at} title={formatDateTime(newest.at)}>
              {formatDay(newest.at)}
            </time>
            {newest.draft === 'assistant' ? <Badge>{messages.assistant.draftedMark}</Badge> : null}
          </p>
        </>
      ) : (
        <p className="text-muted-foreground">{messages.card.noStatus}</p>
      )}
    </section>
  );
}

function Related({ context }: { context: Context }) {
  const { view } = context;
  const list = (title: string, cards: CardViewData['blockers']) => (
    <section className="grid min-w-0 content-start gap-2">
      <h3 className="section-label">{title}</h3>
      {cards.length === 0 ? (
        <p className="text-muted-foreground">{messages.card.noCards}</p>
      ) : (
        <ul className="grid gap-1.5">
          {cards.map((brief) => (
            <li key={brief.id} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
              <span className="font-mono text-meta text-muted-foreground">{brief.key}</span>
              <Link
                to="/w/$ws/board"
                params={{ ws: context.slug }}
                search={{ project: projectOfKey(brief.key), card: brief.key }}
                className="link min-w-0 truncate"
                title={brief.title}
              >
                {brief.title}
              </Link>
              <HolderMark
                className="text-meta text-foreground-soft"
                holder={holderOfTurn(
                  {
                    waitingFor:
                      brief.waitingUntil === null
                        ? null
                        : { partyId: null, until: brief.waitingUntil, note: null },
                    doneAt: brief.doneAt,
                    owner: null,
                  },
                  brief.turn,
                  context.viewer,
                  context.names,
                  context.keyOf,
                )}
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
  return (
    <div className="grid gap-6 sm:grid-cols-2">
      {list(messages.card.waitsFor, view.blockers)}
      {list(messages.card.unblocks, view.unblocks)}
    </div>
  );
}

function History({ context }: { context: Context }) {
  const { view, viewer, names, can } = context;
  const labelId = useId();
  const filters = { project: view.card.projectId, subject: view.card.id };
  const events = useQuery({
    queryKey: keys.eventList(context.slug, filters),
    queryFn: ({ signal }) => fetchEvents(context.slug, filters, null, signal),
    enabled: can.readEvents,
  });
  const entries = historyOf(view.statusLines, events.data?.items ?? [], viewer, names);
  return (
    <section aria-labelledby={labelId} className="grid gap-2">
      <h3 id={labelId} className="section-label">
        {messages.card.history}
      </h3>
      {!can.readEvents ? (
        <p className="text-meta text-muted-foreground">{messages.card.historyHidden}</p>
      ) : null}
      {events.isError ? (
        <ErrorState
          what={messages.card.history}
          error={events.error}
          onRetry={() => void events.refetch()}
          className="py-2"
        />
      ) : null}
      {can.readEvents && events.isPending ? <LoadingRows rows={3} /> : null}
      {entries.length === 0 && !events.isPending ? (
        <p className="text-muted-foreground">{messages.card.noHistory}</p>
      ) : (
        <ol>
          {entries.map((entry) => {
            const who: Holder =
              entry.kind === 'status'
                ? holderOfRef(entry.by, viewer, names)
                : entry.actor.kind === 'system'
                  ? { kind: 'system' }
                  : entry.actor.kind === 'agent'
                    ? { kind: 'agent', name: entry.actor.name }
                    : entry.actor.id.toLowerCase() === viewer.id.toLowerCase()
                      ? { kind: 'you' }
                      : { kind: 'person', name: entry.actor.name };
            return (
              <li
                key={entry.id}
                className="grid grid-cols-[56px_96px_minmax(0,1fr)] gap-x-3 border-b py-2 max-sm:grid-cols-[56px_minmax(0,1fr)]"
              >
                <time
                  dateTime={entry.at}
                  title={formatDateTime(entry.at)}
                  className="text-meta text-muted-foreground"
                >
                  {formatDay(entry.at)}
                </time>
                <span className="text-small text-muted-foreground max-sm:hidden">
                  {entry.kind === 'status'
                    ? messages.card.historyStatus
                    : entry.kind === 'edit'
                      ? messages.card.historyEdit
                      : entry.kind === 'assistant'
                        ? messages.card.historyAssistant
                        : messages.card.historyMove}
                </span>
                <div className="min-w-0">
                  <HolderMark holder={who} className="text-meta font-medium" />
                  {entry.kind === 'status' && entry.drafted ? (
                    <Badge className="ml-1.5">{messages.assistant.draftedMark}</Badge>
                  ) : null}
                  <p
                    className={cn(
                      'break-words whitespace-pre-wrap',
                      entry.kind !== 'status' && 'text-foreground-soft',
                    )}
                  >
                    {entry.text}
                  </p>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

// --- Fields -----------------------------------------------------------------------------

/**
 * A PATCH of a field that is not typed text; on a 409 it is made again on the card as it
 * is now. A failure puts back what was shown only when no later write to the card has
 * started, and reads the card, the Board and Your turn again.
 */
function useFieldPatch(context: Context) {
  const queryClient = useQueryClient();
  const key = keys.card(context.slug, context.view.card.id);
  return async (make: (card: Card) => Omit<UpdateCardRequest, 'rev'>) => {
    const newest = beginCardWrite(context.slug, context.view.card.id);
    const before = queryClient.getQueryData<CardViewData>(key);
    const card = before?.card ?? context.view.card;
    const change = make(card);
    if (before)
      queryClient.setQueryData<CardViewData>(key, { ...before, card: { ...card, ...change } });
    const send = (base: Card) => updateCard(base.id, { rev: base.rev, ...make(base) });
    try {
      let answer: CardViewData;
      try {
        answer = await send(card);
      } catch (error) {
        const current = currentOfConflict(error);
        if (current === null) throw error;
        answer = await send(current);
      }
      queryClient.setQueryData(key, answer);
      void queryClient.invalidateQueries({ queryKey: keys.board(context.slug) });
    } catch (error) {
      if (before && newest()) queryClient.setQueryData(key, before);
      void queryClient.invalidateQueries({ queryKey: key });
      void queryClient.invalidateQueries({ queryKey: keys.board(context.slug) });
      void queryClient.invalidateQueries({ queryKey: keys.turn(context.slug) });
      toastFailure(messages.errors.rolledBack(errorMessage(error)));
    }
  };
}

function FieldRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-1 border-b py-2.5">
      <dt className="text-meta text-muted-foreground">{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </div>
  );
}

function Fields({ context }: { context: Context }) {
  const { view, viewer, names, people, can } = context;
  const { card } = view;
  const runner = useMoveRunner({ viewer, parties: people?.parties ?? [] });
  const patchField = useFieldPatch(context);
  const [waiting, setWaiting] = useState(false);
  const { partyId = null, until = null, note = null } = card.waitingFor ?? {};
  const preset = useMemo(() => ({ partyId, until, note }), [partyId, until, note]);
  const labelId = useId();
  const cell = placeOfCard(card, view.turn, viewer);
  const subject = {
    card,
    turn: view.turn,
    today: view.today,
    place: { ...cell, column: card.column },
    blockerKey: view.turn.via ? context.keyOf(view.turn.via) : null,
  };
  const move = (request: Parameters<typeof runner.run>[0] & { kind: 'move' }) =>
    runner.run(request, subject);

  const ownerValue = card.owner === null ? 'none' : `${card.owner.kind}:${card.owner.id}`;
  const ownerHolder: Holder =
    card.owner === null ? { kind: 'unassigned' } : holderOfRef(card.owner, viewer, names);
  const ownerChoices: { value: string; holder: Holder }[] = [
    { value: 'none', holder: { kind: 'unassigned' } },
    { value: `user:${viewer.id}`, holder: { kind: 'you' } },
    ...(people?.people ?? [])
      .filter(
        (person) =>
          person.userId.toLowerCase() !== viewer.id.toLowerCase() && person.role !== 'tester',
      )
      .map((person) => ({
        value: `user:${person.userId}`,
        holder: { kind: 'person' as const, name: person.name },
      })),
    ...(people?.agents ?? [])
      .filter((agent) => !agent.disabled)
      .map((agent) => ({
        value: `agent:${agent.id}`,
        holder: { kind: 'agent' as const, name: agent.name },
      })),
  ];

  const quiet = 'max-w-full justify-start';
  return (
    <section aria-labelledby={labelId} className="min-w-0">
      <h3 id={labelId} className="section-label mb-2">
        {messages.card.fields}
      </h3>
      <dl>
        <FieldRow label={messages.card.owner}>
          {can.move ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="outline"
                  className={quiet}
                  aria-label={`${messages.card.owner}: ${holderName(ownerHolder)}`}
                >
                  <HolderMark holder={ownerHolder} />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-60">
                <DropdownMenuRadioGroup
                  value={ownerValue}
                  onValueChange={(value) => {
                    if (value === ownerValue) return;
                    const [kind, id] = value.split(':') as ['user' | 'agent', string];
                    move({
                      kind: 'move',
                      request: { owner: value === 'none' ? null : { kind, id } },
                    });
                  }}
                >
                  {ownerChoices.map((choice) => (
                    <DropdownMenuRadioItem key={choice.value} value={choice.value}>
                      <HolderMark holder={choice.holder} />
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : (
            <HolderMark holder={ownerHolder} />
          )}
        </FieldRow>
        <FieldRow label={messages.card.column}>
          {can.move ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" className={quiet}>
                  {messages.board.column(card.column)}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                <DropdownMenuRadioGroup
                  value={card.column}
                  onValueChange={(value) => {
                    if (value !== card.column) {
                      move({ kind: 'move', request: { column: value as Card['column'] } });
                    }
                  }}
                >
                  {(['todo', 'doing', 'done'] as const).map((column) => (
                    <DropdownMenuRadioItem key={column} value={column}>
                      {messages.board.column(column)}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : (
            messages.board.column(card.column)
          )}
        </FieldRow>
        <FieldRow label={messages.card.priority}>
          {can.update ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" className={quiet}>
                  {messages.card.priorityName(card.priority)}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                <DropdownMenuRadioGroup
                  value={card.priority}
                  onValueChange={(value) => {
                    if (value !== card.priority) {
                      void patchField(() => ({ priority: value as Card['priority'] }));
                    }
                  }}
                >
                  {cardPriorities.map((priority) => (
                    <DropdownMenuRadioItem key={priority} value={priority}>
                      {messages.card.priorityName(priority)}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : (
            messages.card.priorityName(card.priority)
          )}
        </FieldRow>
        <FieldRow label={messages.card.area}>
          {can.update ? (
            <AreaField value={card.area} onSave={(area) => void patchField(() => ({ area }))} />
          ) : (
            (card.area ?? messages.card.noArea)
          )}
        </FieldRow>
        <FieldRow label={messages.card.waitingFor}>
          <WaitingValue context={context} />
          {can.move ? (
            <div className="mt-1.5 flex flex-wrap gap-2">
              <Button variant="outline" size="sm" onClick={() => setWaiting(true)}>
                {messages.card.changeWaiting}
              </Button>
              {card.waitingFor !== null ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => move({ kind: 'move', request: { waitingFor: null } })}
                >
                  {messages.card.stopWaiting}
                </Button>
              ) : null}
            </div>
          ) : null}
        </FieldRow>
        <FieldRow label={messages.card.blockedBy}>
          <Blockers context={context} onMove={(request) => move({ kind: 'move', request })} />
        </FieldRow>
        <FieldRow label={messages.card.byHand}>
          <label data-touch className="inline-flex items-center gap-2">
            <input
              type="checkbox"
              className="size-[18px] accent-[var(--state-passed)]"
              checked={card.byHand}
              disabled={!can.update}
              onChange={(event) => {
                const byHand = event.target.checked;
                void patchField(() => ({ byHand }));
              }}
            />
            <span className="text-meta text-muted-foreground">{messages.card.byHandHint}</span>
          </label>
        </FieldRow>
        <FieldRow label={messages.card.links}>
          <Links
            context={context}
            onChange={(make) => void patchField((current) => ({ links: make(current.links) }))}
          />
        </FieldRow>
        <PlanFields slug={context.slug} view={view} planning={context.planning} />
        {context.planning.switches.timeTracking &&
        view.time !== null &&
        view.time.entries.length > 0 ? (
          <FieldRow label={messages.planning.time}>
            <TimeSection
              slug={context.slug}
              cardId={card.id}
              time={view.time}
              today={view.planToday}
              viewer={viewer}
              names={names}
              writeTime={context.planning.can.writeTime}
              manageTime={context.planning.can.manageTime}
            />
          </FieldRow>
        ) : null}
      </dl>
      {runner.dialog}
      <WaitingDialog
        open={waiting}
        preset={preset}
        parties={people?.parties ?? []}
        onCancel={() => setWaiting(false)}
        onSubmit={(waitingFor) => {
          setWaiting(false);
          move({ kind: 'move', request: { waitingFor } });
        }}
      />
    </section>
  );
}

function AreaField({
  value,
  onSave,
}: {
  value: string | null;
  onSave: (area: string | null) => void;
}) {
  const [text, setText] = useState(value ?? '');
  const [focused, setFocused] = useState(false);
  const shown = focused ? text : (value ?? '');
  const commit = () => {
    const next = text.trim() === '' ? null : text.trim();
    if (next !== value) onSave(next);
  };
  return (
    <Input
      aria-label={messages.card.area}
      value={shown}
      maxLength={60}
      onFocus={() => {
        setText(value ?? '');
        setFocused(true);
      }}
      onChange={(event) => setText(event.target.value)}
      onBlur={() => {
        setFocused(false);
        commit();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          commit();
        }
      }}
    />
  );
}

function WaitingValue({ context }: { context: Context }) {
  const waiting = context.view.card.waitingFor;
  if (waiting === null)
    return <span className="text-muted-foreground">{messages.card.notWaiting}</span>;
  return (
    <div className="grid gap-1">
      <div className="flex flex-wrap items-center gap-2">
        {waiting.partyId ? (
          <HolderMark
            holder={{
              kind: 'party',
              name: context.names.party(waiting.partyId) ?? messages.holder.aParty,
            }}
          />
        ) : null}
        {waiting.until ? (
          <HolderMark holder={{ kind: 'until', date: formatDate(waiting.until) }} />
        ) : null}
      </div>
      {waiting.note ? <p className="text-meta text-foreground-soft">{waiting.note}</p> : null}
    </div>
  );
}

function Blockers({
  context,
  onMove,
}: {
  context: Context;
  onMove: (request: { addBlockedBy?: string[]; removeBlockedBy?: string[] }) => void;
}) {
  const { view, can } = context;
  const board = useQuery({
    ...boardQuery(context.slug, projectOfKey(view.card.key), {}),
    enabled: can.move,
  });
  const candidates: { id: string; key: string; title: string }[] = [];
  for (const group of board.data?.groups ?? []) {
    for (const row of group.rows) {
      for (const entry of [...row.todo, ...row.doing]) {
        if (entry.card.id !== view.card.id && !view.card.blockedBy.includes(entry.card.id)) {
          candidates.push({ id: entry.card.id, key: entry.card.key, title: entry.card.title });
        }
      }
    }
  }
  return (
    <div className="grid gap-1.5">
      {view.blockers.length === 0 ? (
        <span className="text-muted-foreground">{messages.card.noBlockers}</span>
      ) : (
        <ul className="grid gap-1">
          {view.blockers.map((brief) => (
            <li key={brief.id} className="flex min-w-0 items-center gap-1.5">
              <span className="font-mono text-meta text-muted-foreground">{brief.key}</span>
              <span className="min-w-0 flex-1 truncate" title={brief.title}>
                {brief.title}
              </span>
              {can.move ? (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={messages.card.removeBlocker(brief.key)}
                  onClick={() => onMove({ removeBlockedBy: [brief.id] })}
                >
                  <XIcon aria-hidden="true" />
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {can.move ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="sm" className="justify-self-start">
              {messages.card.addBlocker}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="max-h-80 w-72 overflow-y-auto">
            {candidates.length === 0 ? (
              <p className="px-1.5 py-1 text-muted-foreground">{messages.card.noOtherCards}</p>
            ) : (
              candidates.map((candidate) => (
                <DropdownMenuItem
                  key={candidate.id}
                  onSelect={() => onMove({ addBlockedBy: [candidate.id] })}
                >
                  <span className="font-mono text-meta text-muted-foreground">{candidate.key}</span>
                  <span className="min-w-0 truncate">{candidate.title}</span>
                </DropdownMenuItem>
              ))
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </div>
  );
}

type Link_ = Card['links'][number];

/** True for an address that may be a link: `http` or `https` alone (`links`). */
export function isWebAddress(url: string): boolean {
  try {
    const { protocol } = new URL(url);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

function Links({
  context,
  onChange,
}: {
  context: Context;
  onChange: (make: (links: Link_[]) => Link_[]) => void;
}) {
  const { view, can } = context;
  const [label, setLabel] = useState('');
  const [url, setUrl] = useState('');
  const [error, setError] = useState<string | null>(null);
  const add = () => {
    if (!/^https?:\/\/\S+$/i.test(url.trim()) || label.trim() === '') {
      setError(messages.card.linkInvalid);
      return;
    }
    const link = { label: label.trim(), url: url.trim() };
    onChange((links) => [...links, link]);
    setLabel('');
    setUrl('');
    setError(null);
  };
  return (
    <div className="grid gap-2">
      {view.card.links.length === 0 ? (
        <span className="text-muted-foreground">{messages.card.noLinks}</span>
      ) : (
        <ul className="grid gap-1">
          {view.card.links.map((link, index) => (
            <li key={`${link.url}-${index}`} className="flex min-w-0 items-center gap-1.5">
              {isWebAddress(link.url) ? (
                <a
                  href={link.url}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="link min-w-0 truncate"
                  title={link.url}
                >
                  {link.label}
                </a>
              ) : (
                // Only http and https become a link; anything else is shown as text.
                <span className="min-w-0 truncate" title={link.url}>
                  {link.label}
                </span>
              )}
              {can.update ? (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="ml-auto"
                  aria-label={messages.card.removeLink(link.label)}
                  onClick={() =>
                    onChange((links) =>
                      links.filter(
                        (other) => !(other.url === link.url && other.label === link.label),
                      ),
                    )
                  }
                >
                  <XIcon aria-hidden="true" />
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {can.update ? (
        <div className="grid gap-1.5">
          <Field label={messages.card.linkLabel} labelClassName="text-small text-muted-foreground">
            {(control) => (
              <Input
                {...control}
                value={label}
                onChange={(event) => setLabel(event.target.value)}
                maxLength={80}
              />
            )}
          </Field>
          <Field label={messages.card.linkUrl} labelClassName="text-small text-muted-foreground">
            {(control) => (
              <Input
                {...control}
                value={url}
                onChange={(event) => setUrl(event.target.value)}
                type="url"
              />
            )}
          </Field>
          {error ? <p className="text-meta text-state-failed">{error}</p> : null}
          <Button variant="outline" size="sm" className="justify-self-start" onClick={add}>
            <CheckIcon aria-hidden="true" />
            {messages.card.addLink}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
