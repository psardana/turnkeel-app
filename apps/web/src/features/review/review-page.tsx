import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckIcon, ChevronDownIcon, ChevronLeftIcon, ChevronUpIcon, XIcon } from 'lucide-react';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { HolderMark } from '@/components/holder-mark';
import { EmptyState, ErrorState, LoadingRows, useDocumentTitle } from '@/components/states';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useSession, useWorkspace } from '@/features/session/session';
import { errorMessage } from '@/lib/api';
import { peopleQuery } from '@/lib/cards';
import { holderOfAny, holderOfRef, namesOf, type Names } from '@/lib/holders';
import { useMediaQuery } from '@/lib/media';
import { reviewAbilities } from '@/lib/permissions';
import { projectsQuery } from '@/lib/queries';
import { takeViewHeadingFocus } from '@/lib/return-focus';
import { assetByKeyQuery, assetsQuery, markReviewSeen, postsQuery } from '@/lib/review';
import {
  assetCounts,
  filtersFor,
  languageName,
  matchesFilter,
  proposedAt,
  type AssetFilter,
} from '@/lib/review-model';
import { toastFailure } from '@/lib/toast';
import { cn } from '@/lib/utils';
import { messages } from '@/messages';
import { AssetStateTag, AssetThumbnail, AssetView, type ReviewProject } from './asset-view';
import { PostBlock } from './post-block';
import { PostFormDialog } from './post-form';
import { useReviewVisit } from './visit';

const m = messages.review;

/** The address of a Review search: the section Posts for the view Posts, else Assets. */
export function reviewTarget(search: ReviewSearch): {
  to: '/w/$ws/marketing/assets' | '/w/$ws/marketing/posts';
  search: ReviewSearch;
} {
  const { view, ...rest } = search;
  return {
    to: view === 'posts' ? '/w/$ws/marketing/posts' : '/w/$ws/marketing/assets',
    search: rest,
  };
}

export type Go = (next: ReviewSearch, replace?: boolean) => void;

/**
 * Review: one project's assets to decide, the section
 * Assets of Marketing, and its post queue, the section Posts. With no
 * project named it opens the first project whose assets the viewer reads.
 */
export function ReviewPage({ section }: { section: ReviewView }) {
  const raw: ReviewSearch = useSearch({ strict: false });
  const search: ReviewSearch = useMemo(
    () => ({ ...raw, view: section === 'posts' ? 'posts' : undefined }),
    [raw, section],
  );
  const workspace = useWorkspace();
  const { me } = useSession();
  const navigate = useNavigate();
  const projects = useQuery(projectsQuery(workspace.slug));
  const readable = (projects.data ?? []).filter(
    (project) => reviewAbilities(me, workspace.entry.workspace.id, project.id).readAssets,
  );
  const project = readable.find(
    (candidate) => candidate.key.toUpperCase() === search.project?.toUpperCase(),
  );
  useDocumentTitle([m.view(section), messages.nav.marketing, search.project ?? null]);

  const go: Go = useCallback(
    (next, replace = false) => {
      // The search of this route alone: another route names other values.
      const target = reviewTarget({ ...search, ...next });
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
    if (missing) go({ project: firstKey, asset: undefined, post: undefined }, true);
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
        <h1 className="mb-2 text-title">{m.view(section)}</h1>
        <EmptyState title={m.noProjectsTitle}>{m.noProjectsBody}</EmptyState>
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
    <ReviewProjectPage
      key={project.id}
      project={{ id: project.id, key: project.key, locales: project.locales }}
      search={search}
      go={go}
    />
  );
}

function Padded({ children }: { children: React.ReactNode }) {
  return <div className="page py-6">{children}</div>;
}

function ReviewProjectPage({
  project,
  search,
  go,
}: {
  project: ReviewProject;
  search: ReviewSearch;
  go: Go;
}) {
  const view = search.view ?? 'assets';
  const headingRef = useCallback((node: HTMLHeadingElement | null) => {
    if (node) takeViewHeadingFocus(node);
  }, []);
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="border-b px-5 pt-5 max-sm:px-4">
        {/* Assets and Posts are sections of Marketing, under its bar of sections. */}
        <h1
          ref={headingRef}
          tabIndex={-1}
          className="pb-4 text-title focus-visible:outline-none max-sm:pb-3"
        >
          {m.view(view)}
        </h1>
      </div>
      {view === 'assets' ? (
        <AssetsView project={project} search={search} go={go} />
      ) : (
        <PostsView project={project} search={search} go={go} />
      )}
    </div>
  );
}

