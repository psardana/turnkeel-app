import { z } from 'zod';
import { agentText, noticeField, personText, type TextKinds } from './human-text.js';
import { dateSchema, idSchema, timestampSchema } from './ids.js';
import { pageLimitSchema, DEFAULT_PAGE_SIZE } from './pagination.js';
import { postStatuses } from './post-status.js';
import { listingStores } from './listing-store.js';
import { refKinds, refSchema } from './ref.js';

/**
 * Why an item waits on whom: one word. The card table has six. A step that
 * adds a kind of item adds the reasons of its turn here.
 */
export const turnReasons = [
  'none',
  'party',
  'until',
  'blocked',
  'owner',
  'unassigned',
  // A session that needs its agent's owner: its state.
  'needs_you',
  'failed',
  'stale',
  // Steps: to test, or feedback to read.
  'test',
  'feedback',
  // An asset: a decision to make, or changes to make.
  'decide',
  'changes',
  // A gate: who it waits on, or a held change to confirm.
  'waits_on',
  'confirm',
  // A listing: rows to mark done.
  'mark',
  // A post: an OK to give, Mark posted, or Try again.
  'approve',
  'send',
  'retry',
  // An approved post for the webhook with no date: set one or Send now.
  'schedule',
  // A decision a person may accept, reject or park; a new inbox item to triage;
  // a proposed epic a person may accept or drop.
  'triage',
  // A spend an agent asked for that the token's monthly cap refused.
  'over_cap',
  // A recurring cost that renews within a week, to keep or cancel.
  'renews',
  // A receipt an agent suggested from a mail, to confirm or dismiss.
  'suggested',
  // A routine's run: its agent's to start or finish, then its result to see.
  'run',
  'ran',
  'missed',
  // A release lane the store approved, to release in the store.
  'release',
] as const;

export type TurnReason = (typeof turnReasons)[number];

/**
 * Who holds a turn: nobody (null), one ref, a list of refs, or a capability,
 * "anyone who may do this action on this item". A card's holder is null or one ref.
 */
export const holderSchema = z
  .union([refSchema, z.array(refSchema), z.strictObject({ can: z.string() })])
  .nullable();

export type Holder = z.infer<typeof holderSchema>;

/**
 * `turn(item, today)`: who holds the item's turn, why, and the item it waits
 * behind. For a card that waits on an open blocker, `via` is the first such blocker; it
 * is left out when the reader may not read that card.
 */
export const turnSchema = z.strictObject({
  holder: holderSchema,
  reason: z.enum(turnReasons),
  via: idSchema.optional(),
});

export type Turn = z.infer<typeof turnSchema>;

/** The kinds of line in Your turn, in their order. Ties sort by it. */
export const turnKinds = [
  'card',
  'session',
  'steps',
  'asset',
  'post',
  'gate',
  'listing',
  'decision',
  'inbox',
  'spend',
  'renewal',
  'receipt',
  'routine',
  'release',
  'epic',
] as const;

export type TurnKind = (typeof turnKinds)[number];

/** The kinds a person's answer holds: a kind joins once its tab is built. */
export const builtTurnKinds = [
  'card',
  'session',
  'steps',
  'asset',
  'post',
  'gate',
  'listing',
  'decision',
  'inbox',
  // A spend refused for its token's cap, for the workspace's Owners.
  'spend',
  // A cost line that renews soon, for whoever may write Money.
  'renewal',
  // A receipt an agent suggested from a mail, for whoever may write Money.
  'receipt',
  // A routine's run: its result to see, and under its agent while it waits.
  'routine',
  // A release the store approved, waiting to be released there.
  'release',
  // A proposed epic, for whoever may accept or drop it.
  'epic',
] as const satisfies readonly TurnKind[];

/**
 * The kinds an agent's answer holds: a kind joins once its back end is built. No scope reads sessions, so an agent never gets a Session line, and
 * a proposed epic waits on people, so an agent never gets an Epic line.
 */
export const agentTurnKinds = [
  'card',
  'steps',
  'asset',
  'post',
  'gate',
  'listing',
  'decision',
  'inbox',
] as const satisfies readonly TurnKind[];

