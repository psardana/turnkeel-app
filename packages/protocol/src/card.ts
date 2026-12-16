import { z } from 'zod';
import { commonFields } from './common.js';
import { agentText, noticeField, personText, type TextKinds } from './human-text.js';
import { ruleIdSchema } from './error.js';
import { dateSchema, idSchema, timestampSchema } from './ids.js';
import { refSchema } from './ref.js';
import { turnSchema } from './turn.js';
import {
  CARD_LABELS_MAX,
  CHECKLIST_ITEMS_MAX,
  cardTimeSchema,
  checklistItemOf,
  checklistTextSchema,
  dueFilters,
  epicFilterSchema,
  epicRefSchema,
  labelFilterSchema,
  labelTagOf,
  milestoneBriefOf,
  milestoneKeySchema,
  ownerFilterSchema,
  recurrenceBriefSchema,
} from './planning.js';
import {
  controlButLineBreaks,
  directionAndSeparators,
  invisibleCharacters,
  oneLine,
  refusedText,
} from './line.js';

export { unprocessableIssue } from './line.js';

/** The columns of the Board: To do, In progress, Done. */
export const cardColumns = ['todo', 'doing', 'done'] as const;

export type CardColumn = (typeof cardColumns)[number];

/** A card's priority. A label: it does not sort. */
export const cardPriorities = ['high', 'normal', 'low'] as const;

export type CardPriority = (typeof cardPriorities)[number];

/**
 * Who wrote a card's title or body. A marker is sticky: once a person
 * (`user`) or an outside source (`outside`) has written the field, it keeps that value
 * after an agent edits it.
 */
export const authorMarkers = ['user', 'outside', 'agent', 'system'] as const;

export type AuthorMarker = (typeof authorMarkers)[number];

/** A draft mark: the text began as a suggestion of the assistant. */
export const draftMarks = ['assistant'] as const;

export type DraftMark = (typeof draftMarks)[number];

export const CARD_TITLE_MAX = 140;
export const CARD_BODY_MAX = 50_000;
export const CARD_AREA_MAX = 60;
export const WAITING_NOTE_MAX = 280;
export const STATUS_TEXT_MAX = 2000;
export const PARTY_NAME_MAX = 80;
export const CARD_LINKS_MAX = 20;
export const CARD_LINK_LABEL_MAX = 80;
export const CARD_BLOCKED_BY_MAX = 50;

/** A card's number with its project's key, such as `APP-12`. */
export const cardKeySchema = z.string().regex(/^[A-Z]{2,6}-[1-9][0-9]*$/);

/**
 * A place in the one order of a project's cards: a fractional-index string of
 * the digits 0-9, A-Z and a-z, compared character by character, never ending in 0.
 */
export const rankSchema = z.string().regex(/^[0-9A-Za-z]*[1-9A-Za-z]$/);

/** Where a card came from: an inbox item, a pull request, an import. */
export const cardSourceSchema = z.strictObject({ kind: z.string(), ref: z.string() });

export type CardSource = z.infer<typeof cardSourceSchema>;

const httpUrlSchema = z.url({ protocol: /^https?$/ }).max(2000);

// --- Reads ------------------------------------------------------------------------

function waitingForOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  return z.strictObject({
    partyId: idSchema.nullable(),
    until: dateSchema.nullable(),
    note: text.always.nullable(),
  });
}

function cardLinkOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  return z.strictObject({ label: text.always, url: z.string() });
}