// --- Assets ------------------------------------------------------------------------------

function AssetsView({
  project,
  search,
  go,
}: {
  project: ReviewProject;
  search: ReviewSearch;
  go: Go;
}) {
  const workspace = useWorkspace();
  const { me } = useSession();
  const queryClient = useQueryClient();
  const wide = useMediaQuery('(min-width: 1024px)');
  const extraWide = useMediaQuery('(min-width: 1280px)');
  const can = reviewAbilities(me, workspace.entry.workspace.id, project.id);
  const list = useQuery(assetsQuery(workspace.slug, project.key));
  const people = useQuery({ ...peopleQuery(workspace.slug, null), enabled: can.readPeople });
  const names = namesOf(people.data);
  const viewer: Ref = useMemo(() => ({ kind: 'user', id: me.user.id }), [me.user.id]);
  useReviewVisit(workspace.slug, project.key);
  const { filters, initial } = filtersFor(can.decide);
  const filter: AssetFilter =
    search.filter !== undefined && filters.includes(search.filter) ? search.filter : initial;
  const shownLocales = localesOf(search.locales);
  const titleId = useId();
  const paneFocus = useRef(false);
  const paneTitleRef = useCallback((node: HTMLHeadingElement | null) => {
    if (!node || !paneFocus.current) return;
    paneFocus.current = false;
    node.focus({ preventScroll: true });
  }, []);

  const seen = useMutation({
    mutationFn: () => markReviewSeen(workspace.slug, project.key),
    onSuccess: ({ seenAt }) => {
      queryClient.setQueryData<AssetList>(
        assetsQuery(workspace.slug, project.key).queryKey,
        (data) => (data ? { ...data, seenAt } : data),
      );
      toast(m.markedSeen);
    },
    onError: (error) => toastFailure(errorMessage(error)),
  });

  const items = list.data?.items ?? [];
  const shown = items.filter((item) => matchesFilter(item, filter, list.data?.seenAt ?? null));
  const groups = (list.data?.groups ?? [])
    .map((group) => ({
      group,
      items: shown
        .filter((item) => item.group.id === group.id)
        .sort((a, b) => a.asset.order - b.asset.order || a.asset.key.localeCompare(b.asset.key)),
    }))
    .filter((entry) => entry.items.length > 0);
  // Assets whose group the list did not name are still shown, at the end.
  const known = new Set(groups.map((entry) => entry.group.id));
  const stray = shown.filter((item) => !known.has(item.group.id));
  const order = [...groups.flatMap((entry) => entry.items), ...stray];

  const chosenKey = search.asset?.toLowerCase();
  const inList =
    chosenKey === undefined
      ? undefined
      : items.find((item) => item.asset.key.toLowerCase() === chosenKey);
  const lookup = useQuery({
    ...assetByKeyQuery(workspace.slug, project.key, search.asset ?? ''),
    enabled: chosenKey !== undefined && list.isSuccess && inList === undefined,
  });
  const chosen = inList ?? lookup.data?.items[0];
  // Previous and Next follow the list as filtered; when the open asset has left it, they
  // move from the place it had.
  const at = chosen ? order.findIndex((item) => item.asset.id === chosen.asset.id) : -1;
  const [kept, setKept] = useState<{ key: string; index: number } | null>(null);
  if (
    at !== -1 &&
    chosenKey !== undefined &&
    (kept === null || kept.key !== chosenKey || kept.index !== at)
  ) {
    setKept({ key: chosenKey, index: at });
  }
  const keptIndex = kept !== null && kept.key === chosenKey ? kept.index : -1;
  const previous = at !== -1 ? order[at - 1] : keptIndex > 0 ? order[keptIndex - 1] : undefined;
  const next = at !== -1 ? order[at + 1] : keptIndex !== -1 ? order[keptIndex] : undefined;

  const choose = (key: string | undefined) => {
    paneFocus.current = key !== undefined;
    go({ asset: key });
  };

  const counts = assetCounts(items);
  const head = (
    <div className="grid gap-2 border-b px-5 py-4 max-sm:px-4">
      <p className="text-meta text-foreground-soft">{m.nothingPosted}</p>
      {list.data ? (
        <p className="flex flex-wrap gap-x-3 text-meta text-muted-foreground" data-counts>
          {(['open', 'approved', 'changes'] as const).map((which) => (
            <span key={which}>
              <strong className="font-semibold text-foreground tabular-nums">
                {counts[which]}
              </strong>{' '}
              {m.countWord[which]}
            </span>
          ))}
        </p>
      ) : null}
      <div className="flex flex-wrap items-end gap-2">
        <label className="grid gap-1 text-small text-muted-foreground">
          {m.filterLabel}
          <NativeSelect
            value={filter}
            onChange={(event) => go({ filter: event.target.value as AssetFilter }, true)}
            className="max-sm:h-11"
          >
            {filters.map((one) => (
              <NativeSelectOption key={one} value={one}>
                {m.filter(one)}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </label>
        <LocaleSwitch
          locales={project.locales}
          shown={shownLocales}
          onChange={(next) => go({ locales: next === null ? undefined : next.join(',') }, true)}
        />
        <Button
          variant="outline"
          className="ml-auto max-sm:h-11"
          pending={seen.isPending}
          onClick={() => seen.mutate()}
        >
          {m.markAllSeen}
        </Button>
      </div>
    </div>
  );

  const listColumn = (
    <div className="pb-8">
      {head}
      {list.isPending ? (
        <LoadingRows rows={6} className="px-5" />
      ) : list.isError ? (
        <ErrorState
          what={m.what}
          error={list.error}
          onRetry={() => void list.refetch()}
          className="px-5"
        />
      ) : items.length === 0 ? (
        <EmptyState className="px-5" title={m.emptyTitle}>
          {m.emptyBody}
        </EmptyState>
      ) : order.length === 0 ? (
        <EmptyState
          className="px-5"
          title={m.emptyFilteredTitle}
          action={
            <Button variant="outline" onClick={() => go({ filter: 'all' }, true)}>
              {m.filter('all')}
            </Button>
          }
        >
          {m.emptyFilteredBody}
        </EmptyState>
      ) : (
        <>
          {groups.map(({ group, items: groupItems }) => (
            <section key={group.id} aria-labelledby={`group-${group.id}`}>
              <h2
                id={`group-${group.id}`}
                className="border-y px-5 py-2 text-meta font-semibold text-foreground-soft max-sm:px-4"
              >
                {group.title}
              </h2>
              <ul>
                {groupItems.map((item) => (
                  <AssetLine
                    key={item.asset.id}
                    item={item}
                    locales={project.locales}
                    selected={chosen?.asset.id === item.asset.id}
                    onChoose={choose}
                    viewer={viewer}
                    names={names}
                    canDecide={can.decide}
                    search={search}
                  />
                ))}
              </ul>
            </section>
          ))}
          {stray.length > 0 ? (
            <ul className="border-t">
              {stray.map((item) => (
                <AssetLine
                  key={item.asset.id}
                  item={item}
                  locales={project.locales}
                  selected={chosen?.asset.id === item.asset.id}
                  onChoose={choose}
                  viewer={viewer}
                  names={names}
                  canDecide={can.decide}
                  search={search}
                />
              ))}
            </ul>
          ) : null}
        </>
      )}
    </div>
  );

  const host = (
    <ReviewHostBar
      place={at === -1 ? null : m.place(at + 1, order.length)}
      previous={previous?.asset.key}
      next={next?.asset.key}
      onStep={(key) => go({ asset: key }, true)}
      onClose={() => choose(undefined)}
      back={!wide}
    />
  );
  const paneBody =
    chosenKey === undefined ? (
      <p className="text-muted-foreground">{messages.turn.chooseLine}</p>
    ) : list.isPending || (inList === undefined && lookup.isPending) ? (
      <LoadingRows rows={3} />
    ) : list.isError ? (
      <ErrorState what={m.assetWhat} error={list.error} onRetry={() => void list.refetch()} />
    ) : !chosen ? (
      <p className="text-muted-foreground">{messages.turn.nothingAtAddress}</p>
    ) : (
      <AssetView
        key={chosen.asset.id}
        view={chosen}
        project={project}
        shownLocales={shownLocales}
        level="h2"
        titleId={titleId}
        titleRef={paneTitleRef}
        onArchived={() => choose(undefined)}
      />
    );

  if (!wide) {
    if (chosenKey !== undefined) {
      return (
        <section aria-labelledby={chosen ? titleId : undefined} className="min-w-0">
          {host}
          <div className="px-4 pt-4 pb-10 sm:px-5">{paneBody}</div>
        </section>
      );
    }
    return <div className="min-w-0">{listColumn}</div>;
  }
  return (
    <div
      className={cn(
        'grid min-h-0 flex-1',
        extraWide ? 'grid-cols-[512px_minmax(0,1fr)]' : 'grid-cols-[360px_minmax(0,1fr)]',
      )}
    >
      <div className="min-w-0 overflow-y-auto border-r">{listColumn}</div>
      <section
        aria-labelledby={chosen ? titleId : undefined}
        aria-label={chosen ? undefined : messages.turn.openItem}
        className="min-w-0 overflow-y-auto"
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || chosenKey === undefined) return;
          const target = event.target as HTMLElement;
          if (target.closest('input, textarea, select, [role="menu"], [role="dialog"]')) return;
          choose(undefined);
        }}
      >
        {chosenKey !== undefined ? host : null}
        <div className="px-8 pt-5 pb-12">{paneBody}</div>
      </section>
    </div>
  );
}

