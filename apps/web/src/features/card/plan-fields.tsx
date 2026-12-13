import { useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import type {
  CardView,
  EpicEntry,
  LabelTag as LabelTagData,
  Plan,
  PlanningSwitches,
} from '@turnkeel/protocol';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { errorMessage } from '@/lib/api';
import { formatDate } from '@/lib/dates';
import {
  createLabel,
  planCard,
  planningKeys,
  ruleInWords,
  type PlanningAbilities,
} from '@/lib/planning';
import { toast } from 'sonner';
import { messages } from '@/messages';
import { LabelDialog } from './label-dialog';
import { overdueOf, usePlanWrite } from './plan-writes';

/** What the open card knows of planning. */
export interface CardPlanning {
  switches: PlanningSwitches;
  /** What the viewer may do, with what an archived card no longer allows taken away. */
  can: PlanningAbilities;
  /** The project's milestones and labels, once read. */
  plan: Plan | undefined;
  /** The project's epics, once read. */
  epics: readonly EpicEntry[] | undefined;
  /** The project's key, for its addresses. */
  project: string;
}

/** One row of the fields column, whose name labels a field when it has one. */
function PlanRow({
  label,
  htmlFor,
  children,
}: {
  label: string;
  htmlFor?: string;
  children: ReactNode;
}) {
  return (
    <div className="grid gap-1 border-b py-2.5">
      <dt className="text-meta text-muted-foreground">
        {htmlFor ? <label htmlFor={htmlFor}>{label}</label> : label}
      </dt>
      <dd className="min-w-0">{children}</dd>
    </div>
  );
}

/** How long a typed date waits before it is saved: the picker gives whole dates at once. */
const DATE_SAVE_DELAY_MS = 700;

/**
 * A date field: a native date input with its visible label, and a quiet
 * button beside it that clears it. A date is saved once it stops changing, on leaving
 * the field and on Enter, so the years typed on the way are not sent.
 */
function DateField({
  id,
  value,
  clearLabel,
  onSave,
}: {
  id: string;
  value: string | null;
  clearLabel: string;
  onSave: (date: string | null) => void;
}) {
  // What is typed and not saved yet; null shows the card's own date.
  const [draft, setDraft] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const shown = draft ?? value ?? '';
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const stop = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  /** `leaving`: the field loses the focus, and a date that is not whole is let go. */
  const commit = (next: string, leaving = false) => {
    stop();
    const date = next === '' ? null : next;
    // A date on its way, such as the year 0202 while 2026 is typed, is not sent.
    if (date !== null && (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number(date.slice(0, 4)) < 1000)) {
      if (leaving) setDraft(null);
      return;
    }
    setDraft(null);
    if (date !== value) onSave(date);
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Input
        id={id}
        type="date"
        className="w-fit min-w-0"
        value={shown}
        onChange={(event) => {
          const next = event.target.value;
          setDraft(next);
          stop();
          timer.current = setTimeout(() => commit(next), DATE_SAVE_DELAY_MS);
        }}
        onBlur={() => {
          if (draft !== null) commit(draft, true);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            if (draft !== null) commit(draft);
          }
        }}
      />
      {value !== null ? (
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            stop();
            setDraft(null);
            onSave(null);
          }}
        >
          {clearLabel}
        </Button>
      ) : null}
    </div>
  );
}

/**
 * The plan fields of the open card: Due
 * date for whoever may edit the card and for others when it is set; Start date while the
 * Gantt is on and the card has one; Milestone and Labels when the project has one; Repeat
 * on a card a rule made, while recurring cards are on. Each write goes through the card's
 * plan, which changes neither its `rev` nor its text.
 */
