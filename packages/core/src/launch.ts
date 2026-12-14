import type {
  ByHandGroup,
  ByHandItem,
  Countdown,
  GatePassValue,
  GateState,
  Holder,
  ListingStore,
  Ref,
} from '@turnkeel/protocol';
import { gateTurn, heldChangeTurn } from './items.js';
import { postTurn, type PostForTurn } from './posts.js';
import {
  cardTurn,
  firstOpenBlocker,
  isOpenCard,
  type CardForTurn,
  type CardLookup,
} from './turn.js';

/*
 * Launch: the countdown, the launch check, what is open for each holder, and
 * By hand. Worked out from the items on every read and never stored. Pure functions; the
 * server's `launchOf` hands them the items the caller may read.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Days to the launch date: "12 days", "Today", or the date once past. Both
 * dates are the server's, as YYYY-MM-DD.
 */
export function countdownTo(launchDate: string | null, today: string): Countdown {
  if (launchDate === null) return { kind: 'none' };
  if (launchDate === today) return { kind: 'today' };
  if (launchDate < today) return { kind: 'past' };
  const days = Math.round(
    (Date.parse(`${launchDate}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / DAY_MS,
  );
  return { kind: 'days', days };
}

/** A gate as Launch needs it. */
export interface GateForLaunch {
  readonly id: string;
  readonly key: string;
  readonly title: string;
  readonly state: GateState;
  readonly pass: GatePassValue;
  readonly due: string | null;
  readonly byHand: boolean;
  readonly waitsOn: Ref;
  readonly heldChange: boolean;
  readonly removedAt: Date | string | null;
  readonly order: number;
  readonly sourceFile: string;
}

/**
 * The launch check: "ready" when no gate is open, else "X of N open". N is
 * every gate that is not removed. A gate is open until it is passed or not applicable,
 * so a failed gate is open. A gate whose removal is held still counts.
 */
export function launchCheck(gates: readonly GateForLaunch[]): {
  total: number;
  open: number;
  ready: boolean;
} {
  const counted = gates.filter((gate) => gate.removedAt === null);
  const open = counted.filter((gate) => gate.state === 'open' || gate.state === 'failed').length;
  return { total: counted.length, open, ready: open === 0 };
}

const holderKey = (holder: Holder): string => {
  if (holder === null) return 'none';
  if (Array.isArray(holder)) return holder.map(holderKey).join(',');
  if ('can' in holder) return `can:${holder.can}`;
  return `${holder.kind}:${holder.id.toLowerCase()}`;
};

/** The place of a holder among the entries of Overview: parties first, then people, agents and capabilities. */
function holderOrder(holder: Holder): number {
  if (holder === null || Array.isArray(holder)) return 4;
  if ('can' in holder) return 3;
  return { party: 0, user: 1, agent: 2 }[holder.kind];
}

/**
 * Overview's entries: one per turn holder with the gates open for them, parties
 * first, then people, agents and "anyone who may confirm a gate change", each by name. A
 * gate with a held change is under the capability that confirms it, and under its own
 * holder too while it is open, so each holder sees all it has to do.
 */
export function gatesByHolder(
  gates: readonly GateForLaunch[],
  nameOf: (ref: Ref) => string,
): { holder: Holder; gates: GateForLaunch[] }[] {
  const entries = new Map<string, { holder: Holder; gates: GateForLaunch[] }>();
  const add = (holder: Holder, gate: GateForLaunch) => {
    const key = holderKey(holder);
    const entry = entries.get(key) ?? { holder, gates: [] };
    entry.gates.push(gate);
    entries.set(key, entry);
  };
  for (const gate of gates) {
    const own = gateTurn(gate);
    if (own.reason !== 'none') add(own.holder, gate);
    const held = heldChangeTurn(gate);
    if (held.reason !== 'none') add(held.holder, gate);
  }
  const name = (holder: Holder) =>
    holder === null || Array.isArray(holder) || 'can' in holder ? '' : nameOf(holder).toLowerCase();
  return [...entries.values()].sort(
    (a, b) =>
      holderOrder(a.holder) - holderOrder(b.holder) ||
      name(a.holder).localeCompare(name(b.holder)) ||
      holderKey(a.holder).localeCompare(holderKey(b.holder)),
  );
}

/** A card as By hand needs it. */
export interface CardForByHand extends CardForTurn {
  readonly key: string;
  readonly title: string;
  readonly column: 'todo' | 'doing' | 'done';
  readonly byHand: boolean;
}

/** A listing as By hand needs it: its rows not marked done. */
export interface ListingForByHand {
  readonly id: string;
  readonly key: string;
  readonly title: string;
  readonly store: ListingStore;
  readonly left: number;
}

/** A post as By hand needs it. */
export interface PostForByHand extends PostForTurn {
  readonly id: string;
  readonly title: string | null;
  readonly channel: string;
  readonly rev: number;
  readonly scheduledAt: string | null;
  readonly plannedAt: string | null;
}

/**
 * By hand: worked out, never stored. It holds the open gates with `byHand` that
 * wait on a person, the open cards with `byHand`, the posts that are approved and wait for
 * Mark posted (`manual`, or the project has no outbound webhook), and one item
 * per listing with rows not marked done. The first group that fits decides:
 *
 * - **Waiting on someone else:** a card whose turn is a party, or which has an open blocker.
 * - **On a date:** a gate with `due`; a post with `scheduledAt` or `plannedAt`; a card
 *   with `waitingFor.until`.
 * - **Do now:** everything else, the listings included.
 *
 * Inside a group: dated items by date, then cards and gates by key and posts by title,
 * then listings by title.
 */
export function byHandGroupsOf(input: {
  today: string;
  gates: readonly GateForLaunch[];
  cards: readonly CardForByHand[];
  listings: readonly ListingForByHand[];
  posts?: readonly PostForByHand[];
  lookup: CardLookup;
}): { group: ByHandGroup; items: ByHandItem[] }[] {
  const groups: Record<ByHandGroup, ByHandItem[]> = { now: [], date: [], waiting: [] };
  for (const card of input.cards) {
    if (!card.byHand || !isOpenCard(card)) continue;
    const turn = cardTurn(card, input.today, input.lookup);
    const blocker = firstOpenBlocker(card, input.lookup);
    const until = card.waitingFor?.until ?? null;
    const item: ByHandItem = {
      kind: 'card',
      id: card.id,
      key: card.key,
      title: card.title,
      column: card.column,
      date: until,
      waitingOn: turn.reason === 'party' || turn.reason === 'blocked' ? turn.holder : null,
      blockedBy:
        blocker !== undefined && input.lookup.canRead(blocker)
          ? ((blocker as Partial<CardForByHand>).key ?? null)
          : null,
    };
    if (turn.reason === 'party' || blocker !== undefined) groups.waiting.push(item);
    else if (until !== null) groups.date.push(item);
    else groups.now.push(item);
  }
  for (const gate of input.gates) {
    if (!gate.byHand || gate.waitsOn.kind !== 'user') continue;
    if (gateTurn(gate).reason === 'none') continue;
    const item: ByHandItem = {
      kind: 'gate',
      id: gate.id,
      key: gate.key,
      title: gate.title,
      state: gate.state,
      pass: gate.pass,
      date: gate.due,
    };
    if (gate.due !== null) groups.date.push(item);
    else groups.now.push(item);
  }
  for (const post of input.posts ?? []) {
    if (postTurn(post).reason !== 'send') continue;
    const date =
      post.scheduledAt !== null
        ? new Date(post.scheduledAt).toISOString().slice(0, 10)
        : post.plannedAt;
    const item: ByHandItem = {
      kind: 'post',
      id: post.id,
      title: post.title ?? post.channel,
      channel: post.channel,
      rev: post.rev,
      scheduledAt: post.scheduledAt,
      plannedAt: post.plannedAt,
      date,
      manual: post.manual,
    };
    if (date !== null) groups.date.push(item);
    else groups.now.push(item);
  }
  for (const listing of input.listings) {
    if (listing.left === 0) continue;
    groups.now.push({ ...listing, kind: 'listing' });
  }
  const order = (item: ByHandItem): [number, string, string] => {
    const date = item.kind === 'listing' ? '' : (item.date ?? '');
    return [
      item.kind === 'listing' ? 1 : 0,
      date,
      item.kind === 'listing' || item.kind === 'post'
        ? item.title.toLowerCase()
        : item.key.toLowerCase(),
    ];
  };
  const compare = (a: ByHandItem, b: ByHandItem) => {
    const [x0, x1, x2] = order(a);
    const [y0, y1, y2] = order(b);
    return x0 - y0 || x1.localeCompare(y1) || x2.localeCompare(y2, undefined, { numeric: true });
  };
  return (['now', 'date', 'waiting'] as const).map((group) => ({
    group,
    items: groups[group].sort(compare),
  }));
}
