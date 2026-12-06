import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import type { AgentSession } from '@turnkeel/protocol';
import { ChevronDownIcon } from 'lucide-react';
import { Collapsible } from 'radix-ui';
import { Notice } from '@/components/form';
import { EmptyState, ErrorState, LoadingRows, PageHeader } from '@/components/states';
import { Button } from '@/components/ui/button';
import { useWorkspace } from '@/features/session/session';
import { groupOf, isSilent, sessionsOf, sessionsQuery } from '@/lib/agents';
import { peopleQuery } from '@/lib/cards';
import { useServerNow } from '@/lib/clock';
import { formatDateTime } from '@/lib/dates';
import { messages } from '@/messages';
import { SessionRow } from './session-row';

function Group({
  id,
  title,
  sessions,
  agentName,
  now,
}: {
  id: string;
  title: string;
  sessions: readonly AgentSession[];
  agentName: (id: string) => string;
  now: number;
}) {
  return (
    <section aria-labelledby={id} className="mb-8">
      <h2 id={id} className="mb-1 flex items-baseline gap-2 text-line font-semibold">
        {title}
        <span className="text-meta font-normal text-muted-foreground">{sessions.length}</span>
      </h2>
      {sessions.length === 0 ? (
        <p className="text-meta text-muted-foreground">{messages.agents.groupEmpty}</p>
      ) : (
        <ul className="border-t">
          {sessions.map((session) => (
            <li key={session.id} className="border-b">
              <SessionRow session={session} agentName={agentName(session.agentId)} now={now} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * Agent sessions, in Settings: the sessions of the workspace's agents,
 * in three groups, Needs you, Working, and Idle and finished, which is collapsed. The
 * page says when the last event arrived, warns when none has for 10 minutes while a
 * session is working, and says how many hook events were refused in the last hour. It
 * reads a page of sessions, newest report first, and Show more reads the next.
 */
export function AgentsPage() {
  const workspace = useWorkspace();
  const sessions = useInfiniteQuery(sessionsQuery(workspace.slug));
  const people = useQuery(peopleQuery(workspace.slug, null));
  // The newest page carries the server's time; "ago" and the warning count from it.
  const now = useServerNow(sessions.data?.pages.at(-1)?.now, sessions.dataUpdatedAt);
  const agentName = (id: string) =>
    people.data?.agents.find((agent) => agent.id.toLowerCase() === id.toLowerCase())?.name ??
    messages.holder.anAgent;

  const manage = workspace.abilities.readAgents ? (
    <Button variant="outline" asChild>
      <Link to="/w/$ws/settings/agents" params={{ ws: workspace.slug }}>
        {messages.agents.manage}
      </Link>
    </Button>
  ) : null;

  if (sessions.isPending) {
    return (
      <section className="mx-auto w-full max-w-[64rem]">
        <PageHeader title={messages.agents.title} intro={messages.agents.intro} actions={manage} />
        <LoadingRows rows={4} />
      </section>
    );
  }
  if (sessions.isError) {
    return (
      <section className="mx-auto w-full max-w-[64rem]">
        <PageHeader title={messages.agents.title} actions={manage} />
        <ErrorState
          what={messages.agents.what}
          error={sessions.error}
          onRetry={() => void sessions.refetch()}
        />
      </section>
    );
  }
  const items = sessionsOf(sessions.data.pages);
  const { lastEventAt, refusedLastHour } = sessions.data.pages[0] ?? {
    lastEventAt: null,
    refusedLastHour: 0,
  };
  const byGroup = (group: 'needs_you' | 'working' | 'idle') =>
    items.filter((session) => groupOf(session.state) === group);
  const idle = byGroup('idle');
  return (
    <section className="mx-auto w-full max-w-[64rem]">
      <PageHeader title={messages.agents.title} intro={messages.agents.intro} actions={manage} />
      <p className="-mt-3 mb-4 text-meta text-muted-foreground">
        {lastEventAt
          ? messages.agents.lastEvent(formatDateTime(lastEventAt))
          : messages.agents.noEvent}
      </p>
      {isSilent(lastEventAt, items, now) ? (
        <Notice className="mb-4">{messages.agents.silent}</Notice>
      ) : null}
      {refusedLastHour > 0 ? (
        <Notice className="mb-4">{messages.agents.refused(refusedLastHour)}</Notice>
      ) : null}
      {items.length === 0 ? (
        <EmptyState title={messages.agents.emptyTitle}>{messages.agents.emptyBody}</EmptyState>
      ) : (
        <>
          <Group
            id="agents-needs-you"
            title={messages.agents.needsYou}
            sessions={byGroup('needs_you')}
            agentName={agentName}
            now={now}
          />
          <Group
            id="agents-working"
            title={messages.agents.working}
            sessions={byGroup('working')}
            agentName={agentName}
            now={now}
          />
          <Collapsible.Root>
            <section aria-labelledby="agents-idle">
              <Collapsible.Trigger asChild>
                <button
                  type="button"
                  className="group flex min-h-11 w-full items-center gap-2 text-left ring-inside"
                >
                  <h2 id="agents-idle" className="text-line font-semibold">
                    {messages.agents.idle}
                  </h2>
                  <span className="text-meta text-muted-foreground">{idle.length}</span>
                  <ChevronDownIcon
                    className="ml-auto size-4 transition-transform group-data-[state=open]:rotate-180"
                    aria-hidden="true"
                  />
                </button>
              </Collapsible.Trigger>
              <Collapsible.Content>
                <ul className="border-t">
                  {idle.map((session) => (
                    <li key={session.id} className="border-b">
                      <SessionRow
                        session={session}
                        agentName={agentName(session.agentId)}
                        now={now}
                      />
                    </li>
                  ))}
                </ul>
              </Collapsible.Content>
            </section>
          </Collapsible.Root>
          {sessions.hasNextPage ? (
            <div className="py-3">
              <Button
                variant="outline"
                pending={sessions.isFetchingNextPage}
                onClick={() => void sessions.fetchNextPage()}
              >
                {messages.agents.showMore}
              </Button>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