const cardFields = <Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) => ({
  ...commonFields,
  projectId: idSchema,
  number: z.number().int().positive(),
  /** The number with the project's key as it is now, such as `APP-12`. */
  key: cardKeySchema,
  title: text.marked,
  body: text.marked,
  /** One owner, or null for unassigned. */
  owner: refSchema.nullable(),
  column: z.enum(cardColumns),
  priority: z.enum(cardPriorities),
  rank: rankSchema,
  area: text.always.nullable(),
  /** Who outside it waits on, or until when. At least one of `partyId` and `until` is set. */
  waitingFor: waitingForOf(text).nullable(),
  /** Cards of the same project that must be done first. */
  blockedBy: z.array(idSchema),
  byHand: z.boolean(),
  links: z.array(cardLinkOf(text)),
  source: cardSourceSchema.nullable(),
  doneAt: timestampSchema.nullable(),
  archivedAt: timestampSchema.nullable(),
  /** Goes up by one on every change through `PATCH /cards/:id`, and on nothing else. */
  rev: z.number().int().positive(),
  titleBy: z.enum(authorMarkers),
  bodyBy: z.enum(authorMarkers),
  titleDraft: z.enum(draftMarks).nullable(),
  bodyDraft: z.enum(draftMarks).nullable(),
  /** The day it should be done by: a plan, which never changes a turn. */
  dueOn: dateSchema.nullable(),
  /** The day work on it is planned to start; the Gantt's. */
  startOn: dateSchema.nullable(),
  /** Its milestone, of its own project. */
  milestoneId: idSchema.nullable(),
  /** Its labels, of its own project, at most 10. */
  labelIds: z.array(idSchema),
  /** The recurrence rule that made it, set by the server only. */
  recurrenceId: idSchema.nullable(),
  /** Its epic, of its own project, set by its plan. */
  epicId: idSchema.nullable(),
});

function cardOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  return z.strictObject(cardFields(text));
}

/** A card, as a person reads it. */
export const cardSchema = cardOf(personText);

export type Card = z.infer<typeof cardSchema>;

/** A card as an agent token reads it: human text wrapped. */
export const agentCardSchema = cardOf(agentText);

export type AgentCard = z.infer<typeof agentCardSchema>;

/** What a Board tile and a line need of a card: everything but the body. */
function cardTileOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  return cardOf(text).omit({ body: true, bodyBy: true, bodyDraft: true });
}

export const cardTileSchema = cardTileOf(personText);

export type CardTile = z.infer<typeof cardTileSchema>;

export const agentCardTileSchema = cardTileOf(agentText);

export type AgentCardTile = z.infer<typeof agentCardTileSchema>;

function statusLineOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  return z.strictObject({
    id: idSchema,
    workspaceId: idSchema,
    cardId: idSchema,
    at: timestampSchema,
    /** Wrapped for an agent when `by` is a person or a party. */
    text: text.marked,
    by: refSchema,
    source: cardSourceSchema.nullable(),
    draft: z.enum(draftMarks).nullable(),
  });
}

/**
 * A dated line of a card's history. Lines are never edited or deleted; a
 * correction is a new line. The newest line is what a row on the Board shows.
 */
export const statusLineSchema = statusLineOf(personText);

export type StatusLine = z.infer<typeof statusLineSchema>;

export const agentStatusLineSchema = statusLineOf(agentText);

export type AgentStatusLine = z.infer<typeof agentStatusLineSchema>;

function partyOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  return z.strictObject({ ...commonFields, name: text.always });
}

/**
 * Someone outside the workspace that work can wait on, such as Apple or a contractor.
 * Its name is unique in the workspace without regard to case. A party
 * is created by the action that first names it.
 */
export const partySchema = partyOf(personText);

export type Party = z.infer<typeof partySchema>;

export const agentPartySchema = partyOf(agentText);

export type AgentParty = z.infer<typeof agentPartySchema>;

/** A card that blocks this one, or that this one blocks, as the open card lists it. */
function cardBriefOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  return z.strictObject({
    id: idSchema,
    key: cardKeySchema,
    title: text.marked,
    column: z.enum(cardColumns),
    doneAt: timestampSchema.nullable(),
    archivedAt: timestampSchema.nullable(),
    /** The date it waits until, which a turn of reason `until` names. */
    waitingUntil: dateSchema.nullable(),
    turn: turnSchema,
  });
}

export const cardBriefSchema = cardBriefOf(personText);

export type CardBrief = z.infer<typeof cardBriefSchema>;

/** The server's date that turns were worked out for, and the moment it ends. */
export const todayFields = {
  today: dateSchema,
  todayEndsAt: timestampSchema,
} as const;

function cardViewOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  return z.strictObject({
    ...todayFields,
    card: cardOf(text),
    turn: turnSchema,
    /** Every status line of the card, newest first. */
    statusLines: z.array(statusLineOf(text)),
    /** "Waits for": the cards in `blockedBy`, by rank, then number. */
    blockers: z.array(cardBriefOf(text)),
    /** "Unblocks": the cards whose `blockedBy` names this one, archived ones left out. */
    unblocks: z.array(cardBriefOf(text)),
    /** The workspace's date that `overdue` was worked out for. */
    planToday: dateSchema,
    /** True while `dueOn` is before the workspace's date and the card is open. */
    overdue: z.boolean(),
    /** Its checklist, in order. */
    checklist: z.array(checklistItemOf(text)),
    /** Its milestone and labels with their names. */
    milestone: milestoneBriefOf(text).nullable(),
    labels: z.array(labelTagOf(text)),
    /** Its epic with its name and state. */
    epic: epicBriefOf(text).nullable(),
    /** The rule that made it, when one did. */
    recurrence: recurrenceBriefSchema.nullable(),
    /**
     * Its time while time tracking is on: everyone's for `time.read`, the caller's own
     * otherwise. Always null for an agent token, and while the switch is off.
     */
    time: cardTimeSchema.nullable(),
  });
}

/**
 * The open card: `GET /cards/:id`, and the answer of every write to one card.
 * History beyond the status lines is the event log, read with `events.read`.
 */
export const cardViewSchema = cardViewOf(personText);

export type CardView = z.infer<typeof cardViewSchema>;

export const agentCardViewSchema = z.strictObject({
  ...cardViewOf(agentText).shape,
  ...noticeField,
});

export type AgentCardView = z.infer<typeof agentCardViewSchema>;

/**
 * The 409 of `PATCH /cards/:id` when the `rev` it was based on is not the stored one
 * the error, and the card as it is now, so the page can show both texts.
 * Nothing was written.
 */
export const cardRevConflictSchema = z.strictObject({
  error: z.strictObject({
    code: z.literal('rev_mismatch'),
    message: z.string(),
    rule: ruleIdSchema.optional(),
  }),
  current: cardSchema,
});

export type CardRevConflict = z.infer<typeof cardRevConflictSchema>;

export const agentCardRevConflictSchema = z.strictObject({
  ...cardRevConflictSchema.shape,
  current: agentCardSchema,
  ...noticeField,
});

export type AgentCardRevConflict = z.infer<typeof agentCardRevConflictSchema>;

// --- Board ------------------------------------------------------------------------

/** A tile: the card without its body, its turn, and its newest status line. */
function boardCardOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  return z.strictObject({
    card: cardTileOf(text),
    turn: turnSchema,
    statusLine: statusLineOf(text).nullable(),
    /** Overdue by the workspace's date, its labels, its milestone, and its
     * checklist's count. */
    overdue: z.boolean(),
    labels: z.array(labelTagOf(text)),
    milestone: milestoneBriefOf(text).nullable(),
    /** Its epic: what Group by epic sorts by. */
    epic: epicBriefOf(text).nullable(),
    checklist: z.strictObject({
      done: z.number().int().nonnegative(),
      total: z.number().int().nonnegative(),
    }),
  });
}

export const boardCardSchema = boardCardOf(personText);

export type BoardCard = z.infer<typeof boardCardSchema>;

/** The groups of the Board, in their order. */
export const boardGroups = ['your_turn', 'team', 'agents', 'waiting', 'unassigned'] as const;

export type BoardGroupName = (typeof boardGroups)[number];

/**
 * What a sub-row of a group stands for. In Your turn, Team and Agents it is the owner.
 * In Waiting on someone else it is the party, the date, or whoever holds the turn of the
 * first open blocker; `blocked` is the row of cards whose first open blocker nobody
 * holds, or that the viewer may not read. Unassigned has one row, `nobody`.
 */
export const boardRowHolderSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('user'), id: idSchema }),
  z.strictObject({ kind: z.literal('agent'), id: idSchema }),
  z.strictObject({ kind: z.literal('party'), id: idSchema }),
  z.strictObject({ kind: z.literal('until'), date: dateSchema }),
  z.strictObject({ kind: z.literal('blocked') }),
  z.strictObject({ kind: z.literal('nobody') }),
]);

