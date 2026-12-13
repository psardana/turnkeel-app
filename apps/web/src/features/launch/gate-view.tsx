import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Gate, GateState, Ref } from '@turnkeel/protocol';
import {
  CheckIcon,
  CircleIcon,
  ClockIcon,
  CircleXIcon,
  FileIcon,
  MinusIcon,
  PencilIcon,
  TriangleAlertIcon,
} from 'lucide-react';
import { useId, useState, type FormEvent, type Ref as ReactRef } from 'react';
import { toast } from 'sonner';
import { HolderMark, type Holder } from '@/components/holder-mark';
import { ErrorState, LoadingRows } from '@/components/states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { MilestoneMark } from '@/components/planning-tags';
import { describeEvent } from '@/features/activity/describe';
import { useSession, useWorkspace } from '@/features/session/session';
import { errorMessage } from '@/lib/api';
import { peopleQuery } from '@/lib/cards';
import { formatDate, formatDateTime, formatDay } from '@/lib/dates';
import { holderOfRef, namesOf, type Names } from '@/lib/holders';
import {
  addEvidence,
  confirmGateChange,
  gateFileChangesQuery,
  refreshLaunch,
  setGateState,
  sourceFileUrl,
  storeGate,
} from '@/lib/launch';
import { launchAbilities } from '@/lib/permissions';
import { fetchEvents, keys, projectsQuery } from '@/lib/queries';
import { toastFailure } from '@/lib/toast';
import { cn } from '@/lib/utils';
import { messages } from '@/messages';
import { useMilestones } from './milestones';

/** A gate's state as a state tag: an icon and a word, never a colour alone. */
export function GateStateTag({ state, className }: { state: GateState; className?: string }) {
  const [Icon, tone] =
    state === 'passed'
      ? [CheckIcon, 'text-state-passed']
      : state === 'failed'
        ? [CircleXIcon, 'text-state-failed']
        : state === 'na'
          ? [MinusIcon, 'text-muted-foreground']
          : [CircleIcon, 'text-state-open font-semibold'];
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-1 text-meta font-medium',
        tone,
        className,
      )}
    >
      <Icon aria-hidden="true" className="size-3.5" />
      {messages.launch.state(state)}
    </span>
  );
}

/** The icon of a pressed state toggle, as its state tag has it. */
const stateIcons: Record<GateState, typeof CheckIcon> = {
  passed: CheckIcon,
  failed: CircleXIcon,
  na: MinusIcon,
  open: CircleIcon,
};

/** "A change from the repository waits to be confirmed", in the Needs changes colour with
 * its icon. */
export function HeldMark({ className }: { className?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-1 text-state-changes', className)}>
      <TriangleAlertIcon aria-hidden="true" className="size-3.5 shrink-0" />
      {messages.launch.waitingConfirm}
    </span>
  );
}

/** Who wrote a piece of evidence, or who set the state, as a mark. */
function markOf(ref: Gate['stateBy'], viewer: Ref, names: Names): Holder {
  if (ref === null || ref.kind === 'system') return { kind: 'system' };
  return holderOfRef({ kind: ref.kind, id: ref.id }, viewer, names);
}

/**
 * One gate (Checklist, the pane): its state, who it waits on, how it
 * passes, a held change with Confirm, its text, the state control, its evidence with Add
 * evidence, its source file and its History. The same view is Launch's pane and page and
 * the pane of a Gate line in Your turn. A gate with `pass: check` has no state
 * control: only its check sets its state.
 */
