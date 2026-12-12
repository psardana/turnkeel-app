import { dayIn, featureOn, isCardOverdue, rankBetween } from '@turnkeel/core';
import {
  toEpicBrief,
  toLabelTag,
  toMilestoneBrief,
  type CardRow,
  type EpicRow,
  type LabelRow,
  type MilestoneRow,
  type ProjectRow,
  type Repositories,
  type WorkspaceRow,
} from '@turnkeel/db';
import {
  CARD_LABELS_MAX,
  type BoardCard,
  type Card,
  type EpicBrief,
  type LabelTag,
  type MilestoneBrief,
  type PlanningFeature,
} from '@turnkeel/protocol';
import { HttpError } from '../http/errors.js';
import { messages } from '../messages.js';

/*
 * What every service of planning shares: the workspace's date, the one check
 * of a switch, and the milestones and labels a request names, which must be of the
 * item's own project and not removed.
 */

/** The workspace's date, today in its time zone: what overdue is worked out from. */
export function workspaceDay(workspace: WorkspaceRow, now: Date = new Date()): string {
  return dayIn(now, workspace.timeZone);
}

/**
 * R79: the one check of a switch. Every service of a feature that can be hidden calls it
 * right after the checks of reach and role, and it answers 409 `feature_off`, which names
 * the feature.
 */
export function requireFeature(workspace: WorkspaceRow, feature: PlanningFeature): void {
  if (!featureOn(workspace.planning, feature)) {
    throw new HttpError('feature_off', messages.planning.featureOff(feature), 'R79');
  }
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The milestone a request names, by its key or its id, of the project and not removed.
 * Anything else is refused with 422 `unknown_milestone`.
 */
export async function resolveMilestone(
  repos: Repositories,
  project: ProjectRow,
  ref: string,
): Promise<MilestoneRow> {
  const found = uuidPattern.test(ref)
    ? await repos.milestones.get(ref.toLowerCase())
    : await repos.milestones.findByKey(project.id, ref);
  if (!found || found.projectId !== project.id || found.removedAt !== null) {
    throw new HttpError('unknown_milestone', messages.planning.unknownMilestone(ref), 'R74');
  }
  return found;
}

/**
 * The epic a request names, by its key or its id, of the project and not removed. A
 * proposed, done or dropped epic may be named. Anything else is refused with 422
 * `unknown_epic`.
 */
export async function resolveEpic(
  repos: Repositories,
  project: ProjectRow,
  ref: string,
): Promise<EpicRow> {
  const found = uuidPattern.test(ref)
    ? await repos.epics.get(ref.toLowerCase())
    : await repos.epics.findByKey(project.id, ref);
  if (!found || found.projectId !== project.id || found.removedAt !== null) {
    throw new HttpError('unknown_epic', messages.planning.unknownEpic(ref), 'R74');
  }
  return found;
}

/**
 * The labels a request names, by name or id, of the project and not removed. A label the
 * project does not have is refused with 422 `unknown_label`: naming a label does not make
 * one.
 */
export async function resolveLabels(
  repos: Repositories,
  project: ProjectRow,
  refs: readonly string[],
): Promise<LabelRow[]> {
  const found: LabelRow[] = [];
  for (const ref of refs) {
    const label = uuidPattern.test(ref)
      ? await repos.labels.get(ref.toLowerCase())
      : await repos.labels.findByName(project.id, ref);
    if (!label || label.projectId !== project.id || label.removedAt !== null) {
      throw new HttpError('unknown_label', messages.planning.unknownLabel(ref), 'R74');
    }
    if (!found.some((one) => one.id === label.id)) found.push(label);
  }
  return found;
}

/** Refuses more labels on a card than it may carry. */
export function assertCardLabels(ids: readonly string[]): void {
  if (ids.length > CARD_LABELS_MAX) {
    throw new HttpError('unprocessable', messages.planning.tooManyCardLabels(CARD_LABELS_MAX));
  }
}

/** The project's live milestones and labels by id, which tiles and the open card name. */
export interface PlanNames {
  readonly milestones: ReadonlyMap<string, MilestoneRow>;
  readonly labels: ReadonlyMap<string, LabelRow>;
  readonly epics: ReadonlyMap<string, EpicRow>;
}

export async function planNamesOf(repos: Repositories, projectId: string): Promise<PlanNames> {
  const [milestones, labels, epics] = await Promise.all([
    repos.milestones.list(projectId),
    repos.labels.list(projectId),
    repos.epics.list(projectId),
  ]);
  return {
    milestones: new Map(milestones.map((row) => [row.id, row])),
    labels: new Map(labels.map((row) => [row.id, row])),
    epics: new Map(epics.map((row) => [row.id, row])),
  };
}

/** A card's labels with their names, in the project's order of names. */
export function labelTagsOf(labelIds: readonly string[], names: PlanNames): LabelTag[] {
  const tags: LabelTag[] = [];
  for (const row of names.labels.values()) {
    if (labelIds.includes(row.id)) tags.push(toLabelTag(row));
  }
  return tags;
}

export function milestoneOf(milestoneId: string | null, names: PlanNames): MilestoneBrief | null {
  if (milestoneId === null) return null;
  const row = names.milestones.get(milestoneId);
  return row ? toMilestoneBrief(row) : null;
}

/** A card's epic with its name and state, or null. */
export function epicOf(epicId: string | null, names: PlanNames): EpicBrief | null {
  if (epicId === null) return null;
  const row = names.epics.get(epicId);
  return row ? toEpicBrief(row) : null;
}

/**
 * A card as the caller reads it: its start date is drawn nowhere while the Gantt is off,
 * and kept as it is.
 */
export function presentCard<T extends Pick<Card, 'startOn'>>(card: T, workspace: WorkspaceRow): T {
  return featureOn(workspace.planning, 'gantt') ? card : { ...card, startOn: null };
}

/** What a tile adds of planning: overdue, its labels, milestone and epic, and its checklist
 * count. */
export function tilePlanOf(
  row: CardRow,
  names: PlanNames,
  counts: ReadonlyMap<string, { done: number; total: number }>,
  today: string,
): Pick<BoardCard, 'overdue' | 'labels' | 'milestone' | 'epic' | 'checklist'> {
  return {
    overdue: isCardOverdue(row, today),
    labels: labelTagsOf(row.labelIds, names),
    milestone: milestoneOf(row.milestoneId, names),
    epic: epicOf(row.epicId, names),
    checklist: counts.get(row.id) ?? { done: 0, total: 0 },
  };
}

/** The rank after the last item of a list, as a card's rank works. */
export function rankAfter(last: string | null): string {
  return rankBetween(last, null);
}