export type BoardRowHolder = z.infer<typeof boardRowHolderSchema>;

function boardRowOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  const card = boardCardOf(text);
  return z.strictObject({
    holder: boardRowHolderSchema,
    /** The open cards of the row: To do and In progress. */
    count: z.number().int().nonnegative(),
    /** By rank, then number. */
    todo: z.array(card),
    /** By rank, then number. */
    doing: z.array(card),
    /** The done cards of this row among the newest the answer shows, newest first. */
    done: z.array(card),
  });
}

function boardGroupOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  return z.strictObject({
    group: z.enum(boardGroups),
    /** The open cards of the group. Done cards have no turn and are not counted. */
    count: z.number().int().nonnegative(),
    rows: z.array(boardRowOf(text)),
  });
}

function boardOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  return z.strictObject({
    ...todayFields,
    /** Every group, in order, also when it has no row. The page decides what it shows. */
    groups: z.array(boardGroupOf(text)),
    /** How many done cards the rows hold: the newest `done` of the query. */
    doneShown: z.number().int().nonnegative(),
    /** How many done cards match the filters, shown or not ("Show older, N more"). */
    doneTotal: z.number().int().nonnegative(),
    /** The workspace's date that `overdue` was worked out for. */
    planToday: dateSchema,
  });
}

/** `GET /workspaces/:ws/projects/:p/cards`: the Board. */
export const boardSchema = boardOf(personText);

export type Board = z.infer<typeof boardSchema>;

export const agentBoardSchema = z.strictObject({ ...boardOf(agentText).shape, ...noticeField });

export type AgentBoard = z.infer<typeof agentBoardSchema>;

/**
 * The query of the Board. `q` keeps the cards whose title or body holds the text, or
 * whose key it is. `owner` keeps one person's, one agent's or one party's cards. `done`
 * is how many of the newest done cards are shown, 6 unless given.
 */
export const boardQuerySchema = z.strictObject({
  q: z.string().trim().min(1).max(200).optional(),
  owner: ownerFilterSchema.optional(),
  done: z.coerce.number().int().min(0).max(200).default(6),
  /** Label ids joined by commas, a milestone's key, and the due filter. */
  label: labelFilterSchema.optional(),
  milestone: milestoneKeySchema.optional(),
  due: z.enum(dueFilters).optional(),
  /** An epic's key, or `none` for the cards in no epic. */
  epic: epicFilterSchema.optional(),
});

export type BoardQuery = z.infer<typeof boardQuerySchema>;

/**
 * `GET /workspaces/:ws/cards`, `list_cards` over REST for `turnkeel cards`: the
 * filters of the tool, checked as the tool checks them. Labels are names, at most as many
 * as a card carries.
 */
export const listCardsQuerySchema = z.object({
  project: z.string().trim().min(1).max(80).optional(),
  turn: z.string().trim().min(1).max(200).optional(),
  owner: z.string().trim().min(1).max(200).optional(),
  column: z.enum(cardColumns).optional(),
  query: z.string().trim().min(1).max(200).optional(),
  label: z.array(z.string().trim().min(1).max(44)).max(CARD_LABELS_MAX).optional(),
  milestone: milestoneKeySchema.optional(),
  due: z.enum(dueFilters).optional(),
  epic: epicFilterSchema.optional(),
});

export type ListCardsQuery = z.infer<typeof listCardsQuerySchema>;

// --- Writes -----------------------------------------------------------------------

/**
 * A person, an agent or a party as a request names one: a ref, `@handle` for a
 * person who has one, `agent:<name>`, `party:<Name>`, or the name of a party the
 * workspace has. Only `party:<Name>` makes a party, when none has that name; other text
 * that names nobody is refused with 422 `unknown_holder`. A person who
 * holds only project roles has no handle and is named by ref.
 */
export const holderInputSchema = z.union([refSchema, oneLine(PARTY_NAME_MAX + 6)]);

export type HolderInput = z.infer<typeof holderInputSchema>;

const waitingNoteSchema = oneLine(WAITING_NOTE_MAX);

