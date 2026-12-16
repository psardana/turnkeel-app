import {
  byHandGroupsOf,
  can,
  cardLookup,
  countdownTo,
  gatesByHolder,
  launchCheck,
  serverDay,
  type CardForByHand,
  type GateForLaunch,
} from '@turnkeel/core';
import type { GateRow } from '@turnkeel/db';
import type { LaunchAnswer, Ref } from '@turnkeel/protocol';
import { authorize, openProject, openWorkspace, reposOf } from './access.js';
import { forTurn } from './cards.js';
import { checkInstallOf, installForGate } from './connectors.js';
import { requirePerson, type ServiceContext } from './context.js';
import { loadDirectory } from './directory.js';
import { openRowsOf } from './listings.js';
import { PUBLISHER_CONNECTOR } from './posts.js';

/*
 * `GET /workspaces/:ws/projects/:p/launch`: Launch's Overview and By
 * hand, worked out on every read from the project's gates, cards and listings, and stored
 * nowhere. Under `gate.read`; the cards and listings of By hand only where the caller may
 * read them. It is a person's view: an agent reads gates with `list_gates`.
 */

export function gateForLaunch(row: GateRow): GateForLaunch {
  return {
    id: row.id,
    key: row.key,
    title: row.title,
    state: row.state,
    pass: row.pass,
    due: row.due,
    byHand: row.byHand,
    waitsOn: { kind: row.waitsOnKind, id: row.waitsOnId },
    heldChange: row.heldChange !== null,
    removedAt: row.removedAt,
    order: row.order,
    sourceFile: row.sourceFile,
  };
}

export async function launchOf(
  ctx: ServiceContext,
  slug: string,
  address: string,
): Promise<LaunchAnswer> {
  requirePerson(ctx);
  const workspace = await openWorkspace(ctx, slug);
  const project = await openProject(ctx, workspace, address, 'gate.read');
  const where = { workspaceId: workspace.id, projectId: project.id };
  await authorize(ctx, 'gate.read', where);
  const { principal } = ctx.caller;
  const repos = reposOf(ctx.db, workspace.id);
  const now = new Date();
  const { today } = serverDay(now);

  const gateRows = (await repos.gates.list([project.id])).filter((row) => row.removedAt === null);
  const gates = gateRows.map(gateForLaunch);
  const installs = await repos.connectorInstalls.ofProjects([project.id]);
  const directory = await loadDirectory(ctx.db, workspace.id);

  const readsCards = can(principal, 'card.read', where).allowed;
  const cardRows = readsCards ? await repos.cards.listOpen([project.id]) : [];
  const keyOf = (number: number) => `${project.key}-${number}`;
  const cards: CardForByHand[] = cardRows.map((row) => ({
    ...forTurn(row),
    key: keyOf(row.number),
    title: row.title,
    column: row.column,
    byHand: row.byHand,
  }));
  const listings = can(principal, 'listing.read', where).allowed
    ? (await openRowsOf(ctx.db, workspace.id, [project.id])).map(({ listing, left }) => ({
        id: listing.id,
        key: listing.key,
        title: listing.title,
        store: listing.store,
        left,
      }))
    : [];

  // The posts that are approved and wait for Mark posted, under post.read.
  const publisher = installs.some(
    (install) => install.connector === PUBLISHER_CONNECTOR && install.disabledAt === null,
  );
  const posts = can(principal, 'post.read', where).allowed
    ? (await repos.posts.listOpen([project.id])).map((row) => ({
        id: row.id,
        title: row.title,
        channel: row.channel,
        rev: row.rev,
        status: row.status,
        manual: row.manual,
        publisher,
        scheduledAt: row.scheduledAt?.toISOString() ?? null,
        plannedAt: row.plannedAt,
      }))
    : [];

  const check = launchCheck(gates);
  return {
    today,
    now: now.toISOString(),
    launchDate: project.launchDate,
    countdown: countdownTo(project.launchDate, today),
    check: {
      ...check,
      runs: gateRows
        .filter((row) => row.pass === 'check' && row.check !== null)
        .map((row) => {
          const install = installForGate(row, installs);
          return {
            gateId: row.id,
            key: row.key,
            connector: row.check?.connector ?? '',
            check: row.check?.name ?? '',
            install: install === null ? null : checkInstallOf(install),
          };
        }),
    },
    holders: gatesByHolder(gates, (ref: Ref) => directory.nameOf(ref)).map((entry) => ({
      holder: entry.holder,
      gates: entry.gates.map((gate) => ({
        id: gate.id,
        key: gate.key,
        title: gate.title,
        state: gate.state,
        pass: gate.pass,
        due: gate.due,
        byHand: gate.byHand,
        heldChange: gate.heldChange,
      })),
    })),
    byHand: byHandGroupsOf({
      today,
      gates,
      cards,
      listings,
      posts,
      lookup: cardLookup(cards),
    }),
  };
}
