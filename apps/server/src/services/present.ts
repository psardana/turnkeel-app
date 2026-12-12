import {
  HUMAN_TEXT_NOTICE,
  type AgentBoard,
  type AgentCard,
  type AgentCardTile,
  type AgentCardView,
  type AgentParty,
  type AgentPeople,
  type AgentStatusLine,
  type AgentTurnAnswer,
  type AgentTurnLine,
  type AuthorMarker,
  type Board,
  type BoardCard,
  type Card,
  type CardBrief,
  type CardTile,
  type CardView,
  type HumanText,
  type MarkedText,
  type Party,
  type People,
  type Ref,
  type StatusLine,
  type TurnAnswer,
  type TurnLine,
} from '@turnkeel/protocol';
import type { Directory } from './directory.js';
import {
  checklistItemForAgent,
  epicBriefForAgent,
  labelTagForAgent,
  milestoneBriefForAgent,
} from './present-planning.js';

/**
 * Human text as it reaches an agent token. Services build every answer
 * as a person reads it; when the caller is an agent, the answer goes through one of
 * these functions, which wrap each field the table of 7.1 names and add the closing
 * line in `notice`. The types of `@turnkeel/protocol` hold the result: a field that is
 * always wrapped cannot be a plain string there.
 */

/** The longest cleaned name a `by` label carries. */
const LABEL_NAME_MAX = 40;

/** What `by` says when only the author marker is known. */
export const BY_A_PERSON = 'a person';
export const BY_OUTSIDE = 'outside';
/** What `by` says of free text whose author is not recorded, such as a card's area. */
export const BY_UNKNOWN = 'unknown author';

/**
 * A name made safe for a label: no control characters, line breaks, brackets or
 * quotation marks, and cut to a fixed length. Format characters (`\p{Cf}`:
 * direction controls, zero-width characters, the byte order mark) are dropped, so a
 * label cannot be made to read in another order than it is written.
 */