export function PlanFields({
  slug,
  view,
  planning,
}: {
  slug: string;
  view: CardView;
  planning: CardPlanning;
}) {
  const { card } = view;
  const { can, plan, switches } = planning;
  const run = usePlanWrite(slug, card.id);
  const dueId = useId();
  const startId = useId();

  const setDue = (dueOn: string | null) =>
    void run({
      show: (now) => ({
        ...now,
        card: { ...now.card, dueOn },
        overdue: overdueOf(now, dueOn),
      }),
      write: () => planCard(card.id, { dueOn }),
    });
  const setStart = (startOn: string | null) =>
    void run({
      show: (now) => ({ ...now, card: { ...now.card, startOn } }),
      write: () => planCard(card.id, { startOn }),
    });

  const milestones = plan?.milestones ?? [];
  const labels = plan?.labels ?? [];
  const showMilestone = milestones.length > 0 || view.milestone !== null;
  const showLabels = labels.length > 0 || view.labels.length > 0;
  const showEpic = (planning.epics ?? []).length > 0 || view.epic !== null;

  return (
    <>
      {can.planCards || card.dueOn !== null ? (
        <PlanRow label={messages.planning.dueDate} htmlFor={can.planCards ? dueId : undefined}>
          {can.planCards ? (
            <div className="grid gap-1.5">
              <DateField
                id={dueId}
                value={card.dueOn}
                clearLabel={messages.planning.noDueDate}
                onSave={setDue}
              />
              {view.overdue && card.dueOn !== null ? (
                <DueMark dueOn={card.dueOn} overdue className="text-meta font-medium" />
              ) : null}
            </div>
          ) : card.dueOn !== null ? (
            <DueMark dueOn={card.dueOn} overdue={view.overdue} />
          ) : null}
        </PlanRow>
      ) : null}
      {switches.gantt && card.startOn !== null ? (
        <PlanRow label={messages.planning.startDate} htmlFor={can.planCards ? startId : undefined}>
          {can.planCards ? (
            <DateField
              id={startId}
              value={card.startOn}
              clearLabel={messages.planning.noStartDate}
              onSave={setStart}
            />
          ) : (
            formatDate(card.startOn)
          )}
        </PlanRow>
      ) : null}
      {showMilestone ? (
        <PlanRow label={messages.planning.milestone}>
          <MilestoneField view={view} planning={planning} run={run} />
        </PlanRow>
      ) : null}
      {showEpic ? (
        <PlanRow label={messages.epics.field}>
          <EpicField view={view} planning={planning} run={run} />
        </PlanRow>
      ) : null}
      {showLabels ? (
        <PlanRow label={messages.planning.labels}>
          <LabelsField slug={slug} view={view} planning={planning} run={run} />
        </PlanRow>
      ) : null}
      {switches.recurring && view.recurrence !== null ? (
        <PlanRow label={messages.planning.repeatField}>
          {view.recurrence.removed ? (
            <span className="text-muted-foreground">{messages.planning.ruleRemoved}</span>
          ) : (
            <Link
              to="/w/$ws/settings/projects/$project"
              params={{ ws: slug, project: planning.project }}
              hash={`rule-${view.recurrence.id}`}
              className="link"
            >
              {ruleInWords(view.recurrence)}
            </Link>
          )}
        </PlanRow>
      ) : null}
    </>
  );
}

type Run = ReturnType<typeof usePlanWrite>;

