import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  projectSchema,
  type Label,
  type Plan,
  type Project,
  type RecurrenceRule,
} from '@turnkeel/protocol';
import { CircleIcon, EllipsisIcon, MinusIcon } from 'lucide-react';
import { useId, useRef, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { LabelTag } from '@/components/planning-tags';
import { EmptyState, ErrorState, LoadingRows } from '@/components/states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { LabelDialog } from '@/features/card/label-dialog';
import { RepeatDialog, type RuleForm } from '@/features/card/repeat-dialog';
import { useSession, useWorkspace } from '@/features/session/session';
import { api, errorMessage, seg } from '@/lib/api';
import { boardQuery } from '@/lib/cards';
import { formatDate } from '@/lib/dates';
import { cardAbilities } from '@/lib/permissions';
import {
  createLabel,
  createMilestone,
  planningAbilities,
  planningKeys,
  planningOf,
  planQuery,
  removeLabel,
  removeMilestone,
  removeRule,
  ruleInWords,
  ruleState,
  rulesQuery,
  timelineQuery,
  todayIn,
  updateLabel,
  updateMilestone,
  updateRule,
  type PlanningAbilities,
} from '@/lib/planning';
import { keys } from '@/lib/queries';
import { toastFailure } from '@/lib/toast';
import { messages } from '@/messages';
import { MilestoneDialog, type MilestoneValues } from './milestone-dialog';

type Milestone = Plan['milestones'][number];

/**
 * Planning in one project's settings: its milestones, its
 * labels and, while recurring cards are on, its recurrence rules. Each section reads for
 * whoever may read the project's cards; its controls are drawn for whoever may use them,
 * and none in an archived project.
 */
export function ProjectPlanning({ project }: { project: Project }) {
  const workspace = useWorkspace();
  const { me } = useSession();
  const workspaceId = workspace.entry.workspace.id;
  if (!cardAbilities(me, workspaceId, project.id).read) return null;
  const archived = project.archivedAt !== null;
  const abilities = planningAbilities(me, workspaceId, project.id);
  const can: PlanningAbilities = archived
    ? {
        ...abilities,
        writeMilestones: false,
        writeLabels: false,
        remove: false,
        launch: false,
        writeRules: false,
      }
    : abilities;
  const switches = planningOf(me, workspaceId);
  return (
    <div className="mt-10 grid max-w-3xl gap-10" data-project-planning>
      <Milestones project={project} can={can} />
      <Labels project={project} can={can} />
      {switches.recurring ? (
        <Rules project={project} can={can} today={todayIn(workspace.entry.workspace.timeZone)} />
      ) : null}
    </div>
  );
}

function Section({
  title,
  action,
  children,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="grid min-w-0 gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-2">
        <h2 id={id} className="section-label">
          {title}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}

/** An overflow button and its menu, for the entries of one line. */
function Overflow({
  label,
  buttonRef,
  children,
}: {
  label: string;
  buttonRef?: (element: HTMLButtonElement | null) => void;
  children: ReactNode;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button ref={buttonRef} variant="ghost" size="icon" aria-label={label}>
          <EllipsisIcon aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">{children}</DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The buttons of a line's menus, so that a dialog gives the focus back to its menu. */
function useMenuButtons() {
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const last = useRef<string | null>(null);
  return {
    ref: (id: string) => (element: HTMLButtonElement | null) => {
      if (element) buttons.current.set(id, element);
      else buttons.current.delete(id);
    },
    from: (id: string) => {
      last.current = id;
    },
    back: () => (last.current ? (buttons.current.get(last.current) ?? null) : null),
  };
}

// --- Milestones ----------------------------------------------------------------------------

function Milestones({ project, can }: { project: Project; can: PlanningAbilities }) {
  const workspace = useWorkspace();
  const queryClient = useQueryClient();
  const ws = workspace.slug;
  const plan = useQuery(planQuery(ws, project.key));
  // The Timeline names the gate files of each milestone and its cards.
  const timeline = useQuery(timelineQuery(ws, project.key, {}));
  const [editing, setEditing] = useState<Milestone | 'new' | null>(null);
  const [removing, setRemoving] = useState<Milestone | null>(null);
  const [pending, setPending] = useState(false);
  const menus = useMenuButtons();
  const newRef = useRef<HTMLButtonElement>(null);

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: planningKeys.all(ws) });
    void queryClient.invalidateQueries({ queryKey: keys.projects(ws) });
    void queryClient.invalidateQueries({ queryKey: keys.board(ws) });
    void queryClient.invalidateQueries({ queryKey: keys.cards(ws) });
    void queryClient.invalidateQueries({ queryKey: keys.launch(ws) });
  };

  const timelineOf = (id: string) =>
    timeline.data?.milestones.find((one) => one.id.toLowerCase() === id.toLowerCase());

  const save = async (values: MilestoneValues): Promise<string | null> => {
    try {
      if (editing === 'new') {
        await createMilestone(ws, project.key, values);
      } else if (editing !== null) {
        const patch = {
          ...(values.key !== editing.key ? { key: values.key } : {}),
          ...(values.name !== editing.name ? { name: values.name } : {}),
          ...(values.on !== editing.on ? { on: values.on } : {}),
          ...(values.description !== editing.description
            ? { description: values.description }
            : {}),
        };
        if (Object.keys(patch).length > 0) await updateMilestone(editing.id, patch);
      }
      toast(messages.planning.milestoneSaved(values.name));
      setEditing(null);
      refresh();
      return null;
    } catch (error) {
      return errorMessage(error);
    }
  };

  const makeLaunch = async (milestone: Milestone) => {
    try {
      await api('PATCH', `/workspaces/${seg(ws)}/projects/${seg(project.key)}`, projectSchema, {
        body: { launchMilestoneId: milestone.id },
      });
      toast(messages.planning.launchMade(milestone.name));
      refresh();
    } catch (error) {
      toastFailure(messages.errors.rolledBack(errorMessage(error)));
    }
  };

  const remove = async () => {
    if (!removing) return;
    setPending(true);
    try {
      await removeMilestone(removing.id);
      toast(messages.planning.removed(removing.name));
      refresh();
    } catch (error) {
      toastFailure(messages.errors.rolledBack(errorMessage(error)));
    } finally {
      setPending(false);
      setRemoving(null);
    }
  };

  const milestones = plan.data?.milestones ?? [];
  return (
    <Section
      title={messages.planning.milestones}
      action={
        can.writeMilestones ? (
          <Button ref={newRef} variant="outline" onClick={() => setEditing('new')}>
            {messages.planning.newMilestone}
          </Button>
        ) : null
      }
    >
      {plan.isPending ? (
        <LoadingRows rows={3} />
      ) : plan.isError ? (
        <ErrorState
          what={messages.planning.milestones}
          error={plan.error}
          onRetry={() => void plan.refetch()}
        />
      ) : milestones.length === 0 ? (
        <EmptyState title={messages.planning.noMilestonesTitle} className="py-4">
          {messages.planning.noMilestonesBody}
        </EmptyState>
      ) : (
        <ul>
          {milestones.map((milestone) => {
            const files = timelineOf(milestone.id)?.gateFiles ?? [];
            const mayEdit = can.writeMilestones;
            const mayRemove = can.remove && (!milestone.launch || can.launch) && files.length === 0;
            const mayLaunch = can.launch && !milestone.launch;
            return (
              <li
                key={milestone.id}
                id={`milestone-${milestone.key}`}
                className="grid gap-0.5 border-b py-2.5"
                data-milestone={milestone.key}
              >
                <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="font-mono text-meta text-muted-foreground">{milestone.key}</span>
                  <span className="min-w-0 font-medium break-words">{milestone.name}</span>
                  <span className="text-meta text-muted-foreground">
                    {formatDate(milestone.on)}
                  </span>
                  {milestone.launch ? <Badge>{messages.planning.launchTag}</Badge> : null}
                  {mayEdit || mayRemove || mayLaunch ? (
                    <span className="ms-auto">
                      <Overflow
                        label={messages.planning.optionsFor(milestone.name)}
                        buttonRef={menus.ref(milestone.id)}
                      >
                        {mayEdit ? (
                          <DropdownMenuItem
                            onSelect={() => {
                              menus.from(milestone.id);
                              setEditing(milestone);
                            }}
                          >
                            {messages.common.edit}
                          </DropdownMenuItem>
                        ) : null}
                        {mayLaunch ? (
                          <DropdownMenuItem onSelect={() => void makeLaunch(milestone)}>
                            {messages.planning.makeLaunch}
                          </DropdownMenuItem>
                        ) : null}
                        {mayRemove ? (
                          <DropdownMenuItem
                            onSelect={() => {
                              menus.from(milestone.id);
                              setRemoving(milestone);
                            }}
                          >
                            {messages.common.remove}
                          </DropdownMenuItem>
                        ) : null}
                      </Overflow>
                    </span>
                  ) : null}
                </div>
                {files.length > 0 ? (
                  <p className="text-meta break-words text-muted-foreground">
                    {messages.planning.namedByGates(files)}
                  </p>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      <MilestoneDialog
        open={editing !== null}
        initial={
          editing === null || editing === 'new'
            ? null
            : {
                key: editing.key,
                name: editing.name,
                on: editing.on,
                description: editing.description,
              }
        }
        dateLocked={editing !== null && editing !== 'new' && editing.launch && !can.launch}
        onClose={() => setEditing(null)}
        onSave={save}
        returnFocus={() => (editing === 'new' ? newRef.current : menus.back())}
      />
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => (open ? undefined : setRemoving(null))}
        title={removing ? messages.planning.removeMilestoneTitle(removing.name) : ''}
        confirmLabel={messages.common.remove}
        pending={pending}
        onConfirm={() => void remove()}
      >
        {removing
          ? `${messages.planning.takenOff(timelineOf(removing.id)?.cards.length ?? null)} ${messages.planning.removeNote}`
          : null}
      </ConfirmDialog>
    </Section>
  );
}

// --- Labels -------------------------------------------------------------------------------

function Labels({ project, can }: { project: Project; can: PlanningAbilities }) {
  const workspace = useWorkspace();
  const queryClient = useQueryClient();
  const ws = workspace.slug;
  const plan = useQuery(planQuery(ws, project.key));
  const [editing, setEditing] = useState<Label | 'new' | null>(null);
  const [removing, setRemoving] = useState<Label | null>(null);
  const [pending, setPending] = useState(false);
  const menus = useMenuButtons();
  const newRef = useRef<HTMLButtonElement>(null);
  // How many cards the label is on: the Board's open cards and done ones, with its filter.
  const count = useQuery({
    ...boardQuery(ws, project.key, { label: removing?.id ?? '' }),
    enabled: removing !== null,
  });
  const cards =
    count.data === undefined
      ? null
      : count.data.groups.reduce((sum, group) => sum + group.count, 0) + count.data.doneTotal;

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: planningKeys.all(ws) });
    void queryClient.invalidateQueries({ queryKey: keys.board(ws) });
    void queryClient.invalidateQueries({ queryKey: keys.cards(ws) });
  };

  const save = async (input: { name: string; colour: Label['colour'] }) => {
    try {
      if (editing === 'new') await createLabel(ws, project.key, input);
      else if (editing !== null) {
        const patch = {
          ...(input.name !== editing.name ? { name: input.name } : {}),
          ...(input.colour !== editing.colour ? { colour: input.colour } : {}),
        };
        if (Object.keys(patch).length > 0) await updateLabel(editing.id, patch);
      }
      toast(messages.planning.labelSaved(input.name));
      setEditing(null);
      refresh();
      return null;
    } catch (error) {
      return errorMessage(error);
    }
  };

  const remove = async () => {
    if (!removing) return;
    setPending(true);
    try {
      await removeLabel(removing.id);
      toast(messages.planning.removed(removing.name));
      refresh();
    } catch (error) {
      toastFailure(messages.errors.rolledBack(errorMessage(error)));
    } finally {
      setPending(false);
      setRemoving(null);
    }
  };

  const labels = plan.data?.labels ?? [];
  return (
    <Section
      title={messages.planning.labelsTitle}
      action={
        can.writeLabels ? (
          <Button ref={newRef} variant="outline" onClick={() => setEditing('new')}>
            {messages.planning.newLabel}
          </Button>
        ) : null
      }
    >
      {plan.isPending ? (
        <LoadingRows rows={2} />
      ) : plan.isError ? (
        <ErrorState
          what={messages.planning.labelsTitle}
          error={plan.error}
          onRetry={() => void plan.refetch()}
        />
      ) : labels.length === 0 ? (
        <EmptyState title={messages.planning.noLabelsTitle} className="py-4">
          {messages.planning.noLabelsBody}
        </EmptyState>
      ) : (
        <ul className="flex flex-wrap gap-x-4 gap-y-2 pt-1">
          {labels.map((label) => (
            <li key={label.id} className="flex min-w-0 items-center gap-1" data-label={label.name}>
              <LabelTag name={label.name} colour={label.colour} />
              {can.writeLabels || can.remove ? (
                <Overflow
                  label={messages.planning.optionsFor(label.name)}
                  buttonRef={menus.ref(label.id)}
                >
                  {can.writeLabels ? (
                    <DropdownMenuItem
                      onSelect={() => {
                        menus.from(label.id);
                        setEditing(label);
                      }}
                    >
                      {messages.common.edit}
                    </DropdownMenuItem>
                  ) : null}
                  {can.remove ? (
                    <DropdownMenuItem
                      onSelect={() => {
                        menus.from(label.id);
                        setRemoving(label);
                      }}
                    >
                      {messages.common.remove}
                    </DropdownMenuItem>
                  ) : null}
                </Overflow>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      <LabelDialog
        open={editing !== null}
        initial={
          editing === null || editing === 'new'
            ? null
            : { name: editing.name, colour: editing.colour }
        }
        onClose={() => setEditing(null)}
        onSave={save}
        returnFocus={() => (editing === 'new' ? newRef.current : menus.back())}
      />
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => (open ? undefined : setRemoving(null))}
        title={removing ? messages.planning.removeLabelTitle(removing.name) : ''}
        confirmLabel={messages.common.remove}
        pending={pending}
        onConfirm={() => void remove()}
      >
        {removing ? `${messages.planning.takenOff(cards)} ${messages.planning.removeNote}` : null}
      </ConfirmDialog>
    </Section>
  );
}

// --- Recurring cards ------------------------------------------------------------------------

/** A rule's dates as the Repeat form holds them, to edit it. */
function formOfRule(rule: RecurrenceRule): RuleForm {
  return {
    every: String(rule.every),
    unit: rule.unit,
    weekdays: [...rule.weekdays],
    monthDay: String(rule.monthDay ?? Number(rule.startsOn.slice(8, 10))),
    startsOn: rule.startsOn,
    startsTouched: true,
    dueAfter: String(rule.dueAfterDays),
  };
}

/** Active or Paused, as a state tag. */
function RuleStateTag({ paused }: { paused: boolean }) {
  return paused ? (
    <span className="inline-flex items-center gap-1 text-meta font-medium text-muted-foreground">
      <MinusIcon aria-hidden="true" className="size-3.5" />
      {messages.planning.paused}
    </span>
  ) : (
    <span className="inline-flex items-center gap-1 text-meta font-semibold text-state-open">
      <CircleIcon aria-hidden="true" className="size-3.5" />
      {messages.planning.active}
    </span>
  );
}

function Rules({
  project,
  can,
  today,
}: {
  project: Project;
  can: PlanningAbilities;
  today: string;
}) {
  const workspace = useWorkspace();
  const queryClient = useQueryClient();
  const ws = workspace.slug;
  const rules = useQuery(rulesQuery(ws, project.key));
  const [editing, setEditing] = useState<RecurrenceRule | null>(null);
  const [removing, setRemoving] = useState<RecurrenceRule | null>(null);
  const [pending, setPending] = useState(false);
  const menus = useMenuButtons();

  const refresh = () =>
    void queryClient.invalidateQueries({ queryKey: planningKeys.rules(ws, project.key) });

  const pause = async (rule: RecurrenceRule, paused: boolean) => {
    try {
      await updateRule(rule.id, { paused });
      toast(paused ? messages.planning.rulePaused : messages.planning.ruleResumed);
      refresh();
    } catch (error) {
      toastFailure(messages.errors.rolledBack(errorMessage(error)));
    }
  };

  const remove = async () => {
    if (!removing) return;
    setPending(true);
    try {
      await removeRule(removing.id);
      toast(messages.planning.removed(removing.template.title));
      refresh();
    } catch (error) {
      toastFailure(messages.errors.rolledBack(errorMessage(error)));
    } finally {
      setPending(false);
      setRemoving(null);
    }
  };

  const live = (rules.data?.items ?? []).filter((rule) => rule.removedAt === null);
  return (
    <Section title={messages.planning.rulesTitle}>
      {rules.isPending ? (
        <LoadingRows rows={2} />
      ) : rules.isError ? (
        <ErrorState
          what={messages.planning.rulesTitle}
          error={rules.error}
          onRetry={() => void rules.refetch()}
        />
      ) : live.length === 0 ? (
        <EmptyState title={messages.planning.noRulesTitle} className="py-4">
          {messages.planning.noRulesBody}
        </EmptyState>
      ) : (
        <ul>
          {live.map((rule) => {
            const paused = rule.pausedAt !== null;
            return (
              <li
                key={rule.id}
                id={`rule-${rule.id}`}
                className="grid gap-1 border-b py-2.5"
                data-rule={rule.id}
              >
                <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="min-w-0 font-medium break-words">{rule.template.title}</span>
                  <RuleStateTag paused={paused} />
                  {can.writeRules ? (
                    <span className="ms-auto flex items-center gap-1">
                      <Button variant="outline" onClick={() => void pause(rule, !paused)}>
                        {paused ? messages.planning.resume : messages.planning.pause}
                      </Button>
                      <Overflow
                        label={messages.planning.ruleOptions(rule.template.title)}
                        buttonRef={menus.ref(rule.id)}
                      >
                        <DropdownMenuItem
                          onSelect={() => {
                            menus.from(rule.id);
                            setEditing(rule);
                          }}
                        >
                          {messages.common.edit}
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onSelect={() => {
                            menus.from(rule.id);
                            setRemoving(rule);
                          }}
                        >
                          {messages.common.remove}
                        </DropdownMenuItem>
                      </Overflow>
                    </span>
                  ) : null}
                </div>
                <p className="text-meta text-muted-foreground">
                  {[ruleInWords(rule), ruleState(rule)].filter(Boolean).join(' · ')}
                </p>
                {rule.ownerGone ? (
                  <p className="text-meta text-state-changes">{messages.planning.ownerGone}</p>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      <RepeatDialog
        open={editing !== null}
        today={today}
        initial={editing ? formOfRule(editing) : undefined}
        title={messages.planning.editRule}
        intro={editing?.template.title ?? ''}
        submitLabel={messages.planning.saveRule}
        onClose={() => setEditing(null)}
        returnFocus={menus.back}
        onSubmit={async (rule) => {
          if (!editing) return null;
          try {
            await updateRule(editing.id, { rule });
            toast(messages.planning.ruleSaved);
            setEditing(null);
            refresh();
            return null;
          } catch (error) {
            return errorMessage(error);
          }
        }}
      />
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => (open ? undefined : setRemoving(null))}
        title={removing ? messages.planning.removeRuleTitle(removing.template.title) : ''}
        confirmLabel={messages.common.remove}
        pending={pending}
        returnFocus={menus.back}
        onConfirm={() => void remove()}
      >
        {messages.planning.removeRuleBody}
      </ConfirmDialog>
    </Section>
  );
}
