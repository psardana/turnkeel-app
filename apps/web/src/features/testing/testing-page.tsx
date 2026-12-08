import { useQuery } from '@tanstack/react-query';
import { getRouteApi, useNavigate } from '@tanstack/react-router';
import { CheckIcon, ChevronDownIcon } from 'lucide-react';
import { useCallback, useEffect, useRef } from 'react';
import { EmptyState, ErrorState, LoadingRows, useDocumentTitle } from '@/components/states';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useSession, useWorkspace } from '@/features/session/session';
import { formatDay } from '@/lib/dates';
import { testingAbilities } from '@/lib/permissions';
import { projectsQuery } from '@/lib/queries';
import { takeViewHeadingFocus } from '@/lib/return-focus';
import { buildsQuery } from '@/lib/testing';
import { messages } from '@/messages';
import type { TestingSearch } from './search';
import { TestingView } from './testing-view';

const route = getRouteApi('/_app/w/$ws/ship/testing');

/**
 * Testing, a section of Ship: one project's builds, one at a time,
 * with a build switcher. The project, the build and the feature open are in the URL.
 * With no project named it opens the first project whose builds the viewer reads, which
 * is where a Tester lands.
 */
export function TestingPage() {
  const search = route.useSearch();
  const workspace = useWorkspace();
  const { me } = useSession();
  const navigate = useNavigate();
  const projects = useQuery(projectsQuery(workspace.slug));
  const readable = (projects.data ?? []).filter(
    (project) => testingAbilities(me, workspace.entry.workspace.id, project.id).read,
  );
  const project = readable.find(
    (candidate) => candidate.key.toUpperCase() === search.project?.toUpperCase(),
  );
  useDocumentTitle([messages.testing.title, search.project ?? null]);

  const go = useCallback(
    (next: TestingSearch, replace = false) =>
      void navigate({
        to: '/w/$ws/ship/testing',
        params: { ws: workspace.slug },
        search: (previous: TestingSearch) => ({ ...previous, ...next }),
        replace,
      }),
    [navigate, workspace.slug],
  );

  // No project named, or one the viewer reads no build of: the first one they may read,
  // which is where a Tester lands.
  const firstKey = readable[0]?.key;
  const missing = projects.isSuccess && project === undefined && firstKey !== undefined;
  useEffect(() => {
    if (missing) go({ project: firstKey, build: undefined, feature: undefined }, true);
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
        <Title />
        <EmptyState title={messages.testing.noProjectsTitle}>
          {messages.testing.noProjectsBody}
        </EmptyState>
      </Padded>
    );
  }
  if (!project) {
    return (
      <Padded>
        <LoadingRows rows={6} />
      </Padded>
    );
  }
  return <ProjectBuilds projectKey={project.key} search={search} go={go} />;
}

function Padded({ children }: { children: React.ReactNode }) {
  return <div className="page py-6">{children}</div>;
}

/** The view's h1 when there is no build to show. `afterRef` holds a build just archived, whose page this follows. */
function Title({ afterRef }: { afterRef?: React.RefObject<string | null> }) {
  return (
    <h1
      ref={(node) => {
        if (!node) return;
        if (afterRef?.current) {
          afterRef.current = null;
          node.focus({ preventScroll: true });
          return;
        }
        takeViewHeadingFocus(node);
      }}
      tabIndex={-1}
      className="mb-2 text-title focus-visible:outline-none"
    >
      {messages.testing.title}
    </h1>
  );
}

function ProjectBuilds({
  projectKey,
  search,
  go,
}: {
  projectKey: string;
  search: TestingSearch;
  go: (next: TestingSearch, replace?: boolean) => void;
}) {
  const workspace = useWorkspace();
  const builds = useQuery(buildsQuery(workspace.slug, projectKey));
  // The build just archived, until the next one shown has taken the focus.
  const archivedRef = useRef<string | null>(null);
  const items = builds.data?.items ?? [];
  const named = search.build?.toLowerCase();
  const live =
    named === undefined ? undefined : items.find((build) => build.key.toLowerCase() === named);
  // A build named in the URL that is not among the live ones may be archived: it is looked
  // up with the archived ones, and opens read-only.
  const all = useQuery({
    ...buildsQuery(workspace.slug, projectKey, { archived: true }),
    enabled: builds.isSuccess && named !== undefined && live === undefined,
  });
  const chosen =
    named === undefined
      ? items[0]
      : (live ?? all.data?.items.find((build) => build.key.toLowerCase() === named));
  const chosenKey = chosen?.key;
  // One function for as long as the build is the same: the view pins its first feature
  // with it, once.
  const onFeature = useCallback(
    (feature: string) => go({ build: chosenKey, feature }, true),
    [go, chosenKey],
  );
  if (builds.isPending || (named !== undefined && live === undefined && all.isPending))
    return (
      <Padded>
        <LoadingRows rows={6} />
      </Padded>
    );
  const failed = builds.isError ? builds : all.isError ? all : null;
  if (failed) {
    return (
      <Padded>
        <ErrorState
          what={messages.testing.whatList}
          error={failed.error}
          onRetry={() => void failed.refetch()}
        />
      </Padded>
    );
  }
  const switcher =
    items.length === 0 ? null : (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="outline"
            aria-label={
              chosen ? messages.testing.buildSwitcher(chosen.key) : messages.testing.buildsMenu
            }
          >
            <span className="text-muted-foreground">{messages.testing.build}</span>
            {chosen ? (
              <span className="max-w-40 truncate font-mono font-normal">{chosen.key}</span>
            ) : null}
            <ChevronDownIcon className="text-muted-foreground" aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-72">
          <DropdownMenuLabel>{messages.testing.buildsMenu}</DropdownMenuLabel>
          {items.map((build) => (
            <DropdownMenuItem
              key={build.id}
              onSelect={() => go({ build: build.key, feature: undefined })}
            >
              <span className="grid min-w-0">
                <span className="truncate">{build.title}</span>
                <span className="truncate font-mono text-small text-muted-foreground">
                  {build.key} · {formatDay(build.updatedAt)}
                </span>
              </span>
              {build.id === chosen?.id ? (
                <CheckIcon className="ml-auto text-foreground" aria-hidden="true" />
              ) : null}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    );
  if (!chosen) {
    // A key nobody has, or none at all: never another build in its place.
    return (
      <Padded>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-3">
          <Title afterRef={archivedRef} />
          {switcher}
        </div>
        {named === undefined ? (
          <EmptyState title={messages.testing.noBuildsTitle}>
            {messages.testing.noBuildsBody}
          </EmptyState>
        ) : (
          <p className="text-muted-foreground">{messages.turn.nothingAtAddress}</p>
        )}
      </Padded>
    );
  }
  const chosenId = chosen.id;
  return (
    <TestingView
      key={chosenId}
      buildId={chosenId}
      level="h1"
      featureKey={search.feature ?? null}
      onFeature={onFeature}
      switcher={switcher}
      titleRef={(node) => {
        if (!node) return;
        // After Archive the h1 of the build now shown takes the focus.
        if (archivedRef.current !== null && archivedRef.current !== chosenId) {
          archivedRef.current = null;
          node.focus({ preventScroll: true });
          return;
        }
        takeViewHeadingFocus(node);
      }}
      onArchived={() => {
        archivedRef.current = chosenId;
        go({ build: undefined, feature: undefined }, true);
      }}
      scroll
    />
  );
}