export function cleanName(name: string): string {
  const cleaned = name
    .replace(/\p{Cf}/gu, '')
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' ')
    .replace(/[()[\]{}<>"'`‘’“”«»]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length > LABEL_NAME_MAX ? cleaned.slice(0, LABEL_NAME_MAX).trimEnd() : cleaned;
}

export function wrap(text: string, by: string, at?: string): HumanText {
  return at === undefined ? { kind: 'human_text', by, text } : { kind: 'human_text', by, at, text };
}

/** The labels of the people, agents and parties of one workspace. */
export class Labels {
  readonly #directory: Directory;

  constructor(directory: Directory) {
    this.#directory = directory;
  }

  /** "Dana (member)": a cleaned display name and the role that counts in the project. */
  person(userId: string, projectId: string | null): string {
    const person = this.#directory.people.get(userId.toLowerCase());
    const role = this.#directory.roleIn(userId, projectId);
    if (!person || role === null) return BY_A_PERSON;
    return `${cleanName(person.name) || BY_A_PERSON} (${role})`;
  }

  /** A party, by its cleaned name. */
  party(partyId: string): string {
    const party = this.#directory.parties.get(partyId.toLowerCase());
    return party ? `${cleanName(party.name)} (party)` : BY_OUTSIDE;
  }

  /**
   * The `by` label of text an agent typed on a person's behalf, such as a quote it gave
   * with a status it set on their word: "as quoted by agent builder". It is never
   * the person's label, because the agent wrote it.
   */
  quotedBy(agentId: string): string {
    const agent = this.#directory.agents.find((one) => one.id === agentId.toLowerCase());
    return `as quoted by agent ${agent ? cleanName(agent.name) : 'unknown'}`;
  }

  /** Whoever a ref names, as the author of a text. */
  of(ref: Ref, projectId: string | null): string {
    if (ref.kind === 'user') return this.person(ref.id, projectId);
    if (ref.kind === 'party') return this.party(ref.id);
    return ref.id;
  }
}

/** A text with an author marker: plain when an agent or the system wrote it. */
export function marked(text: string, marker: AuthorMarker): MarkedText {
  if (marker === 'agent' || marker === 'system') return text;
  return wrap(text, marker === 'outside' ? BY_OUTSIDE : BY_A_PERSON);
}

/** A text whose author is a ref: plain when an agent wrote it, wrapped for a person or a party. */
function byRef(
  text: string,
  by: Ref,
  at: string,
  projectId: string | null,
  labels: Labels,
): MarkedText {
  if (by.kind === 'agent') return text;
  return wrap(text, labels.of(by, projectId), at);
}

function tileForAgent(card: CardTile): AgentCardTile {
  return {
    ...card,
    title: marked(card.title, card.titleBy),
    area: card.area === null ? null : wrap(card.area, BY_UNKNOWN),
    waitingFor:
      card.waitingFor === null
        ? null
        : {
            ...card.waitingFor,
            note: card.waitingFor.note === null ? null : wrap(card.waitingFor.note, BY_UNKNOWN),
          },
    links: card.links.map((link) => ({ label: wrap(link.label, BY_UNKNOWN), url: link.url })),
  };
}

export function cardForAgent(card: Card): AgentCard {
  const { body, bodyBy, bodyDraft, ...tile } = card;
  return { ...tileForAgent(tile), body: marked(body, bodyBy), bodyBy, bodyDraft };
}

export function statusLineForAgent(
  line: StatusLine,
  projectId: string,
  labels: Labels,
): AgentStatusLine {
  if (line.draft === 'assistant') {
    // A person saved it from a suggestion: the label says so on every channel.
    return { ...line, text: wrap(line.text, draftedLabel(labels.of(line.by, projectId)), line.at) };
  }
  return { ...line, text: byRef(line.text, line.by, line.at, projectId, labels) };
}

/** "Dana (member), drafted by the assistant": the `by` label of a text saved from a suggestion. */
export function draftedLabel(label: string): string {
  return `${label}, drafted by the assistant`;
}

function briefForAgent(brief: CardBrief, titleBy: AuthorMarker) {
  return { ...brief, title: marked(brief.title, titleBy) };
}

/**
 * The open card for an agent. `titleBy` gives the author marker of each card a brief
 * names, because a brief does not carry it.
 */
export function cardViewForAgent(
  view: CardView,
  labels: Labels,
  titleBy: ReadonlyMap<string, AuthorMarker>,
): AgentCardView {
  const { projectId } = view.card;
  const briefTitle = (brief: CardBrief) => titleBy.get(brief.id) ?? 'user';
  return {
    ...view,
    card: cardForAgent(view.card),
    statusLines: view.statusLines.map((line) => statusLineForAgent(line, projectId, labels)),
    blockers: view.blockers.map((brief) => briefForAgent(brief, briefTitle(brief))),
    unblocks: view.unblocks.map((brief) => briefForAgent(brief, briefTitle(brief))),
    checklist: view.checklist.map(checklistItemForAgent),
    milestone: view.milestone === null ? null : milestoneBriefForAgent(view.milestone),
    labels: view.labels.map(labelTagForAgent),
    epic: view.epic === null ? null : epicBriefForAgent(view.epic),
    // R76: no agent token reads time, whatever its scopes. `cardTimeOf` already gives null to
    // every caller who is not a person; the two checks are doubled on purpose, so that
    // neither alone lets hours reach an agent.
    time: null,
    notice: HUMAN_TEXT_NOTICE,
  };
}

function boardCardForAgent(entry: BoardCard, labels: Labels) {
  return {
    ...entry,
    card: tileForAgent(entry.card),
    labels: entry.labels.map(labelTagForAgent),
    milestone: entry.milestone === null ? null : milestoneBriefForAgent(entry.milestone),
    epic: entry.epic === null ? null : epicBriefForAgent(entry.epic),
    statusLine:
      entry.statusLine === null
        ? null
        : statusLineForAgent(entry.statusLine, entry.card.projectId, labels),
  };
}

export function boardForAgent(board: Board, labels: Labels): AgentBoard {
  return {
    ...board,
    groups: board.groups.map((group) => ({
      ...group,
      rows: group.rows.map((row) => ({
        ...row,
        todo: row.todo.map((entry) => boardCardForAgent(entry, labels)),
        doing: row.doing.map((entry) => boardCardForAgent(entry, labels)),
        done: row.done.map((entry) => boardCardForAgent(entry, labels)),
      })),
    })),
    notice: HUMAN_TEXT_NOTICE,
  };
}

/** What wrapping a line needs to know of its item that the line does not carry. */
export interface LineAuthors {
  readonly titleBy: AuthorMarker;
  /** The `by` label of a text from a repository file, which names the file. */
  readonly file?: string | null;
  /** The author of the newest status line, and when it was written. */
  readonly status: { readonly by: Ref; readonly at: string; readonly drafted?: boolean } | null;
  /** A post with no title, whose line is named by its channel. */
  readonly untitled?: boolean;
  /** The `by` label of a decision's words, or of an inbox item's text. */
  readonly wordsBy?: string;
}

/** "file .turnkeel/gates/app-store.md": the `by` label of text from a repository file. */
export function byFile(path: string): string {
  return `file ${cleanPath(path)}`;
}

/** A path made safe for a label: no control or format characters, at most 120 characters. */
function cleanPath(path: string): string {
  const cleaned = path.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '').trim();
  return cleaned.length > 120 ? cleaned.slice(0, 120) : cleaned;
}

/** A marked text, or a file's text when the item came from a repository file. */
function markedOrFile(
  text: string,
  marker: AuthorMarker,
  file: string | null | undefined,
): MarkedText {
  return file ? wrap(text, byFile(file)) : marked(text, marker);
}

