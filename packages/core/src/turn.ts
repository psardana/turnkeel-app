import type { Ref, Turn } from '@turnkeel/protocol';
import { compareRanks } from './rank.js';

/**
 * What `turn()` needs of a card. Times may be `Date` or ISO text;
 * only whether they are set matters here.
 */
export interface CardForTurn {
  readonly id: string;
  readonly projectId: string;
  readonly number: number;
  readonly rank: string;
  readonly owner: Ref | null;
  readonly waitingFor: {
    readonly partyId: string | null;
    readonly until: string | null;
  } | null;
  readonly blockedBy: readonly string[];
  readonly doneAt: Date | string | null;
  readonly archivedAt: Date | string | null;
}

/**
 * What `turn()` may look up about other cards: the blockers of a card. `card` answers
 * with the card when it is known and open; a card that is done, archived or not known
 * is no open blocker. `canRead` says whether the viewer may read a card: a
 * blocker the viewer may not read gives no holder and is not named as `via`.
 */
export interface CardLookup {
  card(id: string): CardForTurn | undefined;
  canRead(card: CardForTurn): boolean;
}

/** How far the chain of blockers is followed for a holder (the card table). */
export const MAX_BLOCKER_CHAIN = 10;

/** True while a card is neither done nor archived. */
export function isOpenCard(card: Pick<CardForTurn, 'doneAt' | 'archivedAt'>): boolean {
  return card.doneAt === null && card.archivedAt === null;
}

/** Orders cards as the Board does: by rank, then by number. */
export function compareByRank(
  a: Pick<CardForTurn, 'rank' | 'number'>,
  b: Pick<CardForTurn, 'rank' | 'number'>,
): number {
  return compareRanks(a.rank, b.rank) || a.number - b.number;
}

/** The first open blocker of a card, by rank, then by number; undefined when none is open. */
export function firstOpenBlocker(card: CardForTurn, lookup: CardLookup): CardForTurn | undefined {
  let first: CardForTurn | undefined;
  for (const id of card.blockedBy) {
    const blocker = lookup.card(id);
    if (!blocker || !isOpenCard(blocker)) continue;
    if (first === undefined || compareByRank(blocker, first) < 0) first = blocker;
  }
  return first;
}

/** The rows of the card table above `blocked`, and the two below it, for a card with no open blocker. */
function unblockedTurn(card: CardForTurn, today: string): Turn | null {
  if (!isOpenCard(card)) return { holder: null, reason: 'none' };
  const partyId = card.waitingFor?.partyId ?? (card.owner?.kind === 'party' ? card.owner.id : null);
  if (partyId !== null) return { holder: { kind: 'party', id: partyId }, reason: 'party' };
  const until = card.waitingFor?.until ?? null;
  // Dates are compared as text: both are YYYY-MM-DD, the server's date in UTC.
  if (until !== null && until > today) return { holder: null, reason: 'until' };
  return null;
}

function ownerTurn(card: CardForTurn): Turn {
  return card.owner === null
    ? { holder: null, reason: 'unassigned' }
    : { holder: card.owner, reason: 'owner' };
}

/**
 * Whose turn a card is (the card table). The first row that fits decides:
 *
 * | Reason       | When                                                        |
 * |--------------|-------------------------------------------------------------|
 * | `none`       | done or archived                                            |
 * | `party`      | `waitingFor.partyId` is set, or the owner is a party        |
 * | `until`      | `waitingFor` has only `until`, and that date is after today |
 * | `blocked`    | a card in `blockedBy` is neither done nor archived          |
 * | `owner`      | the card has an owner                                       |
 * | `unassigned` | otherwise                                                   |
 *
 * For `blocked`, `via` is the first open blocker by rank, then number, and the holder is
 * the holder of that card's turn. A blocker that is blocked too is followed, for at most
 * ten cards. A blocker the viewer may not read gives no holder, and is not named as
 * `via` when it is the first. From the `until` date on, the card returns to its
 * owner with nothing written: `today` decides.
 */
export function cardTurn(card: CardForTurn, today: string, lookup: CardLookup): Turn {
  const early = unblockedTurn(card, today);
  if (early) return early;

  const via = firstOpenBlocker(card, lookup);
  if (via === undefined) return ownerTurn(card);
  if (!lookup.canRead(via)) return { holder: null, reason: 'blocked' };

  let blocker = via;
  for (let followed = 1; followed <= MAX_BLOCKER_CHAIN; followed += 1) {
    const own = unblockedTurn(blocker, today);
    if (own) return { holder: own.holder, reason: 'blocked', via: via.id };
    const next = firstOpenBlocker(blocker, lookup);
    if (next === undefined)
      return { holder: ownerTurn(blocker).holder, reason: 'blocked', via: via.id };
    if (followed === MAX_BLOCKER_CHAIN || !lookup.canRead(next)) break;
    blocker = next;
  }
  return { holder: null, reason: 'blocked', via: via.id };
}

/** An item `turn()` can be asked about. */
export type TurnItem = { readonly kind: 'card'; readonly card: CardForTurn };

/** What `turn()` may look up while it works an item's turn out. */
export interface TurnContext {
  readonly cards: CardLookup;
}

/**
 * `turn(item, today)`: who holds the item's turn, why, and what it waits
 * behind. A pure function; every tab uses it, and so does `turnLines`.
 */
export function turn(item: TurnItem, today: string, context: TurnContext): Turn {
  switch (item.kind) {
    case 'card':
      return cardTurn(item.card, today, context.cards);
  }
}

/** The server's date in UTC, and the moment it ends (`today` and `todayEndsAt` of Your turn). */
export function serverDay(now: Date): { today: string; todayEndsAt: string } {
  const today = now.toISOString().slice(0, 10);
  const end = new Date(`${today}T00:00:00.000Z`);
  end.setUTCDate(end.getUTCDate() + 1);
  return { today, todayEndsAt: end.toISOString() };
}

/** A lookup over a list of cards, all readable unless `canRead` says otherwise. */
export function cardLookup(
  cards: Iterable<CardForTurn>,
  canRead: (card: CardForTurn) => boolean = () => true,
): CardLookup {
  const byId = new Map<string, CardForTurn>();
  for (const card of cards) byId.set(card.id.toLowerCase(), card);
  return { card: (id) => byId.get(id.toLowerCase()), canRead };
}
