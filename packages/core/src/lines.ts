import {
  tabOfKind,
  turnKinds,
  type CardColumn,
  type DecisionStatus,
  type EpicState,
  type InboxSource,
  type InboxStatus,
  type LineFrom,
  type ListingStore,
  type OthersGroup,
  type PrincipalRef,
  type ReleaseStatus,
  type ReleaseStore,
  type RoutineEvent,
  type RoutineRunState,
  type Ref,
  type Turn,
  type TurnCounts,
  type TurnKind,
  type TurnLine,
} from '@turnkeel/protocol';
import { can, canReach } from './can.js';
import { forbid, type Decision } from './decision.js';
import { messages } from './messages.js';
import { hasReadScope } from './scopes.js';
import { principalRef, type Principal } from './principal.js';
import { sameRef } from './ref.js';
import { cardLookup, cardTurn, type CardForTurn } from './turn.js';
import {
  assetTurn,
  gateTurn,
  heldChangeTurn,
  listingTurn,
  sessionTurn,
  stepTurn,
  type AssetForTurn,
  type BuildForTurn,
  type FeedbackForTurn,
  type GateForTurn,
  type ListingForTurn,
  type SessionForTurn,
  type StepForTurn,
} from './items.js';
import type { Action } from './actions.js';
import { newForPerson, readableReplies } from './new-labels.js';
import { isCardOverdue } from './planning.js';
import { postAsk, postTurn, type PostForTurn } from './posts.js';

/** What a Card line needs of a card, besides what its turn needs (the table of lines). */
export interface CardForLine extends CardForTurn {
  /** The number with the project's key, such as `APP-12`. */
  readonly key: string;
  readonly title: string;
  readonly column: CardColumn;
  /** ISO text. Moved by an edit or a move, not by a status line. */
  readonly updatedAt: string;
  readonly updatedBy: PrincipalRef;
  /** Its due date, which the line's context shows. Never part of a turn. */
  readonly dueOn?: string | null;
}

/** The newest status line of a card: who wrote it, when, and what. */
export interface NewestStatus {
  readonly at: string;
  readonly by: Ref;
  readonly text: string;
}

/** An item `turnLines` can make a line of. */
export type LineItem = {
  readonly kind: 'card';
  readonly card: CardForLine;
  readonly newestStatus: NewestStatus | null;
};

/** A session as a Session line needs it. */
export interface SessionLineItem extends SessionForTurn {
  readonly id: string;
  readonly projectId: string | null;
  readonly agentId: string;
  readonly title: string;
  readonly line: string;
  readonly needs: string | null;
  readonly tool: string;
  readonly lastEventAt: string;
  readonly startedAt: string;
  readonly titleIsDefault: boolean;
  readonly linked: { kind: 'card' | 'gate' | 'build'; id: string; key: string } | null;
}

/** A build and its steps, as Steps lines need them. */
export interface BuildLineItem {
  readonly id: string;
  readonly projectId: string;
  readonly key: string;
  readonly title: string;
  readonly build: BuildForTurn;
  /**
   * `changedAt` is when the step was added or last changed. `createdAt` is when it was
   * added, for the New labels of a person; without it the step counts as added then.
   */
  readonly steps: readonly (StepForTurn & {
    readonly changedAt: string;
    readonly createdAt?: string;
  })[];
  readonly feedback: FeedbackForTurn;
  /** The build's replies, for what is New for a person. */
  readonly replies?: readonly {
    readonly id: string;
    readonly stepId: string;
    readonly at: string;
  }[];
  /** The viewer's `seenAt` by feature id, for a person (FeatureSeen). */
  readonly seen?: Readonly<Record<string, string>>;
}

/** An asset as an Asset line needs it. */
export interface AssetLineItem extends AssetForTurn {
  readonly id: string;
  readonly projectId: string;
  readonly key: string;
  readonly title: string;
  readonly note: string | null;
  /** The newest `changedAt` of its variants. */
  readonly changedAt: string;
  readonly decisionBy: Ref | null;
  readonly decisionAt: string | null;
  /**
   * The agent that decided on the word of `decisionBy`: it pressed,
   * so the line's who is the agent; `decidedBy` stays the person whose decision it is.
   */
  readonly decisionAgentId?: string | null;
}

