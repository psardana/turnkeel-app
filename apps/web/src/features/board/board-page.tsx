import { useQuery } from '@tanstack/react-query';
import { Link, Navigate, useNavigate, useSearch } from '@tanstack/react-router';
import { CheckIcon, ChevronDownIcon, XIcon } from 'lucide-react';
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { HolderMark } from '@/components/holder-mark';
import {
  EmptyState,
  ErrorState,
  LoadingRows,
  PageHeader,
  useDocumentTitle,
} from '@/components/states';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Sheet, SheetContent } from '@/components/ui/sheet';
import { CardView } from '@/features/card/card-view';
import { useMoveRunner } from '@/features/card/move-runner';
import { useSession, useWorkspace } from '@/features/session/session';
import { queryOfSearch, viewsShown } from '@/lib/board-views';
import { boardQuery, cardIdQuery, peopleQuery } from '@/lib/cards';
import { usePhone, useMediaQuery } from '@/lib/media';
import { cardAbilities, canOpenProject } from '@/lib/permissions';
import { planningAbilities, planningOf, planQuery, savedViewsQuery, todayIn } from '@/lib/planning';
import { projectsQuery } from '@/lib/queries';
import { useSheetTitleFocus } from '@/lib/return-focus';
import { namesOf } from '@/lib/holders';
import { cn } from '@/lib/utils';
import { messages } from '@/messages';
import { BoardGrid } from './board-grid';
import { PlanningFilters } from './filters';
import { keysOf, type BoardContext } from './model';
import { NewCardDialog } from './new-card-dialog';
import { PhoneBoard } from './phone-board';
import { OpenView, ViewsMenu, type SavedViewsContext } from './saved-views';
import { boardViewRoutes, filtersOf, hasFilter, type BoardSearch } from './search';
import { takeBoardHeadingFocus, ViewSwitch } from './view-switch';
import { CalendarView } from './views/calendar-view';
import type { ViewContext } from './views/common';
import { GanttView } from './views/gantt-view';
import { TimelineView } from './views/timeline-view';

/** Lanes, the Board itself. */
export function LanesPage() {
  return <BoardPage view="lanes" />;
}

/** The Calendar. */
export function CalendarPage() {
  return <BoardPage view="calendar" />;
}

/** The Timeline. */
export function TimelinePage() {
  return <BoardPage view="timeline" />;
}

/** The Gantt, while the workspace's switch is on. */
export function GanttPage() {
  return <BoardPage view="gantt" />;
}

/**
 * The Board in one of its views. Without a project in the URL it opens the
 * first one the person reads.
 */
function BoardPage({ view }: { view: BoardView }) {
  // Each view's route reads its URL with `parseBoardSearch`.
  const search: BoardSearch = useSearch({ strict: false });
  const workspace = useWorkspace();
  const { me } = useSession();
  const navigate = useNavigate();
  const projects = useQuery(projectsQuery(workspace.slug));
  const readable = (projects.data ?? []).filter((project) =>
    canOpenProject(me, workspace.entry.workspace.id, project.id),
  );
  const first = readable[0];

  useEffect(() => {
    if (!search.project && first) {
      void navigate({
        to: boardViewRoutes[view],
        params: { ws: workspace.slug },
        search: { ...search, project: first.key },
        replace: true,
      });
    }
  }, [search, first, navigate, workspace.slug, view]);

  // While the Gantt is off it is drawn nowhere: its address shows Lanes.
  if (view === 'gantt' && !planningOf(me, workspace.entry.workspace.id).gantt) {
    return (
      <Navigate
        to={boardViewRoutes.lanes}
        params={{ ws: workspace.slug }}
        search={filtersOf(search)}
        replace
      />
    );
  }

  if (!search.project) {
    if (projects.isPending || first) {
      return (
        <div className="page py-6">
          <PageHeader title={messages.board.title} />
          <LoadingRows rows={6} />
        </div>
      );
    }
    if (projects.isError) {
      return (
        <div className="page py-6">
          <PageHeader title={messages.board.title} />
          <ErrorState
            what={messages.board.what}
            error={projects.error}
            onRetry={() => void projects.refetch()}
          />
        </div>
      );
    }
    return (
      <div className="page py-6">
        <PageHeader title={messages.board.title} />
        <EmptyState
          title={messages.board.noProjectsTitle}
          action={
            workspace.abilities.createProject ? (
              <Button variant="outline" asChild>
                <Link to="/w/$ws/settings/projects/new" params={{ ws: workspace.slug }}>
                  {messages.board.newProject}
                </Link>
              </Button>
            ) : undefined
          }
        >
          {messages.board.noProjectsBody}
        </EmptyState>
      </div>
    );
  }
  return <ProjectBoard key={search.project} search={search} project={search.project} view={view} />;
}

