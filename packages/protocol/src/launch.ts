import { z } from 'zod';
import { gatePasses, gateStates } from './gate.js';
import { dateSchema, idSchema, timestampSchema } from './ids.js';
import { listingStores } from './listing-store.js';
import { holderSchema } from './turn.js';

/*
 * `GET /workspaces/:ws/projects/:p/launch`: what Launch's Overview
 * and By hand show, worked out on every read and stored nowhere. Overview: the days to
 * the launch date, the launch check, and what is open for each turn holder, parties
 * first. By hand: the items only a person can do, in three groups.
 */

/** Days to the project's launch date: none set, a number of days, today, or past. */
export const countdownSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('none') }),
  z.strictObject({ kind: z.literal('days'), days: z.number().int().positive() }),
  z.strictObject({ kind: z.literal('today') }),
  z.strictObject({ kind: z.literal('past') }),
]);

export type Countdown = z.infer<typeof countdownSchema>;

/** One automated check of the launch check: the gate, its connector, and the install it runs on. */
export const launchCheckRunSchema = z.strictObject({
  gateId: idSchema,
  key: z.string(),
  connector: z.string(),
  check: z.string(),
  /** Null when the project has no install of the connector yet. */
  install: z
    .strictObject({
      id: idSchema,
      name: z.string(),
      lastRunAt: timestampSchema.nullable(),
      lastOkAt: timestampSchema.nullable(),
      failing: z.boolean(),
      disabled: z.boolean(),
    })
    .nullable(),
});

export type LaunchCheckRun = z.infer<typeof launchCheckRunSchema>;

/** A gate as Overview lists it under its holder. */
export const launchGateSchema = z.strictObject({
  id: idSchema,
  key: z.string(),
  title: z.string(),
  state: z.enum(gateStates),
  pass: z.enum(gatePasses),
  due: dateSchema.nullable(),
  byHand: z.boolean(),
  /** A change from a sync that waits for a person to confirm it. */
  heldChange: z.boolean(),
});

export type LaunchGate = z.infer<typeof launchGateSchema>;

/** One item of By hand. */
export const byHandItemSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('card'),
    id: idSchema,
    key: z.string(),
    title: z.string(),
    column: z.enum(['todo', 'doing', 'done']),
    /** The date it waits until, for a card on a date. */
    date: dateSchema.nullable(),
    /** Who it waits on: a party, or whoever holds its first open blocker. */
    waitingOn: holderSchema,
    blockedBy: z.string().nullable(),
  }),
  z.strictObject({
    kind: z.literal('gate'),
    id: idSchema,
    key: z.string(),
    title: z.string(),
    state: z.enum(gateStates),
    pass: z.enum(gatePasses),
    date: dateSchema.nullable(),
  }),
  z.strictObject({
    kind: z.literal('listing'),
    id: idSchema,
    key: z.string(),
    title: z.string(),
    store: z.enum(listingStores),
    /** How many of its rows are not marked done. */
    left: z.number().int().positive(),
  }),
  /**
   * A post that is approved and waits for Mark posted, because it is `manual` or
   * the project has no outbound webhook. `title` is its title, or its channel.
   */
  z.strictObject({
    kind: z.literal('post'),
    id: idSchema,
    title: z.string(),
    channel: z.string(),
    rev: z.number().int().positive(),
    scheduledAt: timestampSchema.nullable(),
    plannedAt: dateSchema.nullable(),
    /** The day it is on, for the order: the server's date of `scheduledAt`, else `plannedAt`. */
    date: dateSchema.nullable(),
    manual: z.boolean(),
  }),
]);

export type ByHandItem = z.infer<typeof byHandItemSchema>;

/** The groups of By hand, in the order they are shown. */
export const byHandGroups = ['now', 'date', 'waiting'] as const;

export type ByHandGroup = (typeof byHandGroups)[number];

export const launchAnswerSchema = z.strictObject({
  /** The server's date, which the countdown and the groups were worked out for. */
  today: dateSchema,
  now: timestampSchema,
  launchDate: dateSchema.nullable(),
  countdown: countdownSchema,
  /** The launch check: ready when no gate is open. */
  check: z.strictObject({
    total: z.number().int().nonnegative(),
    open: z.number().int().nonnegative(),
    ready: z.boolean(),
    runs: z.array(launchCheckRunSchema),
  }),
  /** One entry per turn holder with what is open for them, parties first. */
  holders: z.array(z.strictObject({ holder: holderSchema, gates: z.array(launchGateSchema) })),
  byHand: z.array(
    z.strictObject({ group: z.enum(byHandGroups), items: z.array(byHandItemSchema) }),
  ),
});

export type LaunchAnswer = z.infer<typeof launchAnswerSchema>;
