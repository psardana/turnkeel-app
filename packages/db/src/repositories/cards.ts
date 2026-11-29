import { randomUUID } from 'node:crypto';
import type {
  AuthorMarker,
  DueFilter,
  CardColumn,
  CardPriority,
  CardSource,
  DraftMark,
  Ref,
} from '@turnkeel/protocol';
import { and, asc, desc, eq, inArray, isNotNull, isNull, sql, type SQL } from 'drizzle-orm';
import { isTransaction, type Executor, type Transaction } from '../database.js';
import { NotInTransactionError } from '../errors.js';
import { created, updated, type CardRow, type Stamp, type StatusLineRow } from '../rows.js';
import { cardCounters, cards, statusLines, type CardLinkValue } from '../schema/index.js';
import type { WorkspaceScope } from '../scope.js';

/** What a card's `waitingFor` holds: a party, a date or both, and a note. */
export interface WaitingForValue {
  partyId: string | null;
  until: string | null;
  note: string | null;
}

export interface NewCard {
  projectId: string;
  title: string;
  body: string;
  owner: Ref | null;
  column: CardColumn;
  priority: CardPriority;
  rank: string;
  area: string | null;
  waitingFor: WaitingForValue | null;
  blockedBy: string[];
  byHand: boolean;
  links: CardLinkValue[];
  titleBy: AuthorMarker;
  bodyBy: AuthorMarker;
  source?: CardSource | null;
  /** Set when the card is made in Done. */
  doneAt?: Date | null;
  /** Its plan, and the rule that made it. */
  dueOn?: string | null;
  startOn?: string | null;
  milestoneId?: string | null;
  labelIds?: string[];
  recurrenceId?: string | null;
  /** Its epic, of the card's project. */
  epicId?: string | null;
  /** Draft marks, set by the server alone when a person saves a suggestion. */
  titleDraft?: DraftMark | null;
  bodyDraft?: DraftMark | null;
}

/** A card's plan: what `POST /cards/:id/plan` changes, and nothing else. */
export interface CardPlanPatch {
  dueOn?: string | null;
  startOn?: string | null;
  milestoneId?: string | null;
  labelIds?: string[];
  /** Its epic. */
  epicId?: string | null;
}

/** The fields a write may change. `rev` is moved by `bumpRev`, never set. */
export interface CardPatch {
  title?: string;
  body?: string;
  owner?: Ref | null;
  column?: CardColumn;
  priority?: CardPriority;
  rank?: string;
  area?: string | null;
  waitingFor?: WaitingForValue | null;
  blockedBy?: string[];
  byHand?: boolean;
  links?: CardLinkValue[];
  doneAt?: Date | null;
  archivedAt?: Date | null;
  titleBy?: AuthorMarker;
  bodyBy?: AuthorMarker;
}

/** The filters of the Board that the database applies. */
export interface CardFilter {
  /** Keeps one owner's cards, or with `none` the cards with no owner. */
  owner?: Ref | 'none' | undefined;
  /** Keeps the cards whose title or body holds the text, or whose number it names. */
  query?: string | undefined;
  /** Keeps the cards that carry any of these labels. */
  labelIds?: readonly string[] | undefined;
  /** Keeps the cards of this milestone. */
  milestoneId?: string | undefined;
  /**
   * Keeps the cards of this epic (an id), or with `none` the cards in no epic. No id is
   * `none`, so the two never meet.
   */
  epicId?: string | undefined;
  /** Keeps the cards whose due date fits, by the workspace's date `today`. */
  due?: { filter: DueFilter; today: string } | undefined;
}

/** The SQL of the due filter. `week` is `today` and the six days after it. */
function dueCondition(due: { filter: DueFilter; today: string }): SQL {
  const weekEnd = new Date(Date.parse(`${due.today}T00:00:00.000Z`) + 6 * 86_400_000)
    .toISOString()
    .slice(0, 10);
  switch (due.filter) {
    case 'overdue':
      return sql`(${cards.dueOn} < ${due.today} and ${cards.doneAt} is null and ${cards.archivedAt} is null)`;
    case 'today':
      return sql`${cards.dueOn} = ${due.today}`;
    case 'week':
      return sql`(${cards.dueOn} >= ${due.today} and ${cards.dueOn} <= ${weekEnd})`;
    case 'none':
      return sql`${cards.dueOn} is null`;
    case 'any':
      return sql`${cards.dueOn} is not null`;
  }
}

export interface NewStatusLine {
  cardId: string;
  text: string;
  by: Ref;
  /** The server's clock unless given. Only the importer writes another time. */
  at?: Date;
  source?: CardSource | null;
  draft?: DraftMark | null;
}