function ProjectBoard({
  search,
  project,
  view,
}: {
  search: BoardSearch;
  project: string;
  view: BoardView;
}) {
  const workspace = useWorkspace();
  const { me } = useSession();
  const navigate = useNavigate();
  const phone = usePhone();
  const wide = useMediaQuery('(min-width: 1024px)');
  const viewer: Ref = useMemo(() => ({ kind: 'user', id: me.user.id }), [me.user.id]);
  const projects = useQuery(projectsQuery(workspace.slug));
  const projectRow = projects.data?.find((row) => row.key.toUpperCase() === project);
  const workspaceId = workspace.entry.workspace.id;
  const projectId = projectRow?.id ?? '00000000-0000-0000-0000-000000000000';
  const can = cardAbilities(me, workspaceId, projectId);
  const planning = planningAbilities(me, workspaceId, projectId);
  const switches = planningOf(me, workspaceId);
  const board = useQuery(boardQuery(workspace.slug, project, search));
  // The Board without filters: what the project has to filter by, and the cards the
  // other views name. With no filter set it is the same query as Lanes.
  const whole = useQuery(boardQuery(workspace.slug, project, {}));
  const plan = useQuery({
    ...planQuery(workspace.slug, project),
    enabled: projectRow !== undefined,
  });
  // Saved views are read and offered only while their switch is on.
  const saved = useQuery({
    ...savedViewsQuery(workspace.slug, project),
    enabled: projectRow !== undefined && switches.savedViews,
  });
  const people = useQuery({
    ...peopleQuery(workspace.slug, null),
    enabled: projectRow ? can.readPeople : true,
  });
  const keys = useMemo(() => {
    const map = new Map<string, string>();
    for (const one of [whole.data, board.data]) {
      if (one) for (const [id, key] of keysOf(one)) map.set(id, key);
    }
    return map;
  }, [board.data, whole.data]);
  const wholeCards = useMemo(() => cardsById(whole.data), [whole.data]);
  const runner = useMoveRunner({ viewer, parties: people.data?.parties ?? [] });

  // A card that waits until a date returns to its owner with nothing written, so the
  // Board is read again once the server's date has ended.
  const endsAt = board.data?.todayEndsAt;
  const refetch = board.refetch;
  useEffect(() => {
    if (!endsAt) return;
    const wait = new Date(endsAt).getTime() - Date.now() + 1000;
    if (wait <= 0 || wait > 2 ** 31 - 1) return;
    const timer = setTimeout(() => void refetch(), wait);
    return () => clearTimeout(timer);
  }, [endsAt, refetch]);

  const setSearch = useCallback(
    (change: Partial<BoardSearch>, replace = true) =>
      navigate({
        to: boardViewRoutes[view],
        params: { ws: workspace.slug },
        search: (previous) => {
          const next: BoardSearch = { ...previous, ...change };
          for (const key of Object.keys(next) as (keyof BoardSearch)[]) {
            if (next[key] === undefined) delete next[key];
          }
          return next;
        },
        replace,
      }),
    [navigate, workspace.slug, view],
  );

  const openKey = search.card ?? null;
  const close = useCallback(() => {
    const key = openKey;
    void setSearch({ card: undefined }, false).then(() => {
      // Focus goes back to the tile, entry or bar of that card, found by its key.
      requestAnimationFrame(() =>
        document
          .querySelector<HTMLElement>(
            `[data-key="${key}"] a, [data-key="${key}"] [data-open-card], [data-bar="${key}"]`,
          )
          ?.focus({ preventScroll: false }),
      );
    });
  }, [openKey, setSearch]);

  const names = useMemo(() => namesOf(people.data), [people.data]);
  const keyOf = useCallback((id: string) => keys.get(id) ?? null, [keys]);
  const context: BoardContext | null = board.data
    ? {
        board: board.data,
        viewer,
        names,
        people: people.data,
        keyOf,
        can,
        slug: workspace.slug,
        project,
        search,
        openKey,
        run: runner.run,
      }
    : null;
  const viewContext: ViewContext = {
    slug: workspace.slug,
    project,
    view,
    search,
    setSearch,
    query: queryOfSearch(search),
    viewer,
    names,
    keyOf,
    boardCard: (id) => wholeCards.get(id.toLowerCase()),
    can: planning,
    today: todayIn(workspace.entry.workspace.timeZone),
    narrow: !wide || openKey !== null,
    phone,
    openKey,
  };
  const savedContext: SavedViewsContext = {
    slug: workspace.slug,
    project,
    view,
    search,
    views: switches.savedViews ? (saved.data?.items ?? []) : [],
    plan: plan.data,
    userId: me.user.id,
    shareViews: planning.shareViews,
    gantt: switches.gantt,
  };

  const filtered = hasFilter(search);
  const head = (
    <BoardHead
      view={view}
      board={board.data}
      search={search}
      setSearch={setSearch}
      people={people.data}
      viewer={viewer}
      projectName={projectRow?.name ?? project}
      plan={plan.data}
      epics={epics.data?.items}
      anyDue={[...wholeCards.values()].some((entry) => entry.card.dueOn !== null)}
      gantt={switches.gantt}
      savedViews={switches.savedViews}
      saved={savedContext}
      newCard={
        can.create ? (
          <NewCardDialog
            slug={workspace.slug}
            project={project}
            viewer={viewer}
            people={people.data}
            onCreated={() => undefined}
          />
        ) : null
      }
    />
  );

  let body;
  if (view !== 'lanes' && people.isPending) {
    // The names of the people and agents come first, so that no holder mark is drawn as
    // "An agent" and then changes.
    body = <LoadingRows rows={6} className="px-6" />;
  } else if (view !== 'lanes') {
    body =
      view === 'calendar' ? (
        <CalendarView context={viewContext} />
      ) : view === 'timeline' ? (
        <TimelineView context={viewContext} />
      ) : (
        <GanttView context={viewContext} />
      );
  } else if (board.isPending) body = <LoadingRows rows={6} className="px-6" />;
  else if (board.isError || !context) {
    body = (
      <ErrorState
        what={messages.board.what}
        error={board.error}
        onRetry={() => void board.refetch()}
        className="px-6"
      />
    );
  } else {
    const total = context.board.groups.reduce(
      (sum, group) =>
        sum +
        group.rows.reduce(
          (rows, row) => rows + row.todo.length + row.doing.length + row.done.length,
          0,
        ),
      0,
    );
    const empty =
      total === 0 ? (
        filtered ? (
          <EmptyState
            className="px-6 py-4"
            title={messages.board.emptyFilteredTitle}
            action={
              <Button
                variant="outline"
                onClick={() =>
                  void setSearch({
                    q: undefined,
                    owner: undefined,
                    label: undefined,
                    milestone: undefined,
                    due: undefined,
                    epic: undefined,
                  })
                }
              >
                {messages.board.clearFilters}
              </Button>
            }
          >
            {messages.board.emptyFilteredBody}
          </EmptyState>
        ) : (
          <EmptyState className="px-6 py-4" title={messages.board.emptyTitle}>
            {messages.board.emptyBody}
          </EmptyState>
        )
      ) : null;
    body = (
      <>
        {empty}
        {search.by === 'epic' ? (
          total === 0 ? null : (
            <EpicLanes context={context} epics={epics.data?.items} narrow={phone || !wide} />
          )
        ) : phone ? (
          <PhoneBoard context={context} draggable />
        ) : (
          <BoardGrid context={context} />
        )}
      </>
    );
  }

  const cardId = useCardId(workspace.slug, openKey, board.data);
  const titleId = useId();
  const titleRef = useRef<HTMLHeadingElement>(null);
  // A card opened as a sheet gives the focus to its title.
  const sheetFocus = useSheetTitleFocus(titleId);

  const pane = (
    <section
      aria-labelledby={cardId ? titleId : undefined}
      aria-label={cardId ? undefined : messages.turn.openItem}
      tabIndex={-1}
      className="relative min-h-0 overflow-y-auto focus-visible:outline-none"
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        const target = event.target as HTMLElement;
        if (target.closest('input, textarea, select, [role="menu"], [role="dialog"]')) return;
        close();
      }}
    >
      <div className="sticky top-0 z-10 flex min-h-8 items-center justify-end border-b bg-background px-4 py-1">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={messages.turn.close}
          title={messages.turn.close}
          onClick={close}
        >
          <XIcon aria-hidden="true" />
        </Button>
      </div>
      <div className="px-8 pt-5 pb-12">
        {cardId === undefined ? (
          <LoadingRows rows={3} />
        ) : cardId === null ? (
          <p className="text-muted-foreground">{messages.card.nothingHere}</p>
        ) : (
          <CardView
            key={cardId}
            cardId={cardId}
            titleId={titleId}
            titleRef={titleRef}
            onArchived={close}
          />
        )}
      </div>
    </section>
  );

  // With a card open on a wide screen, Lanes narrows to the phone layout beside it, and
  // the other views narrow beside it.
  if (wide && openKey && (view !== 'lanes' || context)) {
    if (view !== 'lanes') {
      return (
        <div className="grid h-[calc(100dvh-var(--shell-height)-var(--intro-height))] grid-cols-[minmax(0,1fr)_minmax(0,560px)] [@media(max-height:479.98px)]:h-auto">
          <div className="relative min-h-0 overflow-y-auto border-r">
            {head}
            <div className="border-t">{body}</div>
          </div>
          {pane}
          {runner.dialog}
        </div>
      );
    }
    return (
      <div className="grid h-[calc(100dvh-var(--shell-height)-var(--intro-height))] grid-cols-[320px_minmax(0,1fr)] [@media(max-height:479.98px)]:h-auto">
        <div className="relative min-h-0 overflow-y-auto border-r">
          <div className="px-4 pt-5">
            <PageHeader title={messages.board.title} project={projectRow?.name ?? project} />
          </div>
          {context ? (
            search.by === 'epic' ? (
              <EpicLanes context={context} epics={epics.data?.items} narrow />
            ) : (
              <PhoneBoard context={context} draggable={false} />
            )
          ) : null}
        </div>
        {pane}
        {runner.dialog}
      </div>
    );
  }

  return (
    <div
      className={cn(
        'flex min-h-0 flex-col',
        !phone &&
          'h-[calc(100dvh-var(--shell-height)-var(--intro-height))] [@media(max-height:479.98px)]:h-auto',
      )}
    >
      {head}
      <div className={cn('min-h-0 flex-1', !phone && 'relative overflow-auto border-t')}>
        {body}
      </div>
      {runner.dialog}
      <Sheet open={openKey !== null} onOpenChange={(open) => (open ? undefined : close())}>
        <SheetContent
          side={phone ? 'bottom' : 'right'}
          title={openKey ?? messages.card.kind}
          className={phone ? 'h-[85dvh]' : undefined}
          onOpenAutoFocus={sheetFocus.onOpenAutoFocus}
        >
          <div className="px-4 pt-4 pb-10">
            {cardId === undefined ? (
              <LoadingRows rows={3} />
            ) : cardId === null ? (
              <p className="text-muted-foreground">{messages.card.nothingHere}</p>
            ) : (
              <CardView
                key={cardId}
                cardId={cardId}
                titleId={titleId}
                titleRef={sheetFocus.titleRef}
                onArchived={close}
              />
            )}
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}