/** The locale switch: all of the project's locales, or any subset. */
function LocaleSwitch({
  locales,
  shown,
  onChange,
}: {
  locales: readonly string[];
  shown: string[] | null;
  onChange: (next: string[] | null) => void;
}) {
  const on = (locale: string) =>
    shown === null || shown.some((one) => one.toLowerCase() === locale.toLowerCase());
  const label =
    shown === null
      ? locales.map(languageName).join(', ')
      : locales.filter(on).map(languageName).join(', ') || m.allLocales;
  const toggle = (locale: string, value: boolean) => {
    const current = locales.filter(on);
    const next = value
      ? [...current, locale]
      : current.filter((one) => one.toLowerCase() !== locale.toLowerCase());
    const ordered = locales.filter((one) =>
      next.some((other) => other.toLowerCase() === one.toLowerCase()),
    );
    onChange(ordered.length === 0 || ordered.length === locales.length ? null : ordered);
  };
  if (locales.length < 2) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          aria-label={m.localesNow(label)}
          aria-pressed={shown !== null}
          className="max-w-full max-sm:h-11"
        >
          {shown !== null ? <CheckIcon aria-hidden="true" /> : null}
          <span className="truncate">{label}</span>
          <ChevronDownIcon aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-52">
        {locales.map((locale) => (
          <DropdownMenuCheckboxItem
            key={locale}
            checked={on(locale)}
            onCheckedChange={(value) => toggle(locale, value === true)}
            onSelect={(event) => event.preventDefault()}
          >
            {languageName(locale)}
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * One asset's line: a grid of `40px minmax(0,1fr) auto`, the thumbnail; the
 * title over who proposed it and when; the state tag over the mark of whoever holds the
 * turn. The open asset's line has the selected fill and the 3 px bar.
 */
function AssetLine({
  item,
  locales,
  selected,
  onChoose,
  viewer,
  names,
  canDecide,
  search,
}: {
  item: AssetViewData;
  locales: readonly string[];
  selected: boolean;
  onChoose: (key: string) => void;
  viewer: Ref;
  names: Names;
  canDecide: boolean;
  search: ReviewSearch;
}) {
  const workspace = useWorkspace();
  const turn = assetTurn({
    archivedAt: item.asset.archivedAt,
    decision: item.decision,
    changed: item.changedSinceDecision,
    proposedBy: item.asset.proposedBy,
  });
  const href = `/w/${workspace.slug}/marketing/assets?${new URLSearchParams({
    ...(search.project ? { project: search.project } : {}),
    ...(search.filter ? { filter: search.filter } : {}),
    ...(search.locales ? { locales: search.locales } : {}),
    asset: item.asset.key,
  }).toString()}`;
  const at = proposedAt(item);
  return (
    <li className="border-b">
      <a
        href={href}
        data-asset-line={item.asset.key}
        aria-current={selected ? 'true' : undefined}
        onClick={(event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
          event.preventDefault();
          onChoose(item.asset.key);
        }}
        className="group/line grid min-h-11 min-w-0 grid-cols-[40px_minmax(0,1fr)_auto] items-center gap-x-3 px-5 py-2.5 text-foreground transition-colors ring-inside hover:bg-muted aria-[current=true]:border-s-[3px] aria-[current=true]:border-primary aria-[current=true]:bg-selected aria-[current=true]:ps-[17px] max-sm:grid-cols-[40px_minmax(0,1fr)] max-sm:px-4 max-sm:aria-[current=true]:ps-[13px]"
      >
        <AssetThumbnail view={item} locales={locales} />
        <span className="grid min-w-0 gap-0.5">
          <span
            className="truncate text-line font-medium group-aria-[current=true]/line:font-semibold"
            title={item.asset.title}
          >
            {item.asset.title}
          </span>
          {/* The name comes last, so a name cut short ends the line and nothing
              follows its ellipsis. */}
          <span className="flex min-w-0 items-center gap-1 text-meta text-muted-foreground">
            <span className="shrink-0">
              {m.proposed}{' '}
              <time dateTime={at} title={formatDateTime(at)}>
                {formatDay(at)}
              </time>{' '}
              {m.by}
            </span>
            <HolderMark
              holder={holderOfRef(item.asset.proposedBy, viewer, names)}
              className="min-w-0 text-foreground-soft"
            />
          </span>
          <span className="hidden min-w-0 flex-wrap items-center gap-x-2 text-meta max-sm:flex">
            <AssetStateTag view={item} viewer={viewer} names={names} canDecide={canDecide} />
          </span>
        </span>
        <span className="grid justify-items-end gap-0.5 text-meta max-sm:hidden">
          <AssetStateTag view={item} viewer={viewer} names={names} canDecide={canDecide} />
          {turn.holder !== null ? (
            <HolderMark
              holder={holderOfAny(turn.holder, viewer, names)}
              className="max-w-48 text-small text-muted-foreground"
            />
          ) : null}
        </span>
      </a>
    </li>
  );
}

/** Review's host bar: the place, Previous and Next, and Close or Back. */
function ReviewHostBar({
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
          {m.view('assets')}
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
          className="max-sm:size-11"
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
          className="max-sm:size-11"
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

// --- Posts -------------------------------------------------------------------------------

/**
 * The Posts view: a single column at most 64rem wide, a date head
 * per day, one block per post with a hairline between blocks. New post for whoever may
 * write posts. A post named in the URL comes into view and takes the focus.
 */
function PostsView({
  project,
  search,
  go,
}: {
  project: ReviewProject;
  search: ReviewSearch;
  go: Go;
}) {
  const workspace = useWorkspace();
  const { me } = useSession();
  const can = reviewAbilities(me, workspace.entry.workspace.id, project.id);
  const posts = useQuery({ ...postsQuery(workspace.slug, project.key), enabled: can.readPosts });
  // Show sent posts with figures only, the most recently sent first.
  const show = search.show === 'results' ? 'results' : 'all';
  const all = useMemo(() => posts.data?.items ?? [], [posts.data]);
  const shown = useMemo(
    () =>
      show === 'results'
        ? all
            .filter((item) => hasResults(item.results))
            .sort((a, b) => (b.post.postedAt ?? '').localeCompare(a.post.postedAt ?? ''))
        : all,
    [all, show],
  );
  // The filters and the grouping, kept in the URL.
  const filter: PostFilter = {
    q: search.q,
    channels: channelsOf(search.channel),
    status: search.status,
    from: search.from,
    to: search.to,
    campaign: search.campaign,
  };
  const items = filterPosts(shown, filter);
  const campaigns = useMemo(() => campaignsOf(all), [all]);
  const group = search.group ?? 'day';
  const groups = groupPosts(items, group, {
    noDate: m.noDate,
    noCampaign: m.noCampaign,
    status: (status) => m.postState(status, can.approvePosts),
    week: m.weekOf,
  });
  const filtered = filtering(filter);
  const clear = () =>
    go(
      {
        q: undefined,
        channel: undefined,
        status: undefined,
        from: undefined,
        to: undefined,
        campaign: undefined,
      },
      true,
    );
  const [creating, setCreating] = useState(false);
  const wanted = search.post?.toLowerCase();
  const loaded = posts.isSuccess;
  useEffect(() => {
    if (wanted === undefined || !loaded) return;
    const node = document.querySelector<HTMLElement>(
      `[data-post="${CSS.escape(wanted)}"] h2, [data-post="${CSS.escape(wanted)}"] h3`,
    );
    node?.scrollIntoView({ block: 'start' });
    node?.focus({ preventScroll: true });
  }, [wanted, loaded]);

  const block = (item: PostView) => (
    <li
      key={item.post.id}
      className={cn('border-b py-4', wanted === item.post.id.toLowerCase() && 'bg-selected/40')}
    >
      <PostBlock
        view={item}
        publisher={posts.data?.publisher ?? false}
        channels={posts.data?.channels ?? []}
        projectKey={project.key}
        locales={project.locales}
        level="h3"
      />
    </li>
  );

  return (
    <div className="min-w-0 overflow-y-auto">
      <div className="mx-auto grid w-full max-w-[88rem] gap-x-8 gap-y-6 px-5 pt-4 pb-12 max-sm:px-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0">
          <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
            {posts.data ? (
              <p className="max-w-prose text-meta text-muted-foreground">
                {posts.data.publisher ? m.postsIntroWebhook : m.postsIntroByHand}
              </p>
            ) : (
              <span />
            )}
            <div className="flex flex-wrap items-end gap-2">
              <label className="grid gap-1 text-small text-muted-foreground">
                {m.filterLabel}
                <NativeSelect
                  value={show}
                  onChange={(event) =>
                    go({ show: event.target.value === 'results' ? 'results' : undefined }, true)
                  }
                  className="max-sm:h-11"
                  data-posts-show
                >
                  {(['all', 'results'] as const).map((one) => (
                    <NativeSelectOption key={one} value={one}>
                      {m.showPosts(one)}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </label>
              {can.writePosts ? (
                <Button variant="outline" className="max-sm:h-11" onClick={() => setCreating(true)}>
                  {m.newPost}
                </Button>
              ) : null}
            </div>
          </div>
          {posts.data && posts.data.items.length > 0 ? (
            <div className="mb-4 grid gap-2">
              <PostFilterBar
                key={search.q ?? ''}
                search={search}
                go={go}
                channels={posts.data.channels}
                campaigns={campaigns}
              />
              {filtered ? (
                <p className="flex flex-wrap items-center gap-2 text-meta text-muted-foreground">
                  <span data-posts-shown>{m.shownOf(items.length, shown.length)}</span>
                  <Button variant="ghost" size="sm" className="max-sm:h-11" onClick={clear}>
                    {m.clearFilters}
                  </Button>
                </p>
              ) : null}
            </div>
          ) : null}
          {posts.isPending ? (
            <LoadingRows rows={5} />
          ) : posts.isError ? (
            <ErrorState
              what={m.postsWhat}
              error={posts.error}
              onRetry={() => void posts.refetch()}
            />
          ) : posts.data.items.length === 0 ? (
            <EmptyState title={m.noPostsTitle}>{m.noPostsBody}</EmptyState>
          ) : shown.length === 0 ? (
            <EmptyState
              title={m.noResultsTitle}
              action={
                <Button variant="outline" onClick={() => go({ show: undefined }, true)}>
                  {m.showPosts('all')}
                </Button>
              }
            >
              {m.noResultsBody}
            </EmptyState>
          ) : items.length === 0 ? (
            <EmptyState
              title={m.noMatchTitle}
              action={
                <Button variant="outline" onClick={clear}>
                  {m.clearFilters}
                </Button>
              }
            >
              {m.noMatchBody}
            </EmptyState>
          ) : show === 'results' && group === 'day' ? (
            <ul>{items.map(block)}</ul>
          ) : (
            <div className="grid gap-6" data-post-groups={group}>
              {groups.map(({ key, label, items: ofGroup }) => {
                const waiting = ofGroup.filter((item) => item.post.status === 'needs_ok').length;
                const id = `${group}-${key}`.replace(/[^a-zA-Z0-9_-]/g, '-');
                return (
                  <section key={key} aria-labelledby={id} data-post-group={label}>
                    <div className="flex flex-wrap items-baseline justify-between gap-x-3 border-b pb-1.5">
                      <h2 id={id} className="text-small font-semibold text-muted-foreground">
                        {label}
                      </h2>
                      {group === 'day' ? null : (
                        <span className="text-meta text-muted-foreground">
                          {m.postCount(ofGroup.length)}
                          {waiting > 0 ? ` · ${m.waitingCount(waiting)}` : ''}
                        </span>
                      )}
                    </div>
                    <ul>{ofGroup.map(block)}</ul>
                  </section>
                );
              })}
            </div>
          )}
        </div>
        {can.readPosts ? (
          <aside
            className="grid content-start gap-4 lg:rounded-xl lg:bg-muted/40 lg:p-4"
            aria-label={m.suggestions}
          >
            <SuggestionsPanel project={project} go={go} canWrite={can.writePosts} />
            <AskPanel project={project} posts={all} />
          </aside>
        ) : null}
      </div>
      <PostFormDialog
        open={creating}
        onOpenChange={setCreating}
        project={{ key: project.key }}
        view={null}
        channels={posts.data?.channels ?? []}
        campaigns={campaigns}
        mayUpload={can.upload}
        mayReadAssets={can.readAssets}
      />
    </div>
  );
}
