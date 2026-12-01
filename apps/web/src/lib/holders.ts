import type {
  Holder as TurnHolder,
  BoardRowHolder,
  CardTile,
  LineFrom,
  OthersGroup,
  People,
  Ref,
  Turn,
} from '@turnkeel/protocol';
import type { Holder } from '@/components/holder-mark';
import { formatDate, formatDay } from '@/lib/dates';
import { messages } from '@/messages';

/*
 * Who holds what, as holder marks. Names come from
 * `GET /workspaces/:ws/people`; the viewer is always "You", never their name.
 */

export interface Names {
  person: (id: string) => string | null;
  agent: (id: string) => string | null;
  party: (id: string) => string | null;
}

export function namesOf(people: People | undefined): Names {
  const persons = new Map(
    people?.people.map((person) => [person.userId.toLowerCase(), person.name]),
  );
  const agents = new Map(people?.agents.map((agent) => [agent.id.toLowerCase(), agent.name]));
  const parties = new Map(people?.parties.map((party) => [party.id.toLowerCase(), party.name]));
  return {
    person: (id) => persons.get(id.toLowerCase()) ?? null,
    agent: (id) => agents.get(id.toLowerCase()) ?? null,
    party: (id) => parties.get(id.toLowerCase()) ?? null,
  };
}

export const sameRef = (a: Ref | null | undefined, b: Ref | null | undefined) =>
  !!a && !!b && a.kind === b.kind && a.id.toLowerCase() === b.id.toLowerCase();

/** A person, an agent or a party as a mark. */
export function holderOfRef(ref: Ref, viewer: Ref, names: Names): Holder {
  if (sameRef(ref, viewer)) return { kind: 'you' };
  if (ref.kind === 'agent')
    return { kind: 'agent', name: names.agent(ref.id) ?? messages.holder.anAgent };
  if (ref.kind === 'party')
    return { kind: 'party', name: names.party(ref.id) ?? messages.holder.aParty };
  return { kind: 'person', name: names.person(ref.id) ?? messages.holder.someone };
}

/**
 * The holder of a turn as one mark: a ref, the first of several, or "Anyone who
 * may …" for a capability. Nobody is Unassigned.
 */
export function holderOfAny(holder: TurnHolder, viewer: Ref, names: Names): Holder {
  if (holder === null) return { kind: 'unassigned' };
  if (Array.isArray(holder)) {
    const first = holder[0];
    return first ? holderOfRef(first, viewer, names) : { kind: 'unassigned' };
  }
  if ('can' in holder) return { kind: 'anyone', action: holder.can };
  return holderOfRef(holder, viewer, names);
}

/** Who handed a line over or last changed it. */
export function holderOfFrom(from: LineFrom, viewer: Ref, names: Names): Holder {
  if ('id' in from) return holderOfRef(from, viewer, names);
  if (from.kind === 'file') return { kind: 'file', path: from.path };
  if (from.kind === 'system') return { kind: 'system' };
  // The sender of an inbox item, as the item names them: plain text.
  if (from.kind === 'outside') return { kind: 'outside', name: from.name };
  // Named by kind alone, as a Tester learns who posted a build.
  if (from.kind === 'agent') return { kind: 'agent', name: messages.holder.anAgent, generic: true };
  if (from.kind === 'party') return { kind: 'party', name: messages.holder.aParty };
  return { kind: 'person', name: messages.holder.someone, empty: true };
}

/** The holder of a turn as one ref, or null. A card's holder is null or one ref. */
export function refOfTurn(turn: Turn): Ref | null {
  const holder = turn.holder;
  if (holder === null || Array.isArray(holder) || !('kind' in holder)) return null;
  return holder;
}

/**
 * Whose turn a card is, as the item bar's "Turn:" names it, or as a tile's pill names
 * whom it waits on. `keyOf` gives the key of a blocker the page knows.
 */
export function holderOfTurn(
  card: Pick<CardTile, 'waitingFor' | 'doneAt' | 'owner'>,
  turn: Turn,
  viewer: Ref,
  names: Names,
  keyOf: (id: string) => string | null,
): Holder {
  const ref = refOfTurn(turn);
  switch (turn.reason) {
    case 'none':
      return card.doneAt ? { kind: 'done', date: formatDay(card.doneAt) } : { kind: 'unassigned' };
    case 'party':
      return ref
        ? holderOfRef(ref, viewer, names)
        : { kind: 'party', name: messages.holder.aParty };
    case 'until':
      return { kind: 'until', date: formatDate(card.waitingFor?.until ?? '') };
    case 'blocked': {
      const key = turn.via ? keyOf(turn.via) : null;
      return {
        kind: 'blocked',
        key: turn.via ? (key ?? null) : null,
        then: ref ? holderOfRef(ref, viewer, names) : null,
      };
    }
    case 'unassigned':
      return { kind: 'unassigned' };
    default:
      // `owner`, and the reasons of the other kinds of item, which hold one ref or nobody.
      return ref ? holderOfRef(ref, viewer, names) : { kind: 'unassigned' };
  }
}

/** Whether a card waits on someone outside its owner: a party, a date, a blocker. */
export const waits = (turn: Turn) =>
  turn.reason === 'party' || turn.reason === 'until' || turn.reason === 'blocked';

/** The holder of a sub-row of the Board. */
export function holderOfRow(holder: BoardRowHolder, viewer: Ref, names: Names): Holder {
  switch (holder.kind) {
    case 'user':
    case 'agent':
    case 'party':
      return holderOfRef({ kind: holder.kind, id: holder.id }, viewer, names);
    case 'until':
      return { kind: 'until', date: formatDate(holder.date) };
    case 'blocked':
      return { kind: 'blocked', key: null };
    case 'nobody':
      return { kind: 'unassigned' };
  }
}

/** The heading of a group of Waiting on others. */
export function holderOfGroup(group: OthersGroup, viewer: Ref, names: Names): Holder {
  switch (group.kind) {
    case 'behind_you':
      return { kind: 'you' };
    case 'agent':
    case 'person':
    case 'party':
      return holderOfRef(group.holder, viewer, names);
    case 'anyone':
      return { kind: 'anyone', action: group.action };
    case 'until':
      return { kind: 'until', date: formatDate(group.date) };
    case 'blocked':
      return { kind: 'blocked', key: null };
    case 'unassigned':
      return { kind: 'unassigned' };
  }
}

/** A stable key of a group, to tell groups apart in a list. */
export function groupKey(group: OthersGroup): string {
  switch (group.kind) {
    case 'agent':
    case 'person':
    case 'party':
      return `${group.kind}:${group.holder.id}`;
    case 'anyone':
      return `anyone:${group.action}`;
    case 'until':
      return `until:${group.date}`;
    default:
      return group.kind;
  }
}
