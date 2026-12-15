import { useInfiniteQuery, useQueries, useQuery } from '@tanstack/react-query';
import { getRouteApi, Link, useNavigate } from '@tanstack/react-router';
import {
  builtTurnKinds,
  type OthersGroup,
  type Ref,
  type TurnAnswer,
  type Turn,
  type TurnKind,
  type TurnLine,
  type StartPaneId,
} from '@turnkeel/protocol';
import { CheckIcon, ChevronDownIcon, ChevronUpIcon, TriangleAlertIcon, XIcon } from 'lucide-react';
import { Collapsible } from 'radix-ui';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type Ref as ReactRef,
} from 'react';
import { HolderMark, holderName, type Holder } from '@/components/holder-mark';
import { DueMark } from '@/components/planning-tags';
import { EmptyState, ErrorState, LoadingRows, useDocumentTitle } from '@/components/states';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Sheet, SheetContent } from '@/components/ui/sheet';
import { CardView, projectOfKey } from '@/features/card/card-view';
import { useSession, useWorkspace } from '@/features/session/session';
import { SessionRow } from '@/features/agents/session-row';
import { TestingView } from '@/features/testing/testing-view';
import { GateView, HeldMark } from '@/features/launch/gate-view';
import { ListingView } from '@/features/launch/listing-view';
import { gatesQuery, listingsQuery } from '@/lib/launch';
import { AssetView } from '@/features/review/asset-view';
import { PostBlock } from '@/features/review/post-block';
import { reviewAbilities } from '@/lib/permissions';
import { assetByKeyQuery, postByIdQuery } from '@/lib/review';
import { clockOffset, useServerNow } from '@/lib/clock';
import { cardIdQuery, cardQuery, peopleQuery, turnQuery } from '@/lib/cards';
import { formatDate, formatDateTime, formatDay } from '@/lib/dates';
import {
  groupKey,
  holderOfAny,
  holderOfFrom,
  holderOfGroup,
  holderOfRef,
  holderOfTurn,
  namesOf,
  refOfTurn,
  sameRef,
  type Names,
} from '@/lib/holders';
import { usePhone, useMediaQuery } from '@/lib/media';
import { dueText } from '@/lib/planning';
import { takeViewHeadingFocus, useSheetTitleFocus } from '@/lib/return-focus';
import { projectsQuery } from '@/lib/queries';
import { buildHolders, buildQuery, buildsQuery } from '@/lib/testing';
import { cn } from '@/lib/utils';
import { messages } from '@/messages';
import {
  indexOfItem,
  itemValue,
  kindsOf,
  lineItemValue,
  openKeyOf,
  parseItem,
  stepsBuildOf,
  withItem,
  withStart,
  type TurnSearch,
} from './search';

const route = getRouteApi('/_app/w/$ws/turn');

/** How a line is laid out. */
type LineForm = 'full' | 'compact' | 'phone';

/** The lines of a list, with every page read so far. */
const linesOf = (pages: readonly TurnAnswer[] | undefined) =>
  pages?.flatMap((page) => page.lines) ?? [];

/** How a line is written in the URL: its kind and its item's key, or its id. */
type ItemOf = (line: TurnLine) => string;

/** How a line is written in the URL, with the project's key when none is chosen. */
function itemOfLines(projectKeyOf: ((projectId: string) => string | null) | null): ItemOf {
  return (line) =>
    lineItemValue(
      line,
      projectKeyOf !== null && line.projectId !== null ? projectKeyOf(line.projectId) : null,
    );
}

const ItemOfContext = createContext<ItemOf>(itemOfLines(null));

/**
 * Your turn: what waits on the viewer across every tab,
 * then, quieter, what waits on everyone else, grouped by holder. From 1024 px up the
 * chosen line opens in a pane beside the list; below that a card opens as a sheet. The
 * project, the filter by kind and the chosen line are in the URL.
 */