export function GateView({
  gate,
  level = 'h2',
  titleId,
  titleRef,
}: {
  gate: Gate;
  level?: 'h1' | 'h2';
  titleId?: string;
  titleRef?: ReactRef<HTMLHeadingElement> | undefined;
}) {
  const workspace = useWorkspace();
  const { me } = useSession();
  const queryClient = useQueryClient();
  const can = launchAbilities(me, workspace.entry.workspace.id, gate.projectId);
  const people = useQuery({ ...peopleQuery(workspace.slug, null), enabled: can.readPeople });
  const names = namesOf(people.data);
  const viewer: Ref = { kind: 'user', id: me.user.id };
  // The project's repository, for the link to the source file.
  const projects = useQuery(projectsQuery(workspace.slug));
  const project = projects.data?.find((one) => one.id === gate.projectId);
  const repoUrl = project?.repoUrl ?? null;
  // The name of the gate's milestone, from its file.
  const milestones = useMilestones(workspace.slug, gate.milestoneId !== null ? project?.key : null);
  const milestone = milestones.nameOf(gate.milestoneId);
  const sourceUrl = sourceFileUrl(repoUrl, gate.sourceFile);
  const Heading = level;
  const ownTitleId = useId();

  // A state shows at once and is put back with the server's sentence when refused.
  const [shown, setShown] = useState<GateState | null>(null);
  const state = shown ?? gate.state;
  const setState = useMutation({
    mutationFn: (next: GateState) => setGateState(gate.id, next),
    onMutate: (next) => setShown(next),
    onSuccess: (saved) => {
      storeGate(queryClient, workspace.slug, saved);
      toast.success(messages.launch.stateSet(saved.state));
    },
    onError: (error) => toastFailure(errorMessage(error)),
    onSettled: () => {
      setShown(null);
      refreshLaunch(queryClient, workspace.slug);
    },
  });
  const confirm = useMutation({
    mutationFn: () => confirmGateChange(gate.id),
    onSuccess: (saved) => {
      storeGate(queryClient, workspace.slug, saved);
      toast.success(messages.launch.confirmed);
    },
    onError: (error) => toastFailure(errorMessage(error)),
    onSettled: () => refreshLaunch(queryClient, workspace.slug),
  });

  const held = gate.heldChange;
  // A held change of a check gate's check: the check it would have, or null for none.
  const heldCheck = held?.check;
  return (
    <article className="grid max-w-[56rem] min-w-0 gap-5" data-gate={gate.key}>
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
        <span className="text-micro font-semibold tracking-[0.06em] text-muted-foreground uppercase">
          {messages.turn.kind('gate')}
        </span>
        <span className="font-mono text-meta text-muted-foreground">{gate.key}</span>
        <Badge>{gate.area}</Badge>
        {mayEdit ? (
          <>
            <span className="flex-1" />
            <Button
              variant="outline"
              size="sm"
              className="max-sm:h-11"
              aria-label={messages.launch.editLabel(gate.title)}
              onClick={() => setEditing(true)}
            >
              <PencilIcon aria-hidden="true" />
              {messages.launch.edit}
            </Button>
            <GateFormDialog
              open={editing}
              onOpenChange={setEditing}
              projectKey={project.key}
              projectId={gate.projectId}
              gateKey={gate.key}
              areas={[gate.area]}
            />
          </>
        ) : null}
      </div>
      {waiting ? (
        <p className="-mt-2 flex items-center gap-1.5 text-meta text-muted-foreground">
          <ClockIcon aria-hidden="true" className="size-3.5 shrink-0" />
          {messages.launch.waitingOnGate}
        </p>
      ) : null}
      <div className="grid gap-2">
        <Heading
          id={titleId ?? ownTitleId}
          ref={titleRef}
          tabIndex={-1}
          className="text-item font-semibold break-words focus-visible:outline-none"
        >
          {gate.title}
        </Heading>
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-meta text-muted-foreground">
          <GateStateTag state={state} />
          <span className="inline-flex min-w-0 items-center gap-1.5">
            {messages.launch.waitsOn}
            <HolderMark
              holder={holderOfRef(gate.waitsOn, viewer, names)}
              className="text-foreground-soft"
            />
          </span>
          <span>{messages.launch.pass(gate.pass)}</span>
          {gate.due ? <span>{messages.launch.due(formatDate(gate.due))}</span> : null}
          {milestone ? <MilestoneMark name={milestone} className="max-w-full" /> : null}
          {gate.byHand ? <span>{messages.launch.byHand}</span> : null}
          {gate.changedSincePassedAt ? (
            <span className="inline-flex items-center gap-1 text-state-changes">
              <TriangleAlertIcon aria-hidden="true" className="size-3.5" />
              {messages.launch.changedSincePassed}
            </span>
          ) : null}
        </p>
      </div>

      {held ? (
        <section
          aria-label={messages.launch.heldLabel}
          className="grid gap-2 rounded-xl border border-border-strong px-4 py-3"
        >
          <h3 className="section-label">{messages.launch.heldLabel}</h3>
          <p>
            {held.remove ? messages.launch.heldRemove : null}
            {held.pass ? messages.launch.heldPass(held.pass) : null}
            {heldCheck === undefined ? null : (
              <>
                {held.remove || held.pass ? ' ' : null}
                {messages.launch.heldCheck(heldCheck)}
              </>
            )}
          </p>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <HeldMark className="text-meta" />
            {can.confirmChanges ? (
              <Button
                variant="outline"
                pending={confirm.isPending}
                onClick={() => confirm.mutate()}
              >
                {messages.launch.confirm}
              </Button>
            ) : null}
          </div>
        </section>
      ) : null}

      {gate.body !== '' ? (
        // No Markdown pipeline yet: the text is shown with its line breaks, as a card's
        // body is.
        <p className="max-w-[64ch] text-reading whitespace-pre-wrap">{gate.body}</p>
      ) : null}
      {gate.where || gate.link ? (
        <p className="flex flex-wrap gap-x-3 gap-y-1 text-meta">
          {gate.where ? (
            <span>
              <span className="text-muted-foreground">{messages.launch.where}: </span>
              {gate.where}
            </span>
          ) : null}
          {gate.link ? (
            <a href={gate.link} target="_blank" rel="noreferrer noopener" className="link">
              {messages.launch.link}
            </a>
          ) : null}
        </p>
      ) : null}

      <section aria-labelledby={`${ownTitleId}-state`} className="grid gap-2">
        <h3 id={`${ownTitleId}-state`} className="section-label">
          {messages.launch.stateLabel}
        </h3>
        {gate.pass === 'check' ? (
          <p className="text-meta text-muted-foreground">
            {messages.launch.checkOnly}
            {gate.check && gate.checkInstall === null
              ? ` ${messages.launch.noInstall(gate.check.connector)}.`
              : null}
          </p>
        ) : can.passGates ? (
          <div
            role="group"
            aria-labelledby={`${ownTitleId}-state`}
            className="flex flex-wrap gap-2"
          >
            {(['passed', 'failed', 'na', 'open'] as const satisfies readonly GateState[]).map(
              (option) => {
                const Icon = stateIcons[option];
                const pressed = state === option;
                return (
                  <Button
                    key={option}
                    variant="outline"
                    aria-pressed={pressed}
                    className="max-sm:h-11"
                    onClick={() => {
                      if (!pressed && !setState.isPending) setState.mutate(option);
                    }}
                  >
                    {pressed ? <Icon aria-hidden="true" /> : null}
                    {messages.launch.state(option)}
                  </Button>
                );
              },
            )}
          </div>
        ) : (
          <GateStateTag state={state} />
        )}
        {gate.stateAgentId !== null && gate.stateBy !== null && shown === null ? (
          <OnWordNote
            line={(agent) =>
              messages.launch.stateOnWord(
                gate.state,
                agent,
                personName(gate.stateBy!.id, viewer, names),
              )
            }
            agentId={gate.stateAgentId}
            quote={gate.stateQuote}
            names={names}
          />
        ) : null}
      </section>

      <Evidence gate={gate} viewer={viewer} names={names} mayAdd={can.checkGates} />

      <section className="grid gap-1">
        <h3 className="section-label">{messages.launch.sourceFile}</h3>
        <p className="flex min-w-0 items-center gap-1.5 font-mono text-meta">
          <FileIcon aria-hidden="true" className="size-3.5 shrink-0" strokeWidth={1.75} />
          {sourceUrl === null ? (
            <span className="truncate" title={gate.sourceFile}>
              {gate.sourceFile}
            </span>
          ) : (
            <a
              className="link truncate"
              href={sourceUrl}
              target="_blank"
              rel="noreferrer noopener"
              title={messages.launch.sourceFileLink(gate.sourceFile)}
            >
              {gate.sourceFile}
            </a>
          )}
        </p>
        <p className="text-meta text-muted-foreground">
          {workspace.entry.workspace.demo
            ? messages.launch.demoFiles
            : mayEdit
              ? messages.launch.editTheFileOrApp
              : messages.launch.editTheFile}
        </p>
      </section>

      {can.readEvents ? <GateHistory gate={gate} viewer={viewer} /> : null}
    </article>
  );
}

