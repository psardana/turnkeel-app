import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { HolderMark } from '@/components/holder-mark';
import { MilestoneMark } from '@/components/planning-tags';
import { EmptyState, ErrorState, LoadingRows, useDocumentTitle } from '@/components/states';
import { Button } from '@/components/ui/button';
import { useSession, useWorkspace } from '@/features/session/session';
import { errorMessage } from '@/lib/api';
import { doneAndUndo, UNDO_MS, type ByHandWrite } from '@/lib/by-hand';
import { moveCard, peopleQuery } from '@/lib/cards';
import { useServerNow } from '@/lib/clock';
import { formatDate } from '@/lib/dates';
import { gatesQuery, launchQuery, listingsQuery, refreshLaunch, setGateState } from '@/lib/launch';
import { useMediaQuery, usePhone } from '@/lib/media';
import { launchAbilities, reviewAbilities } from '@/lib/permissions';
import { movePost } from '@/lib/review';
import { PostDateLine } from '@/features/review/post-tags';
import { keys, projectsQuery } from '@/lib/queries';
import { takeViewHeadingFocus } from '@/lib/return-focus';
import { toastFailure } from '@/lib/toast';
import { cn } from '@/lib/utils';
import { messages } from '@/messages';
import { GateStateTag, GateView, HeldMark } from './gate-view';
import { ListingView } from './listing-view';

/** The section of Ship a Launch page is: Launch, or Store listings. */
export type LaunchSection = 'launch' | 'listings';

export type Go = (next: LaunchSearch, replace?: boolean) => void;

/**
 * Launch: one project's Overview, Checklist and By hand, the
 * section Launch of Ship; and its Listings, the section Store listings.
 * With no project named it opens the first project whose gates the viewer reads.
 */
export function LaunchPage({ section }: { section: LaunchSection }) {
  const search = useLaunchSearch(section);
  const workspace = useWorkspace();
  const { me } = useSession();
  const navigate = useNavigate();
  const projects = useQuery(projectsQuery(workspace.slug));
  const readable = (projects.data ?? []).filter(
    (project) => launchAbilities(me, workspace.entry.workspace.id, project.id).readGates,
  );
  const project = readable.find(
    (candidate) => candidate.key.toUpperCase() === search.project?.toUpperCase(),
  );
  useDocumentTitle(
    section === 'listings'
      ? [messages.nav.storeListings, search.project ?? null]
      : [
          messages.launch.title,
          messages.launch.view(search.view ?? 'overview'),
          search.project ?? null,
        ],
  );

  const go: Go = useCallback(
    (next, replace = false) => {
      // The search of this route alone: another route names other values.
      const target = launchTarget({ ...search, ...next });
      void navigate({
        to: target.to,
        params: { ws: workspace.slug },
        search: target.search,
        replace,
      });
    },
    [navigate, workspace.slug, search],
  );

  const firstKey = readable[0]?.key;
  const missing = projects.isSuccess && project === undefined && firstKey !== undefined;
  useEffect(() => {
    if (missing) go({ project: firstKey, gate: undefined, listing: undefined }, true);
  }, [missing, firstKey, go]);

  if (projects.isPending)
    return (
      <Padded>
        <LoadingRows rows={6} />
      </Padded>
    );
  if (projects.isError) {
    return (
      <Padded>
        <ErrorState
          what={messages.projects.what}
          error={projects.error}
          onRetry={() => void projects.refetch()}
        />
      </Padded>
    );
  }
  if (readable.length === 0) {
    return (
      <Padded>
        <h1 className="mb-2 text-title">
          {search.view === 'listings' ? messages.nav.storeListings : messages.launch.title}
        </h1>
        <EmptyState title={messages.launch.noProjectsTitle}>
          {messages.launch.noProjectsBody}
        </EmptyState>
      </Padded>
    );
  }
  if (!project)
    return (
      <Padded>
        <LoadingRows rows={6} />
      </Padded>
    );
  return (
    <LaunchProject
      key={project.id}
      project={{ id: project.id, key: project.key, slug: project.slug }}
      search={search}
      go={go}
    />
  );
}

