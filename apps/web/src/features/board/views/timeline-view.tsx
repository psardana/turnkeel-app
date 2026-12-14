import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { PlanCard, PlanGate, Timeline } from '@turnkeel/protocol';
import { EllipsisIcon, FlagIcon, PlusIcon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { HolderMark } from '@/components/holder-mark';
import { DueMark } from '@/components/planning-tags';
import { EmptyState, ErrorState, LoadingRows } from '@/components/states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { errorMessage } from '@/lib/api';
import { stripScale } from '@/lib/board-views';
import { formatDate } from '@/lib/dates';
import { planningKeys, removeMilestone, timelineQuery } from '@/lib/planning';
import { keys } from '@/lib/queries';
import { toastFailure } from '@/lib/toast';
import { cn } from '@/lib/utils';
import { messages } from '@/messages';
import {
  BuildLink,
  CardLink,
  Closed,
  GateLink,
  GateState,
  holderOfCard,
  holderOfGate,
  StateTag,
  type ViewContext,
} from './common';
import { MilestoneDialog, type MilestoneDraft } from './milestone-dialog';

const m = messages.boardViews;

type TimelineMilestone = Timeline['milestones'][number];

/**
 * The Timeline: from 1024 px a strip of the
 * milestones with the launch date and today; then one section per milestone in date
 * order, with how much of it is done and its cards, gates and builds; and at the end
 * what belongs to no milestone, closed. Whoever has `milestone.write` makes and changes
 * milestones here.
 */
export function TimelineView({ context }: { context: ViewContext }) {
  const timeline = useQuery(timelineQuery(context.slug, context.project, context.query));
  const [dialog, setDialog] = useState<{ milestone: MilestoneDraft | null } | null>(null);
  const newButton = useRef<HTMLButtonElement>(null);

  // A marker of the strip, or a link from the Calendar, brings its section into view.
  const loaded = timeline.isSuccess;
  useEffect(() => {
    if (!loaded) return;
    const hash = window.location.hash.slice(1);
    if (!hash.startsWith('milestone-')) return;
    document.getElementById(hash)?.scrollIntoView({ block: 'start' });
  }, [loaded]);

  return (
    <div className="px-6 pt-4 pb-10 max-sm:px-4">
      {context.can.writeMilestones ? (
        <div className="mb-4 flex justify-end">
          <Button ref={newButton} variant="outline" onClick={() => setDialog({ milestone: null })}>
            <PlusIcon aria-hidden="true" />
            {m.timeline.newMilestone}
          </Button>
        </div>
      ) : null}
      {timeline.isPending ? (
        <LoadingRows rows={5} />
      ) : timeline.isError ? (
        <ErrorState
          what={m.timeline.what}
          error={timeline.error}
          onRetry={() => void timeline.refetch()}
        />
      ) : (
        <TimelineBody
          context={context}
          timeline={timeline.data}
          onEdit={(milestone) => setDialog({ milestone })}
        />
      )}
      {dialog ? (
        <MilestoneDialog
          open
          onOpenChange={(open) => {
            if (!open) setDialog(null);
          }}
          slug={context.slug}
          project={context.project}
          milestone={dialog.milestone}
          returnFocus={dialog.milestone === null ? () => newButton.current : undefined}
        />
      ) : null}
    </div>
  );
}

function TimelineBody({
  context,
  timeline,
  onEdit,
}: {
  context: ViewContext;
  timeline: Timeline;
  onEdit: (milestone: MilestoneDraft) => void;
}) {
  const none = timeline.none.cards.length + timeline.none.gates.length;
  return (
    <>
      {timeline.milestones.length === 0 ? (
        <EmptyState title={m.timeline.emptyTitle}>
          {context.can.writeMilestones ? m.timeline.emptyBodyWriter : m.timeline.emptyBody}
        </EmptyState>
      ) : (
        <>
          {context.narrow ? null : <Strip timeline={timeline} />}
          <div className="grid gap-10">
            {timeline.milestones.map((milestone) => (
              <MilestoneSection
                key={milestone.id}
                context={context}
                milestone={milestone}
                onEdit={onEdit}
              />
            ))}
          </div>
        </>
      )}
      {none > 0 ? (
        <div className="mt-10">
          <Closed label={m.timeline.noneCount(none)}>
            <ItemGroups context={context} cards={timeline.none.cards} gates={timeline.none.gates} />
          </Closed>
        </div>
      ) : null}
    </>
  );
}

/**
 * The strip: a hairline axis from the earliest milestone to the latest,
 * today included, each milestone a flag and its name, cut at 120 px, and today a line in
 * the accent. Each marker is a link to its section.
 */
function Strip({ timeline }: { timeline: Timeline }) {
  const marks = timeline.milestones.map((one) => ({
    id: one.id,
    key: one.key,
    name: one.name,
    on: one.on,
  }));
  const launchHasMilestone = timeline.milestones.some((one) => one.launch);
  const dates = marks.map((mark) => mark.on);
  if (timeline.launchDate !== null && !launchHasMilestone) dates.push(timeline.launchDate);
  const at = stripScale(dates, timeline.today);
  const percent = (date: string) => `${(at(date) * 100).toFixed(3)}%`;
  return (
    <nav aria-label={m.timeline.strip} className="mb-8 px-16">
      <div className="relative h-16">
        <div aria-hidden="true" className="absolute inset-x-0 top-7 h-px bg-border" />
        <div
          aria-hidden="true"
          className="absolute top-0 bottom-0 w-px bg-primary"
          style={{ left: percent(timeline.today) }}
        >
          <span className="absolute -top-0.5 left-1 text-micro font-semibold text-primary">
            {m.today}
          </span>
        </div>
        <ul>
          {marks.map((mark) => (
            <li
              key={mark.id}
              className="absolute top-5 flex -translate-x-1/2 flex-col items-center"
              style={{ left: percent(mark.on) }}
            >
              <a
                href={`#milestone-${mark.key}`}
                onClick={(event) => {
                  event.preventDefault();
                  const section = document.getElementById(`milestone-${mark.key}`);
                  section?.scrollIntoView({ block: 'start' });
                  section?.querySelector<HTMLElement>('h2')?.focus({ preventScroll: true });
                }}
                className="ring-inside flex flex-col items-center gap-0.5 rounded-sm px-1 hover:text-foreground"
              >
                <FlagIcon aria-hidden="true" className="size-3.5 text-muted-foreground" />
                <span className="max-w-[120px] truncate text-small text-foreground-soft">
                  {mark.name}
                </span>
              </a>
            </li>
          ))}
          {timeline.launchDate !== null && !launchHasMilestone ? (
            <li
              className="absolute top-5 flex -translate-x-1/2 flex-col items-center"
              style={{ left: percent(timeline.launchDate) }}
            >
              <span className="flex flex-col items-center gap-0.5 px-1">
                <FlagIcon aria-hidden="true" className="size-3.5 text-muted-foreground" />
                <span className="text-small text-foreground-soft">{m.launch}</span>
              </span>
            </li>
          ) : null}
        </ul>
      </div>
    </nav>
  );
}

/** A meter 4 px high like Testing's: one segment per item up to 24, else one bar. */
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

function MilestoneSection({
  context,
  milestone,
  onEdit,
}: {
  context: ViewContext;
  milestone: TimelineMilestone;
  onEdit: (milestone: MilestoneDraft) => void;
}) {
  const headingId = `milestone-${milestone.key}-name`;
  const queryClient = useQueryClient();
  const menuButton = useRef<HTMLButtonElement>(null);
  const [removing, setRemoving] = useState(false);
  const [pending, setPending] = useState(false);
  // The launch milestone's date and its removal need `project.update`; a milestone
  // that a gate file names is not removed.
  const mayEdit = context.can.writeMilestones && (!milestone.launch || context.can.launch);
  const mayRemove =
    context.can.remove &&
    milestone.gateFiles.length === 0 &&
    (!milestone.launch || context.can.launch);
  const empty =
    milestone.cards.length === 0 && milestone.gates.length === 0 && milestone.builds.length === 0;

  const remove = async () => {
    setPending(true);
    try {
      await removeMilestone(milestone.id);
      toast(m.timeline.removed(milestone.name));
      setRemoving(false);
      void queryClient.invalidateQueries({ queryKey: planningKeys.all(context.slug) });
      void queryClient.invalidateQueries({ queryKey: keys.board(context.slug) });
    } catch (failure) {
      toastFailure(errorMessage(failure));
    } finally {
      setPending(false);
    }
  };

  return (
    <section id={`milestone-${milestone.key}`} aria-labelledby={headingId} className="scroll-mt-4">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2
          id={headingId}
          tabIndex={-1}
          className="text-line font-semibold focus-visible:outline-none"
        >
          {milestone.name}
        </h2>
        <span className="font-mono text-meta text-muted-foreground">{milestone.key}</span>
        <span className="text-meta text-foreground-soft">{formatDate(milestone.on)}</span>
        {milestone.launch ? <Badge>{m.launch}</Badge> : null}
        {milestone.pastItsDate ? (
          <StateTag state="changes">{m.timeline.pastItsDate}</StateTag>
        ) : null}
        {mayEdit || mayRemove ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                ref={menuButton}
                variant="ghost"
                size="icon-sm"
                className="ml-auto self-center"
                aria-label={m.timeline.options(milestone.name)}
                title={m.timeline.options(milestone.name)}
              >
                <EllipsisIcon aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {mayEdit ? (
                <DropdownMenuItem
                  onSelect={() =>
                    onEdit({
                      id: milestone.id,
                      key: milestone.key,
                      name: milestone.name,
                      on: milestone.on,
                      description: milestone.description,
                    })
                  }
                >
                  {m.timeline.edit}
                </DropdownMenuItem>
              ) : null}
              {mayRemove ? (
                <DropdownMenuItem onSelect={() => setRemoving(true)}>
                  {m.timeline.remove}
                </DropdownMenuItem>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>
      <div className="mt-2 grid max-w-md gap-1.5">
        <p className="text-meta text-muted-foreground">
          {m.timeline.progress(milestone.progress.done, milestone.progress.of)}
        </p>
        <Meter done={milestone.progress.done} of={milestone.progress.of} />
      </div>
      {milestone.gateFiles.length > 0 ? (
        <p className="mt-2 text-meta text-muted-foreground">
          {m.timeline.namedBy(milestone.gateFiles)}
        </p>
      ) : null}
      {milestone.description ? (
        // No Markdown pipeline yet: the text is shown with its line breaks.
        <p className="mt-3 max-w-[64ch] text-reading whitespace-pre-wrap">
          {milestone.description}
        </p>
      ) : null}
      {empty ? (
        <p className="mt-4 text-muted-foreground">{m.timeline.nothingInIt}</p>
      ) : (
        <div className="mt-4">
          <ItemGroups
            context={context}
            cards={milestone.cards}
            gates={milestone.gates}
            builds={milestone.builds}
          />
        </div>
      )}
      <ConfirmDialog
        open={removing}
        onOpenChange={setRemoving}
        title={m.timeline.removeTitle(milestone.name)}
        confirmLabel={m.timeline.removeConfirm}
        onConfirm={() => void remove()}
        pending={pending}
        returnFocus={() => menuButton.current}
      >
        {m.timeline.removeBody(milestone.cards.length)}
      </ConfirmDialog>
    </section>
  );
}

/** Cards, Gates and Builds under their section labels, each a list of compact lines. */
function ItemGroups({
  context,
  cards,
  gates,
  builds = [],
}: {
  context: ViewContext;
  cards: readonly PlanCard[];
  gates: readonly PlanGate[];
  builds?: Timeline['milestones'][number]['builds'];
}) {
  return (
    <div className="grid gap-5">
      {cards.length > 0 ? (
        <div>
          <h3 className="section-label">{m.timeline.cards}</h3>
          <ul className="mt-1.5 border-t">
            {cards.map((card) => (
              <li key={card.id} className="border-b" data-key={card.key}>
                <CardLink
                  context={context}
                  cardKey={card.key}
                  className={cn(
                    compactLine,
                    card.column === 'done' && 'text-foreground-soft',
                    context.openKey === card.key && 'bg-selected',
                  )}
                >
                  <span className="shrink-0 font-mono text-meta text-muted-foreground">
                    {card.key}
                  </span>
                  <span className="min-w-0 flex-1 basis-40 truncate font-medium" title={card.title}>
                    {card.title}
                  </span>
                  {card.dueOn !== null && card.overdue ? (
                    <DueMark dueOn={card.dueOn} overdue className="text-meta" />
                  ) : null}
                  <HolderMark
                    holder={holderOfCard(card, context)}
                    className="max-w-48 shrink-0 text-meta"
                  />
                </CardLink>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {gates.length > 0 ? (
        <div>
          <h3 className="section-label">{m.timeline.gates}</h3>
          <ul className="mt-1.5 border-t">
            {gates.map((gate) => {
              const holder = holderOfGate(gate, context);
              return (
                <li key={gate.id} className="border-b">
                  <GateLink context={context} gateKey={gate.key} className={compactLine}>
                    <span className="shrink-0 font-mono text-meta text-muted-foreground">
                      {gate.key}
                    </span>
                    <span
                      className="min-w-0 flex-1 basis-40 truncate font-medium"
                      title={gate.title}
                    >
                      {gate.title}
                    </span>
                    <span className="shrink-0 text-meta">
                      <GateState state={gate.state} />
                    </span>
                    {holder ? (
                      <HolderMark holder={holder} className="max-w-48 shrink-0 text-meta" />
                    ) : null}
                  </GateLink>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
      {builds.length > 0 ? (
        <div>
          <h3 className="section-label">{m.timeline.builds}</h3>
          <ul className="mt-1.5 border-t">
            {builds.map((build) => (
              <li key={build.id} className="border-b">
                <BuildLink context={context} buildKey={build.key} className={compactLine}>
                  <span className="shrink-0 font-mono text-meta text-muted-foreground">
                    {build.key}
                  </span>
                  <span className="min-w-0 flex-1 truncate font-medium" title={build.title}>
                    {build.title}
                  </span>
                </BuildLink>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

/**
 * One line of the Timeline. A title keeps at least 10rem: on a narrow screen the tags
 * after it wrap to a second line rather than squeeze it.
 */
const compactLine =
  'ring-inside flex min-h-10 min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-1 py-2 hover:bg-muted max-sm:min-h-11';