/**
 * What a card waits on: a party, a date, or both, with a note. The party
 * is named by `partyId`, or by `party` as a ref or a name, which creates it when it is new.
 */
export const waitingForInputSchema = z
  .strictObject({
    party: holderInputSchema.optional(),
    partyId: idSchema.optional(),
    until: dateSchema.optional(),
    note: waitingNoteSchema.nullable().optional(),
  })
  .refine(
    (value) =>
      value.party !== undefined || value.partyId !== undefined || value.until !== undefined,
    'Name a party, a date, or both.',
  )
  .refine(
    (value) => value.party === undefined || value.partyId === undefined,
    'Name the party once: party or partyId.',
  );

export type WaitingForInput = z.infer<typeof waitingForInputSchema>;

export const cardTitleSchema = oneLine(CARD_TITLE_MAX);

/** Markdown: tabs and line breaks (LF, CR) are allowed, other control characters are not. */
export const cardBodySchema = z
  .string()
  .max(CARD_BODY_MAX)
  .refine(
    (value) => !controlButLineBreaks.test(value),
    refusedText('Use text without control characters other than line breaks and tabs.'),
  );

export const cardAreaSchema = oneLine(CARD_AREA_MAX);

export const cardLinkInputSchema = z.strictObject({
  label: oneLine(CARD_LINK_LABEL_MAX),
  url: httpUrlSchema,
});

export const cardLinksSchema = z.array(cardLinkInputSchema).max(CARD_LINKS_MAX);

const uniqueIds = (max: number) =>
  z
    .array(idSchema)
    .max(max)
    .refine(
      (ids) => new Set(ids.map((id) => id.toLowerCase())).size === ids.length,
      'Name each card once.',
    );

export const blockedBySchema = uniqueIds(CARD_BLOCKED_BY_MAX);

/** `POST /workspaces/:ws/projects/:p/cards`, under `card.create`. The new card goes to the end of the project's order. */
export const createCardRequestSchema = z.strictObject({
  title: cardTitleSchema,
  body: cardBodySchema.default(''),
  owner: holderInputSchema.nullable().default(null),
  column: z.enum(cardColumns).default('todo'),
  priority: z.enum(cardPriorities).default('normal'),
  area: cardAreaSchema.nullable().default(null),
  waitingFor: waitingForInputSchema.nullable().default(null),
  blockedBy: blockedBySchema.default([]),
  byHand: z.boolean().default(false),
  links: cardLinksSchema.default([]),
  /** Its plan, as `POST /cards/:id/plan` sets it, and the texts of its checklist. */
  dueOn: dateSchema.nullable().optional(),
  startOn: dateSchema.nullable().optional(),
  milestone: z.string().trim().min(1).max(40).nullable().optional(),
  labels: z.array(z.string().trim().min(1).max(44)).max(CARD_LABELS_MAX).optional(),
  checklist: z.array(checklistTextSchema).max(CHECKLIST_ITEMS_MAX).optional(),
  /** Its epic, by key or id. */
  epic: epicRefSchema.nullable().optional(),
});

export type CreateCardRequest = z.infer<typeof createCardRequestSchema>;

/**
 * `PATCH /cards/:id`, under `card.update`. It carries the `rev` it was based on; another
 * `rev` is refused with 409 and the current card. Owner, column, waiting, the
 * order and `blockedBy` change through the move: a move does not change `rev`, so a
 * whole list sent here could drop a blocker a move added since the page read the card.
 */
export const updateCardRequestSchema = z.strictObject({
  rev: z.number().int().positive(),
  title: cardTitleSchema.optional(),
  body: cardBodySchema.optional(),
  priority: z.enum(cardPriorities).optional(),
  area: cardAreaSchema.nullable().optional(),
  byHand: z.boolean().optional(),
  links: cardLinksSchema.optional(),
});

export type UpdateCardRequest = z.infer<typeof updateCardRequestSchema>;

/**
 * `POST /cards/:id/move`, under `card.move`: whose turn it is, the column or the order
 * (the `move_card` tool too). It does not change `rev`. `before` and `after` name the
 * cards it is to go between: with both it goes between them, with one it goes right
 * before or after that card. In Done the order is by `doneAt`, so they change nothing there.
 */