function Padded({ children }: { children: React.ReactNode }) {
  return <div className="page py-6">{children}</div>;
}

export interface ProjectRef {
  id: string;
  key: string;
  slug: string;
}

function LaunchProject({
  project,
  search,
  go,
}: {
  project: ProjectRef;
  search: LaunchSearch;
  go: Go;
}) {
  const view = search.view ?? 'overview';
  const workspace = useWorkspace();
  const navigate = useNavigate();
  const headingRef = useCallback((node: HTMLHeadingElement | null) => {
    if (node) takeViewHeadingFocus(node);
  }, []);
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="border-b px-5 pt-5 max-sm:px-4">
        <h1
          ref={headingRef}
          tabIndex={-1}
          className={cn(
            'text-title focus-visible:outline-none',
            view === 'listings' && 'pb-4 max-sm:pb-3',
          )}
        >
          {view === 'listings' ? messages.nav.storeListings : messages.launch.title}
        </h1>
        {/* Store listings is a section of Ship of its own; Launch keeps its three views. */}
        {view === 'listings' ? null : <ViewLinks view={view} project={project.key} />}
      </div>
      {view === 'overview' || view === 'checklist' ? (
        <GatesViews view={view} project={project} search={search} go={go} />
      ) : view === 'byhand' ? (
        <ByHandView
          project={project}
          go={go}
          onOpenPost={(id) =>
            void navigate({
              to: '/w/$ws/marketing/posts',
              params: { ws: workspace.slug },
              search: { project: project.key, post: id },
            })
          }
        />
      ) : (
        <ListingsView project={project} search={search} go={go} />
      )}
    </div>
  );
}

/** The three views, drawn like the tabs of the tab bar; a strip that scrolls on a phone. */
function ViewLinks({ view, project }: { view: LaunchView; project: string }) {
  const workspace = useWorkspace();
  const navigate = useNavigate();
  return (
    <nav
      aria-label={messages.launch.viewsLabel}
      className="-mx-5 mt-2 overflow-x-auto px-5 max-sm:-mx-4 max-sm:px-4"
    >
      <ul className="flex w-max">
        {launchViews
          .filter((one) => one !== 'listings')
          .map((one) => {
            const search = { project, ...(one === 'overview' ? {} : { view: one }) };
            return (
              <li key={one} className="shrink-0">
                {/* A plain link: the view is a search value, which the router's own active
                  state would not tell apart; it carries `aria-current="page"` itself. */}
                <a
                  href={`/w/${workspace.slug}/ship/launch?${new URLSearchParams(search).toString()}`}
                  aria-current={one === view ? 'page' : undefined}
                  onClick={(event) => {
                    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0)
                      return;
                    event.preventDefault();
                    void navigate({
                      to: '/w/$ws/ship/launch',
                      params: { ws: workspace.slug },
                      search,
                    });
                  }}
                  className="ring-inside -mb-px flex h-9 items-center border-b-2 border-transparent px-3 whitespace-nowrap text-foreground-soft transition-colors hover:border-border-strong hover:text-foreground aria-[current=page]:border-primary aria-[current=page]:font-semibold aria-[current=page]:text-primary max-sm:h-11"
                >
                  {messages.launch.view(one)}
                </a>
              </li>
            );
          })}
      </ul>
    </nav>
  );
}

// --- Overview and Checklist: a list and the chosen gate --------------------------------

