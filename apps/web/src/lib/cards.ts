import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query';
import {
  boardSchema,
  cardRevConflictSchema,
  cardViewSchema,
  peopleSchema,
  turnAnswerSchema,
  type Card,
  type CardView,
  type CreateCardRequest,
  type DueFilter,
  type MoveCardRequest,
  type TurnKind,
  type UpdateCardRequest,
} from '@turnkeel/protocol';
import { api, ApiError, seg } from './api';
import { keys } from './queries';

/*
 * The reads and writes of cards, the Board and Your turn ("Cards and
 * Your turn: the API"). Every write answers with the open card (`CardView`).
 */

/** Which lines of Your turn a page reads. */
export interface TurnParams {
  /** A project's key, or null for every project the viewer may read. */
  project: string | null;
  list: 'mine' | 'others';
  /** The kinds the filter keeps, or null for all of them. */
  kind: readonly TurnKind[] | null;
}

/** How many lines a page of Your turn holds: 50 at a time, with Show more. */
export const TURN_PAGE_SIZE = 50;

/**
 * The lines of Your turn, page after page. The shell reads the counts of the
 * navigation from the first page of `list=mine` without a filter, which is the same
 * query the view reads, so the counts and the list come from one answer.
 */
export const turnQuery = (ws: string, params: TurnParams) =>
  infiniteQueryOptions({
    queryKey: [
      ...keys.turn(ws),
      {
        project: params.project?.toUpperCase() ?? null,
        list: params.list,
        kind: params.kind === null ? null : [...params.kind].sort().join(','),
      },
    ] as const,
    queryFn: ({ pageParam, signal }) => {
      const query = new URLSearchParams({ list: params.list, limit: String(TURN_PAGE_SIZE) });
      if (params.project !== null) query.set('project', params.project);
      if (params.kind !== null && params.kind.length > 0) query.set('kind', params.kind.join(','));
      if (pageParam !== null) query.set('after', pageParam);
      return api('GET', `/workspaces/${seg(ws)}/turn?${query.toString()}`, turnAnswerSchema, {
        signal,
      });
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextAfter ?? null,
  });

/** The filters of the Board as its URL holds them. */
export interface BoardFilters {
  q?: string | undefined;
  /** `user:<id>`, `agent:<id>`, `party:<id>` or `none`. */
  owner?: string | undefined;
  /** How many of the newest done cards are shown. */
  done?: number | undefined;
  /** Label ids joined by commas, a milestone's key, and the due filter. */
  label?: string | undefined;
  milestone?: string | undefined;
  due?: DueFilter | undefined;
  /** An epic's key, or `none`. */
  epic?: string | undefined;
}

/** How many done cards the Board shows, and how many more each Show older adds. */
export const DONE_STEP = 6;

export const boardQuery = (ws: string, project: string, filters: BoardFilters) =>
  queryOptions({
    queryKey: [
      ...keys.board(ws),
      project.toUpperCase(),
      {
        q: filters.q ?? null,
        owner: filters.owner ?? null,
        done: filters.done ?? DONE_STEP,
        label: filters.label ?? null,
        milestone: filters.milestone ?? null,
        due: filters.due ?? null,
        epic: filters.epic ?? null,
      },
    ] as const,
    queryFn: ({ signal }) => {
      const query = new URLSearchParams({ done: String(filters.done ?? DONE_STEP) });
      if (filters.q) query.set('q', filters.q);
      if (filters.owner) query.set('owner', filters.owner);
      if (filters.label) query.set('label', filters.label);
      if (filters.milestone) query.set('milestone', filters.milestone);
      if (filters.due) query.set('due', filters.due);
      if (filters.epic) query.set('epic', filters.epic);
      return api(
        'GET',
        `/workspaces/${seg(ws)}/projects/${seg(project)}/cards?${query.toString()}`,
        boardSchema,
        { signal },
      );
    },
  });

/** The open card. */
export const cardQuery = (ws: string, id: string) =>
  queryOptions({
    queryKey: keys.card(ws, id),
    queryFn: ({ signal }) => api('GET', `/cards/${seg(id)}`, cardViewSchema, { signal }),
  });

/**
 * The id of a card named by its key (`APP-12`), as a URL names it.
 * The API reads a card by its id, so the key is looked for with the Board's text
 * filter, which takes a card's number, among its open cards and the newest done ones.
 * A key names one card for good, so the answer is kept.
 */
export const cardIdQuery = (ws: string, key: string) =>
  queryOptions({
    queryKey: [...keys.workspace(ws), 'card-key', key.toUpperCase()] as const,
    queryFn: async ({ signal }): Promise<string | null> => {
      const upper = key.toUpperCase();
      const project = upper.slice(0, upper.lastIndexOf('-'));
      if (project === '') return null;
      const query = new URLSearchParams({ q: upper, done: '200' });
      try {
        const board = await api(
          'GET',
          `/workspaces/${seg(ws)}/projects/${seg(project)}/cards?${query.toString()}`,
          boardSchema,
          { signal },
        );
        for (const group of board.groups) {
          for (const row of group.rows) {
            for (const entry of [...row.todo, ...row.doing, ...row.done]) {
              if (entry.card.key === upper) return entry.card.id;
            }
          }
        }
        return null;
      } catch (error) {
        // A project that does not exist or that the viewer may not read: nothing here.
        if (error instanceof ApiError && (error.status === 404 || error.status === 403)) {
          return null;
        }
        throw error;
      }
    },
    staleTime: Infinity,
  });

/** The names of people, agents and parties, for a project or the whole workspace. */
export const peopleQuery = (ws: string, project: string | null) =>
  queryOptions({
    queryKey: [...keys.people(ws), project?.toUpperCase() ?? null] as const,
    queryFn: ({ signal }) => {
      const query = project === null ? '' : `?project=${encodeURIComponent(project)}`;
      return api('GET', `/workspaces/${seg(ws)}/people${query}`, peopleSchema, { signal });
    },
    staleTime: 30_000,
  });

/** A key for one write, so a retry of it is done once. */
export function newIdempotencyKey(): string {
  return crypto.randomUUID();
}

export function createCard(
  ws: string,
  project: string,
  body: Partial<CreateCardRequest> & { title: string },
  idempotencyKey: string = newIdempotencyKey(),
): Promise<CardView> {
  return api('POST', `/workspaces/${seg(ws)}/projects/${seg(project)}/cards`, cardViewSchema, {
    body,
    idempotencyKey,
  });
}

export function moveCard(
  id: string,
  body: MoveCardRequest,
  idempotencyKey: string = newIdempotencyKey(),
): Promise<CardView> {
  return api('POST', `/cards/${seg(id)}/move`, cardViewSchema, { body, idempotencyKey });
}

export function updateCard(id: string, body: UpdateCardRequest): Promise<CardView> {
  return api('PATCH', `/cards/${seg(id)}`, cardViewSchema, { body });
}

/**
 * Adds a status line. `draft` names the assistant call the text came from, which sets the
 * line's draft mark.
 */
export function addStatusLine(
  id: string,
  text: string,
  idempotencyKey: string,
  draft?: string,
): Promise<CardView> {
  return api('POST', `/cards/${seg(id)}/status`, cardViewSchema, {
    body: draft === undefined ? { text } : { text, draft },
    idempotencyKey,
  });
}

export function archiveCard(id: string): Promise<CardView> {
  return api('POST', `/cards/${seg(id)}/archive`, cardViewSchema, {
    body: {},
    idempotencyKey: newIdempotencyKey(),
  });
}

/**
 * The card as it is now, from a 409 `rev_mismatch`, or null for any other error.
 * The page shows it beside the text that was not saved.
 */
export function currentOfConflict(error: unknown): Card | null {
  if (!(error instanceof ApiError) || error.code !== 'rev_mismatch') return null;
  const parsed = cardRevConflictSchema.safeParse(error.body);
  return parsed.success ? parsed.data.current : null;
}
