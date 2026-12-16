import {
  CARD_LABELS_MAX,
  HUMAN_TEXT_NOTICE,
  type BoardCard,
  type BoardQuery,
} from '@turnkeel/protocol';
import type { WorkspaceRow } from '@turnkeel/db';
import { HttpError } from '../http/errors.js';
import { messages } from '../messages.js';
import { authorize, reposOf } from './access.js';
import * as cards from './cards.js';
import type { ServiceContext } from './context.js';
import { projectOfCall, reachableProjects } from './keys.js';
import { listPeople } from './people.js';

const str = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);

/** A label id no row has: a filter by a label this project lacks keeps no card. */
const NO_LABEL = '00000000-0000-0000-0000-000000000000';

/**
 * `list_cards`: the open cards of the projects in reach, and the newest done
 * ones, found by turn, owner, column or text. Each comes with its turn and newest status
 * line, as a Board tile, wrapped for the agent.
 */
export async function listCards(
  ctx: ServiceContext,
  workspace: WorkspaceRow,
  input: Record<string, unknown>,
) {
  const project = str(input.project);
  const projects =
    project === undefined
      ? await reachableProjects(ctx, workspace)
      : [await projectOfCall(ctx, workspace, project, 'card.read')];
  // `card.read` in each project before any name is looked up in it, so that a caller who
  // may not read the cards cannot learn which labels and milestones exist.
  for (const one of projects) {
    await authorize(ctx, 'card.read', { workspaceId: workspace.id, projectId: one.id });
  }
  const people = await listPeople(ctx, workspace.slug, {});
  const textOf = (value: unknown) =>
    typeof value === 'string'
      ? value
      : typeof value === 'object' && value !== null && 'text' in value
        ? String(value.text)
        : '';
  const refOf = (name: string): { kind: string; id: string } | 'unassigned' | null => {
    if (name === 'unassigned') return 'unassigned';
    if (name === 'me') {
      const { principal } = ctx.caller;
      return principal.kind === 'agent'
        ? { kind: 'agent', id: principal.agentId }
        : principal.kind === 'user'
          ? { kind: 'user', id: principal.userId }
          : null;
    }
    if (name.startsWith('@')) {
      const person = people.people.find(
        (one) => textOf(one.handle).toLowerCase() === name.slice(1).toLowerCase(),
      );
      return person ? { kind: 'user', id: person.userId } : null;
    }
    if (name.toLowerCase().startsWith('agent:')) {
      const agent = people.agents.find(
        (one) => one.name.toLowerCase() === name.slice(6).toLowerCase(),
      );
      return agent ? { kind: 'agent', id: agent.id } : null;
    }
    const party = people.parties.find(
      (one) => textOf(one.name).toLowerCase() === name.toLowerCase(),
    );
    return party ? { kind: 'party', id: party.id } : null;
  };
  const turnRef = str(input.turn) === undefined ? undefined : refOf(str(input.turn) ?? '');
  const ownerRef = str(input.owner) === undefined ? undefined : refOf(str(input.owner) ?? '');
  if (turnRef === null || ownerRef === null) {
    throw new HttpError(
      'unknown_holder',
      messages.errors.unknownHolder(turnRef === null ? 'turn' : 'owner'),
    );
  }
  // Labels by name and a milestone by key, in each project listed; a label or a
  // milestone that none of them has is refused, as naming one makes nothing.
  const labelNames = Array.isArray(input.label) ? input.label.map(String) : [];
  if (labelNames.length > CARD_LABELS_MAX) {
    throw new HttpError('unprocessable', messages.planning.tooManyLabelFilters(CARD_LABELS_MAX));
  }
  const milestoneKey = str(input.milestone);
  const due = str(input.due) as BoardQuery['due'];
  const repos = reposOf(ctx.db, workspace.id);
  // An epic by key, or `none` for the cards in no epic.
  const epicKey = str(input.epic);
  const filters = new Map<string, { label?: string; milestone?: string; epic?: string }>();
  const foundLabels = new Set<string>();
  let foundMilestone = milestoneKey === undefined;
  let foundEpic = epicKey === undefined || epicKey === 'none';
  for (const one of projects) {
    const ids: string[] = [];
    for (const name of labelNames) {
      const label = await repos.labels.findByName(one.id, name);
      if (label) {
        ids.push(label.id);
        foundLabels.add(name.toLowerCase());
      }
    }
    const milestone =
      milestoneKey === undefined ? null : await repos.milestones.findByKey(one.id, milestoneKey);
    if (milestone) foundMilestone = true;
    const epic =
      epicKey === undefined || epicKey === 'none'
        ? null
        : await repos.epics.findByKey(one.id, epicKey);
    if (epic) foundEpic = true;
    filters.set(one.id, {
      ...(epicKey === undefined
        ? {}
        : { epic: epicKey === 'none' ? 'none' : (epic?.key ?? 'none-of-these') }),
      ...(labelNames.length > 0 ? { label: ids.length > 0 ? ids.join(',') : NO_LABEL } : {}),
      ...(milestoneKey === undefined ? {} : { milestone: milestone?.key ?? 'none-of-these' }),
    });
  }
  for (const name of labelNames) {
    if (!foundLabels.has(name.toLowerCase())) {
      throw new HttpError('unknown_label', messages.planning.unknownLabel(name), 'R74');
    }
  }
  if (!foundMilestone) {
    throw new HttpError(
      'unknown_milestone',
      messages.planning.unknownMilestone(milestoneKey ?? ''),
      'R74',
    );
  }
  if (!foundEpic) {
    throw new HttpError('unknown_epic', messages.planning.unknownEpic(epicKey ?? ''), 'R74');
  }
  const found: BoardCard[] = [];
  for (const one of projects) {
    const board = await cards.getBoard(ctx, workspace.slug, one.key, {
      done: 20,
      ...(str(input.query) === undefined ? {} : { q: str(input.query) }),
      ...filters.get(one.id),
      ...(due === undefined ? {} : { due }),
    });
    for (const group of board.groups) {
      for (const row of group.rows) {
        for (const entry of [...row.todo, ...row.doing, ...row.done] as unknown as BoardCard[])
          found.push(entry);
      }
    }
  }
  const same = (
    a: { kind: string; id: string } | null | undefined,
    b: { kind: string; id: string },
  ) =>
    a !== null && a !== undefined && a.kind === b.kind && a.id.toLowerCase() === b.id.toLowerCase();
  const items = found.filter((entry) => {
    if (input.column !== undefined && entry.card.column !== input.column) return false;
    if (ownerRef === 'unassigned' && entry.card.owner !== null) return false;
    if (ownerRef !== undefined && ownerRef !== 'unassigned' && !same(entry.card.owner, ownerRef))
      return false;
    if (turnRef === 'unassigned' && entry.turn.reason !== 'unassigned') return false;
    if (turnRef !== undefined && turnRef !== 'unassigned') {
      const holder = entry.turn.holder;
      if (holder === null || Array.isArray(holder) || 'can' in holder || !same(holder, turnRef))
        return false;
    }
    return true;
  });
  return { items, ...(ctx.caller.principal.kind === 'agent' ? { notice: HUMAN_TEXT_NOTICE } : {}) };
}
