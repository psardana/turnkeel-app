import { queryOptions } from '@tanstack/react-query';
import { newForAgent, newForPerson, stepTurn, type NewForPerson } from '@turnkeel/core';
import {
  buildListSchema,
  buildViewSchema,
  feedbackSchema,
  putNoteAnswerSchema,
  stepNoteSchema,
  type BuildView,
  type PutNoteAnswer,
  type ScenarioRequest,
  type Ref,
  type StepMark,
} from '@turnkeel/protocol';
import { z } from 'zod';
import { api, ApiError, seg } from './api';
import { newIdempotencyKey } from './cards';
import { keys } from './queries';
import type { TheirText } from './text-saver';

/*
 * The reads and writes of Testing, and what the view works out from
 * a build: how far the viewer is, what is New, and which feature to open first. The New
 * labels themselves are worked out in `@turnkeel/core`, as the server's lines are.
 */

/**
 * The builds of a project that are not archived, newest first; with `archived` the
 * archived ones too, which a link to one opens.
 */
export const buildsQuery = (ws: string, project: string, options: { archived?: boolean } = {}) =>
  queryOptions({
    queryKey: [
      ...keys.builds(ws),
      'list',
      project.toUpperCase(),
      options.archived ? 'all' : 'live',
    ] as const,
    queryFn: ({ signal }) =>
      api(
        'GET',
        `/workspaces/${seg(ws)}/projects/${seg(project)}/builds${options.archived ? '?archived=true' : ''}`,
        buildListSchema,
        { signal },
      ),
  });

/** One build, as the viewer may read it (`GET /builds/:id`). */
export const buildQuery = (ws: string, id: string) =>
  queryOptions({
    queryKey: [...keys.builds(ws), 'one', id.toLowerCase()] as const,
    queryFn: ({ signal }) => api('GET', `/builds/${seg(id)}`, buildViewSchema, { signal }),
  });

export function markStep(stepId: string, done: boolean): Promise<BuildView> {
  return api('PUT', `/steps/${seg(stepId)}/mark`, buildViewSchema, { body: { done } });
}

export function markFeature(featureId: string, done: boolean): Promise<BuildView> {
  return api('PUT', `/features/${seg(featureId)}/mark`, buildViewSchema, { body: { done } });
}

/**
 * A person's own note, with the `rev` it was based on: 0 when there was no note.
 * A text of white space alone deletes the note; the answer then says so (`deleted`).
 */
export function saveNote(stepId: string, text: string, rev: number): Promise<PutNoteAnswer> {
  return api('PUT', `/steps/${seg(stepId)}/note`, putNoteAnswerSchema, { body: { text, rev } });
}

const noteConflictSchema = z.object({ current: stepNoteSchema.nullable() });

/**
 * The note as it is now, from a 409 `rev_mismatch`, or null for any other error. A note
 * that no longer exists (deleted in another tab) is the empty text at rev 0. `userId` is
 * whose note it is: always the person typing.
 */
export function noteOfConflict(error: unknown, userId?: string): TheirText | null {
  if (!(error instanceof ApiError) || error.code !== 'rev_mismatch') return null;
  const parsed = noteConflictSchema.safeParse(error.body);
  if (!parsed.success) return null;
  const note = parsed.data.current;
  if (note === null) {
    return {
      text: '',
      rev: 0,
      by: { kind: 'user', id: userId ?? '' },
      at: new Date().toISOString(),
    };
  }
  return { text: note.text, rev: note.rev, by: { kind: 'user', id: note.userId }, at: note.at };
}

export function setTesters(buildId: string, testers: readonly string[]): Promise<BuildView> {
  return api('PUT', `/builds/${seg(buildId)}/testers`, buildViewSchema, {
    body: { testers: [...testers] },
  });
}

/** A person adds a scenario to a build (`POST /builds/:id/scenarios`). */
export function addScenario(buildId: string, body: ScenarioRequest): Promise<BuildView> {
  return api('POST', `/builds/${seg(buildId)}/scenarios`, buildViewSchema, {
    body,
    idempotencyKey: newIdempotencyKey(),
  });
}

export function archiveBuild(buildId: string): Promise<BuildView> {
  return api('POST', `/builds/${seg(buildId)}/archive`, buildViewSchema, {
    body: {},
    idempotencyKey: newIdempotencyKey(),
  });
}

/** Opening a feature marks it seen: the person's own view state, with no event. */
export function markFeatureSeen(featureId: string): Promise<{ seenAt: string }> {
  return api('POST', `/features/${seg(featureId)}/seen`, z.object({ seenAt: z.string() }), {
    body: {},
  });
}

/** Mark feedback read: moves the build's `agentReadAt`. */
export function markFeedbackRead(buildId: string) {
  return api('POST', `/builds/${seg(buildId)}/feedback/read`, feedbackSchema, {
    body: {},
    idempotencyKey: newIdempotencyKey(),
  });
}

// --- What the view works out -------------------------------------------------------------

type Entry = BuildView['features'][number];
type StepEntry = Entry['steps'][number];

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const live = (entry: Entry) => entry.steps.filter((item) => item.step.removedAt === null);

/**
 * The viewer's done mark: their own, or one an agent set on their word with testing:mark,
 * which counts for them as the server's turn does. The view still names
 * the agent beside it.
 */
const ownDone = (marks: readonly StepMark[], viewerId: string) =>
  marks.some((mark) => mark.done && same(mark.userId, viewerId));

/** Whether the viewer marked the whole feature done. */
export function featureMarkedDone(entry: Entry, viewerId: string): boolean {
  return ownDone(entry.marks, viewerId);
}