/** The columns of an owner, a waitingFor and a source, from their values. */
function columnsOf(patch: CardPatch & { source?: CardSource | null }) {
  const values: Partial<typeof cards.$inferInsert> = {};
  if (patch.title !== undefined) values.title = patch.title;
  if (patch.body !== undefined) values.body = patch.body;
  if (patch.owner !== undefined) {
    values.ownerKind = patch.owner?.kind ?? null;
    values.ownerId = patch.owner?.id ?? null;
  }
  if (patch.column !== undefined) values.column = patch.column;
  if (patch.priority !== undefined) values.priority = patch.priority;
  if (patch.rank !== undefined) values.rank = patch.rank;
  if (patch.area !== undefined) values.area = patch.area;
  if (patch.waitingFor !== undefined) {
    values.waitingPartyId = patch.waitingFor?.partyId ?? null;
    values.waitingUntil = patch.waitingFor?.until ?? null;
    values.waitingNote = patch.waitingFor?.note ?? null;
  }
  if (patch.blockedBy !== undefined) values.blockedBy = patch.blockedBy;
  if (patch.byHand !== undefined) values.byHand = patch.byHand;
  if (patch.links !== undefined) values.links = patch.links;
  if (patch.doneAt !== undefined) values.doneAt = patch.doneAt;
  if (patch.archivedAt !== undefined) values.archivedAt = patch.archivedAt;
  if (patch.titleBy !== undefined) values.titleBy = patch.titleBy;
  if (patch.bodyBy !== undefined) values.bodyBy = patch.bodyBy;
  if (patch.source !== undefined) {
    values.sourceKind = patch.source?.kind ?? null;
    values.sourceRef = patch.source?.ref ?? null;
  }
  return values;
}

/** Ranks are compared by character code (`core.compareRanks`), never by the database's locale. */
const rankC = sql`${cards.rank} collate "C"`;

/**
 * The text filter of the Board: the title or the body holds the text, without regard to
 * case, or the text is the card's number, with or without the project's key (`APP-12`).
 */
function matching(query: string): SQL {
  const escaped = query.replace(/[\\%_]/g, (char) => `\\${char}`);
  const pattern = `%${escaped}%`;
  const number = /^(?:[A-Za-z]{2,6}-)?([1-9][0-9]{0,8})$/.exec(query.trim())?.[1];
  const text = sql`(${cards.title} ilike ${pattern} or ${cards.body} ilike ${pattern})`;
  return number === undefined ? text : sql`(${text} or ${cards.number} = ${Number(number)})`;
}