function GatesViews({
  view,
  project,
  search,
  go,
}: {
  view: 'overview' | 'checklist';
  project: ProjectRef;
  search: LaunchSearch;
  go: Go;
}) {
  const workspace = useWorkspace();
  const { me } = useSession();
  const wide = useMediaQuery('(min-width: 1024px)');
  const extraWide = useMediaQuery('(min-width: 1280px)');
  const answer = useQuery({
    ...launchQuery(workspace.slug, project.key),
    enabled: view === 'overview',
  });
  const gates = useQuery(gatesQuery(workspace.slug, project.key));
  const milestones = useMilestones(workspace.slug, project.key);
  const launchMilestone = milestones.launch;
  const can = launchAbilities(me, workspace.entry.workspace.id, project.id);
  const people = useQuery({ ...peopleQuery(workspace.slug, null), enabled: can.readPeople });
  const names = namesOf(people.data);
  const viewer: Ref = useMemo(() => ({ kind: 'user', id: me.user.id }), [me.user.id]);
  const titleId = useId();
  const paneTitleFocus = useRef(false);
  const paneTitleRef = useCallback((node: HTMLHeadingElement | null) => {
    if (!node || !paneTitleFocus.current) return;
    paneTitleFocus.current = false;
    node.focus({ preventScroll: true });
  }, []);

  const live = (gates.data?.items ?? []).filter((gate) => gate.removedAt === null);
  // Overview's gates, filtered and grouped as the URL says.
  const show: OverviewShow = search.show ?? 'open';
  const group: OverviewGroup = search.group ?? 'area';
  const folds = useFolds();
  const overviewViewer = {
    ref: viewer,
    today: answer.data?.today ?? new Date().toISOString().slice(0, 10),
    confirmChanges: can.confirmChanges,
  };
  const items = classify(live, overviewViewer);
  const cards = overviewCards(items, show, group, overviewViewer);
  const now = useServerNow(answer.data?.now, answer.dataUpdatedAt);
  // The order Previous and Next follow: the lines of the view the gate was opened from.
  const order: string[] =
    view === 'overview'
      ? cards.flatMap((card) => cardLines(card, folds).map((item) => item.gate.key))
      : byArea(live).flatMap(([, list]) => list.map((gate) => gate.key));
  const chosenKey = search.gate?.toLowerCase();
  const chosen =
    chosenKey === undefined ? undefined : live.find((gate) => gate.key.toLowerCase() === chosenKey);
  const choose = (key: string | undefined) => {
    paneTitleFocus.current = key !== undefined;
    go({ gate: key });
  };

  // With no gate open, Overview takes the whole width on a wide screen.
  const fullWidth = view === 'overview' && wide && chosenKey === undefined;
  const list =
    view === 'overview' ? (
      <OverviewView
        project={project}
        answer={answer}
        gates={gates}
        cards={cards}
        counts={filterCounts(items)}
        needs={needsNow(items, answer.data?.byHand ?? [], can.markRows)}
        areas={areaProgress(items)}
        show={show}
        group={group}
        folds={folds}
        chosen={chosen?.key}
        onChoose={choose}
        onSearch={(next) => go(next, true)}
        can={can}
        viewer={viewer}
        names={names}
        launchMilestone={launchMilestone}
        now={now}
        wide={fullWidth}
      />
    ) : (
      <ChecklistList
        project={project}
        gates={gates}
        live={live}
        milestoneOf={milestones.nameOf}
        chosen={chosen?.key}
        onChoose={choose}
        viewer={viewer}
        names={names}
      />
    );

  const index = chosen
    ? order.findIndex((key) => key.toLowerCase() === chosen.key.toLowerCase())
    : -1;
  const host = (
    <LaunchHostBar
      place={index === -1 ? null : messages.launch.place(index + 1, order.length)}
      previous={index > 0 ? order[index - 1] : undefined}
      next={index !== -1 && index < order.length - 1 ? order[index + 1] : undefined}
      onStep={(key) => go({ gate: key }, true)}
      onClose={() => choose(undefined)}
      back={!wide}
    />
  );
  const paneBody =
    chosenKey === undefined ? (
      <p className="text-muted-foreground">{messages.turn.chooseLine}</p>
    ) : gates.isPending ? (
      <LoadingRows rows={3} />
    ) : gates.isError ? (
      <ErrorState
        what={messages.launch.gateWhat}
        error={gates.error}
        onRetry={() => void gates.refetch()}
      />
    ) : !chosen ? (
      <p className="text-muted-foreground">{messages.launch.gateNotFound}</p>
    ) : (
      <GateView
        key={chosen.id}
        gate={chosen}
        level="h2"
        titleId={titleId}
        titleRef={paneTitleRef}
      />
    );

  if (fullWidth) return <div className="min-h-0 min-w-0 flex-1 overflow-y-auto">{list}</div>;
  if (!wide) {
    if (chosenKey !== undefined) {
      return (
        <section aria-labelledby={chosen ? titleId : undefined} className="min-w-0">
          {host}
          <div className="px-4 pt-4 pb-10 sm:px-5">{paneBody}</div>
        </section>
      );
    }
    return <div className="min-w-0">{list}</div>;
  }
  return (
    <div
      className={cn(
        'grid min-h-0 flex-1',
        extraWide ? 'grid-cols-[512px_minmax(0,1fr)]' : 'grid-cols-[360px_minmax(0,1fr)]',
      )}
    >
      <div className="min-w-0 overflow-y-auto border-r">{list}</div>
      <section
        aria-labelledby={chosen ? titleId : undefined}
        aria-label={chosen ? undefined : messages.turn.openItem}
        className="min-w-0 overflow-y-auto"
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || chosenKey === undefined) return;
          const target = event.target as HTMLElement;
          if (target.closest('input, textarea, select, [role="dialog"]')) return;
          choose(undefined);
        }}
      >
        {chosenKey !== undefined ? host : null}
        <div className="px-8 pt-5 pb-12">{paneBody}</div>
      </section>
    </div>
  );
}

