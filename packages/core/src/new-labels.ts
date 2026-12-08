import { can } from './can.js';
import type { Principal } from './principal.js';

/*
 * The New labels of Testing. Pure functions: the Testing view,
 * the Steps lines of Your turn and the server all count New the same way.
 *
 * - For a person: a reply, a changed step or a new step is New while it is newer than the
 *   person's `seenAt` for that feature. A feature never opened has no `seenAt`, so
 *   everything in it is New. Removed steps are not counted: they are no longer in the
 *   feature, and their notes are listed apart.
 * - For the agent: a note or a mark is New while it is newer than the build's
 *   `agentReadAt`, which is one time for the build, shared by all agents.
 */

type When = Date | string;

const time = (value: When) => new Date(value).getTime();
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** A step as the New labels read it. */
export interface StepForNew {
  readonly id: string;
  readonly featureId: string;
  /** When it was first posted. */
  readonly createdAt: When;
  /** When its text last changed, or it came back; null when never. */
  readonly changedAt: When | null;
  readonly removedAt: When | null;
}

export interface ReplyForNew {
  readonly id: string;
  readonly stepId: string;
  readonly at: When;
}

/** What is New for a person, and why. */
export interface NewForPerson {
  /** How many things are New in each feature, by feature id (lower case). */
  readonly byFeature: ReadonlyMap<string, number>;
  readonly total: number;
  /** A step that is New, or changed since the person last saw it ("Updated"). */
  readonly stepLabel: (stepId: string) => 'new' | 'updated' | null;
  readonly replyIsNew: (replyId: string) => boolean;
}

/**
 * What is New for a person in a build. `replies` are the replies the person may
 * read; `seen` holds the person's `seenAt` by feature id.
 */
export function newForPerson(input: {
  steps: readonly StepForNew[];
  replies: readonly ReplyForNew[];
  seen: Readonly<Record<string, When>>;
}): NewForPerson {
  const seen = new Map(Object.entries(input.seen).map(([id, at]) => [id.toLowerCase(), at]));
  const seenOf = (featureId: string): number => {
    const found = seen.get(featureId.toLowerCase());
    return found === undefined ? -Infinity : time(found);
  };
  const steps = new Map<string, 'new' | 'updated'>();
  const replies = new Set<string>();
  const byFeature = new Map<string, number>();
  const add = (featureId: string) =>
    byFeature.set(featureId.toLowerCase(), (byFeature.get(featureId.toLowerCase()) ?? 0) + 1);
  const live = input.steps.filter((step) => step.removedAt === null);
  for (const step of live) {
    const seenAt = seenOf(step.featureId);
    if (time(step.createdAt) > seenAt) {
      steps.set(step.id.toLowerCase(), 'new');
      add(step.featureId);
    } else if (step.changedAt !== null && time(step.changedAt) > seenAt) {
      steps.set(step.id.toLowerCase(), 'updated');
      add(step.featureId);
    }
  }
  const featureOfStep = new Map(live.map((step) => [step.id.toLowerCase(), step.featureId]));
  for (const reply of input.replies) {
    const featureId = featureOfStep.get(reply.stepId.toLowerCase());
    if (featureId === undefined) continue;
    if (time(reply.at) > seenOf(featureId)) {
      replies.add(reply.id.toLowerCase());
      add(featureId);
    }
  }
  let total = 0;
  for (const count of byFeature.values()) total += count;
  return {
    byFeature,
    total,
    stepLabel: (stepId) => steps.get(stepId.toLowerCase()) ?? null,
    replyIsNew: (replyId) => replies.has(replyId.toLowerCase()),
  };
}

/** The notes and marks of a build, as the agent's New count reads them. */
export interface FeedbackForNew {
  readonly notes: readonly { readonly at: When }[];
  readonly marks: readonly { readonly at: When }[];
}

/**
 * How many notes and marks are New for the agent: newer than the build's
 * `agentReadAt`, everything when it was never read. This is what `read_feedback` returns.
 */
export function newForAgent(agentReadAt: When | null, feedback: FeedbackForNew): number {
  const readAt = agentReadAt === null ? -Infinity : time(agentReadAt);
  return (
    feedback.notes.filter((note) => time(note.at) > readAt).length +
    feedback.marks.filter((mark) => time(mark.at) > readAt).length
  );
}

/**
 * The replies a principal may read: every reply with `step.notes.read`; for a Tester,
 * only the replies under steps they wrote a note on.
 */
export function readableReplies<Reply extends { readonly stepId: string }>(
  principal: Principal,
  place: { workspaceId: string; projectId: string },
  replies: readonly Reply[],
  notes: readonly { readonly stepId: string; readonly userId: string }[],
): Reply[] {
  const self = principal.kind === 'user' ? principal.userId : null;
  const noted = new Set(
    notes
      .filter((note) => self !== null && same(note.userId, self))
      .map((note) => note.stepId.toLowerCase()),
  );
  const answers = new Map<boolean, boolean>();
  const reads = (onNoted: boolean) => {
    let answer = answers.get(onNoted);
    if (answer === undefined) {
      answer = can(principal, 'build.read', {
        ...place,
        reply: { onStepTheCallerNoted: onNoted },
      }).allowed;
      answers.set(onNoted, answer);
    }
    return answer;
  };
  return replies.filter((reply) => reads(noted.has(reply.stepId.toLowerCase())));
}