/** A post as a Post line needs it. */
export interface PostLineItem extends PostForTurn {
  readonly id: string;
  readonly projectId: string;
  readonly title: string | null;
  readonly channel: string;
  readonly scheduledAt: string | null;
  readonly plannedAt: string | null;
  readonly plannedNote: string | null;
  readonly updatedBy: PrincipalRef;
  readonly updatedAt: string;
  readonly approvedBy: Ref | null;
  readonly approvedAt: string | null;
  /** The agent that approved it on the word of `approvedBy`: the line's who. */
  readonly approvedAgentId?: string | null;
}

/** A decision as a Decision line needs it. Null `projectId`: the workspace's. */
export interface DecisionLineItem {
  readonly id: string;
  readonly projectId: string | null;
  readonly title: string;
  readonly words: string;
  readonly status: DecisionStatus;
  readonly recordedBy: PrincipalRef;
  readonly createdAt: string;
}

/** A gate as a Gate line needs it. */
export interface GateLineItem extends GateForTurn {
  readonly id: string;
  readonly projectId: string;
  readonly key: string;
  readonly title: string;
  readonly area: string;
  readonly pass: 'human' | 'agent' | 'check';
  readonly due: string | null;
  readonly byHand: boolean;
  readonly stateBy: PrincipalRef | null;
  readonly stateAt: string | null;
  readonly held: {
    pass?: 'human' | 'agent' | 'check';
    remove: boolean;
    by: PrincipalRef;
    at: string;
  } | null;
  readonly sourceFile: string;
  readonly createdAt: string;
}

/** A listing as a Listing line needs it: one line for all its rows not marked done. */
export interface ListingLineItem extends ListingForTurn {
  readonly id: string;
  readonly projectId: string;
  readonly key: string;
  readonly title: string;
  readonly store: ListingStore;
  /** The sync that last changed it, or whoever last ticked a row. */
  readonly updatedBy: PrincipalRef;
  readonly updatedAt: string;
}

export interface TurnLinesInput {
  /** Whose lines these are: a person, or an agent through its token. */
  readonly viewer: Principal;
  readonly workspaceId: string;
  /** The server's date (YYYY-MM-DD, UTC). */
  readonly today: string;
  /** The workspace's date, which overdue is worked out from. `today` unless given. */
  readonly planToday?: string;
  /**
   * Every open item of the projects asked about, whether the viewer may read it or not.
   * Each card's open blockers are among them, because a blocker is in the card's project.
   */
  readonly items: readonly LineItem[];
  /** The sessions to make Session lines of. */
  readonly sessions?: readonly SessionLineItem[];
  /** The builds to make Steps lines of. */
  readonly builds?: readonly BuildLineItem[];
  /** The assets to make Asset lines of. */
  readonly assets?: readonly AssetLineItem[];
  /** The posts to make Post lines of. */
  readonly posts?: readonly PostLineItem[];
  /** The gates to make Gate lines of. */
  readonly gates?: readonly GateLineItem[];
  /** The listings to make Listing lines of. */
  readonly listings?: readonly ListingLineItem[];
  /** The decisions to make Decision lines of, the workspace's among them. */
  readonly decisions?: readonly DecisionLineItem[];
  /** The inbox items to make Inbox lines of. */
  readonly inbox?: readonly InboxLineItem[];
  /** The refused spends to make Spend lines of, for the workspace's Owners. */
  readonly spends?: readonly SpendLineItem[];
  /** The cost lines that renew soon, to make Renewal lines of. */
  readonly renewals?: readonly RenewalLineItem[];
  /** The receipts agents suggested, to make Suggested receipt lines of. */
  readonly receipts?: readonly ReceiptLineItem[];
  /** The runs of routines, to make Routine lines of. */
  readonly routines?: readonly RoutineLineItem[];
  /** The releases with a lane the store approved, to make Release lines of. */
  readonly releases?: readonly ReleaseLineItem[];
  /** The proposed epics, to make Epic lines of for people. */
  readonly epics?: readonly EpicLineItem[];
  /** A holder's name, which orders the groups of Waiting on others. Its id unless given. */
  readonly nameOf?: (ref: Ref) => string;
}

export interface TurnLines {
  /** The lines that wait on the viewer, newest first. */
  readonly mine: TurnLine[];
  /** The lines that wait on someone else, by group, then newest first, each with its `group`. */
  readonly others: TurnLine[];
}

const time = (value: string) => new Date(value).getTime();

/**
 * Who handed a card over or last changed it, and when: whoever wrote the
 * newest status line, unless the card was moved or edited after it or has none; then
 * `updatedBy` and `updatedAt`.
 */