/** The cards of a Board by their ids, lower case. */
function cardsById(board: Board | undefined): Map<string, BoardCard> {
  const map = new Map<string, BoardCard>();
  for (const group of board?.groups ?? []) {
    for (const row of group.rows) {
      for (const entry of [...row.todo, ...row.doing, ...row.done]) {
        map.set(entry.card.id.toLowerCase(), entry);
      }
    }
  }
  return map;
}

/** The id of the card a key names: from the Board when it is there, else looked up. */
function useCardId(
  slug: string,
  key: string | null,
  board: Board | undefined,
): string | null | undefined {
  let fromBoard: string | undefined;
  for (const group of board?.groups ?? []) {
    for (const row of group.rows) {
      for (const entry of [...row.todo, ...row.doing, ...row.done]) {
        if (entry.card.key === key) fromBoard = entry.card.id;
      }
    }
  }
  const lookup = useQuery({
    ...cardIdQuery(slug, key ?? ''),
    enabled: key !== null && fromBoard === undefined,
  });
  if (key === null) return null;
  if (fromBoard) return fromBoard;
  if (lookup.isPending) return undefined;
  return lookup.data ?? null;
}

function BoardHead({
  view,
  board,
  search,
  setSearch,
  people,
  viewer,
  projectName,
  plan,
  epics,
  anyDue,
  gantt,
  savedViews,
  saved,
  newCard,
}: {
  view: BoardView;
  board: Board | undefined;
  search: BoardSearch;
  setSearch: (change: Partial<BoardSearch>) => unknown;
  people: BoardContext['people'];
  viewer: Ref;
  projectName: string;
  plan: Plan | undefined;
  epics: readonly EpicEntry[] | undefined;
  anyDue: boolean;
  gantt: boolean;
  /** The workspace's `savedViews` switch: while it is off there is no Views menu. */
  savedViews: boolean;
  saved: SavedViewsContext;
  newCard: ReactNode;
}) {
  const workspace = useWorkspace();
  const searchId = useId();
  const [text, setText] = useState(search.q ?? '');
  // The URL changed by itself (Back, Clear filters): the field follows it.
  const [shownQ, setShownQ] = useState(search.q);
  if (shownQ !== search.q) {
    setShownQ(search.q);
    if ((text.trim() === '' ? undefined : text.trim()) !== search.q) setText(search.q ?? '');
  }
  useEffect(() => {
    const next = text.trim() === '' ? undefined : text.trim();
    if (next === search.q) return;
    const timer = setTimeout(() => void setSearch({ q: next }), 300);
    return () => clearTimeout(timer);
  }, [text, search.q, setSearch]);
  // "Calendar · Board · <project> · Turnkeel"; Lanes is the Board itself.
  useDocumentTitle(
    view === 'lanes'
      ? [messages.board.title, projectName]
      : [messages.boardViews.names[view], messages.board.title, projectName],
  );

  const counts = board?.groups
    .filter((group) => group.count > 0 || group.group === 'your_turn')
    .map((group) => messages.board.groupCount(group.group, group.count))
    .join(' · ');
  const [kind, id] = (search.owner ?? '').split(':');
  const persons = (people?.people ?? []).filter((person) => person.role !== 'tester');
  const agents = people?.agents ?? [];
  const personName =
    kind === 'user'
      ? id === viewer.id
        ? messages.holder.you
        : persons.find((p) => p.userId === id)?.name
      : undefined;
  const agentName = kind === 'agent' ? agents.find((agent) => agent.id === id)?.name : undefined;

  return (
    <div className="px-6 pt-5 max-sm:px-4">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
        <div className="max-w-full min-w-0">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
            <h1
              ref={takeBoardHeadingFocus}
              tabIndex={-1}
              className="text-title focus-visible:outline-none"
            >
              {messages.board.title}
            </h1>
            <OpenView context={saved} setSearch={setSearch} />
          </div>
          <ViewSwitch view={view} search={search} slug={workspace.slug} gantt={gantt} />
          {counts ? <p className="mt-2 text-small text-muted-foreground">{counts}</p> : null}
        </div>
        {/* A row of its own from the first paint, so that it does not move when Label and
            Milestone come with the project's plan. */}
        <div className="flex w-full flex-wrap items-center gap-2">
          <Button
            variant="outline"
            aria-pressed={search.owner === undefined}
            onClick={() => void setSearch({ owner: undefined })}
          >
            {search.owner === undefined ? <CheckIcon aria-hidden="true" /> : null}
            {messages.board.everyone}
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" aria-pressed={kind === 'user'}>
                {kind === 'user' ? <CheckIcon aria-hidden="true" /> : null}
                {personName ? messages.board.personNow(personName) : messages.board.person}
                <ChevronDownIcon aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-60">
              <DropdownMenuRadioGroup
                value={kind === 'user' ? search.owner : ''}
                onValueChange={(value) => void setSearch({ owner: value })}
              >
                <DropdownMenuRadioItem value={`user:${viewer.id}`}>
                  <HolderMark holder={{ kind: 'you' }} />
                </DropdownMenuRadioItem>
                {persons
                  .filter((person) => person.userId !== viewer.id)
                  .map((person) => (
                    <DropdownMenuRadioItem key={person.userId} value={`user:${person.userId}`}>
                      <HolderMark holder={{ kind: 'person', name: person.name }} />
                    </DropdownMenuRadioItem>
                  ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" aria-pressed={kind === 'agent'}>
                {kind === 'agent' ? <CheckIcon aria-hidden="true" /> : null}
                {agentName ? messages.board.agentNow(agentName) : messages.board.agent}
                <ChevronDownIcon aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-60">
              {agents.length === 0 ? (
                <p className="px-1.5 py-1 text-muted-foreground">{messages.board.noAgents}</p>
              ) : (
                <DropdownMenuRadioGroup
                  value={kind === 'agent' ? search.owner : ''}
                  onValueChange={(value) => void setSearch({ owner: value })}
                >
                  {agents.map((agent) => (
                    <DropdownMenuRadioItem key={agent.id} value={`agent:${agent.id}`}>
                      <HolderMark holder={{ kind: 'agent', name: agent.name }} />
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
          <PlanningFilters
            search={search}
            setSearch={setSearch}
            plan={plan}
            epics={epics}
            anyDue={anyDue}
            lanes={view === 'lanes'}
          />
          <span className="flex items-center gap-2 max-sm:w-full">
            <label htmlFor={searchId} className="text-meta text-muted-foreground">
              {messages.board.search}
            </label>
            <Input
              id={searchId}
              type="search"
              className="w-44 max-sm:w-full"
              value={text}
              onChange={(event) => setText(event.target.value)}
            />
          </span>
          {savedViews && viewsShown(hasFilter(search), view, saved.views.length) ? (
            <ViewsMenu context={saved} />
          ) : null}
          {newCard}
        </div>
      </div>
    </div>
  );
}
