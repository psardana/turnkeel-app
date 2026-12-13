import type { QueryClient } from '@tanstack/react-query';
import { redirect } from '@tanstack/react-router';
import type { BoardView } from '@turnkeel/protocol';
import { abilitiesIn } from '@/lib/permissions';
import { planningOf } from '@/lib/planning';
import { meQuery } from '@/lib/queries';
import { filtersOf, type BoardSearch } from './search';

/**
 * What every view of the Board checks before it loads: a person whose role
 * reads no card goes to the workspace's home, and a Tester gets the one 404 from the
 * workspace's layout. The Gantt's address shows Lanes while the workspace's
 * switch is off.
 */
export async function guardBoard({
  context,
  params,
  search,
  view,
}: {
  context: { queryClient: QueryClient };
  params: { ws: string };
  search: BoardSearch;
  view: BoardView;
}) {
  const me = await context.queryClient.ensureQueryData(meQuery);
  const entry = me?.workspaces.find(
    (candidate) => candidate.workspace.slug === params.ws.toLowerCase(),
  );
  const abilities = me && entry ? abilitiesIn(me, entry.workspace.id) : null;
  if (me && entry && abilities && !abilities.readSomeCards && !abilities.onlyTester) {
    throw redirect({ to: '/w/$ws', params: { ws: entry.workspace.slug }, replace: true });
  }
  if (view === 'gantt' && me && entry && !planningOf(me, entry.workspace.id).gantt) {
    throw redirect({
      to: '/w/$ws/board',
      params: { ws: entry.workspace.slug },
      search: filtersOf(search),
      replace: true,
    });
  }
}
