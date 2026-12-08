import { createFileRoute, redirect } from '@tanstack/react-router';
import { parseItem, parseTurnSearch, stepsBuildOf } from '@/features/turn/search';
import { TurnPage } from '@/features/turn/turn-page';
import { abilitiesIn } from '@/lib/permissions';
import { meQuery } from '@/lib/queries';

/**
 * Your turn, the home of a project. The project, the filter by kind and the
 * chosen line are part of the URL. A role that reads no card never gets the view: one
 * that reads builds, such as a Tester, is sent to Testing of the same project, with a
 * chosen `steps:<build key>` opened there; anyone else to the
 * workspace's own home.
 */
export const Route = createFileRoute('/_app/w/$ws/turn')({
  validateSearch: parseTurnSearch,
  staticData: { fullBleed: true },
  beforeLoad: async ({ context, params, search }) => {
    const me = await context.queryClient.ensureQueryData(meQuery);
    const entry = me?.workspaces.find(
      (candidate) => candidate.workspace.slug === params.ws.toLowerCase(),
    );
    if (!me || !entry) return;
    const abilities = abilitiesIn(me, entry.workspace.id);
    if (abilities.readSomeCards) return;
    if (abilities.readSomeBuilds) {
      const item = search.item ? parseItem(search.item) : null;
      // `steps:<build key>`, or `steps:APP/<build key>` with no project chosen, with the
      // line's holder after `@`.
      const named = item?.kind === 'steps' ? stepsBuildOf(item.id) : null;
      const slash = named?.indexOf('/') ?? -1;
      const project = slash > 0 ? named!.slice(0, slash).toUpperCase() : search.project;
      const build = named === null ? undefined : slash > 0 ? named.slice(slash + 1) : named;
      throw redirect({
        to: '/w/$ws/ship/testing',
        params: { ws: entry.workspace.slug },
        search: { project, build },
        replace: true,
      });
    }
    throw redirect({ to: '/w/$ws', params: { ws: entry.workspace.slug }, replace: true });
  },
  component: TurnPage,
});