export const moveCardRequestSchema = z
  .strictObject({
    owner: holderInputSchema.nullable().optional(),
    column: z.enum(cardColumns).optional(),
    waitingFor: waitingForInputSchema.nullable().optional(),
    addBlockedBy: blockedBySchema.optional(),
    removeBlockedBy: blockedBySchema.optional(),
    before: idSchema.optional(),
    after: idSchema.optional(),
  })
  .refine((value) => Object.keys(value).length > 0, 'Say what to change.');

export type MoveCardRequest = z.infer<typeof moveCardRequestSchema>;

/** A card's key, such as `APP-12`, or its id. */
const cardKeyOrIdSchema = z.string().trim().min(1).max(60);

/**
 * `POST /workspaces/:ws/cards/:key/move`: `move_card` over REST. The same fields
 * as `POST /cards/:id/move`, with the blockers and the places named by key, so that the
 * CLI needs `cards:write` and nothing to read the Board first.
 */
export const moveByKeyRequestSchema = z
  .strictObject({
    owner: holderInputSchema.nullable().optional(),
    column: z.enum(cardColumns).optional(),
    waitingFor: waitingForInputSchema.nullable().optional(),
    addBlockedBy: z.array(cardKeyOrIdSchema).max(50).optional(),
    removeBlockedBy: z.array(cardKeyOrIdSchema).max(50).optional(),
    before: cardKeyOrIdSchema.optional(),
    after: cardKeyOrIdSchema.optional(),
  })
  .refine((value) => Object.keys(value).length > 0, 'Say what to change.');

export type MoveByKeyRequest = z.infer<typeof moveByKeyRequestSchema>;

/**
 * `POST /cards/:id/archive`, under `card.archive`: no fields for a person; an agent with
 * cards:archive names the person whose word it acts on.
 */
export const archiveCardRequestSchema = z.strictObject({ ...onWordFields });

/**
 * `POST /cards/:id/status`, under `card.status.add`. Send an `Idempotency-Key`, so that a
 * retry never adds a second line.
 */
export const addStatusRequestSchema = z.strictObject({
  text: z
    .string()
    .trim()
    .min(1)
    .max(STATUS_TEXT_MAX)
    .refine(
      (value) => !controlButLineBreaks.test(value),
      refusedText('Use text without control characters other than line breaks and tabs.'),
    )
    .refine(
      (value) => !directionAndSeparators.test(value),
      refusedText('Use text without direction controls or line separators.'),
    )
    .refine(
      (value) => !invisibleCharacters.test(value),
      refusedText('Use text without invisible format characters.'),
    ),
  /**
   * The assistant call the text came from. The server then sets
   * the line's draft mark, when that person started the call for this card and it
   * returned text.
   */
  draft: idSchema.optional(),
});

export type AddStatusRequest = z.infer<typeof addStatusRequestSchema>;

/** How a request names a new party: `party:<Name>`. */
export const NEW_PARTY_PREFIX = 'party:';

/**
 * A party's name: one line of at most 80 characters that does not start with `@`,
 * `agent:` or `party:`, which name people, agents and new parties in a request.
 */
export const partyNameSchema = oneLine(PARTY_NAME_MAX).refine(
  (value) => !/^(@|agent:|party:)/i.test(value),
  refusedText(
    'A party name cannot start with @, agent: or party:. Those name people, agents and new parties.',
  ),
);

/** `PATCH /parties/:id`: a new name, under `card.update` by the workspace role. */
export const renamePartyRequestSchema = z.strictObject({ name: partyNameSchema });

export type RenamePartyRequest = z.infer<typeof renamePartyRequestSchema>;

/** `GET /workspaces/:ws/parties`. */
export const partyListSchema = z.strictObject({ items: z.array(partySchema) });

export type PartyList = z.infer<typeof partyListSchema>;

export const agentPartyListSchema = z.strictObject({
  items: z.array(agentPartySchema),
  ...noticeField,
});

export type AgentPartyList = z.infer<typeof agentPartyListSchema>;