export function cardsRepository(executor: Executor, scope: WorkspaceScope) {
  const inWorkspace = eq(cards.workspaceId, scope.workspaceId);

  function transaction(what: string): Transaction {
    if (!isTransaction(executor)) throw new NotInTransactionError(what);
    return executor;
  }

  function filtered(filter: CardFilter): (SQL | undefined)[] {
    const conditions: (SQL | undefined)[] = [];
    if (filter.owner === 'none') conditions.push(isNull(cards.ownerKind));
    else if (filter.owner !== undefined) {
      conditions.push(eq(cards.ownerKind, filter.owner.kind), eq(cards.ownerId, filter.owner.id));
    }
    if (filter.query !== undefined) conditions.push(matching(filter.query));
    if (filter.labelIds !== undefined && filter.labelIds.length > 0) {
      const ids = sql.join(
        filter.labelIds.map((id) => sql`${id}`),
        sql`, `,
      );
      conditions.push(sql`${cards.labelIds} && array[${ids}]::uuid[]`);
    }
    if (filter.milestoneId !== undefined)
      conditions.push(eq(cards.milestoneId, filter.milestoneId));
    if (filter.epicId === 'none') conditions.push(isNull(cards.epicId));
    else if (filter.epicId !== undefined) conditions.push(eq(cards.epicId, filter.epicId));
    if (filter.due !== undefined) conditions.push(dueCondition(filter.due));
    return conditions;
  }

  return {
    /**
     * Makes a card. Its number is taken from the project's counter in the same
     * transaction, so numbers never repeat in a project.
     */
    async create(input: NewCard, stamp: Stamp): Promise<CardRow> {
      const tx = transaction('cards.create');
      const counter = await tx
        .insert(cardCounters)
        .values({ projectId: input.projectId, workspaceId: scope.workspaceId, lastNumber: 1 })
        .onConflictDoUpdate({
          target: cardCounters.projectId,
          set: { lastNumber: sql`${cardCounters.lastNumber} + 1` },
        })
        .returning({ number: cardCounters.lastNumber });
      const rows = await tx
        .insert(cards)
        .values({
          id: randomUUID(),
          workspaceId: scope.workspaceId,
          projectId: input.projectId,
          number: counter[0]!.number,
          title: input.title,
          body: input.body,
          ownerKind: null,
          ownerId: null,
          column: input.column,
          priority: input.priority,
          rank: input.rank,
          titleBy: input.titleBy,
          bodyBy: input.bodyBy,
          doneAt: input.doneAt ?? null,
          dueOn: input.dueOn ?? null,
          startOn: input.startOn ?? null,
          milestoneId: input.milestoneId ?? null,
          labelIds: input.labelIds ?? [],
          recurrenceId: input.recurrenceId ?? null,
          epicId: input.epicId ?? null,
          titleDraft: input.titleDraft ?? null,
          bodyDraft: input.bodyDraft ?? null,
          ...columnsOf({
            owner: input.owner,
            area: input.area,
            waitingFor: input.waitingFor,
            blockedBy: input.blockedBy,
            byHand: input.byHand,
            links: input.links,
            source: input.source ?? null,
          }),
          ...created(stamp),
        })
        .returning();
      return rows[0]!;
    },

    async get(id: string): Promise<CardRow | null> {
      const rows = await executor
        .select()
        .from(cards)
        .where(and(inWorkspace, eq(cards.id, id)));
      return rows[0] ?? null;
    },

    /** The cards with these ids in this workspace, in no order. Unknown ids are left out. */
    /** The card with a number in a project, as a key such as `APP-12` names it. */
    async findByNumber(projectId: string, number: number): Promise<CardRow | null> {
      const rows = await executor
        .select()
        .from(cards)
        .where(and(inWorkspace, eq(cards.projectId, projectId), eq(cards.number, number)));
      return rows[0] ?? null;
    },

    async getMany(ids: readonly string[]): Promise<CardRow[]> {
      if (ids.length === 0) return [];
      return executor
        .select()
        .from(cards)
        .where(and(inWorkspace, inArray(cards.id, [...ids])));
    },

    /**
     * The open cards of these projects: neither done nor archived. They are what turns are
     * worked out from, the blockers of every card among them.
     */
    async listOpen(projectIds: readonly string[], filter: CardFilter = {}): Promise<CardRow[]> {
      if (projectIds.length === 0) return [];
      return executor
        .select()
        .from(cards)
        .where(
          and(
            inWorkspace,
            inArray(cards.projectId, [...projectIds]),
            isNull(cards.archivedAt),
            isNull(cards.doneAt),
            ...filtered(filter),
          ),
        );
    },

    /** The ids of a project's open cards that the filters keep. */
    async openIdsMatching(projectId: string, filter: CardFilter): Promise<Set<string>> {
      const rows = await executor
        .select({ id: cards.id })
        .from(cards)
        .where(
          and(
            inWorkspace,
            eq(cards.projectId, projectId),
            isNull(cards.archivedAt),
            isNull(cards.doneAt),
            ...filtered(filter),
          ),
        );
      return new Set(rows.map((row) => row.id));
    },

    /**
     * The newest done cards of a project that the filters keep, newest first, and how
     * many there are in all: the Done column of the Board and its Show older.
     */
    async listDone(
      projectId: string,
      filter: CardFilter,
      limit: number,
    ): Promise<{ rows: CardRow[]; total: number }> {
      const where = and(
        inWorkspace,
        eq(cards.projectId, projectId),
        isNull(cards.archivedAt),
        isNotNull(cards.doneAt),
        ...filtered(filter),
      );
      const rows =
        limit === 0
          ? []
          : await executor
              .select()
              .from(cards)
              .where(where)
              .orderBy(desc(cards.doneAt), desc(cards.number))
              .limit(limit);
      const counted = await executor
        .select({ count: sql<number>`count(*)::int` })
        .from(cards)
        .where(where);
      return { rows, total: counted[0]?.count ?? 0 };
    },

    /**
     * Every card of a project with what blocks it, done and archived ones included: what
     * the cycle check of R41 walks.
     */
    async blockingEdges(
      projectId: string,
    ): Promise<{ id: string; projectId: string; number: number; blockedBy: string[] }[]> {
      return executor
        .select({
          id: cards.id,
          projectId: cards.projectId,
          number: cards.number,
          blockedBy: cards.blockedBy,
        })
        .from(cards)
        .where(and(inWorkspace, eq(cards.projectId, projectId)));
    },

    /** The cards that name this one in `blockedBy`, archived ones left out: "Unblocks". */
    async listBlockedBy(cardId: string, projectId: string): Promise<CardRow[]> {
      return executor
        .select()
        .from(cards)
        .where(
          and(
            inWorkspace,
            eq(cards.projectId, projectId),
            isNull(cards.archivedAt),
            sql`${cardId}::uuid = any(${cards.blockedBy})`,
          ),
        )
        .orderBy(rankC, asc(cards.number));
    },

    /**
     * The neighbours of a rank in a project's order, archived cards left out: the
     * highest rank below it and the lowest above it. Without a rank, the last one.
     */
    /**
     * The ranks of the project's cards that are not archived, in the project's order:
     * by rank, then number. `exceptId` leaves one card out, the one being placed.
     */
    async listRanks(
      projectId: string,
      exceptId: string | null = null,
    ): Promise<{ id: string; rank: string }[]> {
      return executor
        .select({ id: cards.id, rank: cards.rank })
        .from(cards)
        .where(
          and(
            inWorkspace,
            eq(cards.projectId, projectId),
            isNull(cards.archivedAt),
            exceptId === null ? undefined : sql`${cards.id} <> ${exceptId}::uuid`,
          ),
        )
        .orderBy(rankC, asc(cards.number));
    },

    /** True when another card of the project that is not archived has this rank. */
    async rankShared(
      projectId: string,
      rank: string,
      exceptIds: readonly string[],
    ): Promise<boolean> {
      const rows = await executor
        .select({ id: cards.id })
        .from(cards)
        .where(
          and(
            inWorkspace,
            eq(cards.projectId, projectId),
            isNull(cards.archivedAt),
            sql`${rankC} = ${rank} collate "C"`,
            exceptIds.length === 0
              ? undefined
              : sql`${cards.id} not in (${sql.join(
                  exceptIds.map((id) => sql`${id}::uuid`),
                  sql`, `,
                )})`,
          ),
        )
        .limit(1);
      return rows.length > 0;
    },

    /**
     * Gives cards new ranks, and changes nothing else: not `updatedAt`, which says who
     * last moved or edited a card. It spreads the order of a project again,
     * inside the write that needed the room.
     */
    async setRanks(ranks: readonly { id: string; rank: string }[]): Promise<void> {
      for (const { id, rank } of ranks) {
        await executor
          .update(cards)
          .set({ rank })
          .where(and(inWorkspace, eq(cards.id, id)));
      }
    },

    async rankNeighbours(
      projectId: string,
      rank: string | null,
      exceptId: string | null = null,
    ): Promise<{ below: string | null; above: string | null }> {
      const base = and(
        inWorkspace,
        eq(cards.projectId, projectId),
        isNull(cards.archivedAt),
        exceptId === null ? undefined : sql`${cards.id} <> ${exceptId}::uuid`,
      );
      if (rank === null) {
        const last = await executor
          .select({ rank: cards.rank })
          .from(cards)
          .where(base)
          .orderBy(desc(rankC))
          .limit(1);
        return { below: last[0]?.rank ?? null, above: null };
      }
      const below = await executor
        .select({ rank: cards.rank })
        .from(cards)
        .where(and(base, sql`${rankC} < ${rank} collate "C"`))
        .orderBy(desc(rankC))
        .limit(1);
      const above = await executor
        .select({ rank: cards.rank })
        .from(cards)
        .where(and(base, sql`${rankC} > ${rank} collate "C"`))
        .orderBy(asc(rankC))
        .limit(1);
      return { below: below[0]?.rank ?? null, above: above[0]?.rank ?? null };
    },

    /**
     * Changes a card. `bumpRev` moves `rev` up by one, which only `PATCH /cards/:id`
     * does. Returns null when the workspace has no such card.
     */
    async update(
      id: string,
      patch: CardPatch,
      stamp: Stamp,
      options: { bumpRev?: boolean } = {},
    ): Promise<CardRow | null> {
      const rows = await executor
        .update(cards)
        .set({
          ...columnsOf(patch),
          ...(options.bumpRev ? { rev: sql`${cards.rev} + 1` } : {}),
          ...updated(stamp),
        })
        .where(and(inWorkspace, eq(cards.id, id)))
        .returning();
      return rows[0] ?? null;
    },

    /**
     * Changes a card's plan: its dates, milestone, labels and epic, and nothing else. Neither
     * `rev` nor `updatedAt` moves, so a plan moves no line of Your turn.
     */
    async setPlan(id: string, patch: CardPlanPatch): Promise<CardRow | null> {
      const values: Partial<typeof cards.$inferInsert> = {};
      if (patch.dueOn !== undefined) values.dueOn = patch.dueOn;
      if (patch.startOn !== undefined) values.startOn = patch.startOn;
      if (patch.milestoneId !== undefined) values.milestoneId = patch.milestoneId;
      if (patch.labelIds !== undefined) values.labelIds = patch.labelIds;
      if (patch.epicId !== undefined) values.epicId = patch.epicId;
      if (Object.keys(values).length === 0) return this.get(id);
      const rows = await executor
        .update(cards)
        .set(values)
        .where(and(inWorkspace, eq(cards.id, id)))
        .returning();
      return rows[0] ?? null;
    },

    /** The cards of a project that carry a label, in one statement takes it off them all. */
    async removeLabel(
      projectId: string,
      labelId: string,
    ): Promise<{ id: string; number: number }[]> {
      return executor
        .update(cards)
        .set({ labelIds: sql`array_remove(${cards.labelIds}, ${labelId}::uuid)` })
        .where(
          and(
            inWorkspace,
            eq(cards.projectId, projectId),
            sql`${labelId}::uuid = any(${cards.labelIds})`,
          ),
        )
        .returning({ id: cards.id, number: cards.number });
    },

    /** Takes a milestone off every card of its project that names it. */
    async clearMilestone(
      projectId: string,
      milestoneId: string,
    ): Promise<{ id: string; number: number }[]> {
      return executor
        .update(cards)
        .set({ milestoneId: null })
        .where(and(inWorkspace, eq(cards.projectId, projectId), eq(cards.milestoneId, milestoneId)))
        .returning({ id: cards.id, number: cards.number });
    },

    /** Takes an epic off every card of its project that names it. */
    async clearEpic(projectId: string, epicId: string): Promise<{ id: string; number: number }[]> {
      return executor
        .update(cards)
        .set({ epicId: null })
        .where(and(inWorkspace, eq(cards.projectId, projectId), eq(cards.epicId, epicId)))
        .returning({ id: cards.id, number: cards.number });
    },

    /** The cards of a project that are not archived, with or without a date: what the views read. */
    async listLive(projectId: string, filter: CardFilter = {}): Promise<CardRow[]> {
      return executor
        .select()
        .from(cards)
        .where(
          and(
            inWorkspace,
            eq(cards.projectId, projectId),
            isNull(cards.archivedAt),
            ...filtered(filter),
          ),
        );
    },

    /** The cards of a project due between two dates, done ones included: the Calendar. */
    async listDueBetween(
      projectId: string,
      from: string,
      to: string,
      filter: CardFilter = {},
    ): Promise<CardRow[]> {
      return executor
        .select()
        .from(cards)
        .where(
          and(
            inWorkspace,
            eq(cards.projectId, projectId),
            isNull(cards.archivedAt),
            sql`${cards.dueOn} >= ${from} and ${cards.dueOn} <= ${to}`,
            ...filtered(filter),
          ),
        );
    },
  };
}

