import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { BuildView, PutNoteAnswer, Ref, RefOrKind, StepMark } from '@turnkeel/protocol';
import { CheckIcon, CircleXIcon, EllipsisIcon, MinusIcon } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
  type Ref as ReactRef,
} from 'react';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { HolderMark, holderName, type Holder } from '@/components/holder-mark';
import { EmptyState, ErrorState, LoadingRows } from '@/components/states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { SuggestionBox } from '@/features/assistant/suggestion-box';
import { useSession, useWorkspace } from '@/features/session/session';
import { errorMessage, isNotFound } from '@/lib/api';
import { peopleQuery } from '@/lib/cards';
import { formatDateTime, formatDay } from '@/lib/dates';
import { holderOfRef, namesOf, type Names } from '@/lib/holders';
import { testingAbilities, type TestingAbilities } from '@/lib/permissions';
import { keys, projectsQuery } from '@/lib/queries';
import {
  archiveBuild,
  buildQuery,
  featureDone,
  featureMarkedDone,
  firstFeature,
  markFeature,
  markFeatureSeen,
  markFeedbackRead,
  markStep,
  newForTheAgent,
  newForViewer,
  progressOf,
  removedWithFeedback,
  removeScenario,
  featureTicked,
  stepDone,
  stepTicked,
} from '@/lib/testing';
import { toastFailure } from '@/lib/toast';
import { useWidth } from '@/lib/use-width';
import { cn } from '@/lib/utils';
import { messages } from '@/messages';
import { BuildMilestone } from './build-milestone';
import { NoteBox } from './note-box';
import { useSummarise } from './summarise';
import { TestersDialog } from './testers-dialog';

type Entry = BuildView['features'][number];
type StepEntry = Entry['steps'][number];

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** The width from which Testing takes two columns, a rail and the steps. */
const TWO_COLUMNS = 960;

/** Everything a part of the view reads. */
interface Context {
  ws: string;
  view: BuildView;
  viewer: Ref;
  names: Names;
  can: TestingAbilities;
  /** Who someone is, as a mark: by name, or by kind alone for a Tester. */
  markOf: (ref: RefOrKind) => Holder;
  setMark: (target: 'step' | 'feature', id: string, done: boolean) => void;
  onNoteSaved: (answer: PutNoteAnswer) => void;
  /** Opens a scenario the viewer added in the editor. */
  onEditScenario: (key: string) => void;
  /** After a write that answered with the build. */
  onAnswer: (answer: BuildView) => void;
}

/**
 * Testing for one build: the head with the build, its
 * progress and New counts, the features in a rail (a strip across the top below 960 px
 * of container), and the chosen feature's steps. The same view is the Testing tab and
 * the reading pane of a Steps line in Your turn. It lays itself out by the width of its
 * container.
 */