/** Whether a step is done for the viewer: their tick on it, or on its whole feature. */
export function stepDone(entry: Entry, item: StepEntry, viewerId: string): boolean {
  return ownDone(item.marks, viewerId) || featureMarkedDone(entry, viewerId);
}

/** Whether the viewer ticked the step itself (the checkbox; a feature mark ticks every step). */
export function stepTicked(item: StepEntry, viewerId: string): boolean {
  return ownDone(item.marks, viewerId);
}

/**
 * A feature is done for the viewer when they marked it done, or ticked every step it
 * has.
 */
export function featureDone(entry: Entry, viewerId: string): boolean {
  if (featureMarkedDone(entry, viewerId)) return true;
  const steps = live(entry);
  return steps.length > 0 && steps.every((item) => stepDone(entry, item, viewerId));
}

/** "X of Y steps done, A of B features done" for the viewer. */
export function progressOf(view: BuildView, viewerId: string) {
  let steps = 0;
  let stepsDone = 0;
  for (const entry of view.features) {
    for (const item of live(entry)) {
      steps += 1;
      if (stepDone(entry, item, viewerId)) stepsDone += 1;
    }
  }
  const features = view.features.filter((entry) => live(entry).length > 0);
  return {
    steps,
    stepsDone,
    features: features.length,
    featuresDone: features.filter((entry) => featureDone(entry, viewerId)).length,
  };
}

/**
 * What is New for the viewer in a build. `seen` may hold the `seenAt` a
 * feature had when the viewer opened it on this page, so what was New then stays
 * labelled while it is open.
 */
export function newForViewer(
  view: BuildView,
  seen: Readonly<Record<string, string | null>> = {},
): NewForPerson {
  const seenAt: Record<string, string> = {};
  for (const entry of view.features) {
    const id = entry.feature.id.toLowerCase();
    const at = id in seen ? seen[id] : entry.seenAt;
    if (at !== null && at !== undefined) seenAt[id] = at;
  }
  return newForPerson({
    steps: view.features.flatMap((entry) => entry.steps.map((item) => item.step)),
    // The view holds only the replies the viewer may read.
    replies: view.features.flatMap((entry) =>
      entry.steps.flatMap((item) => item.replies.map((reply) => reply)),
    ),
    seen: seenAt,
  });
}

/** The notes and marks that are New for the agent: newer than `agentReadAt`. */
export function newForTheAgent(view: BuildView): number {
  const notes = view.features.flatMap((entry) => entry.steps.flatMap((item) => item.notes));
  const marks = view.features.flatMap((entry) => [
    ...entry.marks,
    ...entry.steps.flatMap((item) => item.marks),
  ]);
  return newForAgent(view.build.agentReadAt, { notes, marks });
}

/** The person a step waits on alone, when its scenario was added for them. */
function askOnlyOf(view: BuildView, item: StepEntry): string[] | null {
  const entry = view.features.find((one) =>
    one.steps.some((step) => step.step.id === item.step.id),
  );
  const added = entry?.feature.addedBy;
  return entry && !entry.feature.askTesters && added && 'id' in added ? [added.id] : null;
}

/** Who a step waits on now, by the turn rule for a step. */
function holdersOf(view: BuildView, item: StepEntry): Ref[] {
  const notes = view.features.flatMap((entry) => entry.steps.flatMap((one) => one.notes));
  const marks = view.features.flatMap((entry) => [
    ...entry.marks,
    ...entry.steps.flatMap((one) => one.marks),
  ]);
  const turn = stepTurn(
    {
      testers: view.build.testers,
      // A poster named by kind alone is not the viewer: the reader gets their own id.
      postedBy:
        'id' in view.build.postedBy
          ? view.build.postedBy
          : { kind: view.build.postedBy.kind, id: '' },
      agentReadAt: view.build.agentReadAt,
      archivedAt: view.build.archivedAt,
    },
    { ...item.step, askOnly: askOnlyOf(view, item) },
    { notes, marks },
  );
  if (turn.holder === null || turn.reason === 'none') return [];
  return Array.isArray(turn.holder) ? turn.holder : 'can' in turn.holder ? [] : [turn.holder];
}

/** Whether a step waits on the viewer, by the turn rule for a step. */
function waitsOn(view: BuildView, item: StepEntry, viewer: Ref): boolean {
  return holdersOf(view, item).some((ref) => ref.kind === viewer.kind && same(ref.id, viewer.id));
}

/**
 * Everyone a build's steps wait on now, each once, in the order of the steps: what the
 * pane of Your turn says the turn is "Now with" after the viewer acted.
 */
export function buildHolders(view: BuildView): Ref[] {
  const found = new Map<string, Ref>();
  for (const entry of view.features) {
    for (const item of live(entry)) {
      for (const ref of holdersOf(view, item)) {
        if (ref.id === '') continue;
        found.set(`${ref.kind}:${ref.id.toLowerCase()}`, ref);
      }
    }
  }
  return [...found.values()];
}

/**
 * The feature a build opens on: the first that has a step waiting on the viewer, as the
 * Steps line of Your turn opens it, else the first feature.
 */
export function firstFeature(view: BuildView, viewer: Ref): string | null {
  const waiting = view.features.find((entry) =>
    live(entry).some((item) => waitsOn(view, item, viewer)),
  );
  return (waiting ?? view.features[0])?.feature.key ?? null;
}

/** The steps that left the build and still carry feedback the viewer may read. */
export function removedWithFeedback(view: BuildView) {
  return view.features.flatMap((entry) =>
    entry.steps
      .filter(
        (item) =>
          item.step.removedAt !== null &&
          (item.notes.length > 0 || item.replies.length > 0 || item.marks.length > 0),
      )
      .map((item) => ({ feature: entry.feature, ...item })),
  );
}