/** The tabs that can have a count, and the tab of each kind of line. */
export const turnTabs = [
  'board',
  'agents',
  'launch',
  'testing',
  'review',
  'decisions',
  'inbox',
  // Renewal lines.
  'money',
  // Release lines.
  'releases',
] as const;

export type TurnTab = (typeof turnTabs)[number];

export const tabOfKind: Readonly<Record<TurnKind, TurnTab>> = {
  card: 'board',
  session: 'agents',
  steps: 'testing',
  asset: 'review',
  post: 'review',
  gate: 'launch',
  listing: 'launch',
  decision: 'decisions',
  inbox: 'inbox',
  // Its cap is changed in Agents and tokens.
  spend: 'agents',
  renewal: 'money',
  receipt: 'money',
  // Routines are in Settings, beside the agents' sessions.
  routine: 'agents',
  release: 'releases',
  // A proposed epic is accepted on the Board's Epics page.
  epic: 'board',
};

/**
 * Who handed an item over or last changed it (the third column): a ref, or the
 * system, such as a gate's file or the sender of an inbox item.
 */
function lineFromOf<Always extends z.ZodType>(always: Always) {
  return z.union([
    refSchema,
    /** A person, agent or party named by kind alone, as a Tester learns who posted a build. */
    z.strictObject({ kind: z.enum(refKinds) }),
    z.strictObject({ kind: z.literal('system') }),
    z.strictObject({ kind: z.literal('file'), path: z.string() }),
    /** The sender of an inbox item, as the item names them: outside text. */
    z.strictObject({ kind: z.literal('outside'), name: always }),
  ]);
}

export type LineFrom = z.infer<typeof lineFromSchema>;

/**
 * The group of Waiting on others a line belongs to, in the order the groups
 * are listed:
 *
 * - `behind_you`: cards whose first open blocker waits on the viewer;
 * - `agent`, `person`, `party`: items whose holder is that agent, person or party, by name;
 * - `anyone`: items held by a capability the viewer lacks, one group per action;
 * - `until`: cards that wait until a date, earliest first;
 * - `blocked`: cards whose first open blocker nobody holds, or that the viewer may not read;
 * - `unassigned`: cards with no owner.
 */
export const othersGroupSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('behind_you') }),
  z.strictObject({ kind: z.literal('agent'), holder: refSchema }),
  z.strictObject({ kind: z.literal('person'), holder: refSchema }),
  z.strictObject({ kind: z.literal('party'), holder: refSchema }),
  z.strictObject({ kind: z.literal('anyone'), action: z.string() }),
  z.strictObject({ kind: z.literal('until'), date: dateSchema }),
  z.strictObject({ kind: z.literal('blocked') }),
  z.strictObject({ kind: z.literal('unassigned') }),
]);

export type OthersGroup = z.infer<typeof othersGroupSchema>;

function contextOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  return z.union([
    // Decision: the person's words, which an agent reads wrapped.
    z.strictObject({ words: text.always }),
    // Inbox item: its source, its text and a review's rating.
    z.strictObject({
      source: z.enum(inboxSources),
      text: text.always,
      rating: z.number().int().min(1).max(5).nullable(),
    }),
    // Card: the newest status line, or null when the card has none, and the column.
    z.strictObject({
      statusLine: text.marked.nullable(),
      column: z.enum(['todo', 'doing', 'done']),
      /** Its due date, and whether it is overdue by the workspace's date. */
      dueOn: dateSchema.nullable(),
      overdue: z.boolean(),
    }),
    // Session: its state, what it needs (a fixed phrase), and what it is linked to.
    z.strictObject({
      state: z.string(),
      needs: z.string().nullable(),
      line: z.string(),
      tool: z.string(),
      /** When the session started, and whether its title is still the default one (3.8). */
      startedAt: timestampSchema,
      titleIsDefault: z.boolean(),
      linked: z
        .strictObject({ kind: z.enum(['card', 'gate', 'build']), id: idSchema, key: z.string() })
        .nullable(),
    }),
    // Steps: how many wait to be tested, how many have feedback, and how far the viewer is.
    z.strictObject({
      toTest: z.number().int().nonnegative(),
      feedback: z.number().int().nonnegative(),
      done: z.number().int().nonnegative(),
      of: z.number().int().nonnegative(),
      newForYou: z.number().int().nonnegative(),
    }),
    // Asset: where it stands, who decided, and the proposer's note.
    z.strictObject({
      status: z.enum(['waiting', 'approved', 'changes']),
      decidedBy: refSchema.nullable(),
      /**
       * The decision there is, even when it no longer counts, so that a line can say
       * "Changed since Sam approved" or "Redone since Sam's note".
       */
      decision: z.enum(['approved', 'changes']).nullable(),
      note: text.marked.nullable(),
    }),
    // Gate: its state, area, how it passes, when it is due, and a held change.
    z.strictObject({
      state: z.enum(['open', 'passed', 'failed', 'na']),
      area: text.always,
      pass: z.enum(['human', 'agent', 'check']),
      due: dateSchema.nullable(),
      byHand: z.boolean(),
      heldChange: z
        .strictObject({ pass: z.enum(['human', 'agent', 'check']).optional(), remove: z.boolean() })
        .nullable(),
    }),
    // Spend: a spend its token's monthly cap refused, with the amounts and who.
    z.strictObject({
      spend: z.strictObject({
        amount: z.number(),
        currency: z.string(),
        cap: z.number(),
        spentBefore: z.number(),
        month: z.string(),
        tokenId: idSchema,
        agentId: idSchema,
        onWordOf: refSchema,
        quote: text.always.nullable(),
        /** The refused attempts this line stands for, the latest shown. */
        attempts: z.number().int().positive(),
      }),
    }),
    // Renewal: the cost line that renews, when, and what it costs.
    z.strictObject({
      renewal: z.strictObject({
        costLineId: idSchema,
        renewsOn: dateSchema,
        amount: z.number(),
        currency: z.string(),
        period: z.enum(['month', 'year']),
        vendor: text.always.nullable(),
        building: z.boolean(),
      }),
    }),
    // Suggested receipt: what the agent read from the mail, and whether a receipt or
    // a pending spend of the same vendor, amount and day is there already.
    z.strictObject({
      receipt: z.strictObject({
        costLineId: idSchema,
        inboxItemId: idSchema,
        amount: z.number(),
        currency: z.string(),
        paidOn: dateSchema,
        period: z.enum(['month', 'year', 'once']),
        vendor: text.always.nullable(),
        withFile: z.boolean(),
        duplicate: z.boolean(),
      }),
    }),
    // Routine run: where the run stands, what made it, and the agent's result.
    z.strictObject({
      routine: z.strictObject({
        routineId: idSchema,
        agentId: idSchema,
        state: z.enum(routineRunStates),
        cause: z.enum(['schedule', 'event']),
        event: z.enum(routineEvents).nullable(),
        slot: dateSchema.nullable(),
        dueBy: timestampSchema.nullable(),
        /** The agent's words: an agent wrote them, so they are plain. */
        result: z.string().nullable(),
        items: z.number().int().nonnegative(),
      }),
    }),
    // Release: its lanes the store approved, each waiting to be released there.
    z.strictObject({
      release: z.strictObject({
        title: text.marked.nullable(),
        approved: z.array(
          z.strictObject({
            store: z.enum(releaseStores),
            /** The component and its version, or null for the release itself. */
            component: z.string().nullable(),
            version: z.string(),
          }),
        ),
      }),
    }),
    // Proposed epic: the first line of its why, the bigger idea in its proposer's words.
    z.strictObject({ epic: z.strictObject({ why: text.marked.nullable() }) }),
    // Listing: the store it is filled in. The open rows are the line's `count`.
    z.strictObject({ store: z.enum(listingStores) }),
    // Post: its status, channel, its date line, and what is asked.
    z.strictObject({
      status: z.enum(postStatuses),
      channel: text.always,
      scheduledAt: timestampSchema.nullable(),
      plannedAt: dateSchema.nullable(),
      plannedNote: text.marked.nullable(),
      /** An OK, Mark posted or Try again; null on a line that asks nothing of anyone. */
      ask: z.enum(['approve', 'mark_posted', 'try_again', 'set_date']).nullable(),
    }),
  ]);
}

function lineOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  return z.strictObject({
    kind: z.enum(turnKinds),
    tab: z.enum(turnTabs),
    /** Null for an item with no project. */
    projectId: idSchema.nullable(),
    /** The item's id and, where its kind has one, its key: a card's is its number, `APP-12`. */
    ref: z.strictObject({ id: idSchema, key: z.string().optional() }),
    turn: turnSchema,
    /** How many items the line stands for: the steps of a Steps line, the open rows of a Listing line, 1 for every other kind. */
    count: z.number().int().positive(),
    title: text.marked,
    from: lineFromOf(text.always),
    at: timestampSchema,
    /** The facts of the Context column. The page words them. */
    context: contextOf(text),
    /** With `list=others`: the group of Waiting on others the line is in. */
    group: othersGroupSchema.optional(),
  });
}

/** One line of Your turn. */
export const turnLineSchema = lineOf(personText);

export type TurnLine = z.infer<typeof turnLineSchema>;

export const agentTurnLineSchema = lineOf(agentText);

export type AgentTurnLine = z.infer<typeof agentTurnLineSchema>;

/**
 * The counts of the navigation. `yourTurn` is the number of lines that wait on
 * the viewer. Each tab counts its lines that wait on the viewer; Testing counts steps.
 */
export const turnCountsSchema = z.strictObject({
  yourTurn: z.number().int().nonnegative(),
  tabs: z.strictObject({
    board: z.number().int().nonnegative(),
    agents: z.number().int().nonnegative(),
    launch: z.number().int().nonnegative(),
    testing: z.number().int().nonnegative(),
    review: z.number().int().nonnegative(),
    decisions: z.number().int().nonnegative(),
    inbox: z.number().int().nonnegative(),
    money: z.number().int().nonnegative(),
    releases: z.number().int().nonnegative(),
  }),
});

export type TurnCounts = z.infer<typeof turnCountsSchema>;

/** A group of Waiting on others with how many lines it has, for its heading. */
export const othersGroupCountSchema = z.strictObject({
  group: othersGroupSchema,
  count: z.number().int().positive(),
});

export type OthersGroupCount = z.infer<typeof othersGroupCountSchema>;

function turnAnswerOf<Always extends z.ZodType, Marked extends z.ZodType>(
  text: TextKinds<Always, Marked>,
) {
  return z.strictObject({
    /** The server's date the turns were worked out for. */
    today: dateSchema,
    /** The server's time when it answered, which "ago" counts from. */
    now: timestampSchema,
    /** The moment that date ends. A page reads again after it. */
    todayEndsAt: timestampSchema,
    /** For the whole answer: never paged, never narrowed by `list` or `kind`. */
    counts: turnCountsSchema,
    /** How many lines `list` and `kind` select, before paging. */
    total: z.number().int().nonnegative(),
    lines: z.array(lineOf(text)),
    /** `after` of the next page. Left out on the last page. */
    nextAfter: z.string().optional(),
    /** With `list=others`: every group of Waiting on others with its count, in order, before paging. */
    groups: z.array(othersGroupCountSchema).optional(),
  });
}

/** `GET /workspaces/:ws/turn`. */
export const turnAnswerSchema = turnAnswerOf(personText);

export type TurnAnswer = z.infer<typeof turnAnswerSchema>;

export const agentTurnAnswerSchema = z.strictObject({
  ...turnAnswerOf(agentText).shape,
  ...noticeField,
});

export type AgentTurnAnswer = z.infer<typeof agentTurnAnswerSchema>;

/** Kinds joined by commas, as `kind=card,gate` carries them. */
const kindListSchema = z
  .string()
  .transform((value) => value.split(',').map((kind) => kind.trim()))
  .pipe(z.array(z.enum(turnKinds)).min(1));

/**
 * The query of `GET /workspaces/:ws/turn`. `project` is a project's slug or key; without
 * it the answer covers every project the caller may read. `list` is `mine` (what waits
 * on the caller) or `others`. `kind` narrows the lines and never the counts. `after` is
 * the `nextAfter` of the page before.
 */
export const turnQuerySchema = z.strictObject({
  project: z.string().min(1).max(40).optional(),
  list: z.enum(['mine', 'others']).default('mine'),
  kind: kindListSchema.optional(),
  after: z.string().min(1).max(1000).optional(),
  limit: pageLimitSchema.default(DEFAULT_PAGE_SIZE),
});

export type TurnQuery = z.infer<typeof turnQuerySchema>;