export function statusLinesRepository(executor: Executor, scope: WorkspaceScope) {
  const inWorkspace = eq(statusLines.workspaceId, scope.workspaceId);

  return {
    /** Adds a line. Lines are never changed or removed; the table refuses it. */
    async add(input: NewStatusLine): Promise<StatusLineRow> {
      const rows = await executor
        .insert(statusLines)
        .values({
          id: randomUUID(),
          workspaceId: scope.workspaceId,
          cardId: input.cardId,
          at: input.at ?? new Date(),
          text: input.text,
          byKind: input.by.kind,
          byId: input.by.id,
          sourceKind: input.source?.kind ?? null,
          sourceRef: input.source?.ref ?? null,
          draft: input.draft ?? null,
        })
        .returning();
      return rows[0]!;
    },

    /** A card's lines, newest first. */
    async listForCard(cardId: string): Promise<StatusLineRow[]> {
      return executor
        .select()
        .from(statusLines)
        .where(and(inWorkspace, eq(statusLines.cardId, cardId)))
        .orderBy(desc(statusLines.at), desc(statusLines.id));
    },

    /** The newest line of each of these cards, by card id. A card with no line is not in it. */
    async newestFor(cardIds: readonly string[]): Promise<Map<string, StatusLineRow>> {
      if (cardIds.length === 0) return new Map();
      const rows = await executor
        .selectDistinctOn([statusLines.cardId])
        .from(statusLines)
        .where(and(inWorkspace, inArray(statusLines.cardId, [...cardIds])))
        .orderBy(statusLines.cardId, desc(statusLines.at), desc(statusLines.id));
      return new Map(rows.map((row) => [row.cardId, row]));
    },
  };
}
