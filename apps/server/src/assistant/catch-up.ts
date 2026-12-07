import type { CardRow, StatusLineRow } from '@turnkeel/db';
import type { Event, Ref } from '@turnkeel/protocol';
import type { FrameEntry, FrameInput, Letters } from './frame.js';

/*
 * What Catch me up sends: the card's title and body,
 * its status lines with their dates, and from its History the moves and field changes
 * with their dates. Another card is named by its key alone. No link, file or picture,
 * and no name: whoever wrote or changed something is written by kind and a letter.
 */

const columnWords: Record<string, string> = {
  todo: 'To do',
  doing: 'In progress',
  done: 'Done',
};

const fieldWords: Record<string, string> = {
  title: 'the title',
  body: 'the body',
  priority: 'the priority',
  area: 'the area',
  byHand: 'by hand',
  links: 'the links',
  blockedBy: 'what it waits for',
  owner: 'the owner',
  waitingFor: 'who it waits on',
  column: 'the column',
};

const day = (at: Date | string) => (typeof at === 'string' ? at : at.toISOString()).slice(0, 10);

const pairOf = (value: unknown): [unknown, unknown] =>
  Array.isArray(value) && value.length === 2 ? [value[0], value[1]] : [null, value];

const isRef = (value: unknown): value is Ref =>
  typeof value === 'object' &&
  value !== null &&
  ['user', 'agent', 'party'].includes((value as Ref).kind) &&
  typeof (value as Ref).id === 'string';

/** Who did something, as a letter. The system is written as Turnkeel. */
function actorOf(event: Event, letters: Letters): string {
  const { kind, id } = event.actor;
  if (kind === 'system') return 'Turnkeel';
  return letters.of({ kind, id });
}

/** What a move did, in words, or null when it did nothing worth saying. */
function moveWords(
  data: Readonly<Record<string, unknown>>,
  letters: Letters,
  keyOf: (id: string) => string | null,
): string | null {
  const parts: string[] = [];
  const [fromColumn, toColumn] = pairOf(data.column);
  if (typeof fromColumn === 'string' && typeof toColumn === 'string') {
    parts.push(
      `moved from ${columnWords[fromColumn] ?? fromColumn} to ${columnWords[toColumn] ?? toColumn}`,
    );
  }
  if ('owner' in data) {
    const [, owner] = pairOf(data.owner);
    parts.push(isRef(owner) ? `gave it to ${letters.of(owner)}` : 'left it with no owner');
  }
  if ('waitingFor' in data) {
    const [, waiting] = pairOf(data.waitingFor);
    if (typeof waiting === 'object' && waiting !== null) {
      const { partyId, until } = waiting as { partyId?: unknown; until?: unknown };
      const on: string[] = [];
      if (typeof partyId === 'string') on.push(letters.of({ kind: 'party', id: partyId }));
      if (typeof until === 'string') on.push(`until ${day(until)}`);
      parts.push(on.length > 0 ? `set it to wait on ${on.join(', ')}` : 'set it to wait');
    } else {
      parts.push('stopped the wait');
    }
  }
  if ('blockedBy' in data) {
    const [, blockers] = pairOf(data.blockedBy);
    const keys = Array.isArray(blockers)
      ? blockers
          .map((id) => (typeof id === 'string' ? keyOf(id) : null))
          .filter((key): key is string => key !== null)
      : [];
    parts.push(
      keys.length > 0 ? `made it wait for ${keys.join(', ')}` : 'changed what it waits for',
    );
  }
  return parts.length === 0 ? null : parts.join('; ');
}

/** One History entry of a card event, or null for an event History leaves out. */
function historyEntry(
  event: Event,
  letters: Letters,
  keyOf: (id: string) => string | null,
): FrameEntry | null {
  const who = actorOf(event, letters);
  switch (event.type) {
    case 'card.created':
      return { day: day(event.at), label: `created, ${who}`, text: 'Made the card.' };
    case 'card.moved': {
      const words = moveWords(event.data, letters, keyOf);
      return words === null
        ? null
        : { day: day(event.at), label: `move, ${who}`, text: `${capitalise(words)}.` };
    }
    case 'card.updated': {
      const fields = Object.keys(event.data).filter((name) => name !== 'rev');
      if (fields.length === 0) return null;
      const [, priority] = pairOf(event.data.priority);
      const named = fields.map((name) =>
        name === 'priority' && typeof priority === 'string'
          ? `the priority to ${priority}`
          : (fieldWords[name] ?? name),
      );
      return {
        day: day(event.at),
        label: `change, ${who}`,
        text: `Changed ${named.join(', ')}.`,
      };
    }
    default:
      return null;
  }
}

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * The text of Catch me up for one card: the head (key, title, body) and the dated
 * entries, oldest first. `events` are the card's events, read only when the person may
 * read events.
 */
export function catchUpInput(input: {
  key: string;
  card: CardRow;
  lines: readonly StatusLineRow[];
  events: readonly Event[];
  letters: Letters;
  keyOf: (id: string) => string | null;
}): FrameInput {
  const { card, letters } = input;
  const by = (marker: string) => (marker === 'outside' ? ' (from outside)' : '');
  const head = [
    `[card ${input.key}]`,
    `Title${by(card.titleBy)}: ${card.title}`,
    `Column: ${columnWords[card.column] ?? card.column}. Priority: ${card.priority}.`,
    card.body.trim() === '' ? 'Body: (none)' : `Body${by(card.bodyBy)}:\n${card.body}`,
  ].join('\n');
  // Letters are given in the order things happened, oldest first.
  const pending: { at: string; make: () => FrameEntry | null }[] = [];
  for (const line of input.lines) {
    const author: Ref = { kind: line.byKind, id: line.byId };
    pending.push({
      at: line.at.toISOString(),
      make: () => ({
        day: day(line.at),
        label: `status line, ${letters.of(author)}`,
        text: line.text,
      }),
    });
  }
  for (const event of input.events) {
    pending.push({ at: event.at, make: () => historyEntry(event, letters, input.keyOf) });
  }
  pending.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  const entries = pending.map((entry) => entry.make()).filter((e): e is FrameEntry => e !== null);
  return { head, entries };
}