/** Launch's host bar: the place, Previous and Next, and Close or Back. */
function LaunchHostBar({
  place,
  previous,
  next,
  onStep,
  onClose,
  back,
}: {
  place: string | null;
  previous: string | undefined;
  next: string | undefined;
  onStep: (key: string) => void;
  onClose: () => void;
  back: boolean;
}) {
  return (
    <div className="sticky top-0 z-10 flex min-h-8 items-center gap-x-3 border-b bg-background px-4 py-1 text-meta text-muted-foreground">
      {back ? (
        <Button variant="ghost" onClick={onClose} className="-ml-2 max-sm:h-11">
          <ChevronLeftIcon aria-hidden="true" />
          {messages.launch.title}
        </Button>
      ) : null}
      {place ? <span className="tabular-nums">{place}</span> : null}
      <span className="flex-1" />
      <span className="flex items-center">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={messages.turn.previous}
          title={messages.turn.previous}
          aria-disabled={previous === undefined ? true : undefined}
          onClick={() => previous !== undefined && onStep(previous)}
        >
          <ChevronUpIcon aria-hidden="true" />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={messages.turn.next}
          title={messages.turn.next}
          aria-disabled={next === undefined ? true : undefined}
          onClick={() => next !== undefined && onStep(next)}
        >
          <ChevronDownIcon aria-hidden="true" />
        </Button>
      </span>
      {back ? null : (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={messages.turn.close}
          title={messages.turn.close}
          onClick={onClose}
        >
          <XIcon aria-hidden="true" />
        </Button>
      )}
    </div>
  );
}

