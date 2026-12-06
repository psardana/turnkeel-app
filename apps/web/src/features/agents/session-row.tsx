import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { can } from '@turnkeel/core';
import type { AgentSession } from '@turnkeel/protocol';
import { CircleIcon, CircleXIcon, MinusIcon, TriangleAlertIcon, CheckIcon } from 'lucide-react';
import { toast } from 'sonner';
import { HolderMark } from '@/components/holder-mark';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useSession, useWorkspace } from '@/features/session/session';
import { ago, agentKeys, dismissSession, groupOf, sessionTitle } from '@/lib/agents';
import { errorMessage } from '@/lib/api';
import { formatDateTime, formatTimeWithSeconds } from '@/lib/dates';
import { principalOf } from '@/lib/permissions';
import { keys } from '@/lib/queries';
import { toastFailure } from '@/lib/toast';
import { cn } from '@/lib/utils';
import { messages } from '@/messages';

/** The project's key in a card's key: `APP` in `APP-12`. */
const projectOf = (cardKey: string) => cardKey.slice(0, cardKey.lastIndexOf('-'));

/**
 * What a session is linked to, as a neutral tag in mono. A card's tag is a link to the
 * card open on the Board; a gate's or a build's tag is plain.
 */
function LinkedTag({
  linked,
  slug,
}: {
  linked: NonNullable<AgentSession['linked']>;
  slug: string;
}) {
  const label = messages.agents.linked(linked.kind, linked.key);
  if (linked.kind !== 'card') {
    return (
      <Badge variant="neutral" className="font-mono">
        {label}
      </Badge>
    );
  }
  return (
    <Badge variant="neutral" className="font-mono underline underline-offset-2" asChild>
      <Link
        to="/w/$ws/board"
        params={{ ws: slug }}
        search={{ project: projectOf(linked.key), card: linked.key }}
        data-touch
        className="ring-inside"
      >
        {label}
      </Link>
    </Badge>
  );
}

/** A session's state as a state tag: an icon and a word, never colour alone. */
function StateTag({ session }: { session: AgentSession }) {
  const word = messages.agents.state(session.state);
  const [Icon, tone] =
    session.state === 'failed'
      ? [CircleXIcon, 'text-state-failed']
      : session.state === 'needs_you' || session.state === 'stale'
        ? [TriangleAlertIcon, 'text-state-changes']
        : session.state === 'working'
          ? [CircleIcon, 'text-state-open font-semibold']
          : session.state === 'done'
            ? [CheckIcon, 'text-state-passed']
            : [MinusIcon, 'text-muted-foreground'];
  return (
    <span className={cn('inline-flex items-center gap-1 text-meta font-medium', tone)}>
      <Icon aria-hidden="true" className="size-3.5" />
      {word}
    </span>
  );
}

/**
 * The pull request of the session's card: `#N` as a link to it, and its CI
 * state when known as a state tag, an icon and a word.
 */
function PullRequest({ pr }: { pr: NonNullable<AgentSession['pr']> }) {
  const [Icon, tone] =
    pr.ci === 'passing'
      ? [CheckIcon, 'text-state-passed']
      : pr.ci === 'failing'
        ? [CircleXIcon, 'text-state-failed']
        : [CircleIcon, 'text-state-open'];
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2">
      <a href={pr.url} target="_blank" rel="noreferrer noopener" data-touch className="link">
        {messages.agents.pr} <span className="font-mono">#{pr.number}</span>
      </a>
      {pr.ci ? (
        <span className={cn('inline-flex items-center gap-1 font-medium', tone)}>
          <Icon aria-hidden="true" className="size-3.5" />
          {messages.agents.ci(pr.ci)}
        </span>
      ) : null}
    </span>
  );
}

/**
 * One session: its title, the agent's name and tool, the state, one status
 * line, what it needs, what it is linked to, the pull request when known, and how long
 * ago it last reported. A session that needs attention has Dismiss for a person who may
 * dismiss it. The same row is the Your turn pane's view of a Session line.
 */
export function SessionRow({
  session,
  agentName,
  now,
  heading = 'h3',
}: {
  session: AgentSession;
  agentName: string;
  now: number;
  heading?: 'h2' | 'h3';
}) {
  const workspace = useWorkspace();
  const { me } = useSession();
  const queryClient = useQueryClient();
  const mayDismiss =
    groupOf(session.state) === 'needs_you' &&
    can(principalOf(me), 'session.dismiss', {
      workspaceId: workspace.entry.workspace.id,
      projectId: session.projectId,
    }).allowed;
  const dismiss = useMutation({
    mutationFn: () => dismissSession(session.id),
    onSuccess: async () => {
      toast.success(messages.agents.dismissed);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: agentKeys.sessions(workspace.slug) }),
        queryClient.invalidateQueries({ queryKey: keys.turn(workspace.slug) }),
      ]);
    },
    onError: (error) => toastFailure(errorMessage(error)),
  });
  const Heading = heading;
  const minutes = ago(session.lastEventAt, now).minutes;
  const title = sessionTitle(session, agentName);
  return (
    <article className="grid gap-1 py-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <Heading className="min-w-0 truncate text-line font-medium" title={title}>
          {title}
        </Heading>
        <StateTag session={session} />
      </div>
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-meta text-muted-foreground">
        <HolderMark holder={{ kind: 'agent', name: agentName }} className="text-foreground-soft" />
        <span>{messages.agents.tool(session.tool)}</span>
        {session.linked ? <LinkedTag linked={session.linked} slug={workspace.slug} /> : null}
        {session.pr ? <PullRequest pr={session.pr} /> : null}
      </p>
      <p
        className={cn('text-meta', session.needs ? 'text-state-changes' : 'text-muted-foreground')}
      >
        {session.needs ?? session.line}
      </p>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <time
          dateTime={session.lastEventAt}
          title={formatDateTime(session.lastEventAt)}
          className="text-small text-muted-foreground"
        >
          {messages.agents.lastReported(minutes)}
        </time>
        {mayDismiss ? (
          <Button
            variant="outline"
            aria-label={messages.agents.dismissLabel(
              agentName,
              session.linked
                ? { linkedKey: session.linked.key }
                : { startedAt: formatTimeWithSeconds(session.startedAt) },
            )}
            pending={dismiss.isPending}
            onClick={() => dismiss.mutate()}
          >
            {messages.agents.dismiss}
          </Button>
        ) : null}
      </div>
    </article>
  );
}
