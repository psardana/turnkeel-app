import type { AssetDecisionStatus, GateState, Ref, SessionState, Turn } from '@turnkeel/protocol';

/*
 * Whose turn these items are: an agent session, a build's steps, an
 * asset and a gate. Pure functions; `turnLines` makes the lines of them.
 */

/** What a session's turn needs. */
export interface SessionForTurn {
  readonly state: SessionState;
  /** The owner of the session's agent. */
  readonly ownerUserId: string;
}

/** A session waits on its agent's owner while it needs you, failed or is stale; on nobody once dismissed or otherwise. */
export function sessionTurn(session: SessionForTurn): Turn {
  if (session.state === 'needs_you' || session.state === 'failed' || session.state === 'stale') {
    return { holder: { kind: 'user', id: session.ownerUserId }, reason: session.state };
  }
  return { holder: null, reason: 'none' };
}

/** What a gate's turn needs ("Held gate change"). */
export interface GateForTurn {
  readonly state: GateState;
  readonly removedAt: Date | string | null;
  readonly waitsOn: Ref;
  readonly heldChange: boolean;
}

/** A gate waits on `waitsOn` until it is passed, not applicable or removed. */
export function gateTurn(gate: GateForTurn): Turn {
  if (gate.removedAt !== null || gate.state === 'passed' || gate.state === 'na') {
    return { holder: null, reason: 'none' };
  }
  return { holder: gate.waitsOn, reason: 'waits_on' };
}

/** A gate's held change waits on anyone who may confirm it. */
export function heldChangeTurn(gate: GateForTurn): Turn {
  return gate.heldChange
    ? { holder: { can: 'gate.confirm_change' }, reason: 'confirm' }
    : { holder: null, reason: 'none' };
}

/** What a listing's turn needs: how many of its rows are not marked done. */
export interface ListingForTurn {
  readonly left: number;
  readonly removedAt: Date | string | null;
}

/**
 * A listing waits on anyone who may mark its rows until every row is marked done.
 * Its open rows are one item, however many there are. A removed listing waits on nobody.
 */
export function listingTurn(listing: ListingForTurn): Turn {
  if (listing.removedAt !== null || listing.left === 0) return { holder: null, reason: 'none' };
  return { holder: { can: 'listing.mark' }, reason: 'mark' };
}

/** What an asset's turn needs. */
export interface AssetForTurn {
  readonly archivedAt: Date | string | null;
  readonly decision: { readonly status: AssetDecisionStatus } | null;
  /** A variant's version went up, or a locale came or went, since the decision. */
  readonly changed: boolean;
  readonly proposedBy: Ref;
}

/**
 * Anyone who may decide assets, while there is no decision or the asset changed since;
 * its proposer, while the decision is Needs changes and nothing changed since; nobody
 * once approved and unchanged, or archived.
 */
export function assetTurn(asset: AssetForTurn): Turn {
  if (asset.archivedAt !== null) return { holder: null, reason: 'none' };
  if (asset.decision === null || asset.changed) {
    return { holder: { can: 'asset.decide' }, reason: 'decide' };
  }
  if (asset.decision.status === 'changes') return { holder: asset.proposedBy, reason: 'changes' };
  return { holder: null, reason: 'none' };
}

/**
 * R21: whether an asset changed since its decision. `decided` is what the decision
 * recorded, each locale (in lower case) with the sha256 of its content; `now` is every
 * locale the asset has with its content's sha256. A locale added or removed, or a content
 * that is not the one decided on, is a change. Versions are not compared: a number tells
 * nothing about the content it stood for once a locale was removed and added again.
 */
export function changedSinceDecision(
  decided: Readonly<Record<string, string>>,
  now: Readonly<Record<string, string>>,
): boolean {
  const before = Object.keys(decided);
  const after = Object.keys(now);
  if (before.length !== after.length) return true;
  return after.some((locale) => !Object.hasOwn(decided, locale) || decided[locale] !== now[locale]);
}

/** The steps of one build, with what a step's turn reads. */
export interface BuildForTurn {
  readonly testers: readonly string[];
  readonly postedBy: Ref;
  readonly agentReadAt: Date | string | null;
  readonly archivedAt: Date | string | null;
}

export interface StepForTurn {
  readonly id: string;
  readonly featureId: string;
  readonly removedAt: Date | string | null;
  /**
   * Who is asked to test it instead of the build's testers: the person who added its
   * scenario, when they did not ask the testers.
   */
  readonly askOnly?: readonly string[] | null;
}

/**
 * The notes and done marks of a build: whose each is, on which step or feature, and when.
 * `agentId` is set when an agent wrote it on that person's word, with testing:mark;
 * `userId` is then the person whose word it was.
 */
export interface FeedbackForTurn {
  readonly notes: readonly {
    readonly stepId: string;
    readonly userId: string;
    readonly agentId?: string | null;
    readonly at: Date | string;
  }[];
  readonly marks: readonly {
    readonly stepId: string | null;
    readonly featureId: string | null;
    readonly userId: string;
    readonly agentId?: string | null;
    readonly done: boolean;
    readonly at: Date | string;
  }[];
}

const time = (value: Date | string) => new Date(value).getTime();
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * Whose turn a step is: each tester (or, for a scenario a person added for
 * themselves, that person) who has neither marked the step or its
 * feature done nor written a note on it (reason `test`); when no tester is left, the
 * build's `postedBy`, while a note or a mark on the step or its feature is newer than
 * `agentReadAt` (reason `feedback`); then nobody. Nobody when the step is removed or the
 * build archived.
 *
 * A note or a done mark that an agent wrote on a tester's word (testing:mark) counts for
 * that tester, as their own would: the tester said the step is
 * done, or said what the note says, so the step leaves their turn. It is still the
 * agent's, on the tester's word, wherever it is shown, never the tester's own mark.
 */
export function stepTurn(build: BuildForTurn, step: StepForTurn, feedback: FeedbackForTurn): Turn {
  if (step.removedAt !== null || build.archivedAt !== null) return { holder: null, reason: 'none' };
  const onStep = (mark: FeedbackForTurn['marks'][number]) =>
    (mark.stepId !== null && same(mark.stepId, step.id)) ||
    (mark.featureId !== null && same(mark.featureId, step.featureId));
  // The tester's own, or an agent's on the tester's word: `userId` is the tester
  // either way, and `agentId` does not change whose word it is.
  const testers = (entry: { userId: string; agentId?: string | null }, userId: string) =>
    same(entry.userId, userId);
  const waiting = (step.askOnly ?? build.testers).filter(
    (userId) =>
      !feedback.notes.some((note) => same(note.stepId, step.id) && testers(note, userId)) &&
      !feedback.marks.some((mark) => mark.done && onStep(mark) && testers(mark, userId)),
  );
  if (waiting.length > 0) {
    const refs: Ref[] = waiting.map((id) => ({ kind: 'user', id }));
    return { holder: refs, reason: 'test' };
  }
  const readAt = build.agentReadAt === null ? -Infinity : time(build.agentReadAt);
  const newer =
    feedback.notes.some((note) => same(note.stepId, step.id) && time(note.at) > readAt) ||
    feedback.marks.some((mark) => onStep(mark) && time(mark.at) > readAt);
  return newer ? { holder: build.postedBy, reason: 'feedback' } : { holder: null, reason: 'none' };
}
