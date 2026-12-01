import type { Actor, CardColumn, Event, Ref, StatusLine } from '@turnkeel/protocol';
import { formatDate } from '@/lib/dates';
import { sameRef, type Names } from '@/lib/holders';
import { messages } from '@/messages';

/*
 * A card's History: its status lines and its moves and edits, newest first,
 * each with who and when. The lines come with the open card; the moves and edits are
 * the card's events in the log.
 */

export type HistoryEntry =
  | { kind: 'status'; id: string; at: string; by: Ref; text: string; drafted: boolean }
  | { kind: 'move' | 'edit' | 'assistant'; id: string; at: string; actor: Actor; text: string };

const columns = ['todo', 'doing', 'done'] as const;
const isColumn = (value: unknown): value is CardColumn =>
  typeof value === 'string' && (columns as readonly string[]).includes(value);

const pairOf = (value: unknown): [unknown, unknown] =>
  Array.isArray(value) && value.length === 2 ? [value[0], value[1]] : [null, value];

const isRef = (value: unknown): value is Ref =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as Ref).kind === 'string' &&
  typeof (value as Ref).id === 'string';

function nameOfRef(ref: Ref, viewer: Ref, names: Names): string {
  if (sameRef(ref, viewer)) return messages.common.you;
  if (ref.kind === 'agent') return names.agent(ref.id) ?? messages.holder.anAgent;
  if (ref.kind === 'party') return names.party(ref.id) ?? messages.holder.aParty;
  return names.person(ref.id) ?? messages.holder.someone;
}

function waitingWords(value: unknown, names: Names): string | null {
  if (typeof value !== 'object' || value === null) return null;
  const waiting = value as { partyId?: unknown; until?: unknown };
  const parts: string[] = [];
  if (typeof waiting.partyId === 'string') {
    parts.push(names.party(waiting.partyId) ?? messages.holder.aParty);
  }
  if (typeof waiting.until === 'string')
    parts.push(messages.card.history_.until(formatDate(waiting.until)));
  return parts.length === 0 ? null : parts.join(', ');
}

/** What one event did to the card, in one sentence, or null for an event History leaves out. */
export function describeCardEvent(event: Event, viewer: Ref, names: Names): string | null {
  const words = messages.card.history_;
  const { data } = event;
  switch (event.type) {
    case 'card.created':
      return words.created;
    case 'import.item':
      // The importer's creation of the card; its status lines are in the card's own list.
      return data.object === 'card' ? words.imported : null;
    case 'card.archived': {
      // An agent's archive on a person's word names that person, and the quote is the
      // agent's, the entry's author.
      const onWordOf = data.onWordOf;
      if (!isRef(onWordOf)) return words.archived;
      return words.archivedOnWord(
        nameOfRef(onWordOf, viewer, names),
        typeof data.quote === 'string' ? data.quote : null,
      );
    }
    case 'card.updated': {
      const changed = Object.keys(data).filter((name) => name !== 'rev');
      if (changed.length === 0) return null;
      return words.edited(changed.map((name) => words.field[name] ?? name));
    }
    case 'card.moved': {
      const parts: string[] = [];
      const [fromColumn, toColumn] = pairOf(data.column);
      if (isColumn(fromColumn) && isColumn(toColumn))
        parts.push(words.column(fromColumn, toColumn));
      if ('owner' in data) {
        const [, owner] = pairOf(data.owner);
        parts.push(words.owner(isRef(owner) ? nameOfRef(owner, viewer, names) : null));
      }
      if ('waitingFor' in data)
        parts.push(words.waiting(waitingWords(pairOf(data.waitingFor)[1], names)));
      if ('blockedBy' in data) parts.push(words.blockedBy);
      if ('rank' in data && parts.length === 0) parts.push(words.rank);
      return parts.length === 0 ? null : parts.join('. ');
    }
    case 'assistant.called':
      // Who pressed and how it ended; never what was sent or answered.
      return words.assistantCalled(typeof data.outcome === 'string' ? data.outcome : null);
    default:
      // A status line is in the open card's own list, so its event is not listed twice.
      return null;
  }
}

/**
 * Who an entry is by. A call of the assistant that the job closed has the system as its
 * actor and the person who pressed in `startedBy`, which History shows instead.
 */
function pressedBy(event: Event, names: Names): Actor {
  const startedBy = event.data.startedBy;
  if (event.type !== 'assistant.called' || event.actor.kind !== 'system') return event.actor;
  if (typeof startedBy !== 'string') return event.actor;
  return {
    kind: 'user',
    id: startedBy,
    name: names.person(startedBy) ?? messages.holder.someone,
  };
}

/** The History, newest first: status lines and the card's events. */
export function historyOf(
  lines: readonly StatusLine[],
  events: readonly Event[],
  viewer: Ref,
  names: Names,
): HistoryEntry[] {
  const entries: HistoryEntry[] = lines.map((line) => ({
    kind: 'status',
    id: line.id,
    at: line.at,
    by: line.by,
    text: line.text,
    drafted: line.draft === 'assistant',
  }));
  for (const event of events) {
    const text = describeCardEvent(event, viewer, names);
    if (text === null) continue;
    entries.push({
      kind:
        event.type === 'card.updated'
          ? 'edit'
          : event.type === 'assistant.called'
            ? 'assistant'
            : 'move',
      id: event.id,
      at: event.at,
      actor: pressedBy(event, names),
      text,
    });
  }
  return entries.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}