function fromOfCard(item: LineItem): { from: LineFrom; at: string } {
  const { card, newestStatus } = item;
  if (newestStatus && time(newestStatus.at) >= time(card.updatedAt)) {
    return { from: newestStatus.by, at: newestStatus.at };
  }
  const by = card.updatedBy;
  return {
    from: by.kind === 'system' ? { kind: 'system' } : { kind: by.kind, id: by.id },
    at: card.updatedAt,
  };
}

/**
 * The group of Waiting on others that a line belongs to, or null when the line
 * waits on the viewer or on nothing. A card behind an open blocker is under whoever
 * holds that blocker's turn, and under Behind your own turn when that is the viewer.
 */
function othersGroupOf(until: string | null, turn: Turn, viewer: Ref): OthersGroup | null {
  const { holder, reason } = turn;
  if (reason === 'none') return null;
  if (reason === 'until') return { kind: 'until', date: until ?? '' };
  if (reason === 'unassigned') return { kind: 'unassigned' };
  if (holder === null) return reason === 'blocked' ? { kind: 'blocked' } : null;
  if ('can' in holder) return { kind: 'anyone', action: holder.can };
  if (Array.isArray(holder)) return null;
  const ref = holder;
  if (sameRef(ref, viewer)) return reason === 'blocked' ? { kind: 'behind_you' } : null;
  if (ref.kind === 'agent') return { kind: 'agent', holder: ref };
  if (ref.kind === 'party') return { kind: 'party', holder: ref };
  return { kind: 'person', holder: ref };
}

/**
 * True when the line waits on the viewer: the viewer holds the turn, and it is not a card
 * behind a blocker. A capability waits on the viewer when `canDo` says the viewer may do
 * its action on the item.
 */
function waitsOnViewer(
  turn: Turn,
  viewer: Ref,
  canDo: (action: string) => boolean = () => false,
): boolean {
  if (turn.reason === 'blocked' || turn.reason === 'none' || turn.holder === null) return false;
  const { holder } = turn;
  if ('can' in holder) return canDo(holder.can);
  if (Array.isArray(holder)) return holder.some((ref: Ref) => sameRef(ref, viewer));
  return sameRef(holder, viewer);
}

/**
 * `turnLines(items, viewer, today)`. It calls `turn()` for every item and
 * returns the lines that wait on the viewer and the lines that wait on someone else.
 * The Your turn view, `GET /workspaces/:ws/turn`, the `whose_turn` tool and every count
 * read its result and work out no turn in another way, so the list and the numbers
 * cannot disagree.
 *
 * - An item the viewer may not read is in neither list. A card is read under
 *   `card.read` in its project.
 * - A card with an open blocker is never a line that waits on the viewer, even when the
 *   blocker is the viewer's own card: it is in the other list, and the blocker is the
 *   line that waits.
 * - The other list names holders, so a line is in it only where the viewer has
 *   `people.read`.
 * - A done or archived card has no turn and makes no line.
 */
export function turnLines(input: TurnLinesInput): TurnLines {
  const { viewer, workspaceId, today } = input;
  const viewerRef = viewerRefOf(viewer);
  const reads = new Map<string, boolean>();
  const mayRead = (action: 'card.read' | 'people.read', projectId: string) =>
    allowedOnce(reads, viewer, action, workspaceId, projectId);
  const lookup = cardLookup(
    input.items.map((item) => item.card),
    (card) => mayRead('card.read', card.projectId),
  );

  const mine: TurnLine[] = [];
  const others: TurnLine[] = [];
  for (const item of input.items) {
    const { card } = item;
    if (!mayRead('card.read', card.projectId)) continue;
    const turn = cardTurn(card, today, lookup);
    if (turn.reason === 'none') continue;
    const { from, at } = fromOfCard(item);
    const line: TurnLine = {
      kind: 'card',
      tab: tabOfKind.card,
      projectId: card.projectId,
      ref: { id: card.id, key: card.key },
      turn,
      count: 1,
      title: card.title,
      from,
      at,
      context: {
        statusLine: item.newestStatus?.text ?? null,
        column: card.column,
        dueOn: card.dueOn ?? null,
        overdue: isCardOverdue(
          { dueOn: card.dueOn ?? null, doneAt: card.doneAt, archivedAt: card.archivedAt },
          input.planToday ?? today,
        ),
      },
    };
    if (waitsOnViewer(turn, viewerRef)) {
      mine.push(line);
      continue;
    }
    if (!mayRead('people.read', card.projectId)) continue;
    const group = othersGroupOf(item.card.waitingFor?.until ?? null, turn, viewerRef);
    if (group) others.push({ ...line, group });
  }

  const context: KindContext = { viewer, viewerRef, workspaceId, mine, others, reads };
  for (const session of input.sessions ?? []) sessionLine(context, session);
  for (const build of input.builds ?? []) stepsLines(context, build);
  for (const asset of input.assets ?? []) assetLine(context, asset);
  for (const post of input.posts ?? []) postLine(context, post);
  for (const gate of input.gates ?? []) gateLine(context, gate);
  for (const listing of input.listings ?? []) listingLine(context, listing);
  for (const decision of input.decisions ?? []) decisionLine(context, decision);
  for (const item of input.inbox ?? []) inboxLine(context, item);
  for (const spend of input.spends ?? []) spendLine(context, spend);
  for (const renewal of input.renewals ?? []) renewalLine(context, renewal);
  for (const receipt of input.receipts ?? []) receiptLine(context, receipt);
  for (const run of input.routines ?? []) routineLine(context, run);
  for (const release of input.releases ?? []) releaseLine(context, release);
  for (const epic of input.epics ?? []) epicLine(context, epic);

  const nameOf = input.nameOf ?? ((ref: Ref) => ref.id);
  mine.sort((a, b) => compareKeys(mineKey(a), mineKey(b)));
  others.sort((a, b) => compareKeys(othersKey(a, nameOf), othersKey(b, nameOf)));
  return { mine, others };
}