function Evidence({
  gate,
  viewer,
  names,
  mayAdd,
}: {
  gate: Gate;
  viewer: Ref;
  names: Names;
  mayAdd: boolean;
}) {
  const workspace = useWorkspace();
  const queryClient = useQueryClient();
  const labelId = useId();
  const fieldId = useId();
  const [text, setText] = useState('');
  const add = useMutation({
    mutationFn: (value: string) => addEvidence(gate.id, value),
    onSuccess: (answer) => {
      storeGate(queryClient, workspace.slug, answer.gate);
      setText('');
      toast.success(messages.launch.evidenceAdded);
    },
    onError: (error) => toastFailure(errorMessage(error)),
    onSettled: () => refreshLaunch(queryClient, workspace.slug),
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (text.trim() === '' || add.isPending) return;
    add.mutate(text.trim());
  };
  const entries = [...gate.evidence].reverse();
  return (
    <section aria-labelledby={labelId} className="grid gap-2">
      <h3 id={labelId} className="section-label">
        {messages.launch.evidence}
      </h3>
      {entries.length === 0 ? (
        <p className="text-meta text-muted-foreground">{messages.launch.noEvidence}</p>
      ) : (
        <ol className="border-t">
          {entries.map((entry) => (
            <li key={entry.id} className="grid gap-0.5 border-b py-2">
              <span className="flex flex-wrap items-center gap-x-2 text-meta text-muted-foreground">
                <HolderMark holder={markOf(entry.by, viewer, names)} />
                <time dateTime={entry.at} title={formatDateTime(entry.at)}>
                  {formatDay(entry.at)}
                </time>
                {entry.result ? <span>{messages.launch.evidenceResult(entry.result)}</span> : null}
              </span>
              <span className="text-body break-words whitespace-pre-wrap">{entry.text}</span>
              {entry.url ? (
                <a
                  href={entry.url}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="link w-fit text-meta break-all"
                >
                  {entry.url}
                </a>
              ) : null}
              {entry.fileId ? (
                <a href={`/api/v1/files/${entry.fileId}`} className="link w-fit text-meta">
                  {messages.launch.evidenceFile}
                </a>
              ) : null}
            </li>
          ))}
        </ol>
      )}
      {mayAdd ? (
        <form onSubmit={submit} className="flex flex-wrap items-end gap-2">
          <label htmlFor={fieldId} className="sr-only">
            {messages.launch.evidenceField}
          </label>
          <Input
            id={fieldId}
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder={messages.launch.evidenceField}
            className="min-w-0 flex-1 basis-60"
            maxLength={4000}
          />
          <Button type="submit" variant="outline" pending={add.isPending}>
            {messages.launch.addEvidence}
          </Button>
        </form>
      ) : null}
    </section>
  );
}

/** A gate's History, from the event log, newest first, as a card's is. */
function GateHistory({ gate, viewer }: { gate: Gate; viewer: Ref }) {
  const workspace = useWorkspace();
  const labelId = useId();
  const filters = { project: gate.projectId, subject: gate.id };
  const events = useQuery({
    queryKey: keys.eventList(workspace.slug, filters),
    queryFn: ({ signal }) => fetchEvents(workspace.slug, filters, null, signal),
  });
  const context = {
    workspaceName: workspace.entry.workspace.name,
    projects: new Map(),
    people: new Map<string, string>(),
  };
  return (
    <section aria-labelledby={labelId} className="grid gap-2">
      <h3 id={labelId} className="section-label">
        {messages.launch.history}
      </h3>
      {events.isPending ? (
        <LoadingRows rows={2} />
      ) : events.isError ? (
        <ErrorState
          what={messages.launch.historyWhat}
          error={events.error}
          onRetry={() => void events.refetch()}
          className="py-2"
        />
      ) : events.data.items.length === 0 ? (
        <p className="text-meta text-muted-foreground">{messages.launch.noHistory}</p>
      ) : (
        <ol className="border-t">
          {events.data.items.map((event) => {
            const said = describeEvent(event, context);
            const who: Holder =
              event.actor.kind === 'system'
                ? { kind: 'system' }
                : event.actor.kind === 'agent'
                  ? { kind: 'agent', name: event.actor.name }
                  : event.actor.id.toLowerCase() === viewer.id.toLowerCase()
                    ? { kind: 'you' }
                    : { kind: 'person', name: event.actor.name };
            return (
              <li
                key={event.id}
                className="grid grid-cols-[56px_minmax(0,1fr)] gap-x-3 border-b py-2 text-meta"
              >
                <time
                  dateTime={event.at}
                  title={formatDateTime(event.at)}
                  className="text-muted-foreground"
                >
                  {formatDay(event.at)}
                </time>
                <span className="min-w-0">
                  <HolderMark holder={who} className="font-medium" />{' '}
                  <span className="text-foreground-soft">
                    {[said.before, said.item?.label ?? '', said.after].filter(Boolean).join(' ')}
                  </span>
                </span>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