function MilestoneField({
  view,
  planning,
  run,
}: {
  view: CardView;
  planning: CardPlanning;
  run: Run;
}) {
  const { card } = view;
  const milestones = planning.plan?.milestones ?? [];
  const current = view.milestone;
  const value = current?.id ?? 'none';
  const shown = current ? (
    <MilestoneMark name={current.name} className="text-foreground" />
  ) : (
    <span className="text-muted-foreground">{messages.planning.noMilestone}</span>
  );
  if (!planning.can.planCards) return shown;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          className="max-w-full justify-start"
          aria-label={
            current
              ? messages.planning.milestoneValue(current.name)
              : `${messages.planning.milestone}: ${messages.planning.noMilestone}`
          }
        >
          {shown}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-80 w-64 overflow-y-auto">
        <DropdownMenuRadioGroup
          value={value}
          onValueChange={(next) => {
            if (next === value) return;
            const chosen = milestones.find((one) => one.id === next) ?? null;
            void run({
              show: (now) => ({
                ...now,
                card: { ...now.card, milestoneId: chosen?.id ?? null },
                milestone: chosen
                  ? { id: chosen.id, key: chosen.key, name: chosen.name, on: chosen.on }
                  : null,
              }),
              write: () => planCard(card.id, { milestone: chosen?.id ?? null }),
            });
          }}
        >
          <DropdownMenuRadioItem value="none">
            {messages.planning.noMilestone}
          </DropdownMenuRadioItem>
          {milestones.map((milestone) => (
            <DropdownMenuRadioItem key={milestone.id} value={milestone.id}>
              <span className="min-w-0 truncate">{milestone.name}</span>
              <span className="ms-auto shrink-0 text-meta text-muted-foreground">
                {formatDate(milestone.on)}
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * A card's epic: its name, and for whoever may plan the card a menu of
 * No epic and the project's epics, a dropped one only while the card is in it. The choice
 * goes through the card's plan.
 */
function EpicField({ view, planning, run }: { view: CardView; planning: CardPlanning; run: Run }) {
  const { card } = view;
  const epics = (planning.epics ?? []).filter(
    (one) => one.state !== 'dropped' || one.id === view.epic?.id,
  );
  const current = view.epic;
  const value = current?.id ?? 'none';
  const shown = current ? (
    <EpicMark name={current.name} className="text-foreground" />
  ) : (
    <span className="text-muted-foreground">{messages.epics.noEpic}</span>
  );
  if (!planning.can.planCards) return shown;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          className="max-w-full justify-start"
          aria-label={
            current
              ? messages.epics.fieldValue(current.name)
              : messages.epics.fieldValue(messages.epics.noEpic)
          }
        >
          {shown}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-80 w-64 overflow-y-auto">
        <DropdownMenuRadioGroup
          value={value}
          onValueChange={(next) => {
            if (next === value) return;
            const chosen = epics.find((one) => one.id === next) ?? null;
            void run({
              show: (now) => ({
                ...now,
                card: { ...now.card, epicId: chosen?.id ?? null },
                epic: chosen
                  ? {
                      id: chosen.id,
                      key: chosen.key,
                      name: chosen.name,
                      state: chosen.state,
                      textBy: chosen.textBy,
                    }
                  : null,
              }),
              write: () => planCard(card.id, { epic: chosen?.id ?? null }),
            });
          }}
        >
          <DropdownMenuRadioItem value="none">{messages.epics.noEpic}</DropdownMenuRadioItem>
          {epics.map((epic) => (
            <DropdownMenuRadioItem key={epic.id} value={epic.id}>
              <span className="min-w-0 truncate">{epic.name}</span>
              {epic.state !== 'open' ? (
                <span className="ms-auto shrink-0 text-meta text-muted-foreground">
                  {messages.epics.states[epic.state]}
                </span>
              ) : null}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function LabelsField({
  slug,
  view,
  planning,
  run,
}: {
  slug: string;
  view: CardView;
  planning: CardPlanning;
  run: Run;
}) {
  const queryClient = useQueryClient();
  const { card } = view;
  const labels = planning.plan?.labels ?? [];
  const [dialog, setDialog] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const chosen = new Set(view.labels.map((label) => label.id.toLowerCase()));

  const toggle = (label: LabelTagData, on: boolean) =>
    void run({
      show: (now) => ({
        ...now,
        card: {
          ...now.card,
          labelIds: on
            ? [...now.card.labelIds, label.id]
            : now.card.labelIds.filter((id) => id.toLowerCase() !== label.id.toLowerCase()),
        },
        labels: on
          ? [...now.labels, { id: label.id, name: label.name, colour: label.colour }]
          : now.labels.filter((one) => one.id.toLowerCase() !== label.id.toLowerCase()),
      }),
      write: () => planCard(card.id, on ? { addLabels: [label.id] } : { removeLabels: [label.id] }),
    });

  const tags =
    view.labels.length === 0 ? (
      <span className="text-muted-foreground">{messages.planning.noLabels}</span>
    ) : (
      <ul className="flex flex-wrap gap-1.5" aria-label={messages.planning.labels}>
        {view.labels.map((label) => (
          <li key={label.id} className="min-w-0">
            <LabelTag name={label.name} colour={label.colour} />
          </li>
        ))}
      </ul>
    );
  if (!planning.can.planCards) return tags;
  return (
    <div className="grid gap-1.5">
      {tags}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button ref={button} variant="outline" size="sm" className="justify-self-start">
            {messages.planning.chooseLabels}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="max-h-80 w-64 overflow-y-auto">
          {labels.map((label) => (
            <DropdownMenuCheckboxItem
              key={label.id}
              checked={chosen.has(label.id.toLowerCase())}
              // The menu stays open, so that several labels are chosen in one go.
              onSelect={(event) => event.preventDefault()}
              onCheckedChange={(on) => toggle(label, on === true)}
            >
              <LabelTag name={label.name} colour={label.colour} />
            </DropdownMenuCheckboxItem>
          ))}
          {planning.can.writeLabels ? (
            <>
              {labels.length > 0 ? <DropdownMenuSeparator /> : null}
              <DropdownMenuItem onSelect={() => setDialog(true)}>
                {messages.planning.newLabelMenu}
              </DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      <LabelDialog
        open={dialog}
        initial={null}
        onClose={() => setDialog(false)}
        returnFocus={() => button.current}
        onSave={async (input) => {
          try {
            const label = await createLabel(slug, planning.project, input);
            void queryClient.invalidateQueries({
              queryKey: planningKeys.plan(slug, planning.project),
            });
            setDialog(false);
            toast(messages.planning.labelAdded(label.name));
            // A label made from a card is put on it.
            toggle(label, true);
            return null;
          } catch (error) {
            return errorMessage(error);
          }
        }}
      />
    </div>
  );
}