export function TurnPage() {
  const search = route.useSearch();
  const workspace = useWorkspace();
  const { me } = useSession();
  const navigate = useNavigate();
  const phone = usePhone();
  const wide = useMediaQuery('(min-width: 1024px)');
  const extraWide = useMediaQuery('(min-width: 1280px)');
  const form: LineForm = phone ? 'phone' : wide && !extraWide ? 'compact' : 'full';
  const viewer: Ref = useMemo(() => ({ kind: 'user', id: me.user.id }), [me.user.id]);
  const project = search.project ?? null;
  const kinds = kindsOf(search.kind);

  const mine = useInfiniteQuery(turnQuery(workspace.slug, { project, list: 'mine', kind: kinds }));
  const others = useInfiniteQuery(
    turnQuery(workspace.slug, { project, list: 'others', kind: kinds }),
  );
  const people = useQuery(peopleQuery(workspace.slug, null));
  const names = namesOf(people.data);

  // Waiting on others is read to its end, because its headings count their rows.
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = others;
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  // A card that waits until a date returns to its owner with nothing written: read again
  // once the server's date ends, and when the browser tab is shown again.
  const endsAt = mine.data?.pages[0]?.todayEndsAt;
  // The server's date ends by the server's clock, which the answer carries (`now`).
  const offset = clockOffset(mine.data?.pages[0]?.now, mine.dataUpdatedAt);
  const refetchMine = mine.refetch;
  const refetchOthers = others.refetch;
  useEffect(() => {
    if (!endsAt) return;
    const wait = new Date(endsAt).getTime() - (Date.now() + offset) + 1000;
    if (wait <= 0 || wait > 2 ** 31 - 1) return;
    const timer = setTimeout(() => {
      void refetchMine();
      void refetchOthers();
    }, wait);
    return () => clearTimeout(timer);
  }, [endsAt, offset, refetchMine, refetchOthers]);

  const mineLines = linesOf(mine.data?.pages);
  const othersLines = linesOf(others.data?.pages);
  const projects = useQuery(projectsQuery(workspace.slug));
  const lineItem = useMemo(() => {
    if (project !== null) return itemOfLines(null);
    const keyById = new Map((projects.data ?? []).map((one) => [one.id, one.key]));
    return itemOfLines((projectId) => keyById.get(projectId) ?? null);
  }, [project, projects.data]);
  const item = search.item ? parseItem(search.item) : null;
  const itemKey = item ? itemValue(item) : null;

  // Where the open item came from, so Previous and Next follow that list. It
  // is kept from render to render: an item whose line leaves the list keeps its place.
  const mineIndex = indexOfItem(mineLines, itemKey, lineItem);
  // A line is open in one list only: the viewer's own first.
  const othersIndex = mineIndex !== -1 ? -1 : indexOfItem(othersLines, itemKey, lineItem);
  const [kept, setKept] = useState<{ item: string; list: 'mine' | 'others'; index: number } | null>(
    null,
  );
  let source = kept;
  if (itemKey === null) source = null;
  else if (mineIndex !== -1) {
    if (kept?.item !== itemKey || kept.list !== 'mine' || kept.index !== mineIndex) {
      source = { item: itemKey, list: 'mine', index: mineIndex };
    }
  } else if (othersIndex !== -1 && kept?.item !== itemKey) {
    source = { item: itemKey, list: 'others', index: othersIndex };
  } else if (kept?.item !== itemKey) source = null;
  if (source !== kept) setKept(source);

  const open = (value: string | undefined, replace = false) =>
    navigate({
      to: '/w/$ws/turn',
      params: { ws: workspace.slug },
      search: (previous: TurnSearch) => withItem(previous, value),
      replace,
    });

  // The card's id: from its line when there is one, else looked up by its key.
  const line = mineLines[mineIndex] ?? othersLines[othersIndex];
  const lookup = useQuery({
    ...cardIdQuery(workspace.slug, item?.id ?? ''),
    enabled: item?.kind === 'card' && line === undefined && mine.isSuccess && others.isSuccess,
  });
  const cardId =
    item?.kind !== 'card' ? null : (line?.ref.id ?? (lookup.isSuccess ? lookup.data : undefined));
  // A build's id: from its line, else looked up by its key among the project's builds,
  // archived ones included, as a link opens an item all the same.
  const named = item?.kind === 'steps' ? buildSearchOf(item.id, project) : null;
  const buildLookup = useQuery({
    ...buildsQuery(workspace.slug, named?.project ?? '', { archived: true }),
    enabled: named !== null && named.project !== undefined && line === undefined,
  });
  const buildId =
    item?.kind !== 'steps'
      ? null
      : line?.kind === 'steps'
        ? line.ref.id
        : named?.project === undefined || buildLookup.isError
          ? null
          : buildLookup.isSuccess
            ? (buildLookup.data.items.find(
                (build) => build.key.toLowerCase() === named.build.toLowerCase(),
              )?.id ?? null)
            : undefined;

  // An inbox item's project, for Open in Inbox: from its line, else from the item itself.
  const inboxItem = useQuery({
    ...inboxItemQuery(workspace.slug, item?.id ?? ''),
    enabled: item?.kind === 'inbox' && line === undefined,
    retry: false,
  });

  // What was New for the viewer on the open line when it was opened: the line keeps it
  // while the item stays open, as the pane keeps its labels.
  const openNew =
    line !== undefined && mineIndex !== -1 && 'newForYou' in line.context
      ? line.context.newForYou
      : null;
  const [heldNew, setHeldNew] = useState<{ item: string; count: number } | null>(null);
  if (itemKey === null) {
    if (heldNew !== null) setHeldNew(null);
  } else if (heldNew?.item !== itemKey && openNew !== null) {
    setHeldNew({ item: itemKey, count: openNew });
  }

  const listRef = useRef<HTMLElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const focusPane = useRef(false);
  const paneRef = useRef<HTMLElement>(null);
  // Focus moves to the item's title in the pane when a line is opened, and to the pane,
  // which is busy, while the item loads. The title appears late, so it
  // takes the focus itself when it mounts.
  const paneTitleRef = useCallback((node: HTMLHeadingElement | null) => {
    if (!node || !focusPane.current) return;
    focusPane.current = false;
    node.focus({ preventScroll: true });
  }, []);
  const titleId = useId();
  const sheetFocus = useSheetTitleFocus(titleId);

  // However the item or the step closes, by Close, Escape or the browser's Back, focus
  // goes back to the line or the step that was open, or the list's heading.
  const openKey = openKeyOf(itemKey, startStep);
  useEffect(() => {
    const was = openBefore.current;
    openBefore.current = openKey;
    if (was === null || openKey !== null) return;
    const frame = requestAnimationFrame(() => {
      const back = document.querySelector<HTMLElement>(`[data-item="${CSS.escape(was)}"]`);
      (back ?? headingRef.current)?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [openKey]);

  const closeItem = () => void open(undefined);

  // A line is a plain link: the router would mark the open one as the page, and it is
  // the open line, which carries `aria-current="true"`.
  const hrefOf = (value: string) => {
    const query = new URLSearchParams();
    if (search.project) query.set('project', search.project);
    if (search.kind) query.set('kind', search.kind);
    query.set('item', value);
    return `/w/${workspace.slug}/turn?${query.toString()}`;
  };

  const choose = (value: string) => {
    focusPane.current = wide;
    void open(value).then(() => {
      if (focusPane.current) paneRef.current?.focus({ preventScroll: true });
    });
  };

  const firstPending = usePendingFirstLines(project).length > 0;
  const counts = mine.data?.pages[0]?.counts;
  const total = mine.data?.pages[0]?.total;
  useDocumentTitle([messages.turn.title, project]);

  const list = (
    <ItemOfContext value={lineItem}>
      <section
        ref={listRef}
        aria-labelledby="turn-heading"
        className={cn(
          'min-w-0',
          wide &&
            'relative h-[calc(100dvh-var(--shell-height)-var(--intro-height))] overflow-y-auto border-r [@media(max-height:479.98px)]:h-auto',
        )}
      >
        <ListHead
          headingRef={headingRef}
          // Under the first lines, "0 lines wait on you" would say the opposite of the list.
          count={firstPending && counts?.yourTurn === 0 ? undefined : counts?.yourTurn}
          shown={kinds === null ? undefined : total}
          kinds={kinds}
          phone={phone}
          onKinds={(next) =>
            void navigate({
              to: '/w/$ws/turn',
              params: { ws: workspace.slug },
              search: (previous: TurnSearch) => ({
                ...previous,
                kind: next === null ? undefined : next.join(','),
              }),
              replace: true,
            })
          }
        />
        {workspace.abilities.onlyTester ? null : (
          <FirstLines
            project={project}
            chosen={startStep}
            hrefOf={hrefOfStart}
            onChoose={chooseStart}
          />
        )}
        {workspace.abilities.onlyTester ? null : (
          <StartBlock
            project={project}
            chosen={startStep}
            hrefOf={hrefOfStart}
            onChoose={chooseStart}
            phone={phone}
          />
        )}
        {mine.isPending ? (
          <LoadingRows rows={6} row={<LineSkeleton />} />
        ) : mine.isError ? (
          <ErrorState
            what={messages.turn.what}
            error={mine.error}
            onRetry={() => void mine.refetch()}
            className="px-5"
          />
        ) : mineLines.length === 0 ? (
          // The first lines are what waits on the person now: no "nothing" under them.
          firstPending ? null : othersLines.length === 0 && others.isSuccess ? (
            <EmptyState
              className="px-5"
              title={messages.turn.emptyTitle}
              action={
                <Button variant="outline" asChild>
                  <Link
                    to="/w/$ws/board"
                    params={{ ws: workspace.slug }}
                    search={{ project: project ?? undefined }}
                  >
                    {messages.turn.openBoard}
                  </Link>
                </Button>
              }
            >
              {messages.turn.startBody}
            </EmptyState>
          ) : (
            <EmptyState className="px-5" title={messages.turn.emptyTitle}>
              {messages.turn.emptyBody}
            </EmptyState>
          )
        ) : (
          <>
            <ul aria-label={messages.turn.title}>
              {mineLines.map((entry, index) => (
                <ListLine
                  key={lineItem(entry)}
                  line={entry}
                  form={form}
                  viewer={viewer}
                  names={names}
                  onChoose={choose}
                  href={hrefOf}
                  selected={index === mineIndex}
                  heldNew={index === mineIndex && heldNew?.item === itemKey ? heldNew.count : null}
                />
              ))}
            </ul>
            {mine.hasNextPage ? (
              <div className="px-5 py-3">
                <Button
                  variant="outline"
                  pending={mine.isFetchingNextPage}
                  onClick={() => {
                    const before = mineLines.length;
                    void mine
                      .fetchNextPage()
                      .then(() =>
                        requestAnimationFrame(() =>
                          listRef.current
                            ?.querySelectorAll<HTMLElement>('ul a[data-item]')
                            [before]?.focus(),
                        ),
                      );
                  }}
                >
                  {messages.turn.showMore}
                </Button>
              </div>
            ) : null}
          </>
        )}
        <WaitingOnOthers
          query={others}
          lines={othersLines}
          viewer={viewer}
          names={names}
          phone={phone}
          compact={form === 'compact'}
          onChoose={choose}
          href={hrefOf}
          openIndex={othersIndex}
          keyOf={(id) =>
            [...mineLines, ...othersLines].find((other) => other.ref.id === id)?.ref.key ?? null
          }
        />
      </section>
    </ItemOfContext>
  );

  const place =
    source?.list === 'mine' && total !== undefined && mineIndex !== -1
      ? { kind: 'mine' as const, index: mineIndex, total }
      : source?.list === 'others' && line?.group
        ? { kind: 'others' as const, group: line.group }
        : null;
  // Previous and Next follow the list the item was opened from. When its line has left
  // the list they move from the place it had.
  const sourceList = source?.list === 'others' ? othersLines : mineLines;
  const at = source ? (source.list === 'mine' ? mineIndex : othersIndex) : -1;
  const keptIndex = source?.index ?? -1;
  const previous =
    at !== -1 ? sourceList[at - 1] : keptIndex > 0 ? sourceList[keptIndex - 1] : undefined;
  const next =
    at !== -1 ? sourceList[at + 1] : keptIndex !== -1 ? sourceList[keptIndex] : undefined;
  const [announce, setAnnounce] = useState('');
  const step = (target: TurnLine | undefined) => {
    if (!target) return;
    void open(lineItem(target), true);
    const index = sourceList.indexOf(target);
    const where =
      source?.list === 'mine' && total !== undefined
        ? messages.turn.place(index + 1, total)
        : messages.turn.others;
    setAnnounce(
      messages.turn.moved(messages.turn.kind(target.kind), lineTitle(target, names), where),
    );
  };

  const hostItems: HostItemsProps = {
    place,
    viewer,
    names,
    openIn:
      item && (item.kind === 'gate' || item.kind === 'listing')
        ? { tab: 'launch', key: item.id, project, kind: item.kind }
        : item && (item.kind === 'asset' || item.kind === 'post')
          ? {
              tab: 'review',
              key: item.id,
              project:
                project ??
                (line?.projectId
                  ? ((projects.data ?? []).find((one) => one.id === line.projectId)?.key ?? null)
                  : null),
              kind: item.kind,
            }
          : item?.kind === 'decision'
            ? { tab: 'decisions', key: item.id }
            : item?.kind === 'routine'
              ? { tab: 'routines', key: item.id }
              : item?.kind === 'release'
                ? { tab: 'releases', key: item.id, project: keyOfProject(line?.projectId) }
                : item?.kind === 'epic'
                  ? { tab: 'epics', key: item.id, project }
                  : item?.kind === 'inbox'
                    ? {
                        tab: 'inbox',
                        key: item.id,
                        project: keyOfProject(line?.projectId ?? inboxItem.data?.projectId),
                      }
                    : item && line
                      ? { tab: line.tab, key: item.id, project }
                      : item?.kind === 'card'
                        ? { tab: 'board', key: item.id }
                        : // Not on the pane that says there is nothing at this address.
                          item?.kind === 'steps' && buildId !== null
                          ? { tab: 'testing', key: item.id, project }
                          : null,
    previous,
    next,
    onStep: step,
  };
  const wasMine = source?.list === 'mine';
  const paneBody =
    item === null && firstPane !== null ? (
      <FirstLinePane
        key={firstPane}
        id={firstPane}
        project={project}
        titleId={titleId}
        titleRef={wide ? paneTitleRef : sheetFocus.titleRef}
        onClose={() => void openStart(undefined)}
        closable={wide}
      />
    ) : item === null && stepPane !== null ? (
      <StartStepPane
        key={stepPane}
        id={stepPane}
        project={project}
        titleId={titleId}
        titleRef={wide ? paneTitleRef : sheetFocus.titleRef}
        onClose={() => void openStart(undefined)}
        onNext={(next) => chooseStart(next, true)}
        closable={wide}
      />
    ) : item === null ? (
      <p className="text-muted-foreground">{messages.turn.chooseLine}</p>
    ) : item.kind === 'session' ? (
      <>
        {wasMine && mineIndex === -1 ? (
          <SessionNowWith id={item.id} others={othersLines} viewer={viewer} names={names} />
        ) : null}
        <SessionPane id={item.id} names={names} />
      </>
    ) : item.kind === 'gate' || item.kind === 'listing' ? (
      <LaunchPane
        key={itemKey ?? ''}
        kind={item.kind}
        id={item.id}
        project={project}
        projectKeyOf={(projectId) =>
          (projects.data ?? []).find((one) => one.id === projectId)?.key ?? null
        }
        line={line}
        showNow={wasMine && mineIndex === -1}
        viewer={viewer}
        names={names}
        titleId={titleId}
        titleRef={wide ? paneTitleRef : sheetFocus.titleRef}
      />
    ) : item.kind === 'asset' || item.kind === 'post' ? (
      <ReviewPane
        key={itemKey ?? ''}
        kind={item.kind}
        id={item.id}
        project={project}
        projectKeyOf={(projectId) =>
          (projects.data ?? []).find((one) => one.id === projectId)?.key ?? null
        }
        line={line}
        showNow={wasMine && mineIndex === -1}
        viewer={viewer}
        names={names}
        titleId={titleId}
        titleRef={wide ? paneTitleRef : sheetFocus.titleRef}
        onArchived={closeItem}
      />
    ) : item.kind === 'decision' ? (
      <DecisionPane
        key={itemKey ?? ''}
        id={item.id}
        showNow={wasMine && mineIndex === -1}
        viewer={viewer}
        names={names}
        titleId={titleId}
        titleRef={wide ? paneTitleRef : sheetFocus.titleRef}
      />
    ) : item.kind === 'spend' ? (
      // A spend its token's cap refused: the line holds all the pane shows.
      <SpendPane
        key={itemKey ?? ''}
        line={line}
        names={names}
        titleId={titleId}
        titleRef={wide ? paneTitleRef : sheetFocus.titleRef}
      />
    ) : item.kind === 'renewal' ? (
      // A cost that renews soon: the line holds what the pane shows.
      <RenewalPane
        key={itemKey ?? ''}
        line={line}
        projectKey={keyOfProject(line?.projectId) ?? project ?? null}
        titleId={titleId}
        titleRef={wide ? paneTitleRef : sheetFocus.titleRef}
      />
    ) : item.kind === 'receipt' ? (
      // A receipt an agent suggested from a mail, read from the project's Money.
      <ReceiptPane
        key={itemKey ?? ''}
        line={line}
        projectKey={keyOfProject(line?.projectId) ?? project ?? null}
        names={names}
        titleId={titleId}
        titleRef={wide ? paneTitleRef : sheetFocus.titleRef}
      />
    ) : item.kind === 'routine' ? (
      // A run of a routine: its result, read from the run itself.
      <RoutinePane
        key={itemKey ?? ''}
        id={item.id}
        projectKey={keyOfProject(line?.projectId) ?? project ?? null}
        names={names}
        titleId={titleId}
        titleRef={wide ? paneTitleRef : sheetFocus.titleRef}
      />
    ) : item.kind === 'release' ? (
      // A release the store approved: the release itself, with its lanes.
      <ReleaseLinePane
        key={itemKey ?? ''}
        id={item.id}
        line={line}
        titleId={titleId}
        titleRef={wide ? paneTitleRef : sheetFocus.titleRef}
      />
    ) : item.kind === 'epic' ? (
      // A proposed epic: the epic as the Epics page shows it, with Accept and Drop.
      <EpicLinePane
        key={itemKey ?? ''}
        id={item.id}
        project={project}
        showNow={wasMine && mineIndex === -1}
        nowWith={(holder) => <NowWithTurn holder={holder} viewer={viewer} names={names} />}
        viewer={viewer}
        names={names}
        titleId={titleId}
        titleRef={wide ? paneTitleRef : sheetFocus.titleRef}
      />
    ) : item.kind === 'inbox' ? (
      <InboxPane
        key={itemKey ?? ''}
        id={item.id}
        projectKeyOf={keyOfProject}
        showNow={wasMine && mineIndex === -1}
        viewer={viewer}
        names={names}
        titleId={titleId}
        titleRef={wide ? paneTitleRef : sheetFocus.titleRef}
      />
    ) : item.kind === 'steps' ? (
      buildId === undefined ? (
        <LoadingRows rows={3} />
      ) : buildId === null ? (
        <p className="text-muted-foreground">{messages.turn.nothingAtAddress}</p>
      ) : (
        <>
          {wasMine && mineIndex === -1 ? (
            <StepsNowWith buildId={buildId} viewer={viewer} names={names} />
          ) : null}
          <StepsPane
            key={item.id}
            buildId={buildId}
            titleId={titleId}
            titleRef={wide ? paneTitleRef : sheetFocus.titleRef}
            onArchived={closeItem}
          />
        </>
      )
    ) : cardId === undefined ? (
      <LoadingRows rows={3} />
    ) : cardId === null ? (
      <p className="text-muted-foreground">{messages.turn.nothingAtAddress}</p>
    ) : (
      <>
        {wasMine && mineIndex === -1 ? (
          <NowWith cardId={cardId} viewer={viewer} names={names} />
        ) : null}
        <CardView
          key={cardId}
          cardId={cardId}
          titleId={titleId}
          titleRef={wide ? paneTitleRef : sheetFocus.titleRef}
          onArchived={closeItem}
        />
      </>
    );

  if (wide) {
    return (
      <div
        className={cn(
          'grid min-h-0 flex-1',
          extraWide ? 'grid-cols-[512px_minmax(0,1fr)]' : 'grid-cols-[360px_minmax(0,1fr)]',
        )}
      >
        {list}
        <DemoTokenDialog />
        <section
          aria-labelledby={
            cardId || startStep !== null || (item !== null && titledKinds.has(item.kind))
              ? titleId
              : undefined
          }
          aria-label={
            cardId || startStep !== null || (item !== null && titledKinds.has(item.kind))
              ? undefined
              : messages.turn.openItem
          }
          aria-busy={
            item !== null && item.kind === 'card' && cardId === undefined ? true : undefined
          }
          ref={paneRef}
          tabIndex={-1}
          className="relative h-[calc(100dvh-var(--shell-height)-var(--intro-height))] min-w-0 overflow-y-auto focus-visible:outline-none [@media(max-height:479.98px)]:h-auto"
          onKeyDown={(event) => {
            if (event.key !== 'Escape' || (item === null && startStep === null)) return;
            const target = event.target as HTMLElement;
            if (target.closest('input, textarea, select, [role="menu"], [role="dialog"]')) return;
            if (item === null) void openStart(undefined);
            else closeItem();
          }}
        >
          {item !== null ? <HostBar {...hostItems} onClose={closeItem} /> : null}
          <div className="px-8 pt-5 pb-12">{paneBody}</div>
          <p className="sr-only" role="status" aria-live="polite">
            {announce}
          </p>
        </section>
      </div>
    );
  }

  return (
    <div className="min-w-0">
      {list}
      <DemoTokenDialog />
      <Sheet
        open={item !== null || startStep !== null}
        onOpenChange={(value) =>
          value ? undefined : item === null ? void openStart(undefined) : closeItem()
        }
      >
        <SheetContent
          side={phone ? 'bottom' : 'right'}
          title={
            item?.id ??
            (startStep !== null ? messages.onboarding.startTitle : messages.turn.openItem)
          }
          className={phone ? 'h-[85dvh]' : undefined}
          // Previous line and Next line are a line's; a step has Next step.
          bar={item !== null ? <HostItems {...hostItems} /> : undefined}
          onOpenAutoFocus={sheetFocus.onOpenAutoFocus}
        >
          <div className="px-4 pt-4 pb-10">{paneBody}</div>
          <p className="sr-only" role="status" aria-live="polite">
            {announce}
          </p>
        </SheetContent>
      </Sheet>
    </div>
  );
}

// --- The head --------------------------------------------------------------------------

function ListHead({
  headingRef,
  count,
  shown,
  kinds,
  phone,
  onKinds,
}: {
  headingRef: React.RefObject<HTMLHeadingElement | null>;
  count: number | undefined;
  shown: number | undefined;
  kinds: TurnKind[] | null;
  phone: boolean;
  onKinds: (kinds: TurnKind[] | null) => void;
}) {
  const ref = useCallback(
    (node: HTMLHeadingElement | null) => {
      headingRef.current = node;
      if (node) takeViewHeadingFocus(node);
    },
    [headingRef],
  );
  const label = kinds === null ? messages.turn.allKinds : messages.turn.kindsChosen(kinds);
  const toggle = (kind: TurnKind, on: boolean) => {
    const current = new Set(kinds ?? []);
    if (on) current.add(kind);
    else current.delete(kind);
    const next = builtTurnKinds.filter((candidate) => current.has(candidate));
    onKinds(next.length === 0 ? null : next);
  };
  return (
    <div className="flex items-start justify-between gap-3 border-b px-5 pt-5 pb-3.5 max-sm:px-4">
      <div className={cn('min-w-0', phone && 'flex items-baseline gap-2')}>
        <h1
          id="turn-heading"
          ref={ref}
          tabIndex={-1}
          className="text-title focus-visible:outline-none"
        >
          {messages.turn.title}
        </h1>
        {count !== undefined ? (
          <p className="text-meta text-muted-foreground tabular-nums">
            {shown !== undefined
              ? messages.turn.countFiltered(shown, count)
              : messages.turn.count(count)}
          </p>
        ) : null}
      </div>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="outline"
            aria-label={messages.turn.filterLabel(label)}
            aria-pressed={kinds !== null}
          >
            {kinds !== null ? <CheckIcon aria-hidden="true" /> : null}
            {label}
            <ChevronDownIcon aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-52">
          {builtTurnKinds.map((kind) => (
            <DropdownMenuCheckboxItem
              key={kind}
              checked={kinds?.includes(kind) ?? false}
              onCheckedChange={(on) => toggle(kind, on === true)}
              onSelect={(event) => event.preventDefault()}
            >
              {messages.turn.kindInFilter(kind)}
            </DropdownMenuCheckboxItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

function LineSkeleton() {
  return (
    <div className="grid gap-1.5 px-5 py-2.5">
      <div className="h-[22px] w-2/3 rounded-lg bg-muted" />
      <div className="h-5 w-1/2 rounded-lg bg-muted" />
    </div>
  );
}

// --- A line ------------------------------------------------------------------------------

const kindLabel =
  'text-micro font-semibold tracking-[0.06em] uppercase text-muted-foreground group-aria-[current=true]/line:text-primary';

export function ListLine({
  line,
  form,
  viewer,
  names,
  onChoose,
  href,
  selected,
  heldNew = null,
}: {
  line: TurnLine;
  form: LineForm;
  viewer: Ref;
  names: Names;
  onChoose: (item: string) => void;
  /** The address of a line, as the router writes it. */
  href: (item: string) => string;
  selected: boolean;
  /** For the open line: what was New when it was opened, kept until it closes. */
  heldNew?: number | null;
}) {
  const lineItem = useContext(ItemOfContext);
  const item = lineItem(line);
  const from = holderOfFrom(line.from, viewer, names);
  // A card with no status line says so in quiet text. A session shows
  // what it needs when it needs you, otherwise its status line, and what it is linked to.
  const context = contextOf(line, heldNew, names);
  const titleText = lineTitle(line, names);
  // A session's tool follows its agent's name.
  const tool = 'tool' in line.context ? messages.agents.toolName(line.context.tool) : null;
  const date = (
    <time
      dateTime={line.at}
      title={formatDateTime(line.at)}
      className="shrink-0 text-small text-muted-foreground tabular-nums"
    >
      {formatDay(line.at)}
    </time>
  );
  const title = (
    <span className="flex min-w-0 items-baseline gap-1.5">
      {line.ref.key ? (
        <span className="shrink-0 font-mono text-meta text-muted-foreground group-aria-[current=true]/line:text-foreground-soft">
          {line.ref.key}
        </span>
      ) : null}
      <span
        className={cn(
          'truncate font-medium group-aria-[current=true]/line:font-semibold',
          form === 'compact' ? 'text-body leading-5' : 'text-line',
        )}
        title={titleText}
      >
        {titleText}
      </span>
    </span>
  );
  // A block, so that it is cut with an ellipsis at the column's edge: a status line of
  // one long word must not widen the line.
  const held = 'heldChange' in line.context ? line.context.heldChange : null;
  // An asset's fixed label ("Changed since Sam approved", "Needs changes") is drawn in the
  // Needs changes colour with its icon.
  const label = assetLabelOf(line, viewer, names);
  // A card with a due date starts its context with it, or with the Overdue tag; nothing
  // else of planning is drawn in a line.
  const due =
    'dueOn' in line.context && line.context.dueOn !== null
      ? { dueOn: line.context.dueOn, overdue: line.context.overdue }
      : null;
  const second = (
    <span
      className="block min-w-0 truncate text-meta text-muted-foreground group-aria-[current=true]/line:text-foreground-soft"
      title={[due ? dueText(due.dueOn, due.overdue) : null, label, context]
        .filter(Boolean)
        .join(' · ')}
    >
      {due ? (
        <>
          {due.overdue ? (
            <DueMark dueOn={due.dueOn} overdue className="align-[-2px] font-medium" />
          ) : (
            <span data-slot="due">{dueText(due.dueOn, false)}</span>
          )}
          {' · '}
        </>
      ) : null}
      {held ? (
        // A held change: "A change from the repository waits to be confirmed", then after a
        // colon what it would change, in the Needs changes colour.
        <>
          <HeldMark className="align-[-2px]" />
          <span className="text-state-changes">
            : {messages.launch.heldShort(held.pass, held.remove)}
          </span>
          {' · '}
        </>
      ) : null}
      {label ? (
        <>
          <span className="inline-flex items-center gap-1 align-[-2px] text-state-changes">
            <TriangleAlertIcon aria-hidden="true" className="size-3.5 shrink-0" />
            {label}
          </span>
          {context !== '' ? ' · ' : null}
        </>
      ) : null}
      {context}
    </span>
  );
  // An inbox item an agent added names that agent: "added by".
  const addedBy = line.kind === 'inbox' && 'id' in line.from && line.from.kind === 'agent';
  const who = (
    <span className="flex min-w-0 items-center gap-1.5 text-meta">
      {form === 'full' || addedBy ? (
        <span className="text-small text-muted-foreground">
          {addedBy ? messages.turn.addedBy : messages.turn.from}
        </span>
      ) : (
        <span className="sr-only">{messages.turn.fromHidden}</span>
      )}
      <HolderMark
        holder={from}
        // A sender's name is outside text of any length: it is cut, so the title keeps its room.
        className={cn('text-foreground-soft', from.kind === 'outside' && 'max-w-40')}
      />
      {tool !== null ? (
        <span className="shrink-0 text-small text-muted-foreground">{tool}</span>
      ) : null}
    </span>
  );
  return (
    <li className="border-b">
      <a
        href={href(item)}
        data-item={item}
        aria-current={selected ? 'true' : undefined}
        onClick={(event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
          event.preventDefault();
          onChoose(item);
        }}
        className={cn(
          'group/line grid min-w-0 gap-x-3 gap-y-0.5 py-2.5 text-foreground transition-colors ring-inside hover:bg-muted',
          'aria-[current=true]:border-s-[3px] aria-[current=true]:border-primary aria-[current=true]:bg-selected',
          form === 'full' &&
            "grid-cols-[64px_minmax(0,1fr)_auto] px-5 [grid-template-areas:'kind_title_who''kind_context_when'] aria-[current=true]:ps-[17px]",
          form === 'compact' &&
            "grid-cols-[minmax(0,1fr)_auto] px-4 [grid-template-areas:'kind_who''title_title''context_context'] aria-[current=true]:ps-[13px]",
          form === 'phone' &&
            "min-h-11 grid-cols-[minmax(0,1fr)_auto] px-4 [grid-template-areas:'title_kind''who_who''context_context'] aria-[current=true]:ps-[13px]",
        )}
      >
        <span
          className={cn(
            kindLabel,
            '[grid-area:kind]',
            form === 'full' && 'pt-1',
            form === 'phone' && 'self-center',
          )}
        >
          {messages.turn.kind(line.kind)}
        </span>
        <span className="min-w-0 [grid-area:title]">{title}</span>
        <span className="min-w-0 [grid-area:context]">{second}</span>
        {form === 'full' ? (
          <>
            <span className="justify-self-end [grid-area:who]">{who}</span>
            <span className="justify-self-end [grid-area:when]">{date}</span>
          </>
        ) : (
          <span
            className={cn(
              'flex min-w-0 items-center gap-2 [grid-area:who]',
              form === 'compact' && 'justify-self-end',
            )}
          >
            {who}
            {date}
          </span>
        )}
      </a>
    </li>
  );
}

/**
 * A Session line in the pane: the session's row of the Agents tab in full,
 * with Dismiss, read from the same list the tab reads.
 */
function SessionPane({ id, names }: { id: string; names: Names }) {
  const workspace = useWorkspace();
  const sessions = useInfiniteQuery(sessionsQuery(workspace.slug));
  const now = useServerNow(sessions.data?.pages.at(-1)?.now, sessions.dataUpdatedAt);
  const session = sessionsOf(sessions.data?.pages).find(
    (one) => one.id.toLowerCase() === id.toLowerCase(),
  );
  // The list pages; a session that is not on the pages read so far may be on the next.
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = sessions;
  const lookFurther = !session && sessions.isSuccess && hasNextPage;
  useEffect(() => {
    if (lookFurther && !isFetchingNextPage) void fetchNextPage();
  }, [lookFurther, isFetchingNextPage, fetchNextPage]);
  if (sessions.isPending || lookFurther) return <LoadingRows rows={3} />;
  if (sessions.isError) {
    return (
      <ErrorState
        what={messages.agents.what}
        error={sessions.error}
        onRetry={() => void sessions.refetch()}
      />
    );
  }
  if (!session) return <p className="text-muted-foreground">{messages.turn.nothingAtAddress}</p>;
  return (
    <SessionRow
      session={session}
      agentName={names.agent(session.agentId) ?? messages.holder.anAgent}
      now={now}
      heading="h2"
    />
  );
}

/**
 * The one line of context of a line (the Context column). `heldNew` is what
 * was New on an open Steps line when it was opened.
 */
function contextOf(line: TurnLine, heldNew: number | null = null, names?: Names): string {
  const { context } = line;
  // Routine: the result once done, else its agent and when it is due.
  if ('routine' in context) {
    return routineLineWords(
      context.routine,
      names?.agent(context.routine.agentId) ?? messages.holder.anAgent,
    );
  }
  if ('statusLine' in context) return context.statusLine ?? messages.turn.noStatusLine;
  // Decision: the person's words, in quotes, on one line.
  if ('words' in context) return messages.decisions.quoted(oneLine(context.words));
  // Inbox item: the source, and the text on one line. An item an agent
  // added by hand says "Added by" that agent once, beside its name, so its line holds
  // the text alone.
  if ('rating' in context) {
    const byAgent = 'id' in line.from && line.from.kind === 'agent';
    if (byAgent && context.source === 'manual') return oneLine(context.text);
    return `${sourceOf(context, byAgent)} · ${oneLine(context.text)}`;
  }
  if ('needs' in context) {
    const said = context.needs ?? context.line;
    return context.linked ? `${said} · ${context.linked.key}` : said;
  }
  // Steps: how far the viewer is, and what is New for them.
  if ('toTest' in context) {
    return messages.turn.stepsContext(
      context.done,
      context.of,
      Math.max(context.newForYou, heldNew ?? 0),
    );
  }
  // Gate: the area, how it passes, its due date and "By hand".
  if ('area' in context) {
    return [
      context.area,
      messages.launch.pass(context.pass),
      context.due ? messages.launch.due(formatDate(context.due)) : null,
      context.byHand ? messages.launch.byHand : null,
    ]
      .filter(Boolean)
      .join(' · ');
  }
  // Listing: the store.
  if ('store' in context) return messages.launch.store(context.store);
  // Post: the channel, the date line of 5.5, and what is asked.
  if ('channel' in context) {
    return [
      context.channel,
      postDateText(context),
      context.ask ? messages.review.ask(context.ask) : null,
    ]
      .filter(Boolean)
      .join(' · ');
  }
  // Spend: the amount asked, and what the token committed of its cap this month.
  if ('spend' in context) {
    const { spend } = context;
    return messages.spend.context(
      formatAmount(spend.amount, spend.currency),
      formatAmount(spend.spentBefore, spend.currency),
      formatAmount(spend.cap, spend.currency),
      spend.attempts,
    );
  }
  // Renewal: what it costs, and when it renews.
  if ('renewal' in context) {
    const { renewal } = context;
    return messages.renewal.context(
      messages.renewal.every(formatAmount(renewal.amount, renewal.currency), renewal.period),
      formatDate(renewal.renewsOn),
      renewal.renewsOn < new Date().toISOString().slice(0, 10),
    );
  }
  // Epic: the first line of its why.
  if ('epic' in context) return context.epic.why ?? '';
  // Release: the stores that approved it, each with the version it releases.
  if ('release' in context) {
    return messages.releaseLine.context(
      context.release.approved
        .map((lane) =>
          messages.releaseLine.lane(
            laneName({ store: lane.store, component: lane.component }),
            lane.version,
          ),
        )
        .join(', '),
    );
  }
  // Suggested receipt: what it costs, when it was paid, and whether it may be there.
  if ('receipt' in context) {
    const { receipt } = context;
    return messages.receipt.context(
      formatAmount(receipt.amount, receipt.currency),
      formatDate(receipt.paidOn),
      receipt.duplicate,
    );
  }
  // Asset: the proposer's note, when its line has no label.
  if ('decidedBy' in context) {
    return context.status === 'waiting' && context.decidedBy === null ? (context.note ?? '') : '';
  }
  return '';
}

/** A post's date line as words, for the one line of context. */
function postDateText(post: {
  scheduledAt: string | null;
  plannedAt: string | null;
  plannedNote: string | null;
}): string {
  const date = post.scheduledAt
    ? formatDateTime(post.scheduledAt)
    : post.plannedAt
      ? `${formatDate(post.plannedAt)} ${messages.review.projected}`
      : messages.review.noDate;
  return post.plannedNote ? `${date} ${post.plannedNote}` : date;
}

/**
 * The fixed label of an Asset line: "Needs changes" while it waits on its
 * proposer; "Changed since … approved" or "Redone since …'s note" once it changed after a
 * decision. Null when the line shows the proposer's note.
 */
function assetLabelOf(line: TurnLine, viewer: Ref, names: Names): string | null {
  const { context } = line;
  if (!('decidedBy' in context)) return null;
  if (context.status === 'changes') return messages.review.needsChanges;
  if (context.decidedBy === null) return null;
  // The decision's own status, when the answer carries it; a line that waits for a
  // decision after one was given most often follows an approval.
  const decision = (context as { decision?: unknown }).decision;
  const you = sameRef(context.decidedBy, viewer);
  const name =
    context.decidedBy.kind === 'agent'
      ? (names.agent(context.decidedBy.id) ?? messages.holder.anAgent)
      : (names.person(context.decidedBy.id) ?? messages.holder.someone);
  if (decision === 'changes') {
    return you ? messages.review.redoneSinceYou : messages.review.redoneSince(name);
  }
  return you ? messages.review.changedSinceYou : messages.review.changedSince(name);
}

/**
 * Testing's search for a build named by a line: `steps:<build key>`, or with no project
 * chosen `steps:APP/<build key>`.
 */
function buildSearchOf(item: string, project: string | null | undefined) {
  const named = stepsBuildOf(item);
  const slash = named.indexOf('/');
  return slash > 0
    ? { project: named.slice(0, slash).toUpperCase(), build: named.slice(slash + 1) }
    : { project: project ?? undefined, build: named };
}

/**
 * A Steps line in the pane: Testing for that build, opened on the first
 * feature that has a step waiting on the viewer. The page finds the build: by its line,
 * or by the key a link names, archived builds included.
 */
function StepsPane({
  buildId,
  titleId,
  titleRef,
  onArchived,
}: {
  buildId: string;
  titleId: string;
  titleRef: ReactRef<HTMLHeadingElement> | undefined;
  onArchived: () => void;
}) {
  const [feature, setFeature] = useState<string | null>(null);
  return (
    <TestingView
      buildId={buildId}
      level="h2"
      featureKey={feature}
      onFeature={setFeature}
      titleId={titleId}
      titleRef={titleRef}
      onArchived={onArchived}
    />
  );
}

// --- Waiting on others --------------------------------------------------------------------

function WaitingOnOthers({
  query,
  lines,
  viewer,
  names,
  phone,
  compact,
  onChoose,
  keyOf,
  href,
  openIndex,
}: {
  keyOf: (id: string) => string | null;
  href: (item: string) => string;
  /** The open row, by its index in `lines`; -1 when none is open here. */
  openIndex: number;
  query: {
    isPending: boolean;
    isError: boolean;
    error: unknown;
    refetch: () => unknown;
    data?: { pages: TurnAnswer[] } | undefined;
  };
  lines: TurnLine[];
  viewer: Ref;
  names: Names;
  phone: boolean;
  compact: boolean;
  onChoose: (item: string) => void;
}) {
  const groups = query.data?.pages[0]?.groups ?? [];
  const lineItem = useContext(ItemOfContext);
  if (query.isPending) return null;
  if (query.isError) {
    return (
      <ErrorState
        what={messages.turn.othersWhat}
        error={query.error}
        onRetry={() => void query.refetch()}
        className="px-5"
      />
    );
  }
  if (groups.length === 0) return null;
  const rowsOf = (group: OthersGroup) =>
    lines.filter((line) => line.group !== undefined && groupKey(line.group) === groupKey(group));
  const total = groups.reduce((sum, group) => sum + group.count, 0);

  const content = (
    <div>
      {groups.map(({ group, count }) => {
        const holder: Holder =
          group.kind === 'behind_you' ? { kind: 'you' } : holderOfGroup(group, viewer, names);
        // "Behind your own turn" is headed by the You mark and those words.
        const heading =
          group.kind === 'behind_you' ? (
            <span className="flex items-center gap-1.5 text-foreground-soft">
              <span aria-hidden="true" className="size-2.5 shrink-0 rounded-full bg-primary" />
              {messages.turn.behindYou}
            </span>
          ) : (
            <HolderMark
              holder={holder}
              className="text-foreground-soft [&_.truncate]:whitespace-normal"
            />
          );
        const label = group.kind === 'behind_you' ? messages.turn.behindYou : holderName(holder);
        return (
          <div
            key={groupKey(group)}
            className={cn(
              'grid border-t py-1.5',
              // One column that never grows past the page, so a long title is cut at 390 px.
              compact || phone
                ? 'grid-cols-[minmax(0,1fr)]'
                : 'grid-cols-[132px_minmax(0,1fr)] gap-x-3',
            )}
          >
            <h3 className="flex min-w-0 items-center gap-1.5 py-0.5 text-meta font-normal">
              {heading}
              <span className="text-muted-foreground tabular-nums">{count}</span>
            </h3>
            <ul aria-label={messages.turn.groupLabel(label, count)}>
              {rowsOf(group).map((line) => {
                const item = lineItem(line);
                // A blocked card's row carries the blocked tag, which names the blocker
                // when the viewer may read it.
                const blocked =
                  line.turn.reason === 'blocked'
                    ? ({
                        kind: 'blocked',
                        key: line.turn.via ? keyOf(line.turn.via) : null,
                      } as const)
                    : null;
                return (
                  <li key={item}>
                    <a
                      href={href(item)}
                      data-item={item}
                      data-touch
                      aria-current={lines.indexOf(line) === openIndex ? 'true' : undefined}
                      onClick={(event) => {
                        if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0)
                          return;
                        event.preventDefault();
                        onChoose(item);
                      }}
                      // The title keeps a readable width; with no room beside it the
                      // blocked tag and the date wrap under it.
                      className="group/line flex min-h-6 min-w-0 flex-wrap items-center gap-x-2 rounded-sm px-1 text-meta leading-[22px] text-foreground-soft ring-inside hover:bg-muted aria-[current=true]:bg-selected aria-[current=true]:font-semibold max-sm:min-h-11"
                    >
                      <span className={kindLabel}>{messages.turn.kind(line.kind)}</span>
                      {line.ref.key ? (
                        <span className="shrink-0 font-mono text-small text-muted-foreground">
                          {line.ref.key}
                        </span>
                      ) : null}
                      <span className="min-w-40 flex-1 truncate" title={lineTitle(line, names)}>
                        {lineTitle(line, names)}
                      </span>
                      {blocked ? (
                        <HolderMark holder={blocked} className="text-small max-sm:hidden" />
                      ) : null}
                      <time
                        dateTime={line.at}
                        className="shrink-0 text-small text-muted-foreground tabular-nums"
                      >
                        {formatDay(line.at)}
                      </time>
                    </a>
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
    </div>
  );

  if (phone) {
    return (
      <Collapsible.Root className="mt-7">
        <section aria-labelledby="others-heading">
          <Collapsible.Trigger asChild>
            <button
              type="button"
              className="group flex min-h-11 w-full items-center gap-2 bg-muted px-4 text-left ring-inside"
            >
              <h2 id="others-heading" className="text-line font-semibold text-foreground-soft">
                {messages.turn.others}
              </h2>
              <span className="text-meta text-muted-foreground">
                {messages.turn.othersSummary(total, groups.length)}
              </span>
              <ChevronDownIcon
                className="ml-auto size-4 transition-transform group-data-[state=open]:rotate-180"
                aria-hidden="true"
              />
            </button>
          </Collapsible.Trigger>
          <Collapsible.Content className="px-4 pb-8">{content}</Collapsible.Content>
        </section>
      </Collapsible.Root>
    );
  }
  return (
    <section aria-labelledby="others-heading" className="mt-7 px-5 pb-8">
      <h2 id="others-heading" className="mb-2 text-line font-semibold text-foreground-soft">
        {messages.turn.others}
      </h2>
      {content}
    </section>
  );
}

// --- The pane's bars --------------------------------------------------------------------

type HostPlace =
  { kind: 'mine'; index: number; total: number } | { kind: 'others'; group: OthersGroup } | null;

interface HostItemsProps {
  place: HostPlace;
  viewer: Ref;
  names: Names;
  /** The item in its own tab: its key, and for a build the project the view shows. */
  openIn: {
    tab: string;
    key: string;
    project?: string | null;
    kind?: 'gate' | 'listing' | 'asset' | 'post';
  } | null;
  previous: TurnLine | undefined;
  next: TurnLine | undefined;
  onStep: (line: TurnLine | undefined) => void;
}

/**
 * What the host bar holds besides Close: the place, Open in Board, and
 * Previous and Next. In the pane they sit in the host bar; in a sheet, in the sheet's
 * own bar, which is then the one bar.
 */
function HostItems({ place, viewer, names, openIn, previous, next, onStep }: HostItemsProps) {
  return (
    <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 text-meta text-muted-foreground">
      {place?.kind === 'mine' ? (
        <span className="tabular-nums">{messages.turn.place(place.index + 1, place.total)}</span>
      ) : place?.kind === 'others' ? (
        place.group.kind === 'behind_you' ? (
          // "Behind your own turn" is that group's name, here as in the list.
          <span className="flex min-w-0 items-center gap-1.5 text-foreground-soft">
            <span aria-hidden="true" className="size-2.5 shrink-0 rounded-full bg-primary" />
            {messages.turn.behindYou}
          </span>
        ) : (
          <span className="flex min-w-0 items-center gap-1.5">
            {messages.turn.waitingOn}
            <HolderMark
              holder={holderOfGroup(place.group, viewer, names)}
              className="text-foreground-soft"
            />
          </span>
        )
      ) : null}
      <span className="flex-1" />
      {/* The link and the arrows stay together, so a narrow bar wraps them as one. */}
      <span className="ms-auto flex shrink-0 items-center gap-x-3">
        {openIn?.tab === 'routines' ? (
          <Link
            to="/w/$ws/settings/routines"
            params={(previous) => ({ ws: previous.ws ?? '' })}
            className="link"
          >
            {messages.turn.openIn(openIn.tab)}
          </Link>
        ) : openIn?.tab === 'agents' ? (
          <Link
            to="/w/$ws/settings/sessions"
            params={(previous) => ({ ws: previous.ws ?? '' })}
            className="link"
          >
            {messages.turn.openIn(openIn.tab)}
          </Link>
        ) : openIn?.tab === 'launch' && openIn.kind === 'listing' ? (
          <Link
            to="/w/$ws/ship/listings"
            params={(previous) => ({ ws: previous.ws ?? '' })}
            search={launchSearchOf('listing', openIn.key, openIn.project)}
            className="link"
          >
            {messages.turn.openIn('listing')}
          </Link>
        ) : openIn?.tab === 'launch' ? (
          <Link
            to="/w/$ws/ship/launch"
            params={(previous) => ({ ws: previous.ws ?? '' })}
            search={launchSearchOf('gate', openIn.key, openIn.project)}
            className="link"
          >
            {messages.turn.openIn(openIn.tab)}
          </Link>
        ) : openIn?.tab === 'review' && openIn.kind === 'post' ? (
          <Link
            to="/w/$ws/marketing/posts"
            params={(previous) => ({ ws: previous.ws ?? '' })}
            search={reviewSearchOf('post', openIn.key, openIn.project)}
            className="link"
          >
            {messages.review.openInReview}
          </Link>
        ) : openIn?.tab === 'review' ? (
          <Link
            to="/w/$ws/marketing/assets"
            params={(previous) => ({ ws: previous.ws ?? '' })}
            search={reviewSearchOf('asset', openIn.key, openIn.project)}
            className="link"
          >
            {messages.review.openInReview}
          </Link>
        ) : openIn?.tab === 'decisions' ? (
          <Link
            to="/w/$ws/reference/decisions"
            params={(previous) => ({ ws: previous.ws ?? '' })}
            search={{ decision: openIn.key.toLowerCase() }}
            className="link"
          >
            {messages.turn.openIn(openIn.tab)}
          </Link>
        ) : openIn?.tab === 'inbox' ? (
          <Link
            to="/w/$ws/inbox"
            params={(previous) => ({ ws: previous.ws ?? '' })}
            search={{
              project: openIn.project ?? undefined,
              filter: 'all',
              item: openIn.key.toLowerCase(),
            }}
            className="link"
          >
            {messages.turn.openIn(openIn.tab)}
          </Link>
        ) : openIn?.tab === 'epics' ? (
          <Link
            to="/w/$ws/board/epics"
            params={(previous) => ({ ws: previous.ws ?? '' })}
            search={{
              project: epicOfItem(openIn.key, openIn.project ?? null).project ?? undefined,
            }}
            hash={`epic-${epicOfItem(openIn.key, null).key}`}
            className="link"
          >
            {messages.turn.openIn(openIn.tab)}
          </Link>
        ) : openIn?.tab === 'releases' ? (
          <Link
            to="/w/$ws/ship/releases"
            params={(previous) => ({ ws: previous.ws ?? '' })}
            search={{ project: openIn.project ?? undefined, release: openIn.key.toLowerCase() }}
            className="link"
          >
            {messages.turn.openIn(openIn.tab)}
          </Link>
        ) : openIn?.tab === 'testing' ? (
          <Link
            to="/w/$ws/ship/testing"
            params={(previous) => ({ ws: previous.ws ?? '' })}
            search={buildSearchOf(openIn.key, openIn.project)}
            className="link"
          >
            {messages.turn.openIn(openIn.tab)}
          </Link>
        ) : openIn ? (
          <Link
            to="/w/$ws/board"
            params={(previous) => ({ ws: previous.ws ?? '' })}
            search={{ project: projectOfKey(openIn.key), card: openIn.key }}
            className="link"
          >
            {messages.turn.openIn(openIn.tab)}
          </Link>
        ) : null}
        <span className="flex items-center">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={messages.turn.previous}
            title={messages.turn.previous}
            aria-disabled={previous === undefined ? true : undefined}
            onClick={() => onStep(previous)}
          >
            <ChevronUpIcon aria-hidden="true" />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={messages.turn.next}
            title={messages.turn.next}
            aria-disabled={next === undefined ? true : undefined}
            onClick={() => onStep(next)}
          >
            <ChevronDownIcon aria-hidden="true" />
          </Button>
        </span>
      </span>
    </span>
  );
}

/** The host bar of the pane on a wide screen: the host's items and Close. */
function HostBar({ onClose, ...items }: HostItemsProps & { onClose: () => void }) {
  return (
    <div className="sticky top-0 z-10 flex min-h-8 items-center gap-x-3 border-b bg-background px-4 py-1">
      <HostItems {...items} />
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={messages.turn.close}
        title={messages.turn.close}
        onClick={onClose}
      >
        <XIcon aria-hidden="true" />
      </Button>
    </div>
  );
}

/** Whose turn it is now, for an item that has left the viewer's list. */
function NowWith({ cardId, viewer, names }: { cardId: string; viewer: Ref; names: Names }) {
  const { slug } = useWorkspace();
  const view = useQuery(cardQuery(slug, cardId)).data;
  if (!view) return null;
  const holder = refOfTurn(view.turn);
  const nobody =
    view.turn.reason === 'none' ||
    view.turn.reason === 'unassigned' ||
    view.turn.reason === 'until';
  if (holder && sameRef(holder, viewer) && view.turn.reason === 'owner') return null;
  return (
    <p
      role="status"
      className="mb-4 flex flex-wrap items-center gap-1.5 text-meta text-foreground-soft"
    >
      {nobody && !holder ? (
        messages.turn.nobodyNow
      ) : (
        <>
          {messages.turn.nowWith}
          <HolderMark holder={holderOfTurn(view.card, view.turn, viewer, names, () => null)} />
        </>
      )}
    </p>
  );
}

/** "Now with" and the holders, or "Nobody's turn now.". Nothing while it is the viewer's. */
function NowWithHolders({
  holders,
  viewer,
  names,
}: {
  holders: readonly Ref[];
  viewer: Ref;
  names: Names;
}) {
  if (holders.some((holder) => sameRef(holder, viewer))) return null;
  return (
    <p
      role="status"
      className="mb-4 flex flex-wrap items-center gap-1.5 text-meta text-foreground-soft"
    >
      {holders.length === 0 ? (
        messages.turn.nobodyNow
      ) : (
        <>
          {messages.turn.nowWith}
          {holders.map((holder) => (
            <HolderMark
              key={`${holder.kind}:${holder.id}`}
              holder={holderOfRef(holder, viewer, names)}
            />
          ))}
        </>
      )}
    </p>
  );
}

/** Whose turn a build's steps are now, from the build's own turn. */
function StepsNowWith({ buildId, viewer, names }: { buildId: string; viewer: Ref; names: Names }) {
  const { slug } = useWorkspace();
  const view = useQuery(buildQuery(slug, buildId)).data;
  if (!view) return null;
  return <NowWithHolders holders={buildHolders(view)} viewer={viewer} names={names} />;
}

/**
 * Whose turn a session is now: nobody once it no longer
 * needs anyone; while it does, its agent's owner, as Waiting on others names them.
 */
function SessionNowWith({
  id,
  others,
  viewer,
  names,
}: {
  id: string;
  others: readonly TurnLine[];
  viewer: Ref;
  names: Names;
}) {
  const workspace = useWorkspace();
  const sessions = useInfiniteQuery(sessionsQuery(workspace.slug));
  const session = sessionsOf(sessions.data?.pages).find(
    (one) => one.id.toLowerCase() === id.toLowerCase(),
  );
  if (!session) return null;
  // The owner's id is not in the session; the turn's holder is all that matters here.
  const turn = sessionTurn({ state: session.state, ownerUserId: viewer.id });
  if (turn.holder === null) return <NowWithHolders holders={[]} viewer={viewer} names={names} />;
  const line = others.find(
    (other) => other.kind === 'session' && other.ref.id.toLowerCase() === id.toLowerCase(),
  );
  const holder = line ? refOfTurn(line.turn) : null;
  return holder ? <NowWithHolders holders={[holder]} viewer={viewer} names={names} /> : null;
}

// --- Gate and Listing lines ---------------------------------------------------------

/**
 * The project and the key an item of the URL names: `gate:<key>`, or with no project
 * chosen `gate:APP/<key>`.
 */
function keyedItem(id: string, project: string | null | undefined) {
  const slash = id.indexOf('/');
  return slash > 0
    ? { project: id.slice(0, slash).toUpperCase(), key: id.slice(slash + 1) }
    : { project: project ?? null, key: id };
}

/** Launch's search for a gate, or Store listings' for a listing, a line names. */
function launchSearchOf(kind: 'gate' | 'listing', id: string, project: string | null | undefined) {
  const named = keyedItem(id, project);
  return kind === 'gate'
    ? { project: named.project ?? undefined, view: 'checklist' as const, gate: named.key }
    : { project: named.project ?? undefined, listing: named.key };
}

/**
 * A Gate or a Listing line in the pane: the gate as Checklist shows it, with
 * Confirm when it has a held change, or the listing as Listings shows it. When it no
 * longer waits on the viewer it says whose turn it is now.
 */
function LaunchPane({
  kind,
  id,
  project,
  projectKeyOf,
  line,
  showNow,
  viewer,
  names,
  titleId,
  titleRef,
}: {
  kind: 'gate' | 'listing';
  id: string;
  project: string | null;
  projectKeyOf: (projectId: string) => string | null;
  line: TurnLine | undefined;
  showNow: boolean;
  viewer: Ref;
  names: Names;
  titleId: string;
  titleRef: ReactRef<HTMLHeadingElement> | undefined;
}) {
  const workspace = useWorkspace();
  const named = keyedItem(id, project);
  const projectKey =
    named.project ?? (line?.projectId ? projectKeyOf(line.projectId) : null) ?? null;
  const gates = useQuery({
    ...gatesQuery(workspace.slug, projectKey ?? ''),
    enabled: kind === 'gate' && projectKey !== null,
  });
  const listings = useQuery({
    ...listingsQuery(workspace.slug, projectKey ?? ''),
    enabled: kind === 'listing' && projectKey !== null,
  });
  const wanted = named.key.toLowerCase();
  if (projectKey === null) return <LoadingRows rows={3} />;
  if (kind === 'gate') {
    if (gates.isPending) return <LoadingRows rows={3} />;
    if (gates.isError) {
      return (
        <ErrorState
          what={messages.launch.gateWhat}
          error={gates.error}
          onRetry={() => void gates.refetch()}
        />
      );
    }
    const gate = gates.data.items.find((one) => one.key.toLowerCase() === wanted);
    if (!gate) return <p className="text-muted-foreground">{messages.turn.nothingAtAddress}</p>;
    const open = gate.removedAt === null && (gate.state === 'open' || gate.state === 'failed');
    return (
      <>
        {showNow ? (
          <NowWithHolders holders={open ? [gate.waitsOn] : []} viewer={viewer} names={names} />
        ) : null}
        <GateView gate={gate} level="h2" titleId={titleId} titleRef={titleRef} />
      </>
    );
  }
  if (listings.isPending) return <LoadingRows rows={3} />;
  if (listings.isError) {
    return (
      <ErrorState
        what={messages.launch.listingsWhat}
        error={listings.error}
        onRetry={() => void listings.refetch()}
      />
    );
  }
  const listing = listings.data.items.find((one) => one.key.toLowerCase() === wanted);
  if (!listing) return <p className="text-muted-foreground">{messages.turn.nothingAtAddress}</p>;
  const left = listing.rows.filter((row) => row.doneAt === null).length;
  return (
    <>
      {showNow && left === 0 ? <NowWithHolders holders={[]} viewer={viewer} names={names} /> : null}
      <ListingView listing={listing} level="h2" titleId={titleId} titleRef={titleRef} />
    </>
  );
}

// --- Asset and Post lines ------------------------------------------------------------

/** The kinds whose pane has a title the pane is named by. */
const titledKinds = new Set<TurnKind>([
  'steps',
  'gate',
  'listing',
  'asset',
  'post',
  'decision',
  'inbox',
  'epic',
]);

/** The search of Posts or Assets for a post or an asset a line names. */
function reviewSearchOf(kind: 'asset' | 'post', id: string, project: string | null | undefined) {
  if (kind === 'post') return { project: project ?? undefined, post: id };
  const named = keyedItem(id, project);
  return { project: named.project ?? undefined, asset: named.key, filter: 'all' as const };
}

/**
 * An Asset or a Post line in the pane: the asset's view of Review, or the post's
 * block of the Posts view, with the same actions. Opening one here is not a visit to the
 * Review view, so it does not move ReviewSeen. When the item no longer waits
 * on the viewer it says whose turn it is now.
 */
function ReviewPane({
  kind,
  id,
  project,
  projectKeyOf,
  line,
  showNow,
  viewer,
  names,
  titleId,
  titleRef,
  onArchived,
}: {
  kind: 'asset' | 'post';
  id: string;
  project: string | null;
  projectKeyOf: (projectId: string) => string | null;
  line: TurnLine | undefined;
  showNow: boolean;
  viewer: Ref;
  names: Names;
  titleId: string;
  titleRef: ReactRef<HTMLHeadingElement> | undefined;
  onArchived: () => void;
}) {
  const workspace = useWorkspace();
  const { me } = useSession();
  const projects = useQuery(projectsQuery(workspace.slug));
  const named = kind === 'asset' ? keyedItem(id, project) : { project, key: id };
  const lineProject = line?.projectId ? projectKeyOf(line.projectId) : null;
  const knownKey = named.project ?? lineProject;
  // A post named by its id alone, with no project chosen: it is looked for in each project
  // whose posts the viewer reads.
  const candidates =
    knownKey !== null
      ? [knownKey]
      : (projects.data ?? [])
          .filter((one) => reviewAbilities(me, workspace.entry.workspace.id, one.id).readPosts)
          .map((one) => one.key);
  const assetAnswer = useQuery({
    ...assetByKeyQuery(workspace.slug, knownKey ?? '', named.key),
    enabled: kind === 'asset' && knownKey !== null,
  });
  const postAnswers = useQueries({
    queries: candidates.map((key) => ({
      ...postByIdQuery(workspace.slug, key, id),
      enabled: kind === 'post',
    })),
  });
  if (kind === 'asset') {
    if (knownKey === null) {
      return projects.isPending ? (
        <LoadingRows rows={3} />
      ) : (
        <p className="text-muted-foreground">{messages.turn.nothingAtAddress}</p>
      );
    }
    if (assetAnswer.isPending) return <LoadingRows rows={3} />;
    if (assetAnswer.isError) {
      return (
        <ErrorState
          what={messages.review.assetWhat}
          error={assetAnswer.error}
          onRetry={() => void assetAnswer.refetch()}
        />
      );
    }
    const view = assetAnswer.data.items[0];
    const owner = (projects.data ?? []).find(
      (one) => one.key.toUpperCase() === knownKey.toUpperCase(),
    );
    if (!view || !owner) {
      return <p className="text-muted-foreground">{messages.turn.nothingAtAddress}</p>;
    }
    const turn = assetTurn({
      archivedAt: view.asset.archivedAt,
      decision: view.decision,
      changed: view.changedSinceDecision,
      proposedBy: view.asset.proposedBy,
    });
    return (
      <>
        {showNow ? <NowWithTurn holder={turn.holder} viewer={viewer} names={names} /> : null}
        <AssetView
          view={view}
          project={{ id: owner.id, key: owner.key, locales: owner.locales }}
          level="h2"
          titleId={titleId}
          titleRef={titleRef}
          onArchived={onArchived}
        />
      </>
    );
  }
  if (postAnswers.length === 0) {
    return projects.isPending ? (
      <LoadingRows rows={3} />
    ) : (
      <p className="text-muted-foreground">{messages.turn.nothingAtAddress}</p>
    );
  }
  const found = postAnswers.find((answer) => (answer.data?.items.length ?? 0) > 0);
  if (!found) {
    if (postAnswers.some((answer) => answer.isPending)) return <LoadingRows rows={3} />;
    const failed = postAnswers.find((answer) => answer.isError);
    if (failed) {
      return (
        <ErrorState
          what={messages.review.postsWhat}
          error={failed.error}
          onRetry={() => void failed.refetch()}
        />
      );
    }
    return <p className="text-muted-foreground">{messages.turn.nothingAtAddress}</p>;
  }
  const list = found.data!;
  const view = list.items[0]!;
  const owner = (projects.data ?? []).find((one) => one.id === view.post.projectId);
  const turn = postTurn({
    status: view.post.status,
    manual: view.post.manual,
    publisher: list.publisher,
    scheduledAt: view.post.scheduledAt,
  });
  return (
    <>
      {showNow ? <NowWithTurn holder={turn.holder} viewer={viewer} names={names} /> : null}
      <PostBlock
        view={view}
        publisher={list.publisher}
        channels={list.channels}
        projectKey={owner?.key ?? knownKey ?? ''}
        locales={owner?.locales ?? []}
        level="h2"
        titleId={titleId}
        titleRef={titleRef}
        itemBar
      />
    </>
  );
}

/**
 * A Decision line in the pane: the decision's row of the Decisions log in full,
 * with its buttons. When it no longer waits on the viewer it says whose turn it is now.
 */
function DecisionPane({
  id,
  showNow,
  viewer,
  names,
  titleId,
  titleRef,
}: {
  id: string;
  showNow: boolean;
  viewer: Ref;
  names: Names;
  titleId: string;
  titleRef: ReactRef<HTMLHeadingElement> | undefined;
}) {
  const workspace = useWorkspace();
  const navigate = useNavigate();
  const decision = useQuery({ ...decisionQuery(workspace.slug, id), retry: false });
  if (decision.isPending) return <LoadingRows rows={3} />;
  if (decision.isError) {
    return isNotFound(decision.error) || isForbidden(decision.error) ? (
      <p className="text-muted-foreground">{messages.turn.nothingAtAddress}</p>
    ) : (
      <ErrorState
        what={messages.decisions.decisionWhat}
        error={decision.error}
        onRetry={() => void decision.refetch()}
      />
    );
  }
  return (
    <>
      {showNow ? (
        <NowWithTurn holder={decisionTurn(decision.data).holder} viewer={viewer} names={names} />
      ) : null}
      <DecisionView
        decision={decision.data}
        titleId={titleId}
        titleRef={titleRef}
        onOpen={(other) =>
          void navigate({
            to: '/w/$ws/reference/decisions',
            params: { ws: workspace.slug },
            search: { decision: other.toLowerCase() },
          })
        }
      />
    </>
  );
}

/** "Now with" and the holder of a turn, or "Nobody's turn now.". */
function NowWithTurn({
  holder,
  viewer,
  names,
}: {
  holder: Turn['holder'];
  viewer: Ref;
  names: Names;
}) {
  if (holder === null) return <NowWithHolders holders={[]} viewer={viewer} names={names} />;
  if (Array.isArray(holder))
    return <NowWithHolders holders={holder} viewer={viewer} names={names} />;
  if ('can' in holder) {
    return (
      <p
        role="status"
        className="mb-4 flex flex-wrap items-center gap-1.5 text-meta text-foreground-soft"
      >
        {messages.turn.nowWith}
        <HolderMark holder={holderOfAny(holder, viewer, names)} />
      </p>
    );
  }
  return <NowWithHolders holders={[holder]} viewer={viewer} names={names} />;
}