export function TestingView({
  buildId,
  level,
  featureKey,
  onFeature,
  switcher,
  titleRef,
  titleId,
  onArchived,
  scroll = false,
}: {
  buildId: string;
  /** `h1` in the tab, where the head reads "Testing"; `h2` in a pane, with the build's title. */
  level: 'h1' | 'h2';
  /** The feature open, by key; null opens the first with a step waiting on the viewer. */
  featureKey: string | null;
  onFeature: (key: string) => void;
  /** The build switcher, in the tab. */
  switcher?: ReactNode;
  titleRef?: ReactRef<HTMLHeadingElement>;
  titleId?: string;
  onArchived?: () => void;
  /** The rail and the steps scroll on their own, as in the tab. */
  scroll?: boolean;
}) {
  const workspace = useWorkspace();
  const { me } = useSession();
  const queryClient = useQueryClient();
  const ws = workspace.slug;
  const build = useQuery(buildQuery(ws, buildId));
  const view = build.data;
  const can = view
    ? testingAbilities(me, workspace.entry.workspace.id, view.build.projectId)
    : null;
  const people = useQuery({ ...peopleQuery(ws, null), enabled: can?.readPeople === true });
  const names = namesOf(people.data);
  const viewer: Ref = { kind: 'user', id: me.user.id };
  const [rootRef, width] = useWidth<HTMLDivElement>();
  const two = width !== null && width >= TWO_COLUMNS;

  // The feature open, and the seenAt it had when it was opened on this page: what was New
  // then stays labelled while it is open.
  const chosen =
    view === undefined
      ? undefined
      : (view.features.find(
          (entry) =>
            featureKey !== null &&
            same(entry.feature.key, featureKey) &&
            // A scenario taken out of the build is no feature to open.
            entry.steps.some((item) => item.step.removedAt === null),
        ) ?? view.features.find((entry) => entry.feature.key === firstFeature(view, viewer)));
  // The feature a build opens on is kept once chosen, so that ticking its last step does
  // not move the view to the next feature that waits.
  const chosenKey = chosen?.feature.key ?? null;
  useEffect(() => {
    if (featureKey === null && chosenKey !== null) onFeature(chosenKey);
  }, [featureKey, chosenKey, onFeature]);
  const [opened, setOpened] = useState<{ id: string; seenAt: string | null } | null>(null);
  const chosenId = chosen?.feature.id.toLowerCase() ?? null;
  const chosenSeen = chosen?.seenAt ?? null;
  const key = buildQuery(ws, buildId).queryKey;
  // The seenAt a feature had when it was opened, kept while it stays open.
  if (chosenId !== null && opened?.id !== chosenId) {
    setOpened({ id: chosenId, seenAt: chosenSeen });
  }
  useEffect(() => {
    if (chosenId === null) return;
    // Opening a feature marks it seen, and leaves the other features alone.
    void markFeatureSeen(chosenId)
      .then(({ seenAt }) => {
        queryClient.setQueryData(key, (old: BuildView | undefined) =>
          old === undefined
            ? old
            : {
                ...old,
                features: old.features.map((entry) =>
                  same(entry.feature.id, chosenId) ? { ...entry, seenAt } : entry,
                ),
              },
        );
        void queryClient.invalidateQueries({ queryKey: keys.turn(ws) });
      })
      .catch(() => undefined);
    // The seen mark is written once per opening; a changed seenAt does not open it again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chosenId, buildId]);

  const setMark = useCallback(
    (target: 'step' | 'feature', id: string, done: boolean) => {
      const before = queryClient.getQueryData<BuildView>(key);
      const mine = (marks: StepMark[], stepId: string | null, featureId: string | null) => {
        const others = marks.filter((mark) => !same(mark.userId, me.user.id));
        const own = marks.find((mark) => same(mark.userId, me.user.id));
        return [
          ...others,
          {
            id: own?.id ?? crypto.randomUUID(),
            stepId,
            featureId,
            userId: me.user.id,
            done,
            at: new Date().toISOString(),
            // The viewer's own tick takes the place of an agent's on their word.
            agentId: null,
            quote: null,
          },
        ];
      };
      // The tick shows at once, and is put back with a message if the server refuses it.
      queryClient.setQueryData(key, (old: BuildView | undefined) =>
        old === undefined
          ? old
          : {
              ...old,
              features: old.features.map((entry) =>
                target === 'feature' && same(entry.feature.id, id)
                  ? { ...entry, marks: mine(entry.marks, null, entry.feature.id) }
                  : {
                      ...entry,
                      steps: entry.steps.map((item) =>
                        target === 'step' && same(item.step.id, id)
                          ? { ...item, marks: mine(item.marks, item.step.id, null) }
                          : item,
                      ),
                    },
              ),
            },
      );
      const write = target === 'step' ? markStep(id, done) : markFeature(id, done);
      write
        .then((answer) => {
          queryClient.setQueryData(key, (old: BuildView | undefined) =>
            old === undefined ? answer : withSeen(answer, old),
          );
          void queryClient.invalidateQueries({ queryKey: keys.turn(ws) });
        })
        .catch((error: unknown) => {
          if (before) queryClient.setQueryData(key, before);
          toastFailure(`${messages.testing.markedRefused} ${errorMessage(error)}`);
          void queryClient.invalidateQueries({ queryKey: key });
        });
    },
    [queryClient, key, me.user.id, ws],
  );

  const onNoteSaved = useCallback(
    (answer: PutNoteAnswer) => {
      queryClient.setQueryData(key, (old: BuildView | undefined) =>
        old === undefined
          ? old
          : {
              ...old,
              features: old.features.map((entry) => ({
                ...entry,
                steps: entry.steps.map((item) =>
                  same(item.step.id, answer.stepId)
                    ? {
                        ...item,
                        // A deleted note leaves the person with no note on the step.
                        notes: [
                          ...item.notes.filter((other) => !same(other.userId, answer.userId)),
                          ...('deleted' in answer ? [] : [answer]),
                        ],
                      }
                    : item,
                ),
              })),
            },
      );
      void queryClient.invalidateQueries({ queryKey: keys.turn(ws) });
    },
    [queryClient, key, ws],
  );

  if (build.isPending) {
    return (
      <div ref={rootRef} aria-busy="true">
        <LoadingRows rows={4} />
      </div>
    );
  }
  if (build.isError || !view || !can) {
    if (isNotFound(build.error)) {
      return <p className="text-muted-foreground">{messages.turn.nothingAtAddress}</p>;
    }
    return (
      <ErrorState
        what={messages.testing.what}
        error={build.error}
        onRetry={() => void build.refetch()}
      />
    );
  }

  const markOf = (ref: RefOrKind): Holder => {
    if ('id' in ref && ref.kind === viewer.kind && same(ref.id, viewer.id)) return { kind: 'you' };
    // A Tester reads no names, and gets no ids: the poster and the author of a reply by
    // kind alone.
    if (!can.readPeople || !('id' in ref)) {
      return ref.kind === 'agent'
        ? { kind: 'agent', name: messages.testing.anAgent, generic: true }
        : { kind: 'person', name: messages.testing.someone, empty: true };
    }
    return holderOfRef(ref, viewer, names);
  };
  const context: Context = {
    ws,
    view,
    viewer,
    names,
    can,
    markOf,
    setMark,
    onNoteSaved,
    onEditScenario: (featureKey) => setEditing({ key: featureKey }),
    onAnswer: (answer) => {
      queryClient.setQueryData(key, (old: BuildView | undefined) =>
        old === undefined ? answer : withSeen(answer, old),
      );
      void queryClient.invalidateQueries({ queryKey: keys.turn(ws) });
    },
  };
  const fresh = newForViewer(
    view,
    opened !== null && opened.id === chosenId ? { [opened.id]: opened.seenAt } : {},
  );
  const features = view.features.filter((entry) =>
    entry.steps.some((item) => item.step.removedAt === null),
  );

  return (
    <div
      ref={rootRef}
      className={cn(
        'min-w-0',
        two && 'grid grid-cols-[360px_minmax(0,1fr)]',
        two &&
          scroll &&
          'h-[calc(100dvh-var(--shell-height)-var(--intro-height))] [@media(max-height:479.98px)]:h-auto',
      )}
    >
      <section
        aria-label={messages.testing.features}
        className={cn(
          'min-w-0',
          two && 'border-r',
          two && scroll && 'overflow-y-auto [@media(max-height:479.98px)]:overflow-visible',
        )}
      >
        <Head
          context={context}
          level={level}
          switcher={switcher}
          titleRef={titleRef}
          titleId={titleId}
          fresh={fresh.total}
          onArchived={onArchived}
          padding={two ? 'rail' : scroll ? 'page' : 'none'}
        />
        {two ? (
          <Rail
            context={context}
            features={features}
            chosen={editing === null ? chosen : undefined}
            fresh={fresh.byFeature}
            onFeature={(featureKey) => {
              setEditing(null);
              onFeature(featureKey);
            }}
          />
        ) : null}
        {two && addButton ? (
          <div className="grid gap-2 px-5 py-4">
            {addButton}
            <p className="text-meta text-muted-foreground">{messages.testing.scenariosFrom}</p>
          </div>
        ) : null}
      </section>
      <section
        aria-label={chosen?.feature.title ?? messages.testing.features}
        className={cn(
          'min-w-0',
          (two || scroll) && 'px-5 pb-12 sm:px-8',
          two && 'pt-5',
          two && scroll && 'overflow-y-auto [@media(max-height:479.98px)]:overflow-visible',
        )}
      >
        <Summarise context={context} />
        {two ? null : (
          <Strip
            viewer={viewer}
            features={features}
            chosen={editing === null ? chosen : undefined}
            fresh={fresh.byFeature}
            onFeature={(featureKey) => {
              setEditing(null);
              onFeature(featureKey);
            }}
          />
        )}
        {!two && addButton && editing === null ? <div className="mb-4">{addButton}</div> : null}
        {editing !== null ? (
          <ScenarioEditor
            key={editing.key ?? 'new'}
            view={view}
            existing={editingEntry}
            canCreateCards={can.createCards}
            onDone={(featureKey) => {
              setEditing(null);
              if (featureKey !== null) onFeature(featureKey);
            }}
            onCancel={() => setEditing(null)}
          />
        ) : chosen === undefined || features.length === 0 ? (
          <EmptyState title={messages.testing.noStepsTitle}>
            {messages.testing.noStepsBody}
          </EmptyState>
        ) : (
          <FeatureSteps
            context={context}
            entry={chosen}
            level={level}
            stepLabel={fresh.stepLabel}
            replyIsNew={fresh.replyIsNew}
          />
        )}
        {editing === null ? <Removed context={context} level={level} /> : null}
      </section>
    </div>
  );
}

/** An answer of a write, with the seen marks the page already moved kept. */
function withSeen(answer: BuildView, old: BuildView): BuildView {
  return {
    ...answer,
    features: answer.features.map((entry) => {
      const before = old.features.find((other) => same(other.feature.id, entry.feature.id));
      return before?.seenAt !== undefined && entry.seenAt !== undefined
        ? { ...entry, seenAt: later(entry.seenAt, before.seenAt) }
        : entry;
    }),
  };
}

const later = (a: string | null, b: string | null) =>
  a === null ? b : b === null ? a : a > b ? a : b;

// --- The head ------------------------------------------------------------------------------

function Head({
  context,
  level,
  switcher,
  titleRef,
  titleId,
  fresh,
  onArchived,
  padding,
}: {
  context: Context;
  level: 'h1' | 'h2';
  switcher: ReactNode;
  titleRef: ReactRef<HTMLHeadingElement> | undefined;
  titleId: string | undefined;
  fresh: number;
  onArchived: (() => void) | undefined;
  /**
   * `rail`: the head tops the rail's column; `page`: one column in the tab, as wide as
   * the steps under it, so it takes their padding; `none`: the pane pads it.
   */
  padding: 'rail' | 'page' | 'none';
}) {
  const { view, can, markOf } = context;
  const { build } = view;
  const progress = progressOf(view, context.viewer.id);
  const Heading = level;
  const posted = markOf(build.postedBy);
  const testers = build.testers.map((id) => markOf({ kind: 'user', id }));
  const forAgent = newForTheAgent(view);
  return (
    <div
      className={cn(
        'grid gap-2 border-b pb-4',
        padding === 'rail' && 'px-5 pt-4',
        padding === 'page' && 'px-5 pt-4 sm:px-8',
        padding === 'none' && 'pt-1',
      )}
    >
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-2">
        {level === 'h1' ? (
          <Heading
            ref={titleRef}
            id={titleId}
            tabIndex={-1}
            className="text-title focus-visible:outline-none"
          >
            {messages.testing.title}
          </Heading>
        ) : (
          <Heading
            ref={titleRef}
            id={titleId}
            tabIndex={-1}
            className="flex min-w-0 items-baseline gap-2 text-item break-words focus-visible:outline-none"
          >
            <span className="shrink-0 font-mono text-meta font-normal text-muted-foreground">
              {build.key}
            </span>
            <span className="min-w-0">{build.title}</span>
          </Heading>
        )}
        <div className="flex shrink-0 items-center gap-1">
          {switcher}
          <BuildMenu context={context} onArchived={onArchived} />
        </div>
      </div>
      {level === 'h1' ? (
        <p className="flex min-w-0 items-baseline gap-2 text-line font-semibold">
          <span className="shrink-0 font-mono text-meta font-normal text-muted-foreground">
            {build.key}
          </span>
          <span className="min-w-0 break-words">{build.title}</span>
        </p>
      ) : null}
      {build.archivedAt !== null ? (
        // An archived build opens all the same, read-only.
        <p className="inline-flex items-center gap-1 text-meta font-medium text-muted-foreground">
          <MinusIcon className="size-3.5" aria-hidden="true" />
          {messages.testing.archivedTag}
        </p>
      ) : null}
      {build.version !== null ? (
        <p className="font-mono text-meta text-muted-foreground">{build.version}</p>
      ) : null}
      <BuildMilestone view={view} />
      {build.note !== null && build.note.trim() !== '' ? (
        <p className="max-w-[64ch] text-meta break-words whitespace-pre-wrap text-foreground-soft">
          {build.note}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-meta text-muted-foreground">
        <span className="flex min-w-0 items-center gap-1.5">
          {messages.testing.postedBy}
          <HolderMark holder={posted} className="text-foreground-soft" />
          <time dateTime={build.updatedAt} title={formatDateTime(build.updatedAt)}>
            {formatDay(build.updatedAt)}
          </time>
        </span>
        {can.readPeople ? (
          <span
            className="flex min-w-0 items-center gap-1.5"
            title={testers.map(holderName).join(', ')}
          >
            {messages.testing.testers}
            {testers.length === 0 ? (
              <span>{messages.testing.noTesters}</span>
            ) : (
              <>
                {testers.slice(0, 2).map((holder, index) => (
                  <HolderMark key={index} holder={holder} className="text-foreground-soft" />
                ))}
                {testers.length > 2 ? (
                  <span>
                    <span aria-hidden="true">+{testers.length - 2}</span>
                    {/* The names the marks leave out, as text a screen reader reads. */}
                    <span className="sr-only">
                      {messages.testing.andOthers(testers.slice(2).map(holderName))}
                    </span>
                  </span>
                ) : null}
              </>
            )}
          </span>
        ) : null}
      </div>
      <p className="font-medium" data-testid="progress">
        {messages.testing.progress(
          progress.stepsDone,
          progress.steps,
          progress.featuresDone,
          progress.features,
        )}
      </p>
      <p className="text-meta text-muted-foreground" data-testid="new-counts">
        {can.readNotes ? (
          <>
            {messages.testing.newForAgent(forAgent)}
            {', '}
          </>
        ) : null}
        <span className="font-semibold text-primary">{messages.testing.newForYou(fresh)}</span>
      </p>
      <Meter done={progress.stepsDone} of={progress.steps} />
      <HeadButtons context={context} />
    </div>
  );
}

/**
 * A meter 4 px high: up to 24 steps one segment per step, filled when done;
 * above that one bar. It is hidden from screen readers; the sentence above says the same.
 */
function Meter({ done, of }: { done: number; of: number }) {
  if (of === 0) return null;
  if (of > 24) {
    return (
      <div
        aria-hidden="true"
        className="h-1 w-full overflow-hidden rounded-full border border-input"
      >
        <div className="h-full bg-state-passed" style={{ width: `${(done / of) * 100}%` }} />
      </div>
    );
  }
  return (
    <div aria-hidden="true" className="flex h-1 w-full gap-[3px]">
      {Array.from({ length: of }, (_, index) => (
        <span
          key={index}
          className={cn(
            'h-full flex-1 rounded-full',
            index < done ? 'bg-state-passed' : 'border border-input',
          )}
        />
      ))}
    </div>
  );
}

/** Mark feedback read and Summarise feedback, in the head. */
function HeadButtons({ context }: { context: Context }) {
  const { view, can, ws, viewer } = context;
  const { build } = view;
  const queryClient = useQueryClient();
  const [reading, setReading] = useState(false);
  const archived = build.archivedAt !== null;
  // Mark feedback read is for the member who posted the build.
  const poster =
    build.postedBy.kind === 'user' &&
    'id' in build.postedBy &&
    same(build.postedBy.id, viewer.id) &&
    can.readFeedback &&
    !archived;
  const summarise = useSummarise({
    ws,
    buildId: build.id,
    allowed: can.summarise,
    archived,
  });
  if (!poster && !summarise.showControl) return null;

  const readFeedback = async () => {
    setReading(true);
    try {
      await markFeedbackRead(build.id);
      toast(messages.testing.feedbackMarked);
      await queryClient.invalidateQueries({ queryKey: keys.builds(ws) });
      void queryClient.invalidateQueries({ queryKey: keys.turn(ws) });
    } catch (error) {
      toastFailure(errorMessage(error));
    } finally {
      setReading(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-2 pt-1">
      {poster ? (
        <Button variant="outline" pending={reading} onClick={() => void readFeedback()}>
          {messages.testing.markFeedbackRead}
        </Button>
      ) : null}
      {summarise.showControl ? (
        <SummariseControl attach={summarise.attachControl} onPress={summarise.ask} />
      ) : null}
    </div>
  );
}

/** Summarise feedback, which takes focus again when its box closes. */
function SummariseControl({
  attach,
  onPress,
}: {
  attach: (element: HTMLElement | null) => void;
  onPress: () => void;
}) {
  return (
    <Button ref={attach} variant="outline" onClick={onPress}>
      {messages.assistant.summariseFeedback}
    </Button>
  );
}

/** Testers and Archive, in an overflow menu of the head. */
function BuildMenu({
  context,
  onArchived,
}: {
  context: Context;
  onArchived: (() => void) | undefined;
}) {
  const { view, can, ws } = context;
  const { build } = view;
  const queryClient = useQueryClient();
  const projects = useQuery({ ...projectsQuery(ws), enabled: can.testers });
  const projectKey = projects.data?.find((project) => project.id === build.projectId)?.key;
  const [testersOpen, setTestersOpen] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [archiving, setArchiving] = useState(false);
  // The dialogs are opened from the menu, whose item is gone when they close: the focus
  // goes back to More, and after Archive to the view the page shows next.
  const moreRef = useRef<HTMLButtonElement>(null);
  const archivedRef = useRef(false);
  if (build.archivedAt !== null || (!can.testers && !can.archive)) return null;

  const archive = async () => {
    setArchiving(true);
    try {
      await archiveBuild(build.id);
      archivedRef.current = true;
      toast(messages.testing.archived(build.key));
      setArchiveOpen(false);
      await queryClient.invalidateQueries({ queryKey: keys.builds(ws) });
      void queryClient.invalidateQueries({ queryKey: keys.turn(ws) });
      onArchived?.();
    } catch (error) {
      toastFailure(errorMessage(error));
    } finally {
      setArchiving(false);
    }
  };

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            ref={moreRef}
            variant="ghost"
            size="icon"
            aria-label={messages.testing.moreFor(build.key)}
            title={messages.testing.moreFor(build.key)}
          >
            <EllipsisIcon aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {can.testers && projectKey ? (
            <DropdownMenuItem onSelect={() => setTestersOpen(true)}>
              {messages.testing.changeTesters}
            </DropdownMenuItem>
          ) : null}
          {can.archive ? (
            <DropdownMenuItem onSelect={() => setArchiveOpen(true)}>
              {messages.testing.archive}
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      {projectKey && can.testers ? (
        <TestersDialog
          open={testersOpen}
          onOpenChange={setTestersOpen}
          ws={ws}
          projectKey={projectKey}
          view={view}
          returnFocus={() => moreRef.current}
        />
      ) : null}
      <ConfirmDialog
        open={archiveOpen}
        onOpenChange={setArchiveOpen}
        title={messages.testing.archiveTitle(build.key)}
        confirmLabel={messages.testing.archive}
        onConfirm={() => void archive()}
        pending={archiving}
        returnFocus={() => (archivedRef.current ? null : moreRef.current)}
      >
        {messages.testing.archiveBody}
      </ConfirmDialog>
    </>
  );
}

/** The suggestion box of Summarise feedback, at the top of the steps. */
function Summarise({ context }: { context: Context }) {
  const { view, can, ws, names } = context;
  const summarise = useSummarise({
    ws,
    buildId: view.build.id,
    allowed: can.summarise,
    archived: view.build.archivedAt !== null,
  });
  const workspace = useWorkspace();
  if (!summarise.showBox) return null;
  return (
    <div className="mb-5">
      <SuggestionBox
        suggestionKey={summarise.key}
        names={names}
        accept={null}
        onAskAgain={summarise.ask}
        manage={workspace.abilities.manageAssistant}
        ws={ws}
        returnFocus={summarise.returnFocus}
      />
    </div>
  );
}

// --- The features ----------------------------------------------------------------------------

/** The features in a rail, one line each. */
function Rail({
  context,
  features,
  chosen,
  fresh,
  onFeature,
}: {
  context: Context;
  features: readonly Entry[];
  chosen: Entry | undefined;
  fresh: ReadonlyMap<string, number>;
  onFeature: (key: string) => void;
}) {
  return (
    <ul aria-label={messages.testing.features}>
      {features.map((entry) => {
        const count = fresh.get(entry.feature.id.toLowerCase()) ?? 0;
        const done = featureDone(entry, context.viewer.id);
        const steps = entry.steps.filter((item) => item.step.removedAt === null).length;
        const current = chosen?.feature.id === entry.feature.id;
        return (
          <li key={entry.feature.id} className="border-b">
            <button
              type="button"
              aria-current={current ? 'true' : undefined}
              aria-label={messages.testing.featureLabel(entry.feature.title, count, done)}
              onClick={() => onFeature(entry.feature.key)}
              data-touch
              className={cn(
                'flex min-h-11 w-full items-center gap-2 px-5 py-2.5 text-left ring-inside transition-colors hover:bg-muted',
                'aria-[current=true]:border-s-[3px] aria-[current=true]:border-primary aria-[current=true]:bg-selected aria-[current=true]:ps-[17px]',
              )}
            >
              {done ? (
                <CheckIcon className="size-3.5 shrink-0 text-state-passed" aria-hidden="true" />
              ) : null}
              <span className="min-w-0 flex-1 truncate font-semibold" title={entry.feature.title}>
                {entry.feature.title}
              </span>
              <span className="shrink-0 text-small text-muted-foreground tabular-nums">
                {messages.testing.featureSteps(steps)}
              </span>
              {count > 0 ? (
                <Badge variant="new" aria-hidden="true">
                  {messages.testing.countNew(count)}
                </Badge>
              ) : null}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** The features as a strip across the top, one row that scrolls sideways. */
function Strip({
  viewer,
  features,
  chosen,
  fresh,
  onFeature,
}: {
  viewer: Ref;
  features: readonly Entry[];
  chosen: Entry | undefined;
  fresh: ReadonlyMap<string, number>;
  onFeature: (key: string) => void;
}) {
  if (features.length === 0) return null;
  return (
    // `relative`, so that nothing positioned inside it, such as screen-reader text, can
    // reach past the strip and make the page scroll sideways.
    <div
      role="group"
      aria-label={messages.testing.features}
      className="relative -mx-1 mb-4 flex gap-2 overflow-x-auto px-1 py-2"
    >
      {features.map((entry) => {
        const count = fresh.get(entry.feature.id.toLowerCase()) ?? 0;
        const current = chosen?.feature.id === entry.feature.id;
        const done = featureDone(entry, viewer.id);
        return (
          <Button
            key={entry.feature.id}
            variant="outline"
            aria-pressed={current}
            onClick={() => onFeature(entry.feature.key)}
            className="max-w-[min(20rem,80vw)] shrink-0"
          >
            {/* A tick for a feature done, as the rail has. */}
            {done ? <CheckIcon className="text-state-passed" aria-hidden="true" /> : null}
            <span className="min-w-0 truncate" title={entry.feature.title}>
              {entry.feature.title}
            </span>
            {done ? <span className="sr-only">, {messages.testing.featureDone}</span> : null}
            {count > 0 ? (
              <Badge variant="new">
                <span className="sr-only">, </span>
                {messages.testing.countNew(count)}
              </Badge>
            ) : null}
          </Button>
        );
      })}
    </div>
  );
}

// --- The steps -------------------------------------------------------------------------------

function FeatureSteps({
  context,
  entry,
  level,
  stepLabel,
  replyIsNew,
}: {
  context: Context;
  entry: Entry;
  level: 'h1' | 'h2';
  stepLabel: (stepId: string) => 'new' | 'updated' | null;
  replyIsNew: (replyId: string) => boolean;
}) {
  const { can, viewer, setMark, view } = context;
  const Heading = level === 'h1' ? 'h2' : 'h3';
  const marked = featureMarkedDone(entry, viewer.id);
  const archived = view.build.archivedAt !== null;
  const steps = entry.steps.filter((item) => item.step.removedAt === null);
  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 pb-2">
        <Heading className="min-w-0 text-item break-words">{entry.feature.title}</Heading>
        {can.mark && !archived ? (
          <Button
            variant="outline"
            aria-pressed={marked}
            onClick={() => setMark('feature', entry.feature.id, !marked)}
          >
            {marked ? <CheckIcon aria-hidden="true" /> : null}
            {messages.testing.markFeatureDone}
          </Button>
        ) : null}
      </div>
      {entry.feature.summary ? (
        <p className="max-w-[64ch] pb-2 text-meta text-muted-foreground">{entry.feature.summary}</p>
      ) : null}
      {entry.feature.addedBy !== null ? <ScenarioLine context={context} entry={entry} /> : null}
      {entry.marks
        .filter(
          (mark) =>
            mark.done &&
            mark.agentId !== null &&
            (same(mark.userId, viewer.id) || (can.readNotes && can.readPeople)),
        )
        .map((mark) => (
          <div key={mark.id} className="pb-2">
            <OnWordLine
              context={context}
              words={messages.testing.onWordFeature(
                agentName(context, mark.agentId ?? ''),
                holderName(context.markOf({ kind: 'user', id: mark.userId })),
              )}
              agentId={mark.agentId ?? ''}
              quote={mark.quote}
            />
          </div>
        ))}
      <ol className="border-t">
        {steps.map((item) => (
          <StepBlock
            key={item.step.id}
            context={context}
            entry={entry}
            item={item}
            label={stepLabel(item.step.id)}
            replyIsNew={replyIsNew}
            level={level}
          />
        ))}
      </ol>
    </div>
  );
}

/**
 * Who added a scenario, its platform and whom it is asked of; for the person who added it,
 * Change and Remove until a step of it is ticked.
 */
function ScenarioLine({ context, entry }: { context: Context; entry: Entry }) {
  const { view, viewer, markOf, can } = context;
  const [removing, setRemoving] = useState(false);
  const [pending, setPending] = useState(false);
  const added = entry.feature.addedBy;
  if (added === null) return null;
  const by = markOf(added);
  const mine = 'id' in added && same(added.id, viewer.id);
  const ticked = featureTicked(entry);
  const mayChange = mine && can.post && view.build.archivedAt === null;
  const remove = async () => {
    setPending(true);
    try {
      context.onAnswer(await removeScenario(view.build.id, entry.feature.key));
      toast(messages.testing.scenarioRemoved);
      setRemoving(false);
    } catch (error) {
      toastFailure(errorMessage(error));
    } finally {
      setPending(false);
    }
  };
  return (
    <div
      className="flex flex-wrap items-center gap-x-3 gap-y-1 pb-3 text-meta text-muted-foreground"
      data-scenario-by
    >
      <span className="flex min-w-0 items-center gap-1.5">
        {messages.testing.scenarioBy}
        <HolderMark holder={by} className="text-foreground-soft" />
      </span>
      {entry.feature.platform !== null ? (
        <span>{messages.testing.platform(entry.feature.platform)}</span>
      ) : null}
      {entry.feature.askTesters ? null : (
        <span>{messages.testing.scenarioAskedOf(holderName(by))}</span>
      )}
      {mayChange && !ticked ? (
        <span className="flex gap-1">
          <Button
            variant="outline"
            size="sm"
            className="max-sm:h-11"
            aria-label={messages.testing.scenarioEditLabel(entry.feature.title)}
            onClick={() => context.onEditScenario(entry.feature.key)}
          >
            {messages.testing.scenarioEdit}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="max-sm:h-11"
            aria-label={messages.testing.scenarioRemoveLabel(entry.feature.title)}
            onClick={() => setRemoving(true)}
          >
            {messages.testing.scenarioRemove}
          </Button>
        </span>
      ) : mayChange ? (
        <span>{messages.testing.scenarioLocked}</span>
      ) : null}
      <ConfirmDialog
        open={removing}
        onOpenChange={setRemoving}
        title={messages.testing.scenarioRemoveTitle(entry.feature.title)}
        confirmLabel={messages.testing.scenarioRemove}
        onConfirm={() => void remove()}
        pending={pending}
      >
        {messages.testing.scenarioRemoveBody}
      </ConfirmDialog>
    </div>
  );
}

/** One step. */
function StepBlock({
  context,
  entry,
  item,
  label,
  replyIsNew,
  level,
  removed = false,
}: {
  context: Context;
  entry: Entry;
  item: StepEntry;
  label: 'new' | 'updated' | null;
  replyIsNew: (replyId: string) => boolean;
  level: 'h1' | 'h2';
  removed?: boolean;
}) {
  const { can, viewer, setMark, view, markOf } = context;
  const { step } = item;
  const textId = useId();
  const archived = view.build.archivedAt !== null;
  const ticked = stepTicked(item, viewer.id);
  const done = stepDone(entry, item, viewer.id);
  const own = item.notes.find((note) => same(note.userId, viewer.id)) ?? null;
  const others = item.notes.filter((note) => !same(note.userId, viewer.id) && note.text !== '');
  // A tick an agent set on a person's word is the agent's on their word, never the
  // person's own tick: it has its own line, not a name in "Ticked by".
  const tickedBy = item.marks.filter(
    (mark) => mark.done && mark.agentId === null && !same(mark.userId, viewer.id),
  );
  const onWord = item.marks.filter(
    (mark) =>
      mark.done &&
      mark.agentId !== null &&
      (same(mark.userId, viewer.id) || (can.readNotes && can.readPeople)),
  );
  const Section = level === 'h1' ? 'h3' : 'h4';
  return (
    <li className="grid gap-3 border-b py-4" aria-labelledby={textId}>
      <div className="flex items-start gap-3">
        {can.mark && !archived && !removed ? (
          <label data-touch className="flex min-w-0 flex-1 cursor-pointer items-start gap-3">
            <span className="flex h-[22px] items-center">
              <Checkbox
                checked={ticked}
                aria-label={messages.testing.stepTick(step.n)}
                aria-describedby={textId}
                onCheckedChange={(on) => setMark('step', step.id, on === true)}
              />
            </span>
            <StepText id={textId} n={step.n} text={step.text} done={done && !ticked} />
          </label>
        ) : (
          <div className="flex min-w-0 flex-1 items-start gap-3">
            {done ? (
              <CheckIcon className="mt-1 size-3.5 shrink-0 text-state-passed" aria-hidden="true" />
            ) : null}
            <StepText id={textId} n={step.n} text={step.text} done={false} />
          </div>
        )}
        {label !== null && !removed ? (
          <Badge variant="new" className="mt-0.5">
            {label === 'new' ? messages.testing.newTag : messages.testing.updated}
          </Badge>
        ) : null}
      </div>
      {step.expect !== null ? (
        <p className="max-w-[64ch] text-meta text-muted-foreground">
          {messages.testing.shouldHappen(step.expect)}
        </p>
      ) : null}
      {step.agentRun !== null ? <AgentRun context={context} item={item} /> : null}
      {item.replies.length > 0 ? (
        <ul className="grid gap-3">
          {item.replies.map((reply) => (
            <li key={reply.id} className="grid gap-1">
              <p className="flex flex-wrap items-center gap-1.5 text-meta text-muted-foreground">
                {messages.testing.replyFrom}
                <HolderMark holder={markOf(reply.by)} className="text-foreground-soft" />
                <time dateTime={reply.at}>{formatDateTime(reply.at)}</time>
                {replyIsNew(reply.id) ? (
                  <Badge variant="new">{messages.testing.newTag}</Badge>
                ) : null}
              </p>
              <p className="max-w-[64ch] text-reading break-words whitespace-pre-wrap">
                {reply.text}
              </p>
            </li>
          ))}
        </ul>
      ) : null}
      {own !== null && own.agentId !== null ? (
        <OnWordLine
          context={context}
          words={messages.testing.onWordOwnNote(agentName(context, own.agentId))}
          agentId={own.agentId}
          quote={own.quote}
        />
      ) : null}
      <NoteBox
        stepId={step.id}
        n={step.n}
        userId={viewer.id}
        note={own}
        editable={can.note && !archived && !removed}
        onSaved={context.onNoteSaved}
      />
      {can.readNotes && others.length > 0 ? (
        <section className="grid gap-2">
          <Section className="section-label">{messages.testing.otherNotes}</Section>
          <ul className="grid gap-2">
            {others.map((note) => (
              <li key={note.id} className="grid gap-0.5">
                <p className="flex flex-wrap items-center gap-1.5 text-meta text-muted-foreground">
                  {note.agentId === null ? (
                    <HolderMark
                      holder={markOf({ kind: 'user', id: note.userId })}
                      className="text-foreground-soft"
                    />
                  ) : (
                    <span className="text-foreground-soft">
                      {messages.testing.onWordNote(
                        agentName(context, note.agentId),
                        holderName(markOf({ kind: 'user', id: note.userId })),
                      )}
                    </span>
                  )}
                  <time dateTime={note.at}>{formatDateTime(note.at)}</time>
                </p>
                <p className="max-w-[64ch] text-reading break-words whitespace-pre-wrap">
                  {note.text}
                </p>
                {note.agentId !== null && note.quote !== null ? (
                  <Quoted context={context} agentId={note.agentId} quote={note.quote} />
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {onWord.map((mark) => (
        <OnWordLine
          key={mark.id}
          context={context}
          words={messages.testing.onWordTicked(
            agentName(context, mark.agentId ?? ''),
            holderName(markOf({ kind: 'user', id: mark.userId })),
          )}
          agentId={mark.agentId ?? ''}
          quote={mark.quote}
        />
      ))}
      {can.readNotes && can.readPeople && tickedBy.length > 0 ? (
        <p className="text-meta text-muted-foreground">
          {messages.testing.tickedBy(
            tickedBy
              .map((mark) => holderName(markOf({ kind: 'user', id: mark.userId })))
              .join(', '),
          )}
        </p>
      ) : null}
    </li>
  );
}

/** The name of an agent, as the viewer may know it. */
function agentName(context: Context, agentId: string): string {
  return holderName(context.markOf({ kind: 'agent', id: agentId }));
}

function StepText({ id, n, text, done }: { id: string; n: number; text: string; done: boolean }) {
  return (
    <span id={id} className="flex min-w-0 items-baseline gap-2 text-[0.875rem] leading-[22px]">
      <span className="shrink-0 text-muted-foreground tabular-nums">{n}</span>
      <span className="min-w-0 font-medium break-words">{text}</span>
      {done ? <span className="sr-only">, {messages.testing.featureDone}</span> : null}
    </span>
  );
}

/** The agent's own run of a step, in an inset box. */
function AgentRun({ context, item }: { context: Context; item: StepEntry }) {
  const run = item.step.agentRun;
  if (run === null) return null;
  const passed = run.result === 'pass';
  return (
    <div className="grid max-w-[64ch] gap-2 rounded-lg border bg-muted p-3">
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-meta">
        <span className="text-muted-foreground">{messages.testing.agentRun}</span>
        <HolderMark holder={context.markOf(run.by)} className="text-foreground-soft" />
        <span
          className={cn(
            'inline-flex items-center gap-1 font-medium',
            passed ? 'text-state-passed' : 'text-state-failed',
          )}
        >
          {passed ? (
            <CheckIcon className="size-3.5" aria-hidden="true" />
          ) : (
            <CircleXIcon className="size-3.5" aria-hidden="true" />
          )}
          {passed ? messages.testing.runPassed : messages.testing.runFailed}
        </span>
        <time className="text-muted-foreground" dateTime={run.at}>
          {formatDateTime(run.at)}
        </time>
      </p>
      {run.note !== null ? (
        <p className="text-reading break-words whitespace-pre-wrap">{run.note}</p>
      ) : null}
      {run.fileIds.length > 0 ? (
        <ul className="flex flex-wrap gap-2">
          {run.fileIds.map((fileId, index) => {
            const label = messages.testing.screenshot(index + 1, item.step.n);
            return (
              <li key={fileId}>
                <a
                  href={`/api/v1/files/${encodeURIComponent(fileId)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="block rounded-lg"
                  title={label}
                >
                  <img
                    src={`/api/v1/files/${encodeURIComponent(fileId)}`}
                    alt={label}
                    loading="lazy"
                    className="h-28 w-auto max-w-full rounded-lg border bg-background object-contain"
                  />
                </a>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}

/** "Feedback on steps that have since been removed", under the last step. */
function Removed({ context, level }: { context: Context; level: 'h1' | 'h2' }) {
  const removed = removedWithFeedback(context.view);
  if (removed.length === 0) return null;
  const Heading = level === 'h1' ? 'h2' : 'h3';
  return (
    <section className="mt-8 grid gap-2">
      <Heading className="text-line font-semibold text-foreground-soft">
        {messages.testing.removedTitle}
      </Heading>
      <ul className="border-t">
        {removed.map((item) => {
          const entry = context.view.features.find((one) => one.feature.id === item.feature.id)!;
          return (
            <StepBlock
              key={item.step.id}
              context={context}
              entry={entry}
              item={item}
              label={null}
              replyIsNew={() => false}
              level={level}
              removed
            />
          );
        })}
      </ul>
    </section>
  );
}