/**
 * Who may call `GET /workspaces/:ws/turn` at all. It has no
 * action of its own: every person who reaches the workspace may, a Tester included, and
 * an agent token with any read scope (else 403 naming R12). What the answer then holds is
 * decided line by line, by each item's read action.
 */
export function canReadTurn(principal: Principal, workspaceId: string): Decision {
  const reach = canReach(principal, { workspaceId });
  if (!reach.allowed) return reach;
  if (principal.kind === 'agent' && !hasReadScope(principal.scopes)) {
    return forbid(messages.turnNeedsReadScope, 'R12');
  }
  return reach;
}

/** The viewer as a ref: a person or an agent. */
function viewerRefOf(viewer: Principal): Ref {
  const ref = principalRef(viewer);
  if (ref.kind === 'system') throw new TypeError('The system has no lines.');
  return { kind: ref.kind, id: ref.id };
}

/**
 * The counts of the navigation, from the lines that wait on the viewer: each
 * tab counts its lines, Testing the steps its lines stand for, and Your turn the lines.
 */
export function turnCounts(mine: readonly TurnLine[]): TurnCounts {
  const tabs: TurnCounts['tabs'] = {
    board: 0,
    agents: 0,
    launch: 0,
    testing: 0,
    review: 0,
    decisions: 0,
    inbox: 0,
    money: 0,
    releases: 0,
  };
  for (const line of mine) tabs[line.tab] += line.tab === 'testing' ? line.count : 1;
  return { yourTurn: mine.length, tabs };
}

// --- Order and paging -------------------------------------------------------------

type SortKey = readonly (string | number)[];

const kindIndex = (kind: TurnKind) => turnKinds.indexOf(kind);

/** A key or id that orders `APP-9` before `APP-12`. */
const naturalKey = (line: TurnLine) =>
  (line.ref.key ?? '').replace(/\d+/g, (digits) => digits.padStart(12, '0'));

/**
 * The order of the lines that wait on the viewer: newest first by the time in
 * the third column, then by kind in the order of the table, then by key or id.
 */
function mineKey(line: TurnLine): SortKey {
  return [-time(line.at), kindIndex(line.kind), naturalKey(line), line.ref.id];
}

const groupOrder: Readonly<Record<OthersGroup['kind'], number>> = {
  behind_you: 0,
  agent: 1,
  person: 2,
  party: 3,
  anyone: 4,
  until: 5,
  blocked: 6,
  unassigned: 7,
};

/** A group's place among the groups: its kind, then the holder's name, the action or the date. */
function groupKey(group: OthersGroup, nameOf: (ref: Ref) => string): SortKey {
  switch (group.kind) {
    case 'agent':
    case 'person':
    case 'party':
      return [
        groupOrder[group.kind],
        nameOf(group.holder).toLowerCase(),
        group.holder.id.toLowerCase(),
      ];
    case 'anyone':
      return [groupOrder.anyone, group.action, ''];
    case 'until':
      return [groupOrder.until, group.date, ''];
    default:
      return [groupOrder[group.kind], '', ''];
  }
}