/** A line of a gate in a list: the title, then how it passes, its due date and a held change. */
function GateLine({
  gate,
  milestone,
  selected,
  onChoose,
  aside,
  note,
}: {
  gate: { key: string; title: string; pass: Gate['pass']; due: string | null; heldChange: boolean };
  /** The name of the gate's milestone, when it has one. */
  milestone?: string | null | undefined;
  selected: boolean;
  onChoose: (key: string) => void;
  aside?: React.ReactNode;
  /** A word for the second line, such as "No install of <connector> yet". */
  note?: string | undefined;
}) {
  const workspace = useWorkspace();
  const search: LaunchSearch = useSearch({ strict: false });
  const href = `/w/${workspace.slug}/ship/launch?${new URLSearchParams({
    ...(search.project ? { project: search.project } : {}),
    ...(search.view ? { view: search.view } : {}),
    gate: gate.key,
  }).toString()}`;
  return (
    <li className="border-b">
      <a
        href={href}
        data-gate-line={gate.key}
        aria-current={selected ? 'true' : undefined}
        onClick={(event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
          event.preventDefault();
          onChoose(gate.key);
        }}
        className="group/line grid min-h-11 min-w-0 gap-0.5 px-5 py-2.5 text-foreground transition-colors ring-inside hover:bg-muted aria-[current=true]:border-s-[3px] aria-[current=true]:border-primary aria-[current=true]:bg-selected aria-[current=true]:ps-[17px] max-sm:px-4 max-sm:aria-[current=true]:ps-[13px]"
      >
        <span className="flex min-w-0 items-baseline gap-2">
          <span
            className="min-w-0 flex-1 truncate text-line font-medium group-aria-[current=true]/line:font-semibold"
            title={gate.title}
          >
            {gate.title}
          </span>
          {aside}
        </span>
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 text-meta text-muted-foreground">
          <span className="font-mono">{gate.key}</span>
          <span>{messages.launch.passShort(gate.pass)}</span>
          {gate.due ? <span>{messages.launch.due(formatDate(gate.due))}</span> : null}
          {milestone ? <MilestoneMark name={milestone} className="max-w-full" /> : null}
          {gate.heldChange ? <HeldMark /> : null}
          {note ? <span>{note}</span> : null}
        </span>
      </a>
    </li>
  );
}

/** The gates by area, in file order (Checklist). */
function byArea(gates: readonly Gate[]): [string, Gate[]][] {
  const areas = new Map<string, Gate[]>();
  for (const gate of gates) areas.set(gate.area, [...(areas.get(gate.area) ?? []), gate]);
  return [...areas.entries()];
}