function lineForAgent(person: TurnLine, authors: LineAuthors, labels: Labels): AgentTurnLine {
  // The sender of an inbox item is outside text.
  const line = {
    ...person,
    from:
      person.from.kind === 'outside'
        ? { kind: 'outside' as const, name: wrap(person.from.name, BY_OUTSIDE) }
        : person.from,
  };
  const { context } = line;
  const title = markedOrFile(line.title, authors.titleBy, authors.file);
  if ('statusLine' in context) {
    const { status } = authors;
    return {
      ...line,
      title,
      context: {
        ...context,
        statusLine:
          context.statusLine === null || status === null
            ? null
            : status.drafted === true
              ? wrap(
                  context.statusLine,
                  draftedLabel(labels.of(status.by, line.projectId)),
                  status.at,
                )
              : byRef(context.statusLine, status.by, status.at, line.projectId, labels),
      },
    };
  }
  if ('area' in context) {
    // A gate's title and area come from its file.
    const label = byFile(authors.file ?? '');
    return {
      ...line,
      title: wrap(line.title, label),
      context: { ...context, area: wrap(context.area, label) },
    };
  }
  if ('note' in context) {
    return {
      ...line,
      title,
      context: {
        ...context,
        note: context.note === null ? null : marked(context.note, authors.titleBy),
      },
    };
  }
  if ('ask' in context) {
    // A post: its channel's author is not recorded, so it is always wrapped; its
    // planned note goes with the post's marker. A post with no title is named
    // by its channel, which is then wrapped too.
    const channel = wrap(context.channel, BY_UNKNOWN);
    return {
      ...line,
      title: line.title === context.channel && authors.untitled ? channel : title,
      context: {
        ...context,
        channel,
        plannedNote:
          context.plannedNote === null ? null : marked(context.plannedNote, authors.titleBy),
      },
    };
  }
  if ('words' in context) {
    // A decision: the person's words are always wrapped.
    return {
      ...line,
      title,
      context: { words: wrap(context.words, authors.wordsBy ?? BY_A_PERSON) },
    };
  }
  if ('source' in context && 'rating' in context) {
    // An inbox item: all of it is outside text, labelled by its source.
    const by = authors.wordsBy ?? BY_OUTSIDE;
    return {
      ...line,
      title: wrap(line.title, by),
      context: { ...context, text: wrap(context.text, by) },
    };
  }
  if ('spend' in context) {
    // A refused spend is an Owner's line only; should one reach an agent, the
    // quote is the agent's quote of a person, wrapped as such.
    return {
      ...line,
      title,
      context: {
        spend: {
          ...context.spend,
          quote:
            context.spend.quote === null
              ? null
              : wrap(context.spend.quote, labels.quotedBy(context.spend.agentId)),
        },
      },
    };
  }
  if ('renewal' in context) {
    // A Renewal line is a person's only; should one reach an agent, the cost line's
    // name and vendor are a person's typing, wrapped as such.
    return {
      ...line,
      title: wrap(line.title, BY_A_PERSON),
      context: {
        renewal: {
          ...context.renewal,
          vendor:
            context.renewal.vendor === null ? null : wrap(context.renewal.vendor, BY_A_PERSON),
        },
      },
    };
  }
  if ('receipt' in context) {
    // A Suggested receipt line is a person's only; should one reach an agent, its
    // name and vendor are an agent's reading of outside mail, wrapped as outside text.
    return {
      ...line,
      title: wrap(line.title, BY_OUTSIDE),
      context: {
        receipt: {
          ...context.receipt,
          vendor: context.receipt.vendor === null ? null : wrap(context.receipt.vendor, BY_OUTSIDE),
        },
      },
    };
  }
  // Sessions and steps carry no free text in their context. A session's title is always
  // wrapped, though no agent token reads sessions.
  if ('needs' in context) return { ...line, title: wrap(line.title, BY_UNKNOWN), context };
  return { ...line, title, context };
}

export function turnAnswerForAgent(
  answer: TurnAnswer,
  authorsOf: (line: TurnLine) => LineAuthors,
  labels: Labels,
): AgentTurnAnswer {
  return {
    ...answer,
    lines: answer.lines.map((line) => lineForAgent(line, authorsOf(line), labels)),
    notice: HUMAN_TEXT_NOTICE,
  };
}

/** Names and handles are typed by people, and reach an agent wrapped. */
export function peopleForAgent(people: People): AgentPeople {
  return {
    people: people.people.map((person) => ({
      ...person,
      name: wrap(person.name, BY_A_PERSON),
      handle: person.handle === null ? null : wrap(person.handle, BY_A_PERSON),
    })),
    agents: people.agents,
    parties: people.parties.map((party) => ({ ...party, name: wrap(party.name, BY_A_PERSON) })),
    notice: HUMAN_TEXT_NOTICE,
  };
}

export function partyForAgent(party: Party): AgentParty {
  return { ...party, name: wrap(party.name, BY_A_PERSON) };
}