/** Waiting on others: by group, in the order of its table, and inside a group as above. */
function othersKey(line: TurnLine, nameOf: (ref: Ref) => string): SortKey {
  return [...groupKey(line.group ?? { kind: 'unassigned' }, nameOf), ...mineKey(line)];
}

function compareKeys(a: SortKey, b: SortKey): number {
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const x = a[index] ?? '';
    const y = b[index] ?? '';
    if (x === y) continue;
    if (typeof x === 'number' && typeof y === 'number') return x - y;
    return String(x) < String(y) ? -1 : 1;
  }
  return 0;
}

/** True when two groups of Waiting on others are the same group. */
export function sameGroup(a: OthersGroup, b: OthersGroup): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Every group of the other list with how many lines it has, in the order of its headings. */
export function othersGroups(others: readonly TurnLine[]): { group: OthersGroup; count: number }[] {
  const groups: { group: OthersGroup; count: number }[] = [];
  for (const line of others) {
    if (!line.group) continue;
    const last = groups[groups.length - 1];
    if (last && sameGroup(last.group, line.group)) last.count += 1;
    else groups.push({ group: line.group, count: 1 });
  }
  return groups;
}

/**
 * The place of a line as a cursor holds it: its sort key with every name taken out. A
 * group of a person, an agent or a party is held by the holder's kind and id, and its
 * name is looked up again when the cursor is read, so the cursor, which a client keeps
 * and sends back, carries ids, keys, dates and times and never a name.
 */
function placeOf(line: TurnLine, list: 'mine' | 'others'): SortKey {
  if (list === 'mine') return mineKey(line);
  const group = line.group ?? { kind: 'unassigned' as const };
  switch (group.kind) {
    case 'agent':
    case 'person':
    case 'party':
      return [
        groupOrder[group.kind],
        group.holder.kind,
        group.holder.id.toLowerCase(),
        ...mineKey(line),
      ];
    default:
      return [...groupKey(group, () => ''), ...mineKey(line)];
  }
}

/** The sort key of a place a cursor held, with the holder's name as it is now. */
function keyOfPlace(
  place: SortKey,
  list: 'mine' | 'others',
  nameOf: (ref: Ref) => string,
): SortKey | null {
  if (list === 'mine') return place;
  const [order, kind, id, ...rest] = place;
  const named = [groupOrder.agent, groupOrder.person, groupOrder.party];
  if (typeof order !== 'number' || !named.includes(order)) return place;
  if ((kind !== 'user' && kind !== 'agent' && kind !== 'party') || typeof id !== 'string') {
    return null;
  }
  return [order, nameOf({ kind, id }).toLowerCase(), id, ...rest];
}

const encodeCursor = (place: SortKey) => btoa(encodeURIComponent(JSON.stringify(place)));

function decodeCursor(cursor: string): SortKey | null {
  try {
    const key = JSON.parse(decodeURIComponent(atob(cursor))) as unknown;
    if (!Array.isArray(key) || key.length > 20) return null;
    if (!key.every((part) => typeof part === 'string' || typeof part === 'number')) return null;
    return key;
  } catch {
    return null;
  }
}

/**
 * One page of lines, in their order. `after` is the `nextAfter` of the page before: the
 * place of its last line, so a page goes on after that place even when lines came or
 * went in between. An `after` that cannot be read starts at the beginning. `nextAfter`
 * is left out on the last page. It holds no name (`placeOf`): a holder renamed between
 * two pages moves its group, and the next page goes on from the group's new place.
 */
export function pageOfLines(
  lines: readonly TurnLine[],
  list: 'mine' | 'others',
  options: { after?: string | undefined; limit: number; nameOf?: (ref: Ref) => string },
): { lines: TurnLine[]; nextAfter?: string } {
  const nameOf = options.nameOf ?? ((ref: Ref) => ref.id);
  const keyOf = (line: TurnLine) => (list === 'mine' ? mineKey(line) : othersKey(line, nameOf));
  const place = options.after === undefined ? null : decodeCursor(options.after);
  const from = place === null ? null : keyOfPlace(place, list, nameOf);
  const start = from === null ? 0 : lines.findIndex((line) => compareKeys(keyOf(line), from) > 0);
  const rest = start === -1 ? [] : lines.slice(start);
  const page = rest.slice(0, options.limit);
  const last = page[page.length - 1];
  if (rest.length > options.limit && last)
    return { lines: page, nextAfter: encodeCursor(placeOf(last, list)) };
  return { lines: page };
}