function ChecklistList({
  project,
  gates,
  live,
  milestoneOf,
  chosen,
  onChoose,
  viewer,
  names,
}: {
  project: ProjectRef;
  gates: ReturnType<typeof useQuery<{ items: Gate[] }>>;
  live: Gate[];
  /** The name of a milestone by its id, once the project's plan is read. */
  milestoneOf: (id: string | null) => string | null;
  chosen: string | undefined;
  onChoose: (key: string) => void;
  viewer: Ref;
  names: Names;
}) {
  const workspace = useWorkspace();
  const { me } = useSession();
  const demo = workspace.entry.workspace.demo;
  const can = launchAbilities(me, workspace.entry.workspace.id, project.id);
  const [making, setMaking] = useState(false);
  if (gates.isPending) return <LoadingRows rows={6} className="px-5" />;
  if (gates.isError) {
    return (
      <ErrorState
        what={messages.launch.gateWhat}
        error={gates.error}
        onRetry={() => void gates.refetch()}
        className="px-5"
      />
    );
  }
  // A person who may change gates makes one here; it waits for the repository.
  const toolbar = (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-5 pt-3 max-sm:px-4">
      <p className="min-w-0 flex-1 basis-60 text-meta text-muted-foreground">
        {demo
          ? messages.launch.demoFiles
          : can.editGates
            ? messages.launch.editTheFileOrApp
            : messages.launch.editTheFile}
      </p>
      {can.editGates ? (
        <>
          <Button variant="outline" className="max-sm:h-11" onClick={() => setMaking(true)}>
            <PlusIcon aria-hidden="true" />
            {messages.launch.newGate}
          </Button>
          <GateFormDialog
            open={making}
            onOpenChange={setMaking}
            projectKey={project.key}
            projectId={project.id}
            areas={[...new Set(live.map((gate) => gate.area))]}
          />
        </>
      ) : null}
    </div>
  );
  const waiting = <WaitingForRepository projectKey={project.key} projectId={project.id} />;
  if (live.length === 0) {
    return (
      <div className="pb-8">
        {can.editGates ? toolbar : null}
        {waiting}
        <EmptyState className="px-5" title={messages.launch.emptyGatesTitle}>
          {messages.launch.emptyGatesBody}
        </EmptyState>
      </div>
    );
  }
  return (
    <div className="pb-8">
      {toolbar}
      {waiting}
      {byArea(live).map(([area, list]) => (
        <section key={area} className="mt-3">
          <h2 className="flex items-center justify-between gap-2 border-y px-5 py-2 text-meta font-medium text-foreground-soft max-sm:px-4">
            {area}
            <span className="font-normal text-muted-foreground">{list.length}</span>
          </h2>
          <ul>
            {list.map((gate) => (
              <GateLine
                key={gate.id}
                gate={{ ...gate, heldChange: gate.heldChange !== null }}
                milestone={milestoneOf(gate.milestoneId)}
                note={
                  gate.pass === 'check' && gate.check && gate.checkInstall === null
                    ? messages.launch.noInstall(gate.check.connector)
                    : undefined
                }
                selected={chosen?.toLowerCase() === gate.key.toLowerCase()}
                onChoose={onChoose}
                aside={
                  <span className="flex shrink-0 items-center gap-2">
                    <GateStateTag state={gate.state} />
                    <HolderMark
                      holder={holderOfRef(gate.waitsOn, viewer, names)}
                      className="max-w-32 text-meta text-foreground-soft max-sm:hidden"
                    />
                  </span>
                }
              />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

// --- By hand ---------------------------------------------------------------------------

/**
 * The ordinary write of a Done or an Undo: a card's move, a gate's state, or a
 * post's Mark posted and its Undo.
 */
function runWrite(write: ByHandWrite): Promise<unknown> {
  switch (write.kind) {
    case 'card':
      return moveCard(write.id, { column: write.column });
    case 'gate':
      return setGateState(write.id, write.state);
    case 'post':
      return movePost(write.id, write.move);
  }
}

/** By hand: three groups with head rows, Done and a toast with Undo. */
export function ByHandView({
  project,
  go,
  onOpenPost,
}: {
  project: ProjectRef;
  go: Go;
  /** Opens a post in Marketing's Posts; without it the post's title is a plain link. */
  onOpenPost?: (id: string) => void;
}) {
  const workspace = useWorkspace();
  const { me } = useSession();
  const queryClient = useQueryClient();
  const phone = usePhone();
  const answer = useQuery(launchQuery(workspace.slug, project.key));
  const can = {
    ...launchAbilities(me, workspace.entry.workspace.id, project.id),
    sendPosts: reviewAbilities(me, workspace.entry.workspace.id, project.id).sendPosts,
  };
  // Items Done here leave the list at once, and come back if the write is refused.
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const done = useMutation({
    mutationFn: async (input: { item: ByHandItem; done: ByHandWrite; undo: ByHandWrite }) => {
      await runWrite(input.done);
      return input;
    },
    onMutate: ({ item }) => setGone((current) => new Set([...current, item.id])),
    onSuccess: ({ item, undo }) => {
      toast(messages.launch.doneToast(item.title), {
        duration: UNDO_MS,
        action: {
          label: messages.launch.undo,
          onClick: () => {
            runWrite(undo)
              .then(() => toast.success(messages.launch.undone))
              .catch((error: unknown) => toastFailure(errorMessage(error)))
              .finally(() => {
                setGone((current) => new Set([...current].filter((id) => id !== item.id)));
                refreshLaunch(queryClient, workspace.slug);
                void queryClient.invalidateQueries({ queryKey: keys.board(workspace.slug) });
                void queryClient.invalidateQueries({ queryKey: keys.review(workspace.slug) });
              });
          },
        },
        classNames: {
          actionButton: cn(
            'bg-transparent! font-medium! text-primary! hover:bg-muted!',
            phone && 'h-11!',
          ),
        },
      });
    },
    onError: (error, { item }) => {
      toastFailure(errorMessage(error));
      setGone((current) => new Set([...current].filter((id) => id !== item.id)));
    },
    onSettled: () => {
      refreshLaunch(queryClient, workspace.slug);
      void queryClient.invalidateQueries({ queryKey: keys.board(workspace.slug) });
      void queryClient.invalidateQueries({ queryKey: keys.review(workspace.slug) });
    },
  });

  if (answer.isPending)
    return (
      <Padded>
        <LoadingRows rows={6} />
      </Padded>
    );
  if (answer.isError) {
    return (
      <Padded>
        <ErrorState
          what={messages.launch.what}
          error={answer.error}
          onRetry={() => void answer.refetch()}
        />
      </Padded>
    );
  }
  const groups = answer.data.byHand.map((group) => ({
    ...group,
    items: group.items.filter((item) => !gone.has(item.id)),
  }));
  const count = groups.reduce((sum, group) => sum + group.items.length, 0);
  return (
    <Padded>
      {count === 0 ? (
        <EmptyState title={messages.launch.byHandEmptyTitle}>
          {messages.launch.byHandEmptyBody}
        </EmptyState>
      ) : (
        // The three groups are always drawn, an empty one with its head row.
        groups.map((group) => (
          <section key={group.group} className="mb-6" aria-labelledby={`byhand-${group.group}`}>
            <h2
              id={`byhand-${group.group}`}
              className="flex items-center justify-between border-b pb-1.5 text-line font-semibold text-foreground-soft"
            >
              {messages.launch.group(group.group)}
              <span className="text-meta font-normal text-muted-foreground">
                {group.items.length}
              </span>
            </h2>
            {group.items.length === 0 ? (
              <p className="border-b py-2 text-meta text-muted-foreground">
                {messages.launch.byHandGroupEmpty}
              </p>
            ) : (
              <ul>
                {group.items.map((item) => {
                  const writes = doneAndUndo(item, can);
                  return (
                    <li
                      key={item.id}
                      className="flex min-h-11 items-center gap-3 border-b py-2"
                      data-byhand={item.kind === 'post' ? item.id : item.key}
                    >
                      <span className="w-14 shrink-0 text-micro font-semibold tracking-[0.06em] text-muted-foreground uppercase">
                        {messages.turn.kind(item.kind)}
                      </span>
                      <span className="grid min-w-0 flex-1">
                        {item.kind === 'listing' ? (
                          <button
                            type="button"
                            className="link w-fit text-left"
                            onClick={() =>
                              go({ view: 'listings', listing: item.key, store: undefined })
                            }
                          >
                            {messages.launch.listingLeft(item.title, item.left)}
                          </button>
                        ) : item.kind === 'post' ? (
                          // A post opens in Marketing's Posts.
                          <a
                            href={`/w/${workspace.slug}/marketing/posts?${new URLSearchParams({
                              project: project.key,
                              post: item.id,
                            }).toString()}`}
                            onClick={(event) => {
                              if (!onOpenPost) return;
                              if (
                                event.metaKey ||
                                event.ctrlKey ||
                                event.shiftKey ||
                                event.button !== 0
                              )
                                return;
                              event.preventDefault();
                              onOpenPost(item.id);
                            }}
                            className="link w-fit truncate"
                            title={item.title}
                          >
                            {item.title}
                          </a>
                        ) : (
                          <span className="flex min-w-0 items-baseline gap-1.5">
                            <span className="shrink-0 font-mono text-meta text-muted-foreground">
                              {item.key}
                            </span>
                            <span className="truncate" title={item.title}>
                              {item.title}
                            </span>
                          </span>
                        )}
                        {item.kind === 'post' ? (
                          <span className="flex flex-wrap items-center gap-x-1.5 text-meta text-muted-foreground">
                            <span>{item.channel}</span>
                            {item.scheduledAt !== null || item.plannedAt !== null ? (
                              <>
                                <span aria-hidden="true">·</span>
                                <PostDateLine
                                  post={{
                                    scheduledAt: item.scheduledAt,
                                    plannedAt: item.plannedAt,
                                    plannedNote: null,
                                  }}
                                />
                              </>
                            ) : null}
                          </span>
                        ) : item.kind !== 'listing' &&
                          (item.date || (item.kind === 'card' && item.blockedBy)) ? (
                          <span className="text-meta text-muted-foreground">
                            {item.kind === 'card' && item.blockedBy
                              ? messages.launch.waitingOnBlocker(item.blockedBy)
                              : item.date
                                ? messages.launch.due(formatDate(item.date))
                                : null}
                          </span>
                        ) : null}
                      </span>
                      {writes ? (
                        <Button
                          variant="outline"
                          className="shrink-0 max-sm:h-11"
                          aria-label={messages.launch.doneLabel(item.title)}
                          onClick={() => done.mutate({ item, ...writes })}
                        >
                          {messages.launch.done}
                        </Button>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        ))
      )}
    </Padded>
  );
}

// --- Listings -------------------------------------------------------------------------

function ListingsView({
  project,
  search,
  go,
}: {
  project: ProjectRef;
  search: LaunchSearch;
  go: Go;
}) {
  const workspace = useWorkspace();
  const listings = useQuery(listingsQuery(workspace.slug, project.key));
  const wanted = search.listing?.toLowerCase();
  useEffect(() => {
    if (wanted === undefined || !listings.isSuccess) return;
    const node = document.querySelector<HTMLElement>(
      `[data-listing="${CSS.escape(search.listing ?? '')}"] h2`,
    );
    node?.scrollIntoView({ block: 'start' });
    node?.focus({ preventScroll: true });
  }, [wanted, listings.isSuccess, search.listing]);
  if (listings.isPending)
    return (
      <Padded>
        <LoadingRows rows={6} />
      </Padded>
    );
  if (listings.isError) {
    return (
      <Padded>
        <ErrorState
          what={messages.launch.listingsWhat}
          error={listings.error}
          onRetry={() => void listings.refetch()}
        />
      </Padded>
    );
  }
  const items = listings.data.items;
  const stores = [...new Set(items.map((listing) => listing.store))];
  const shown = search.store ? items.filter((listing) => listing.store === search.store) : items;
  return (
    <Padded>
      <p className="mb-4 text-meta text-muted-foreground">{messages.launch.nothingUploads}</p>
      {items.length === 0 ? (
        <EmptyState title={messages.launch.emptyListingsTitle}>
          {messages.launch.emptyListingsBody}
        </EmptyState>
      ) : (
        <>
          {stores.length > 1 ? (
            <div
              role="group"
              aria-label={messages.launch.storeSwitch}
              className="mb-6 flex flex-wrap gap-2"
            >
              {[undefined, ...stores].map((store: ListingStore | undefined) => (
                <Button
                  key={store ?? 'all'}
                  variant="outline"
                  aria-pressed={search.store === store}
                  className="max-sm:h-11"
                  onClick={() => go({ store, listing: undefined }, true)}
                >
                  {store === undefined ? messages.launch.allStores : messages.launch.store(store)}
                </Button>
              ))}
            </div>
          ) : null}
          <div className="grid gap-10">
            {shown.map((listing) => (
              <ListingView key={listing.id} listing={listing} />
            ))}
          </div>
        </>
      )}
    </Padded>
  );
}