// --- Sessions, builds, gates and assets --------------------------------------------

interface KindContext {
  readonly viewer: Principal;
  readonly viewerRef: Ref;
  readonly workspaceId: string;
  readonly mine: TurnLine[];
  readonly others: TurnLine[];
  readonly reads: Map<string, boolean>;
}

/** `can` for a plain resource of a project, or of the workspace when `projectId` is null, asked once. */
function allowedOnce(
  reads: Map<string, boolean>,
  viewer: Principal,
  action: Action,
  workspaceId: string,
  projectId: string | null,
): boolean {
  const key = `${action} ${projectId ?? '-'}`;
  let answer = reads.get(key);
  if (answer === undefined) {
    // An action that names a person's notes is asked of everyone's notes.
    answer = can(viewer, action as 'card.read', { workspaceId, projectId }).allowed;
    reads.set(key, answer);
  }
  return answer;
}

function may(context: KindContext, action: Action, projectId: string | null): boolean {
  return allowedOnce(context.reads, context.viewer, action, context.workspaceId, projectId);
}

/** Puts a line in the list it belongs to: the viewer's, or the other list under its group. */
function place(
  context: KindContext,
  line: TurnLine,
  projectId: string | null,
  canDo: (action: string) => boolean,
) {
  if (waitsOnViewer(line.turn, context.viewerRef, canDo)) {
    context.mine.push(line);
    return;
  }
  if (!may(context, 'people.read', projectId)) return;
  const group = othersGroupOf(null, line.turn, context.viewerRef);
  if (group) context.others.push({ ...line, group });
}

/** A Session line: read under `session.read`, which no agent token has. */
function sessionLine(context: KindContext, session: SessionLineItem): void {
  if (!may(context, 'session.read', session.projectId)) return;
  const turn = sessionTurn(session);
  if (turn.reason === 'none') return;
  const line: TurnLine = {
    kind: 'session',
    tab: tabOfKind.session,
    projectId: session.projectId,
    ref: { id: session.id },
    turn,
    count: 1,
    title: session.title,
    from: { kind: 'agent', id: session.agentId },
    at: session.lastEventAt,
    context: {
      state: session.state,
      needs: session.needs,
      line: session.line,
      tool: session.tool,
      startedAt: session.startedAt,
      titleIsDefault: session.titleIsDefault,
      linked: session.linked,
    },
  };
  place(context, line, session.projectId, () => false);
}

const later = (a: string, b: string) => (time(a) >= time(b) ? a : b);

/**
 * The Steps lines of one build: one line per build and holder, standing for
 * that holder's steps. The viewer's line is about testing when a step waits for them to
 * test, else about feedback. A line about feedback, or about another person's steps,
 * needs `step.notes.read`.
 */
function stepsLines(context: KindContext, item: BuildLineItem): void {
  if (!may(context, 'build.read', item.projectId)) return;
  const readsNotes = may(context, 'step.notes.read', item.projectId);
  const live = item.steps.filter((step) => step.removedAt === null);
  const byHolder = new Map<string, { ref: Ref; test: number; feedback: number }>();
  for (const step of live) {
    const turn = stepTurn(item.build, step, item.feedback);
    if (turn.holder === null || turn.reason === 'none') continue;
    const holders = Array.isArray(turn.holder)
      ? turn.holder
      : 'can' in turn.holder
        ? []
        : [turn.holder];
    for (const ref of holders) {
      const key = `${ref.kind}:${ref.id.toLowerCase()}`;
      const entry = byHolder.get(key) ?? { ref, test: 0, feedback: 0 };
      if (turn.reason === 'test') entry.test += 1;
      else entry.feedback += 1;
      byHolder.set(key, entry);
    }
  }
  const viewerId = context.viewerRef.id.toLowerCase();
  // The viewer's done marks, an agent's on their word included, as `stepTurn` counts them.
  const done = live.filter((step) =>
    item.feedback.marks.some(
      (mark) =>
        mark.done &&
        mark.userId.toLowerCase() === viewerId &&
        ((mark.stepId !== null && mark.stepId === step.id) ||
          (mark.featureId !== null && mark.featureId === step.featureId)),
    ),
  ).length;
  const newestStep = live.reduce<string | null>(
    (newest, step) => (newest === null ? step.changedAt : later(newest, step.changedAt)),
    null,
  );
  // Who wrote it: the person, or the agent that wrote it on their word (testing:mark),
  // which the line names, never the person as if it were their own.
  const writer = (entry: { userId: string; agentId?: string | null }): Ref =>
    entry.agentId === undefined || entry.agentId === null
      ? { kind: 'user', id: entry.userId }
      : { kind: 'agent', id: entry.agentId };
  const newestFeedback = [
    ...item.feedback.notes.map((note) => ({
      at: new Date(note.at).toISOString(),
      by: writer(note),
    })),
    ...item.feedback.marks.map((mark) => ({
      at: new Date(mark.at).toISOString(),
      by: writer(mark),
    })),
  ].sort((a, b) => time(b.at) - time(a.at))[0];
  // How many replies and changed or new steps are New for the viewer.
  const newForYou =
    context.viewer.kind === 'user'
      ? newForPerson({
          steps: item.steps.map((step) => ({
            id: step.id,
            featureId: step.featureId,
            createdAt: step.createdAt ?? step.changedAt,
            changedAt: step.changedAt,
            removedAt: step.removedAt,
          })),
          replies: readableReplies(
            context.viewer,
            { workspaceId: context.workspaceId, projectId: item.projectId },
            item.replies ?? [],
            item.feedback.notes,
          ),
          seen: item.seen ?? {},
        }).total
      : 0;

  for (const { ref, test, feedback } of byHolder.values()) {
    const reason = test > 0 ? 'test' : 'feedback';
    if (reason === 'feedback' && !readsNotes) continue;
    const isViewer = sameRef(ref, context.viewerRef);
    if (!isViewer && !readsNotes) continue;
    const poster = item.build.postedBy;
    const from: LineFrom =
      reason === 'test' || newestFeedback === undefined
        ? // Who posted is named by kind alone to a viewer who reads only their own notes,
          // unless it is them, as the build's answers name it.
          readsNotes || sameRef(poster, context.viewerRef)
          ? poster
          : { kind: poster.kind }
        : newestFeedback.by;
    const at =
      reason === 'test' || newestFeedback === undefined
        ? (newestStep ?? new Date(0).toISOString())
        : newestFeedback.at;
    const line: TurnLine = {
      kind: 'steps',
      tab: tabOfKind.steps,
      projectId: item.projectId,
      ref: { id: item.id, key: item.key },
      turn: { holder: ref, reason },
      count: reason === 'test' ? test : feedback,
      title: item.title,
      from,
      at,
      // How many steps wait for feedback says how much was noted; a viewer who reads only
      // their own notes (a Tester) learns nothing of it, even on their own line.
      context: {
        toTest: test,
        feedback: readsNotes ? feedback : 0,
        done,
        of: live.length,
        newForYou,
      },
    };
    place(context, line, item.projectId, () => false);
  }
}

/** An Asset line, read under `asset.read`. */
function assetLine(context: KindContext, asset: AssetLineItem): void {
  if (!may(context, 'asset.read', asset.projectId)) return;
  const turn = assetTurn(asset);
  if (turn.reason === 'none') return;
  const changes = turn.reason === 'changes';
  const line: TurnLine = {
    kind: 'asset',
    tab: tabOfKind.asset,
    projectId: asset.projectId,
    ref: { id: asset.id, key: asset.key },
    turn,
    count: 1,
    title: asset.title,
    from:
      changes && asset.decisionBy !== null
        ? asset.decisionAgentId
          ? { kind: 'agent', id: asset.decisionAgentId }
          : asset.decisionBy
        : asset.proposedBy,
    at: changes && asset.decisionAt !== null ? asset.decisionAt : asset.changedAt,
    context: {
      status: changes ? 'changes' : 'waiting',
      decidedBy: asset.decisionBy,
      decision: asset.decision?.status ?? null,
      note: asset.note,
    },
  };
  place(context, line, asset.projectId, (action) =>
    may(context, action as Action, asset.projectId),
  );
}

/**
 * A Post line, read under `post.read`. Its title is the post's title,
 * or its channel. Who and when: `updatedBy` and `updatedAt` while it needs an OK; who
 * approved it and when while it waits for Mark posted; the system and `updatedAt` once
 * it failed.
 */
function postLine(context: KindContext, post: PostLineItem): void {
  if (!may(context, 'post.read', post.projectId)) return;
  const turn = postTurn(post);
  if (turn.reason === 'none') return;
  const approved =
    (turn.reason === 'send' || turn.reason === 'schedule') && post.approvedBy !== null;
  const from: LineFrom =
    turn.reason === 'retry'
      ? { kind: 'system' }
      : approved && post.approvedBy !== null
        ? post.approvedAgentId
          ? { kind: 'agent', id: post.approvedAgentId }
          : post.approvedBy
        : principalAsFrom(post.updatedBy);
  const at = approved && post.approvedAt !== null ? post.approvedAt : post.updatedAt;
  const line: TurnLine = {
    kind: 'post',
    tab: tabOfKind.post,
    projectId: post.projectId,
    ref: { id: post.id },
    turn,
    count: 1,
    title: post.title ?? post.channel,
    from,
    at,
    context: {
      status: post.status,
      channel: post.channel,
      scheduledAt: post.scheduledAt,
      plannedAt: post.plannedAt,
      plannedNote: post.plannedNote,
      ask: postAsk(turn),
    },
  };
  place(context, line, post.projectId, (action) => may(context, action as Action, post.projectId));
}

/**
 * A Gate line, read under `gate.read`. A gate and its held change are one
 * line, which waits on the viewer when either turn does.
 */
function gateLine(context: KindContext, gate: GateLineItem): void {
  if (!may(context, 'gate.read', gate.projectId)) return;
  const own = gateTurn(gate);
  const held = heldChangeTurn(gate);
  const confirms = may(context, 'gate.confirm_change', gate.projectId);
  const turn = held.reason === 'confirm' && confirms ? held : own.reason !== 'none' ? own : held;
  if (turn.reason === 'none') return;
  const from: LineFrom =
    gate.held !== null
      ? principalAsFrom(gate.held.by)
      : gate.stateBy !== null
        ? principalAsFrom(gate.stateBy)
        : { kind: 'file', path: gate.sourceFile };
  const at = gate.held?.at ?? gate.stateAt ?? gate.createdAt;
  const line: TurnLine = {
    kind: 'gate',
    tab: tabOfKind.gate,
    projectId: gate.projectId,
    ref: { id: gate.id, key: gate.key },
    turn,
    count: 1,
    title: gate.title,
    from,
    at,
    context: {
      state: gate.state,
      area: gate.area,
      pass: gate.pass,
      due: gate.due,
      byHand: gate.byHand,
      heldChange:
        gate.held === null
          ? null
          : {
              ...(gate.held.pass === undefined ? {} : { pass: gate.held.pass }),
              remove: gate.held.remove,
            },
    },
  };
  place(context, line, gate.projectId, (action) => may(context, action as Action, gate.projectId));
}

/**
 * A Listing line, read under `listing.read`: one line per listing with rows not
 * marked done, standing for all of them. It waits on anyone who may mark rows.
 */
function listingLine(context: KindContext, listing: ListingLineItem): void {
  if (!may(context, 'listing.read', listing.projectId)) return;
  const turn = listingTurn(listing);
  if (turn.reason === 'none') return;
  const line: TurnLine = {
    kind: 'listing',
    tab: tabOfKind.listing,
    projectId: listing.projectId,
    ref: { id: listing.id, key: listing.key },
    turn,
    count: listing.left,
    title: listing.title,
    from: principalAsFrom(listing.updatedBy),
    at: listing.updatedAt,
    context: { store: listing.store },
  };
  place(context, line, listing.projectId, (action) =>
    may(context, action as Action, listing.projectId),
  );
}

/**
 * A Decision line, read under `decision.read`: a proposed decision,
 * which waits on anyone who may decide. Who and when: whoever recorded it, and when. A
 * decision of the workspace (no project) is read by the workspace role.
 */
function decisionLine(context: KindContext, decision: DecisionLineItem): void {
  if (!may(context, 'decision.read', decision.projectId)) return;
  const turn = decisionTurn(decision);
  if (turn.reason === 'none') return;
  const line: TurnLine = {
    kind: 'decision',
    tab: tabOfKind.decision,
    projectId: decision.projectId,
    ref: { id: decision.id },
    turn,
    count: 1,
    title: decision.title,
    from: principalAsFrom(decision.recordedBy),
    at: decision.createdAt,
    context: { words: decision.words },
  };
  place(context, line, decision.projectId, (action) =>
    may(context, action as Action, decision.projectId),
  );
}

function principalAsFrom(ref: PrincipalRef): LineFrom {
  return ref.kind === 'system' ? { kind: 'system' } : { kind: ref.kind, id: ref.id };
}
