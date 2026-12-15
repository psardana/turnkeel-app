import {
  agentScopes,
  type AssistantFeature,
  type AssistantOutcome,
  type AssistantProvider,
  type AssistantSource,
  type AssistantSubjectType,
  type AgentKind,
  type AssetDecisionStatus,
  type AssetKind,
  type BuildPlatform,
  type DecisionStatus,
  type FilePurpose,
  type GateCheck,
  type GateFileChangeState,
  type GatePassValue,
  type GateState,
  type HeldChange,
  type ListingStore,
  type NeedsKind,
  type PostStatus,
  type SessionState,
  type AuthorMarker,
  type CardColumn,
  type CardPriority,
  type DraftMark,
  type EventVia,
  type PrincipalKind,
  type ProjectKind,
  type ProjectTarget,
  type PlanningSwitches,
  type ProjectRole,
  type RefKind,
  type LabelColour,
  type EpicState,
  type BoardView,
  type RecurrenceUnit,
  type RoutineRunCause,
  type RoutineRunItem,
  type RoutineRunState,
  type RoutineTrigger,
  type ViewQuery,
  type ChangeCi,
  type ChangeState,
  type InboxSource,
  type InboxStatus,
  type ReleaseItemKind,
  type MoneyBasis,
  type MoneyPeriod,
  type ReleaseStatus,
  type ReleaseStore,
  type Role,
  type StartView,
  type SwitchableViewId,
  type ViewId,
  type WorkspaceRole,
} from '@turnkeel/protocol';
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  doublePrecision,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
  type PgTableExtraConfigValue,
} from 'drizzle-orm/pg-core';
import { user } from './auth.js';

/** A time, stored with its zone, which is always UTC. */
const at = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/**
 * `createdAt`, `createdBy`, `updatedAt` and `updatedBy`, which every object carries.
 * `createdBy` and `updatedBy` name a principal: a kind and an id.
 */
const audit = () => ({
  createdAt: at('created_at').notNull(),
  createdByKind: text('created_by_kind').$type<PrincipalKind>().notNull(),
  createdById: uuid('created_by_id').notNull(),
  updatedAt: at('updated_at').notNull(),
  updatedByKind: text('updated_by_kind').$type<PrincipalKind>().notNull(),
  updatedById: uuid('updated_by_id').notNull(),
});

const principalKindList = sql.raw(`'user', 'agent', 'system'`);

/**
 * The scope names, as the database checks them. A new scope in the protocol
 * changes this list, and with it the schema, so it needs a migration of its own.
 */
const agentScopeList = sql.raw(agentScopes.map((scope) => `'${scope}'`).join(', '));

/** A workspace: a company. Deleting one sets `deleted_at` and removes nothing. */
export const workspaces = pgTable(
  'workspaces',
  {
    id: uuid('id').primaryKey(),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    baseCurrency: text('base_currency').notNull(),
    /** An IANA time zone: overdue and recurrence rules go by its days. */
    timeZone: text('time_zone').notNull().default('UTC'),
    /**
     * The four planning switches. A new workspace starts with the
     * Gantt on and the rest off (`planningAtStart`, migration 0029).
     */
    planning: jsonb('planning')
      .$type<PlanningSwitches>()
      .notNull()
      .default(
        sql`'{"recurring": false, "timeTracking": false, "gantt": true, "savedViews": false}'::jsonb`,
      ),
    /** The tabs turned off for everyone, in tab order. */
    tabsOff: jsonb('tabs_off')
      .$type<SwitchableViewId[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    /** When an Owner or Admin last pressed Keep these tabs. */
    tabsKeptAt: at('tabs_kept_at'),
    demo: boolean('demo').notNull().default(false),
    deletedAt: at('deleted_at'),
    ...audit(),
  },
  (table) => [
    // Unique on the server without regard to case. A deleted workspace keeps its slug,
    // so the slug is not given out again.
    uniqueIndex('workspaces_slug_lower_key').on(sql`lower(${table.slug})`),
    check(
      'workspaces_created_by_kind_check',
      sql`${table.createdByKind} in (${principalKindList})`,
    ),
    check(
      'workspaces_updated_by_kind_check',
      sql`${table.updatedByKind} in (${principalKindList})`,
    ),
    check('workspaces_tabs_off_check', sql`jsonb_typeof(${table.tabsOff}) = 'array'`),
  ],
);

/**
 * The counter of event `seq` for one workspace. Its row is also the workspace's
 * event lock: a transaction that appends an event updates the row, which holds it
 * until the transaction ends, so `seq` order is commit order.
 */
export const eventCounters = pgTable('event_counters', {
  workspaceId: uuid('workspace_id')
    .primaryKey()
    .references(() => workspaces.id),
  lastSeq: bigint('last_seq', { mode: 'number' }).notNull().default(0),
});

/** A project: a product in the workspace. A project is archived, never deleted. */
export const projects = pgTable(
  'projects',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    name: text('name').notNull(),
    key: text('key').notNull(),
    slug: text('slug').notNull(),
    kind: text('kind').$type<ProjectKind>().notNull(),
    launchDate: date('launch_date', { mode: 'string' }),
    /** The milestone the launch date follows, one of the project's. */
    launchMilestoneId: uuid('launch_milestone_id'),
    locales: text('locales')
      .array()
      .notNull()
      .default(sql`ARRAY['en']::text[]`),
    repoUrl: text('repo_url'),
    /** Where the product ships: App Store, Google Play, the web; empty when nobody said. */
    shipsTo: text('ships_to')
      .array()
      .$type<ProjectTarget[]>()
      .notNull()
      .default(sql`ARRAY[]::text[]`),
    changelogPublic: boolean('changelog_public').notNull().default(false),
    archivedAt: at('archived_at'),
    ...audit(),
  },
  // Typed, so that the keys between tables that name each other do not make a cycle of
  // inferred types.
  (table): PgTableExtraConfigValue[] => [
    // Unique in the workspace without regard to case. That a slug does not equal
    // another project's key is checked by the repository, under the workspace's lock.
    uniqueIndex('projects_workspace_key_lower_key').on(table.workspaceId, sql`lower(${table.key})`),
    uniqueIndex('projects_workspace_slug_lower_key').on(
      table.workspaceId,
      sql`lower(${table.slug})`,
    ),
    check(
      'projects_kind_check',
      sql`${table.kind} in ('app', 'web', 'extension', 'library', 'other')`,
    ),
    check(
      'projects_ships_to_check',
      sql`${table.shipsTo} <@ ARRAY['appstore', 'play', 'web']::text[]`,
    ),
    // What a card's project is checked against: a project together with its workspace.
    uniqueIndex('projects_workspace_id_id_key').on(table.workspaceId, table.id),
    // R75: the launch milestone is one of the project's own (0016).
    foreignKey({
      name: 'projects_launch_milestone_fk',
      columns: [table.workspaceId, table.id, table.launchMilestoneId],
      foreignColumns: [milestones.workspaceId, milestones.projectId, milestones.id],
    }),
  ],
);

/** A person's role in a workspace, with their handle there. */
export const members = pgTable(
  'members',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => user.id),
    role: text('role').$type<WorkspaceRole>().notNull(),
    handle: text('handle').notNull(),
    ...audit(),
  },
  (table) => [
    uniqueIndex('members_workspace_user_key').on(table.workspaceId, table.userId),
    uniqueIndex('members_workspace_handle_lower_key').on(
      table.workspaceId,
      sql`lower(${table.handle})`,
    ),
    index('members_user_idx').on(table.userId),
    // Tester is never a workspace role.
    check(
      'members_role_check',
      sql`${table.role} in ('owner', 'admin', 'member', 'reviewer', 'viewer')`,
    ),
  ],
);

/** A person's role in one project. It replaces the workspace role there. */
export const projectMembers = pgTable(
  'project_members',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => user.id),
    role: text('role').$type<ProjectRole>().notNull(),
    ...audit(),
  },
  (table) => [
    uniqueIndex('project_members_project_user_key').on(table.projectId, table.userId),
    index('project_members_workspace_user_idx').on(table.workspaceId, table.userId),
    index('project_members_user_idx').on(table.userId),
    // A project role is one of Member, Reviewer, Tester or Viewer.
    check(
      'project_members_role_check',
      sql`${table.role} in ('member', 'reviewer', 'tester', 'viewer')`,
    ),
  ],
);

/**
 * An invitation to an email address. Only the hash of its token is stored, and the
 * hash never leaves this package.
 */
export const invitations = pgTable(
  'invitations',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    email: text('email').notNull(),
    role: text('role').$type<Role>().notNull(),
    projectId: uuid('project_id').references(() => projects.id),
    tokenHash: text('token_hash').notNull(),
    invitedBy: uuid('invited_by')
      .notNull()
      .references(() => user.id),
    expiresAt: at('expires_at').notNull(),
    acceptedAt: at('accepted_at'),
    revokedAt: at('revoked_at'),
    ...audit(),
  },
  (table) => [
    uniqueIndex('invitations_token_hash_key').on(table.tokenHash),
    index('invitations_workspace_email_lower_idx').on(
      table.workspaceId,
      sql`lower(${table.email})`,
    ),
    index('invitations_email_lower_idx').on(sql`lower(${table.email})`),
    // One open invitation per address, for the workspace or for one project. A second
    // one replaces the first, so the first is revoked before it is made.
    uniqueIndex('invitations_open_key')
      .on(
        table.workspaceId,
        sql`coalesce(${table.projectId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
        sql`lower(${table.email})`,
      )
      .where(sql`${table.acceptedAt} is null and ${table.revokedAt} is null`),
    check(
      'invitations_role_check',
      sql`${table.role} in ('owner', 'admin', 'member', 'reviewer', 'tester', 'viewer')`,
    ),
    // A Tester invitation names a project, and a project invitation gives a project role.
    check(
      'invitations_role_project_check',
      sql`(${table.projectId} is null and ${table.role} <> 'tester') or (${table.projectId} is not null and ${table.role} not in ('owner', 'admin'))`,
    ),
  ],
);

/**
 * An agent: a non-human principal with a name and one or more tokens. Its
 * owner is the person its sessions wait on. A disabled agent's tokens stop working.
 */
export const agents = pgTable(
  'agents',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    name: text('name').notNull(),
    kind: text('kind').$type<AgentKind>().notNull(),
    ownerUserId: uuid('owner_user_id')
      .notNull()
      .references(() => user.id),
    disabledAt: at('disabled_at'),
    ...audit(),
  },
  (table) => [
    // Unique in the workspace without regard to case.
    uniqueIndex('agents_workspace_name_lower_key').on(table.workspaceId, sql`lower(${table.name})`),
    // What a token's agent is checked against: an agent together with its workspace.
    uniqueIndex('agents_workspace_id_id_key').on(table.workspaceId, table.id),
    check(
      'agents_kind_check',
      sql`${table.kind} in ('claude-code', 'codex', 'cursor', 'script', 'other')`,
    ),
  ],
);

/**
 * An agent token. Only the SHA-256 of the token is stored; the token is
 * shown once, when it is made. The hash never leaves this package.
 */
export const agentTokens = pgTable(
  'agent_tokens',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    agentId: uuid('agent_id')
      .notNull()
      .references(() => agents.id),
    name: text('name').notNull(),
    prefix: text('prefix').notNull(),
    hash: text('hash').notNull(),
    scopes: text('scopes').array().notNull(),
    projectIds: uuid('project_ids').array().notNull(),
    workspaceWide: boolean('workspace_wide').notNull().default(false),
    expiresAt: at('expires_at'),
    revokedAt: at('revoked_at'),
    lastUsedAt: at('last_used_at'),
    /**
     * The monthly cap of `spend:commit`, in `spend_cap_currency`, the workspace's currency
     * when it was set. Kept when the scope is turned off.
     */
    spendCap: doublePrecision('spend_cap'),
    spendCapCurrency: text('spend_cap_currency'),
    /**
     * The preset the token was made or last changed with, whose scopes it follows:
     * `reporter`, `builder`, or null for a list of its own.
     */
    preset: text('preset'),
    ...audit(),
  },
  (table) => [
    uniqueIndex('agent_tokens_hash_key').on(table.hash),
    check(
      'agent_tokens_preset_check',
      sql`${table.preset} is null or ${table.preset} in ('reporter', 'builder')`,
    ),
    // A cap is an amount above zero with its currency, and spend:commit needs one.
    check(
      'agent_tokens_spend_cap_check',
      sql`(${table.spendCap} is null) = (${table.spendCapCurrency} is null) and (${table.spendCap} is null or (${table.spendCap} > 0 and ${table.spendCapCurrency} ~ '^[A-Z]{3}$'))`,
    ),
    check(
      'agent_tokens_spend_commit_cap_check',
      sql`not ('spend:commit' = any(${table.scopes})) or ${table.spendCap} is not null`,
    ),
    index('agent_tokens_agent_idx').on(table.agentId),
    // A token names at least one project and at least one scope.
    check('agent_tokens_project_ids_check', sql`cardinality(${table.projectIds}) > 0`),
    check('agent_tokens_scopes_check', sql`cardinality(${table.scopes}) > 0`),
    // R13: a token holds only scopes of the scope list, whatever the code above asks.
    check(
      'agent_tokens_scopes_known_check',
      sql`${table.scopes} <@ array[${agentScopeList}]::text[]`,
    ),
    // A token's agent is in the token's workspace: the database refuses any other.
    foreignKey({
      name: 'agent_tokens_workspace_agent_fk',
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }),
  ],
);

/**
 * The event log. Append-only: a trigger rejects UPDATE, DELETE and
 * TRUNCATE (the hand-written migration `events_append_only`).
 */
export const events = pgTable(
  'events',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    seq: bigint('seq', { mode: 'number' }).notNull(),
    projectId: uuid('project_id').references(() => projects.id),
    at: at('at').notNull(),
    actorKind: text('actor_kind').$type<PrincipalKind>().notNull(),
    actorId: uuid('actor_id').notNull(),
    actorName: text('actor_name').notNull(),
    via: text('via').$type<EventVia>().notNull(),
    tokenId: uuid('token_id'),
    sessionId: uuid('session_id'),
    requestId: uuid('request_id').notNull(),
    type: text('type').notNull(),
    subjectType: text('subject_type').notNull(),
    subjectId: uuid('subject_id').notNull(),
    subjectOwnerKind: text('subject_owner_kind'),
    subjectOwnerId: uuid('subject_owner_id'),
    data: jsonb('data').$type<Record<string, unknown>>().notNull(),
  },
  (table) => [
    uniqueIndex('events_workspace_seq_key').on(table.workspaceId, table.seq),
    index('events_workspace_subject_idx').on(
      table.workspaceId,
      table.subjectType,
      table.subjectId,
      table.seq,
    ),
    index('events_workspace_project_idx').on(table.workspaceId, table.projectId, table.seq),
    index('events_workspace_actor_idx').on(table.workspaceId, table.actorId, table.seq),
    // Get started counts `import.item` and finds a change of currency by type.
    index('events_workspace_type_idx').on(table.workspaceId, table.type),
    check('events_seq_check', sql`${table.seq} > 0`),
    check('events_actor_kind_check', sql`${table.actorKind} in (${principalKindList})`),
    check(
      'events_via_check',
      sql`${table.via} in ('web', 'rest', 'mcp', 'cli', 'hook', 'connector', 'job')`,
    ),
  ],
);

/**
 * The first result of a write that carried an idempotency key, kept for 24 hours.
 * `principal_id` is the user or the agent; `token_id` says which
 * token an agent used, and is part of the key: two tokens of one agent never share a
 * kept answer. A person's records have no token, and the key treats that null as one
 * value (`nulls not distinct`).
 */
export const idempotencyRecords = pgTable(
  'idempotency_records',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    principalKind: text('principal_kind').$type<PrincipalKind>().notNull(),
    principalId: uuid('principal_id').notNull(),
    tokenId: uuid('token_id'),
    key: text('key').notNull(),
    scope: text('scope').notNull(),
    requestHash: text('request_hash').notNull(),
    response: jsonb('response').$type<unknown>().notNull(),
    expiresAt: at('expires_at').notNull(),
    createdAt: at('created_at').notNull(),
  },
  (table) => [
    unique('idempotency_records_principal_token_scope_key_key')
      .on(table.principalKind, table.principalId, table.tokenId, table.scope, table.key)
      .nullsNotDistinct(),
    index('idempotency_records_expires_at_idx').on(table.expiresAt),
    check(
      'idempotency_records_principal_kind_check',
      sql`${table.principalKind} in (${principalKindList})`,
    ),
  ],
);

/**
 * Someone outside the workspace that work can wait on. The name is unique in
 * the workspace without regard to case. A party is made by the action that first names
 * it, and has no event of its own.
 */
export const parties = pgTable(
  'parties',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    name: text('name').notNull(),
    ...audit(),
  },
  (table) => [
    uniqueIndex('parties_workspace_name_lower_key').on(
      table.workspaceId,
      sql`lower(${table.name})`,
    ),
    uniqueIndex('parties_workspace_id_id_key').on(table.workspaceId, table.id),
  ],
);

/**
 * The number of the last card of a project. It is taken in the same
 * transaction as the card's insert, so numbers never repeat in a project.
 */
export const cardCounters = pgTable('card_counters', {
  projectId: uuid('project_id')
    .primaryKey()
    .references(() => projects.id),
  workspaceId: uuid('workspace_id')
    .notNull()
    .references(() => workspaces.id),
  lastNumber: integer('last_number').notNull().default(0),
});

/** One link of a card: only `http` and `https`. */
export interface CardLinkValue {
  label: string;
  url: string;
}

/**
 * A card. `owner` is a ref in two columns; `waitingFor` is three. A card is
 * archived, never deleted. `rev` goes up with every PATCH and with nothing else.
 */
export const cards = pgTable(
  'cards',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    number: integer('number').notNull(),
    title: text('title').notNull(),
    body: text('body').notNull().default(''),
    ownerKind: text('owner_kind').$type<RefKind>(),
    ownerId: uuid('owner_id'),
    column: text('column').$type<CardColumn>().notNull(),
    priority: text('priority').$type<CardPriority>().notNull(),
    rank: text('rank').notNull(),
    area: text('area'),
    waitingPartyId: uuid('waiting_party_id').references(() => parties.id),
    waitingUntil: date('waiting_until', { mode: 'string' }),
    waitingNote: text('waiting_note'),
    blockedBy: uuid('blocked_by')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    byHand: boolean('by_hand').notNull().default(false),
    links: jsonb('links')
      .$type<CardLinkValue[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    sourceKind: text('source_kind'),
    sourceRef: text('source_ref'),
    doneAt: at('done_at'),
    archivedAt: at('archived_at'),
    rev: integer('rev').notNull().default(1),
    titleBy: text('title_by').$type<AuthorMarker>().notNull(),
    bodyBy: text('body_by').$type<AuthorMarker>().notNull(),
    titleDraft: text('title_draft').$type<DraftMark>(),
    bodyDraft: text('body_draft').$type<DraftMark>(),
    // The plan. A date is a day with no zone; there is no check of
    // start_on against due_on.
    dueOn: date('due_on', { mode: 'string' }),
    startOn: date('start_on', { mode: 'string' }),
    milestoneId: uuid('milestone_id'),
    /** Labels of the card's project, at most 10, kept as ids like `blocked_by`. */
    labelIds: uuid('label_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    recurrenceId: uuid('recurrence_id'),
    /** Its epic, of the card's project, set by its plan. */
    epicId: uuid('epic_id'),
    ...audit(),
  },
  // Typed, so that the keys between tables that name each other do not make a cycle of
  // inferred types.
  (table): PgTableExtraConfigValue[] => [
    // Numbers never repeat in a project.
    uniqueIndex('cards_project_number_key').on(table.projectId, table.number),
    // What a status line's card is checked against: a card together with its workspace.
    uniqueIndex('cards_workspace_id_id_key').on(table.workspaceId, table.id),
    // The open cards of a project: what Your turn and the Board read.
    index('cards_open_idx')
      .on(table.workspaceId, table.projectId)
      .where(sql`${table.archivedAt} is null and ${table.doneAt} is null`),
    // The done cards of a project, newest first: the Done column of the Board.
    index('cards_done_idx')
      .on(table.projectId, table.doneAt.desc())
      .where(sql`${table.archivedAt} is null and ${table.doneAt} is not null`),
    index('cards_owner_idx').on(table.workspaceId, table.ownerKind, table.ownerId),
    // A card's project is in the card's workspace: the database refuses any other.
    foreignKey({
      name: 'cards_workspace_project_fk',
      columns: [table.workspaceId, table.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }),
    foreignKey({
      name: 'cards_workspace_waiting_party_fk',
      columns: [table.workspaceId, table.waitingPartyId],
      foreignColumns: [parties.workspaceId, parties.id],
    }),
    check('cards_number_check', sql`${table.number} > 0`),
    check('cards_rev_check', sql`${table.rev} > 0`),
    check('cards_column_check', sql`${table.column} in ('todo', 'doing', 'done')`),
    check('cards_priority_check', sql`${table.priority} in ('high', 'normal', 'low')`),
    check(
      'cards_owner_check',
      sql`(${table.ownerKind} is null and ${table.ownerId} is null) or (${table.ownerKind} in ('user', 'agent', 'party') and ${table.ownerId} is not null)`,
    ),
    // A card is done exactly when it is in Done (Done sets doneAt).
    check('cards_done_check', sql`(${table.column} = 'done') = (${table.doneAt} is not null)`),
    // waitingFor names a party, a date or both; a note alone is no waitingFor.
    check(
      'cards_waiting_check',
      sql`${table.waitingPartyId} is not null or ${table.waitingUntil} is not null or ${table.waitingNote} is null`,
    ),
    check('cards_title_by_check', sql`${table.titleBy} in ('user', 'outside', 'agent', 'system')`),
    check('cards_body_by_check', sql`${table.bodyBy} in ('user', 'outside', 'agent', 'system')`),
    check(
      'cards_drafts_check',
      sql`coalesce(${table.titleDraft}, 'assistant') = 'assistant' and coalesce(${table.bodyDraft}, 'assistant') = 'assistant'`,
    ),
    check('cards_rank_check', sql`${table.rank} ~ '^[0-9A-Za-z]*[1-9A-Za-z]$'`),
    // R74: a card's milestone is of its own project; the database refuses any other.
    foreignKey({
      name: 'cards_project_milestone_fk',
      columns: [table.workspaceId, table.projectId, table.milestoneId],
      foreignColumns: [milestones.workspaceId, milestones.projectId, milestones.id],
    }),
    foreignKey({
      name: 'cards_project_recurrence_fk',
      columns: [table.workspaceId, table.projectId, table.recurrenceId],
      foreignColumns: [recurrenceRules.workspaceId, recurrenceRules.projectId, recurrenceRules.id],
    }),
    check('cards_label_ids_check', sql`cardinality(${table.labelIds}) <= 10`),
    // R74, R85: a card's epic is of its own project; the database refuses any other.
    foreignKey({
      name: 'cards_project_epic_fk',
      columns: [table.workspaceId, table.projectId, table.epicId],
      foreignColumns: [epics.workspaceId, epics.projectId, epics.id],
    }),
    // The cards of an epic: its progress and whose turn they wait on.
    index('cards_epic_idx')
      .on(table.projectId, table.epicId)
      .where(sql`${table.epicId} is not null`),
    // What a card's time entries and checklist items are checked against.
    uniqueIndex('cards_workspace_project_id_key').on(table.workspaceId, table.projectId, table.id),
    // The Calendar and the Gantt read a project's cards by date.
    index('cards_due_idx')
      .on(table.projectId, table.dueOn)
      .where(sql`${table.dueOn} is not null`),
    check('cards_created_by_kind_check', sql`${table.createdByKind} in (${principalKindList})`),
    check('cards_updated_by_kind_check', sql`${table.updatedByKind} in (${principalKindList})`),
  ],
);

/**
 * A dated line of a card's history. Lines are never edited or deleted: a
 * trigger rejects UPDATE, DELETE and TRUNCATE (the hand-written migration
 * `status_lines_append_only`). A correction is a new line.
 */
export const statusLines = pgTable(
  'status_lines',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    cardId: uuid('card_id')
      .notNull()
      .references(() => cards.id),
    at: at('at').notNull(),
    text: text('text').notNull(),
    byKind: text('by_kind').$type<RefKind>().notNull(),
    byId: uuid('by_id').notNull(),
    sourceKind: text('source_kind'),
    sourceRef: text('source_ref'),
    draft: text('draft').$type<DraftMark>(),
  },
  (table) => [
    // A card's lines, newest first, and the newest line of each card.
    index('status_lines_card_at_idx').on(table.cardId, table.at.desc(), table.id.desc()),
    foreignKey({
      name: 'status_lines_workspace_card_fk',
      columns: [table.workspaceId, table.cardId],
      foreignColumns: [cards.workspaceId, cards.id],
    }),
    check('status_lines_by_kind_check', sql`${table.byKind} in ('user', 'agent', 'party')`),
    check('status_lines_draft_check', sql`coalesce(${table.draft}, 'assistant') = 'assistant'`),
  ],
);

// --- Sessions, files, builds, gates, assets, decisions --------------------------------

const refKindList = sql.raw(`'user', 'agent', 'party'`);

/**
 * An agent session. It holds a title, a state and fixed phrases, and never
 * prompts, tool input, tool output or transcript text. The row is made on the first
 * report seen for `(agent, external id)`.
 */
export const agentSessions = pgTable(
  'agent_sessions',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    agentId: uuid('agent_id')
      .notNull()
      .references(() => agents.id),
    projectId: uuid('project_id').references(() => projects.id),
    tool: text('tool').$type<AgentKind>().notNull(),
    externalId: text('external_id').notNull(),
    title: text('title').notNull(),
    state: text('state').$type<SessionState>().notNull(),
    line: text('line').notNull(),
    needsKind: text('needs_kind').$type<NeedsKind>(),
    lastEventAt: at('last_event_at').notNull(),
    startedAt: at('started_at').notNull(),
    endedAt: at('ended_at'),
    openToolCalls: integer('open_tool_calls').notNull().default(0),
    pr: jsonb('pr').$type<{
      url: string;
      number: number;
      ci?: 'passing' | 'failing' | 'running';
    }>(),
    cardId: uuid('card_id'),
    gateId: uuid('gate_id'),
    buildId: uuid('build_id'),
    /** True when the title came from the agent (a hook's session_title, a report or reconcile). */
    titleSet: boolean('title_set').notNull().default(false),
    /** The token whose request made the session, for the limit of new sessions a minute. */
    createdByTokenId: uuid('created_by_token_id'),
    ...audit(),
  },
  (table) => [
    index('agent_sessions_token_created_idx').on(
      table.workspaceId,
      table.createdByTokenId,
      table.createdAt,
    ),
    uniqueIndex('agent_sessions_agent_external_key').on(
      table.workspaceId,
      table.agentId,
      table.externalId,
    ),
    index('agent_sessions_workspace_last_idx').on(table.workspaceId, table.lastEventAt.desc()),
    foreignKey({
      name: 'agent_sessions_workspace_agent_fk',
      columns: [table.workspaceId, table.agentId],
      foreignColumns: [agents.workspaceId, agents.id],
    }),
    check(
      'agent_sessions_state_check',
      sql`${table.state} in ('working', 'needs_you', 'idle', 'done', 'failed', 'stale', 'dismissed')`,
    ),
    check(
      'agent_sessions_needs_check',
      sql`(${table.state} = 'needs_you') = (${table.needsKind} is not null)`,
    ),
    check('agent_sessions_open_calls_check', sql`${table.openToolCalls} >= 0`),
  ],
);

/**
 * A file: its bytes are in the object store, or in a folder in local mode,
 * under `storage_key`. It never changes once `ready_at` is set.
 */
export const files = pgTable(
  'files',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    storageKey: text('storage_key').notNull(),
    name: text('name').notNull(),
    mime: text('mime').notNull(),
    bytes: bigint('bytes', { mode: 'number' }).notNull(),
    sha256: text('sha256').notNull(),
    width: integer('width'),
    height: integer('height'),
    purpose: text('purpose').$type<FilePurpose>().notNull(),
    uploadedByKind: text('uploaded_by_kind').$type<PrincipalKind>().notNull(),
    uploadedById: uuid('uploaded_by_id').notNull(),
    /** The token an agent declared it with: an upload is completed with the same token. */
    uploadedWithToken: uuid('uploaded_with_token'),
    /**
     * A receipt an agent uploads with money:write: the person on whose word, and their
     * words as it quoted them. Null for anything else.
     */
    onWordOfId: uuid('on_word_of_id').references(() => user.id),
    quote: text('quote'),
    readyAt: at('ready_at'),
    ...audit(),
  },
  (table) => [
    uniqueIndex('files_storage_key_key').on(table.storageKey),
    uniqueIndex('files_workspace_id_id_key').on(table.workspaceId, table.id),
    index('files_unready_idx')
      .on(table.createdAt)
      .where(sql`${table.readyAt} is null`),
    check(
      'files_purpose_check',
      sql`${table.purpose} in ('step_run', 'asset_variant', 'gate_evidence', 'doc_image', 'listing_file', 'post_media', 'receipt')`,
    ),
    check('files_bytes_check', sql`${table.bytes} >= 0`),
    // A word goes only with a receipt an agent uploaded, and a quote only with a word.
    check(
      'files_on_word_check',
      sql`${table.onWordOfId} is null or (${table.purpose} = 'receipt' and ${table.uploadedByKind} = 'agent')`,
    ),
    check('files_quote_check', sql`${table.quote} is null or ${table.onWordOfId} is not null`),
  ],
);

/** A build with its test run. `testers` holds user ids. */
export const builds = pgTable(
  'builds',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    key: text('key').notNull(),
    title: text('title').notNull(),
    note: text('note'),
    platform: text('platform').$type<BuildPlatform>().notNull(),
    version: text('version'),
    testers: uuid('testers')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    postedByKind: text('posted_by_kind').$type<RefKind>().notNull(),
    postedById: uuid('posted_by_id').notNull(),
    textBy: text('text_by').$type<AuthorMarker>().notNull(),
    sourceFile: text('source_file'),
    agentReadAt: at('agent_read_at'),
    archivedAt: at('archived_at'),
    /** Its milestone, of its project. */
    milestoneId: uuid('milestone_id'),
    ...audit(),
  },
  (table) => [
    foreignKey({
      name: 'builds_project_milestone_fk',
      columns: [table.workspaceId, table.projectId, table.milestoneId],
      foreignColumns: [milestones.workspaceId, milestones.projectId, milestones.id],
    }),
    uniqueIndex('builds_project_key_lower_key').on(table.projectId, sql`lower(${table.key})`),
    uniqueIndex('builds_workspace_id_id_key').on(table.workspaceId, table.id),
    foreignKey({
      name: 'builds_workspace_project_fk',
      columns: [table.workspaceId, table.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }),
    check(
      'builds_platform_check',
      sql`${table.platform} in ('ios', 'android', 'web', 'extension', 'other')`,
    ),
    check('builds_posted_by_kind_check', sql`${table.postedByKind} in (${refKindList})`),
    check('builds_text_by_check', sql`${table.textBy} in ('user', 'outside', 'agent', 'system')`),
  ],
);

/** A feature of a build. */
export const features = pgTable(
  'features',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    buildId: uuid('build_id')
      .notNull()
      .references(() => builds.id),
    key: text('key').notNull(),
    title: text('title').notNull(),
    summary: text('summary'),
    order: integer('order').notNull(),
    /**
     * The person who added the feature in Testing as a scenario; null for
     * a feature that came with a post of the build. A later post that leaves it out keeps it.
     */
    addedById: uuid('added_by_id').references(() => user.id),
    /** False when the person who added it tests it, instead of the build's testers. */
    askTesters: boolean('ask_testers').notNull().default(true),
    /** The platform the scenario is for, when it is not the build's own. */
    platform: text('platform').$type<BuildPlatform>(),
  },
  (table) => [
    uniqueIndex('features_build_key_lower_key').on(table.buildId, sql`lower(${table.key})`),
    check(
      'features_platform_check',
      sql`${table.platform} is null or ${table.platform} in ('ios', 'android', 'web', 'extension', 'other')`,
    ),
    // Only a scenario a person added may be asked of them instead of the testers.
    check('features_ask_testers_check', sql`${table.askTesters} or ${table.addedById} is not null`),
  ],
);

/** A step of a feature. `key` stays when the text changes; a step left out is marked removed. */
export const steps = pgTable(
  'steps',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    buildId: uuid('build_id')
      .notNull()
      .references(() => builds.id),
    featureId: uuid('feature_id')
      .notNull()
      .references(() => features.id),
    key: text('key').notNull(),
    n: integer('n').notNull(),
    text: text('text').notNull(),
    expect: text('expect'),
    createdAt: at('created_at').notNull(),
    changedAt: at('changed_at'),
    removedAt: at('removed_at'),
    agentRun: jsonb('agent_run').$type<{
      result: 'pass' | 'fail';
      note: string | null;
      fileIds: string[];
      at: string;
      by: { kind: RefKind; id: string };
    }>(),
  },
  (table) => [
    uniqueIndex('steps_feature_key_lower_key').on(table.featureId, sql`lower(${table.key})`),
    index('steps_build_idx').on(table.buildId),
  ],
);

/** One person's note on a step, saved as they type. */
export const stepNotes = pgTable(
  'step_notes',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    buildId: uuid('build_id')
      .notNull()
      .references(() => builds.id),
    stepId: uuid('step_id')
      .notNull()
      .references(() => steps.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => user.id),
    text: text('text').notNull(),
    rev: integer('rev').notNull().default(1),
    at: at('at').notNull(),
    /**
     * The agent that wrote the note on the word of `user_id`, with testing:mark, and the
     * words it quoted. Null when the person wrote it.
     */
    agentId: uuid('agent_id').references(() => agents.id),
    quote: text('quote'),
  },
  (table) => [
    uniqueIndex('step_notes_step_user_key').on(table.stepId, table.userId),
    index('step_notes_build_idx').on(table.buildId),
    check('step_notes_quote_check', sql`${table.quote} is null or ${table.agentId} is not null`),
  ],
);

/** A person's done mark on a step or on a whole feature. */
export const stepMarks = pgTable(
  'step_marks',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    buildId: uuid('build_id')
      .notNull()
      .references(() => builds.id),
    stepId: uuid('step_id').references(() => steps.id),
    featureId: uuid('feature_id').references(() => features.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => user.id),
    done: boolean('done').notNull(),
    at: at('at').notNull(),
    /**
     * The agent that set the mark on the word of `user_id`, with testing:mark, and the
     * words it quoted. Null when the person set it.
     */
    agentId: uuid('agent_id').references(() => agents.id),
    quote: text('quote'),
  },
  (table) => [
    check('step_marks_quote_check', sql`${table.quote} is null or ${table.agentId} is not null`),
    uniqueIndex('step_marks_step_user_key')
      .on(table.stepId, table.userId)
      .where(sql`${table.stepId} is not null`),
    uniqueIndex('step_marks_feature_user_key')
      .on(table.featureId, table.userId)
      .where(sql`${table.featureId} is not null`),
    index('step_marks_build_idx').on(table.buildId),
    check(
      'step_marks_one_target_check',
      sql`(${table.stepId} is null) <> (${table.featureId} is null)`,
    ),
  ],
);

/** A reply under a step, by an agent or a member. */
export const stepReplies = pgTable(
  'step_replies',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    buildId: uuid('build_id')
      .notNull()
      .references(() => builds.id),
    stepId: uuid('step_id')
      .notNull()
      .references(() => steps.id),
    byKind: text('by_kind').$type<RefKind>().notNull(),
    byId: uuid('by_id').notNull(),
    text: text('text').notNull(),
    at: at('at').notNull(),
    sourceKind: text('source_kind'),
    sourceRef: text('source_ref'),
  },
  (table) => [index('step_replies_step_idx').on(table.stepId, table.at)],
);

/** When a person last opened a feature: view state, with no event. */
export const featureSeen = pgTable(
  'feature_seen',
  {
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    featureId: uuid('feature_id')
      .notNull()
      .references(() => features.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => user.id),
    seenAt: at('seen_at').notNull(),
  },
  (table) => [uniqueIndex('feature_seen_feature_user_key').on(table.featureId, table.userId)],
);

/**
 * A gate, defined in the product's repository and synced. Its state is kept by
 * `key`; a gate that leaves the files is marked removed, never deleted.
 */
export const gates = pgTable(
  'gates',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    key: text('key').notNull(),
    set: text('set').$type<'launch'>().notNull().default('launch'),
    area: text('area').notNull(),
    title: text('title').notNull(),
    body: text('body').notNull(),
    order: integer('order').notNull(),
    waitsOnKind: text('waits_on_kind').$type<RefKind>().notNull(),
    waitsOnId: uuid('waits_on_id').notNull(),
    pass: text('pass').$type<GatePassValue>().notNull(),
    check: jsonb('check').$type<GateCheck>(),
    due: date('due', { mode: 'string' }),
    byHand: boolean('by_hand').notNull().default(false),
    where: text('where'),
    link: text('link'),
    state: text('state').$type<GateState>().notNull().default('open'),
    stateAt: at('state_at'),
    stateByKind: text('state_by_kind').$type<PrincipalKind>(),
    stateById: uuid('state_by_id'),
    /**
     * The agent that set the state on the word of the person in `state_by`, with
     * gates:pass, and the words it quoted.
     */
    stateAgentId: uuid('state_agent_id').references(() => agents.id),
    stateQuote: text('state_quote'),
    heldChange: jsonb('held_change').$type<HeldChange>(),
    changedSincePassedAt: at('changed_since_passed_at'),
    sourceFile: text('source_file').notNull(),
    removedAt: at('removed_at'),
    /** From the file's `milestone`. */
    milestoneId: uuid('milestone_id'),
    ...audit(),
  },
  (table) => [
    foreignKey({
      name: 'gates_project_milestone_fk',
      columns: [table.workspaceId, table.projectId, table.milestoneId],
      foreignColumns: [milestones.workspaceId, milestones.projectId, milestones.id],
    }),
    uniqueIndex('gates_project_key_lower_key').on(table.projectId, sql`lower(${table.key})`),
    uniqueIndex('gates_workspace_id_id_key').on(table.workspaceId, table.id),
    foreignKey({
      name: 'gates_workspace_project_fk',
      columns: [table.workspaceId, table.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }),
    check('gates_pass_check', sql`${table.pass} in ('human', 'agent', 'check')`),
    check(
      'gates_state_agent_check',
      sql`${table.stateAgentId} is null or ${table.stateByKind} = 'user'`,
    ),
    check(
      'gates_state_quote_check',
      sql`${table.stateQuote} is null or ${table.stateAgentId} is not null`,
    ),
    check('gates_state_check', sql`${table.state} in ('open', 'passed', 'failed', 'na')`),
    check('gates_waits_on_kind_check', sql`${table.waitsOnKind} in (${refKindList})`),
    // Only a gate with pass: check names a check.
    check('gates_check_check', sql`(${table.pass} = 'check') = (${table.check} is not null)`),
  ],
);

/** A gate's evidence: appended, never edited (`0008_gate_evidence_append_only`). */
/**
 * The text of each gate file as the last sync sent it: what a gate made or edited in the
 * app is written into, and the SHA-256
 * a pending file change is based on. A file that leaves the repository leaves this table.
 */
export const gateFiles = pgTable(
  'gate_files',
  {
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    projectId: uuid('project_id').notNull(),
    path: text('path').notNull(),
    text: text('text').notNull(),
    sha256: text('sha256').notNull(),
    syncedAt: at('synced_at').notNull(),
  },
  (table) => [
    primaryKey({ name: 'gate_files_pkey', columns: [table.projectId, table.path] }),
    index('gate_files_workspace_project_idx').on(table.workspaceId, table.projectId),
    foreignKey({
      name: 'gate_files_workspace_project_fk',
      columns: [table.workspaceId, table.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }),
  ],
);

export const gateEvidence = pgTable(
  'gate_evidence',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    gateId: uuid('gate_id')
      .notNull()
      .references(() => gates.id),
    at: at('at').notNull(),
    byKind: text('by_kind').$type<PrincipalKind>().notNull(),
    byId: uuid('by_id').notNull(),
    text: text('text').notNull(),
    url: text('url'),
    fileId: uuid('file_id').references(() => files.id),
    result: text('result').$type<'pass' | 'fail'>(),
  },
  (table) => [index('gate_evidence_gate_idx').on(table.gateId, table.at)],
);

/** A group of assets. */
export const assetGroups = pgTable(
  'asset_groups',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    key: text('key').notNull(),
    title: text('title').notNull(),
    intro: text('intro'),
    order: integer('order').notNull().default(0),
    hidden: boolean('hidden').notNull().default(false),
    ...audit(),
  },
  (table) => [
    uniqueIndex('asset_groups_project_key_lower_key').on(table.projectId, sql`lower(${table.key})`),
  ],
);

/** Something to approve. Archived only by a person. */
export const assets = pgTable(
  'assets',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    key: text('key').notNull(),
    groupId: uuid('group_id')
      .notNull()
      .references(() => assetGroups.id),
    title: text('title').notNull(),
    kind: text('kind').$type<AssetKind>().notNull(),
    note: text('note'),
    flags: text('flags')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    order: integer('order').notNull().default(0),
    proposedByKind: text('proposed_by_kind').$type<RefKind>().notNull(),
    proposedById: uuid('proposed_by_id').notNull(),
    textBy: text('text_by').$type<AuthorMarker>().notNull(),
    archivedAt: at('archived_at'),
    /**
     * The highest version any variant of the asset has had. A new content takes the next
     * one, so a version number is never given twice, even to a locale removed and added
     * again.
     */
    lastVersion: integer('last_version').notNull().default(0),
    ...audit(),
  },
  (table) => [
    uniqueIndex('assets_project_key_lower_key').on(table.projectId, sql`lower(${table.key})`),
    // The target of a post's key to its asset, so the asset is in the post's own project.
    uniqueIndex('assets_workspace_project_id_key').on(table.workspaceId, table.projectId, table.id),
    check('assets_kind_check', sql`${table.kind} in ('image', 'video', 'text')`),
    check('assets_text_by_check', sql`${table.textBy} in ('user', 'outside', 'agent', 'system')`),
  ],
);

/** One locale of an asset. `version` goes up when the content changes. */
export const assetVariants = pgTable(
  'asset_variants',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    assetId: uuid('asset_id')
      .notNull()
      .references(() => assets.id),
    locale: text('locale').notNull(),
    fileId: uuid('file_id').references(() => files.id),
    text: text('text'),
    posterFileId: uuid('poster_file_id').references(() => files.id),
    width: integer('width'),
    height: integer('height'),
    bytes: bigint('bytes', { mode: 'number' }),
    sha256: text('sha256').notNull(),
    version: integer('version').notNull().default(1),
    changedAt: at('changed_at').notNull(),
    draft: text('draft').$type<DraftMark>(),
  },
  (table) => [
    uniqueIndex('asset_variants_asset_locale_lower_key').on(
      table.assetId,
      sql`lower(${table.locale})`,
    ),
    check(
      'asset_variants_content_check',
      sql`(${table.fileId} is null) <> (${table.text} is null)`,
    ),
  ],
);

/** The one shared decision on an asset. Earlier decisions are in the event log. */
export const assetDecisions = pgTable(
  'asset_decisions',
  {
    assetId: uuid('asset_id')
      .primaryKey()
      .references(() => assets.id),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    status: text('status').$type<AssetDecisionStatus>().notNull(),
    byKind: text('by_kind').$type<RefKind>().notNull(),
    byId: uuid('by_id').notNull(),
    at: at('at').notNull(),
    versions: jsonb('versions').$type<Record<string, number>>().notNull(),
    /**
     * Each locale's content hash at that moment: the sha256 of a text's UTF-8, or the file's.
     * R21 compares these and the set of locales, never the versions.
     */
    hashes: jsonb('hashes')
      .$type<Record<string, string>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    /**
     * The agent that decided on the word of the person in `by`, with assets:decide, and the
     * words it quoted. Null when the person decided themselves.
     */
    agentId: uuid('agent_id').references(() => agents.id),
    quote: text('quote'),
  },
  (table) => [
    check('asset_decisions_agent_check', sql`${table.agentId} is null or ${table.byKind} = 'user'`),
    check(
      'asset_decisions_quote_check',
      sql`${table.quote} is null or ${table.agentId} is not null`,
    ),
  ],
);

/** A reviewer's note on an asset, one per person. */
export const assetNotes = pgTable(
  'asset_notes',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    assetId: uuid('asset_id')
      .notNull()
      .references(() => assets.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => user.id),
    text: text('text').notNull(),
    rev: integer('rev').notNull().default(1),
    at: at('at').notNull(),
    /** As on a step's note: the agent that wrote it on the person's word. */
    agentId: uuid('agent_id').references(() => agents.id),
    quote: text('quote'),
  },
  (table) => [
    uniqueIndex('asset_notes_asset_user_key').on(table.assetId, table.userId),
    check('asset_notes_quote_check', sql`${table.quote} is null or ${table.agentId} is not null`),
  ],
);

/** A decision. Without a project it is the workspace's. */
export const decisions = pgTable(
  'decisions',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    projectId: uuid('project_id').references(() => projects.id),
    title: text('title').notNull(),
    words: text('words').notNull(),
    decidedByKind: text('decided_by_kind').$type<RefKind>(),
    decidedById: uuid('decided_by_id'),
    decidedOn: date('decided_on', { mode: 'string' }),
    status: text('status').$type<DecisionStatus>().notNull(),
    statusByKind: text('status_by_kind').$type<PrincipalKind>(),
    statusById: uuid('status_by_id'),
    statusAt: at('status_at'),
    /**
     * The person on whose word an agent set the status. Set only
     * together with an agent's `status_by`, and cleared when a person sets the status.
     */
    statusOnWordOfId: uuid('status_on_word_of_id'),
    /** What that person said, as the agent quoted it. Only beside `status_on_word_of_id`. */
    statusQuote: text('status_quote'),
    context: text('context'),
    source: jsonb('source').$type<{ kind: string; ref: string | null; note: string | null }>(),
    supersedesId: uuid('supersedes_id'),
    replacedById: uuid('replaced_by_id'),
    tags: text('tags')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    recordedByKind: text('recorded_by_kind').$type<PrincipalKind>().notNull(),
    recordedById: uuid('recorded_by_id').notNull(),
    textBy: text('text_by').$type<AuthorMarker>().notNull(),
    rev: integer('rev').notNull().default(1),
    ...audit(),
  },
  (table) => [
    index('decisions_workspace_idx').on(table.workspaceId, table.createdAt.desc()),
    check(
      'decisions_status_check',
      sql`${table.status} in ('proposed', 'accepted', 'rejected', 'parked', 'done')`,
    ),
    check(
      'decisions_text_by_check',
      sql`${table.textBy} in ('user', 'outside', 'agent', 'system')`,
    ),
    // R15: a status on a person's word is an agent's, and a quote goes with that word only.
    check(
      'decisions_on_word_of_check',
      sql`${table.statusOnWordOfId} is null or ${table.statusByKind} = 'agent'`,
    ),
    check(
      'decisions_status_quote_check',
      sql`${table.statusQuote} is null or ${table.statusOnWordOfId} is not null`,
    ),
  ],
);

// --- The assistant ---------------------------------------------------------------------

/**
 * A workspace's settings for the assistant. One row per workspace, made the
 * first time someone saves the page; a workspace without one has the assistant off.
 * `api_key` holds the key sealed with the secrets key, bound to this row, the provider
 * and the base URL (`apps/server/src/secrets`), never the key itself.
 */
export const assistantSettings = pgTable(
  'assistant_settings',
  {
    workspaceId: uuid('workspace_id')
      .primaryKey()
      .references(() => workspaces.id),
    source: text('source').$type<AssistantSource>().notNull().default('install'),
    provider: text('provider').$type<AssistantProvider>(),
    baseUrl: text('base_url'),
    model: text('model'),
    apiKey: text('api_key'),
    onForHost: text('on_for_host'),
    dailyCap: integer('daily_cap').notNull().default(100),
    ...audit(),
  },
  (table) => [
    check('assistant_settings_source_check', sql`${table.source} in ('install', 'own')`),
    check(
      'assistant_settings_provider_check',
      sql`${table.provider} is null or ${table.provider} in ('anthropic', 'openai-compatible')`,
    ),
    check('assistant_settings_daily_cap_check', sql`${table.dailyCap} between 1 and 10000`),
  ],
);

/**
 * One assistant call that was started. Written as `running` when the call
 * starts and completed when it ends, with its `assistant.called` event. It never holds
 * the prompt, the answer or the provider's words. It is what the cap counts.
 */
export const assistantCalls = pgTable(
  'assistant_calls',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    feature: text('feature').$type<AssistantFeature>().notNull(),
    subjectType: text('subject_type').$type<AssistantSubjectType>().notNull(),
    subjectId: uuid('subject_id').notNull(),
    locale: text('locale'),
    provider: text('provider').$type<AssistantProvider>().notNull(),
    host: text('host').notNull(),
    model: text('model').notNull(),
    /** True when the call used the install's default, which has one count for the install. */
    viaInstall: boolean('via_install').notNull(),
    startedBy: uuid('started_by')
      .notNull()
      .references(() => user.id),
    startedAt: at('started_at').notNull(),
    endedAt: at('ended_at'),
    outcome: text('outcome').$type<AssistantOutcome>().notNull(),
    inputTokens: integer('input_tokens'),
    outputTokens: integer('output_tokens'),
    truncated: boolean('truncated').notNull().default(false),
    inputCut: boolean('input_cut').notNull().default(false),
    /** True when some text of the answer reached the page; only such a call can mark a save. */
    textReturned: boolean('text_returned').notNull().default(false),
    /** When a save named this call and got the draft mark. A call marks at most one save. */
    markedAt: at('marked_at'),
  },
  (table) => [
    index('assistant_calls_workspace_started_idx').on(table.workspaceId, table.startedAt),
    index('assistant_calls_running_idx')
      .on(table.startedAt)
      .where(sql`${table.outcome} = 'running'`),
    check(
      'assistant_calls_outcome_check',
      sql`${table.outcome} in ('running', 'ok', 'stopped', 'refused', 'timed_out', 'interrupted')`,
    ),
    check(
      'assistant_calls_ended_check',
      sql`(${table.outcome} = 'running') = (${table.endedAt} is null)`,
    ),
  ],
);

/**
 * The calls made with the install's default on one day, by the server's date, for all
 * workspaces together. One row a day; a call takes its place under the row's lock.
 * It belongs to no workspace, because the install's limit is one count for all of them.
 */
export const assistantInstallUsage = pgTable(
  'assistant_install_usage',
  {
    day: date('day', { mode: 'string' }).primaryKey(),
    calls: integer('calls').notNull(),
  },
  (table) => [check('assistant_install_usage_calls_check', sql`${table.calls} >= 0`)],
);

/**
 * A listing, defined in the product's repository and synced. Everything
 * of it comes from its file except the done marks of its rows. A listing whose file left
 * the repository is kept and marked removed.
 */
export const listings = pgTable(
  'listings',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    key: text('key').notNull(),
    title: text('title').notNull(),
    store: text('store').$type<ListingStore>().notNull(),
    intro: text('intro'),
    groups: jsonb('groups').$type<{ title: string; intro: string | null }[]>().notNull(),
    sourceFile: text('source_file').notNull(),
    removedAt: at('removed_at'),
    ...audit(),
  },
  (table) => [
    uniqueIndex('listings_project_key_lower_key').on(table.projectId, sql`lower(${table.key})`),
    uniqueIndex('listings_workspace_id_id_key').on(table.workspaceId, table.id),
    foreignKey({
      name: 'listings_workspace_project_fk',
      columns: [table.workspaceId, table.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }),
    check(
      'listings_store_check',
      sql`${table.store} in ('appstore', 'play', 'chrome', 'firefox', 'social', 'other')`,
    ),
  ],
);

/**
 * A row of a listing. Everything but `done_at` and `done_by` comes from the
 * file; a row that leaves the file is deleted with its mark. `file_ids` repeats the ids
 * in `files`, so that a file is found by the row it is attached to.
 */
export const listingRows = pgTable(
  'listing_rows',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    listingId: uuid('listing_id')
      .notNull()
      .references(() => listings.id),
    key: text('key').notNull(),
    n: integer('n').notNull(),
    groupTitle: text('group_title').notNull(),
    label: text('label').notNull(),
    value: text('value').notNull(),
    limit: integer('limit'),
    locale: text('locale'),
    where: text('where'),
    do: text('do'),
    when: text('when'),
    link: text('link'),
    note: text('note'),
    files: jsonb('files').$type<{ path: string; fileId: string | null }[]>().notNull(),
    fileIds: uuid('file_ids')
      .array()
      .notNull()
      .default(sql`ARRAY[]::uuid[]`),
    doneAt: at('done_at'),
    doneByKind: text('done_by_kind').$type<PrincipalKind>(),
    doneById: uuid('done_by_id'),
    /** The agent that ticked it on the word of the person in `done_by`. */
    doneAgentId: uuid('done_agent_id').references(() => agents.id),
    doneQuote: text('done_quote'),
  },
  (table) => [
    uniqueIndex('listing_rows_listing_key_lower_key').on(table.listingId, sql`lower(${table.key})`),
    index('listing_rows_listing_idx').on(table.listingId, table.n),
    // A file is found by the rows it is attached to, in its own workspace.
    index('listing_rows_file_ids_idx').using('gin', table.fileIds),
    // Tenancy: a row is in its listing's workspace.
    foreignKey({
      name: 'listing_rows_workspace_listing_fk',
      columns: [table.workspaceId, table.listingId],
      foreignColumns: [listings.workspaceId, listings.id],
    }),
    // A row is marked done by someone, or not at all.
    check(
      'listing_rows_done_check',
      sql`(${table.doneAt} is null) = (${table.doneById} is null) and (${table.doneAt} is null) = (${table.doneByKind} is null)`,
    ),
    check(
      'listing_rows_done_agent_check',
      sql`${table.doneAgentId} is null or ${table.doneByKind} = 'user'`,
    ),
    check(
      'listing_rows_done_quote_check',
      sql`${table.doneQuote} is null or ${table.doneAgentId} is not null`,
    ),
  ],
);

/**
 * One configured use of a connector. `secrets` holds the install's secrets
 * sealed together with the secrets key, bound to this row and its connector
 * (`apps/server/src/secrets`); `secret_names` says which are set, and a read gives nothing
 * else of them. `name` is unique among the installs of one connector in a project, or in
 * the workspace for an install with no project. Every project has one `manual` install,
 * and the workspace one, made with them.
 */
export const connectorInstalls = pgTable(
  'connector_installs',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    projectId: uuid('project_id').references(() => projects.id),
    connector: text('connector').notNull(),
    name: text('name').notNull(),
    settings: jsonb('settings').$type<Record<string, string>>().notNull(),
    secrets: text('secrets'),
    secretNames: text('secret_names')
      .array()
      .notNull()
      .default(sql`ARRAY[]::text[]`),
    schedule: text('schedule').$type<'hourly' | 'daily' | 'none'>().notNull(),
    state: jsonb('state'),
    lastRunAt: at('last_run_at'),
    lastOkAt: at('last_ok_at'),
    lastError: text('last_error'),
    disabledAt: at('disabled_at'),
    ...audit(),
  },
  (table) => [
    uniqueIndex('connector_installs_project_name_key')
      .on(table.projectId, table.connector, sql`lower(${table.name})`)
      .where(sql`${table.projectId} is not null`),
    uniqueIndex('connector_installs_workspace_name_key')
      .on(table.workspaceId, table.connector, sql`lower(${table.name})`)
      .where(sql`${table.projectId} is null`),
    index('connector_installs_workspace_idx').on(table.workspaceId),
    // What a Change's install is checked against.
    uniqueIndex('connector_installs_workspace_id_id_key').on(table.workspaceId, table.id),
    // A project has at most one outbound webhook that is not disabled.
    uniqueIndex('connector_installs_one_publisher_key')
      .on(table.projectId)
      .where(sql`${table.connector} = 'webhook-publisher' and ${table.disabledAt} is null`),
    // Tenancy: an install with a project is in that project's workspace.
    foreignKey({
      name: 'connector_installs_workspace_project_fk',
      columns: [table.workspaceId, table.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }),
    check(
      'connector_installs_schedule_check',
      sql`${table.schedule} in ('hourly', 'daily', 'none')`,
    ),
  ],
);

// --- Planning -------------------------------------------------------------------------

/**
 * A milestone: a named date of a project. Removing one sets `removed_at`; a
 * removed milestone's key and name may be used again.
 */
export const milestones = pgTable(
  'milestones',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    key: text('key').notNull(),
    name: text('name').notNull(),
    on: date('on', { mode: 'string' }).notNull(),
    description: text('description'),
    removedAt: at('removed_at'),
    ...audit(),
  },
  // Typed, so that the keys between tables that name each other do not make a cycle of
  // inferred types.
  (table): PgTableExtraConfigValue[] => [
    uniqueIndex('milestones_project_key_key')
      .on(table.projectId, table.key)
      .where(sql`${table.removedAt} is null`),
    uniqueIndex('milestones_project_name_lower_key')
      .on(table.projectId, sql`lower(${table.name})`)
      .where(sql`${table.removedAt} is null`),
    // What a card's, a gate's and a build's milestone are checked against.
    uniqueIndex('milestones_workspace_project_id_key').on(
      table.workspaceId,
      table.projectId,
      table.id,
    ),
    foreignKey({
      name: 'milestones_workspace_project_fk',
      columns: [table.workspaceId, table.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }),
    check('milestones_key_check', sql`${table.key} ~ '^[a-z0-9]+(-[a-z0-9]+)*$'`),
    // The limits of a milestone, as the protocol checks them (0016).
    check('milestones_key_length_check', sql`char_length(${table.key}) between 2 and 40`),
    check('milestones_name_length_check', sql`char_length(${table.name}) between 1 and 80`),
    check(
      'milestones_description_length_check',
      sql`${table.description} is null or char_length(${table.description}) <= 2000`,
    ),
  ],
);

/**
 * An epic: a bigger idea of a project that its cards serve.
 * Removing one sets `removed_at` and takes it off its cards; its key and name may then be
 * used again. `proposed_by` is set for an epic an agent (or a person) proposed.
 */
export const epics = pgTable(
  'epics',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    key: text('key').notNull(),
    name: text('name').notNull(),
    why: text('why'),
    doneWhen: text('done_when'),
    milestoneId: uuid('milestone_id'),
    state: text('state').$type<EpicState>().notNull(),
    proposedByKind: text('proposed_by_kind').$type<RefKind>(),
    proposedById: uuid('proposed_by_id'),
    textBy: text('text_by').$type<'user' | 'agent'>().notNull(),
    removedAt: at('removed_at'),
    ...audit(),
  },
  (table): PgTableExtraConfigValue[] => [
    uniqueIndex('epics_project_key_key')
      .on(table.projectId, table.key)
      .where(sql`${table.removedAt} is null`),
    uniqueIndex('epics_project_name_lower_key')
      .on(table.projectId, sql`lower(${table.name})`)
      .where(sql`${table.removedAt} is null`),
    // What a card's epic is checked against.
    uniqueIndex('epics_workspace_project_id_key').on(table.workspaceId, table.projectId, table.id),
    foreignKey({
      name: 'epics_workspace_project_fk',
      columns: [table.workspaceId, table.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }),
    // Its target milestone is of its own project.
    foreignKey({
      name: 'epics_project_milestone_fk',
      columns: [table.workspaceId, table.projectId, table.milestoneId],
      foreignColumns: [milestones.workspaceId, milestones.projectId, milestones.id],
    }),
    check(
      'epics_key_check',
      sql`${table.key} ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and ${table.key} <> 'none'`,
    ),
    check('epics_key_length_check', sql`char_length(${table.key}) between 2 and 40`),
    check('epics_name_length_check', sql`char_length(${table.name}) between 1 and 80`),
    check('epics_why_length_check', sql`${table.why} is null or char_length(${table.why}) <= 2000`),
    check(
      'epics_done_when_length_check',
      sql`${table.doneWhen} is null or char_length(${table.doneWhen}) <= 2000`,
    ),
    check('epics_state_check', sql`${table.state} in ('proposed', 'open', 'done', 'dropped')`),
    check('epics_text_by_check', sql`${table.textBy} in ('user', 'agent')`),
    check(
      'epics_proposed_by_check',
      sql`(${table.proposedByKind} is null and ${table.proposedById} is null) or (${table.proposedByKind} in ('user', 'agent') and ${table.proposedById} is not null)`,
    ),
    check('epics_created_by_kind_check', sql`${table.createdByKind} in (${principalKindList})`),
    check('epics_updated_by_kind_check', sql`${table.updatedByKind} in (${principalKindList})`),
  ],
);

/** A label of a project. A card holds label ids in `label_ids`. */
export const labels = pgTable(
  'labels',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    name: text('name').notNull(),
    colour: text('colour').$type<LabelColour>().notNull(),
    removedAt: at('removed_at'),
    ...audit(),
  },
  (table) => [
    uniqueIndex('labels_project_name_lower_key')
      .on(table.projectId, sql`lower(${table.name})`)
      .where(sql`${table.removedAt} is null`),
    uniqueIndex('labels_workspace_project_id_key').on(table.workspaceId, table.projectId, table.id),
    foreignKey({
      name: 'labels_workspace_project_fk',
      columns: [table.workspaceId, table.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }),
    check(
      'labels_colour_check',
      sql`${table.colour} in ('blue', 'violet', 'pink', 'green', 'plum', 'slate')`,
    ),
    check('labels_name_length_check', sql`char_length(${table.name}) between 1 and 40`),
  ],
);

/**
 * One item of a card's checklist. Removing an item deletes its row; its event
 * keeps its text. `done_by` and `done_at` are set by the server when it is ticked.
 */
export const checklistItems = pgTable(
  'checklist_items',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    cardId: uuid('card_id')
      .notNull()
      .references(() => cards.id),
    text: text('text').notNull(),
    rank: text('rank').notNull(),
    done: boolean('done').notNull().default(false),
    doneByKind: text('done_by_kind').$type<RefKind>(),
    doneById: uuid('done_by_id'),
    doneAt: at('done_at'),
    textBy: text('text_by').$type<AuthorMarker>().notNull(),
    ...audit(),
  },
  (table) => [
    index('checklist_items_card_idx').on(table.cardId),
    foreignKey({
      name: 'checklist_items_workspace_card_fk',
      columns: [table.workspaceId, table.cardId],
      foreignColumns: [cards.workspaceId, cards.id],
    }),
    check(
      'checklist_items_done_check',
      sql`(${table.done} and ${table.doneAt} is not null and ${table.doneById} is not null) or (not ${table.done} and ${table.doneAt} is null and ${table.doneById} is null)`,
    ),
    check('checklist_items_rank_check', sql`${table.rank} ~ '^[0-9A-Za-z]*[1-9A-Za-z]$'`),
    check(
      'checklist_items_text_by_check',
      sql`${table.textBy} in ('user', 'outside', 'agent', 'system')`,
    ),
    // R82: an item is ticked by a person or an agent (0016).
    check(
      'checklist_items_done_by_kind_check',
      sql`${table.doneByKind} is null or ${table.doneByKind} in ('user', 'agent')`,
    ),
    check('checklist_items_text_length_check', sql`char_length(${table.text}) between 1 and 200`),
  ],
);

/**
 * A saved view of the Board. One that is not shared is its owner's view state
 * and appends no event.
 */
export const savedViews = pgTable(
  'saved_views',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    ownerUserId: uuid('owner_user_id')
      .notNull()
      .references(() => user.id),
    name: text('name').notNull(),
    shared: boolean('shared').notNull().default(false),
    view: text('view').$type<BoardView>().notNull(),
    query: jsonb('query').$type<ViewQuery>().notNull(),
    ...audit(),
  },
  (table) => [
    uniqueIndex('saved_views_owner_name_lower_key').on(
      table.projectId,
      table.ownerUserId,
      sql`lower(${table.name})`,
    ),
    foreignKey({
      name: 'saved_views_workspace_project_fk',
      columns: [table.workspaceId, table.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }),
    check(
      'saved_views_view_check',
      sql`${table.view} in ('lanes', 'calendar', 'timeline', 'gantt')`,
    ),
    check('saved_views_name_length_check', sql`char_length(${table.name}) between 1 and 60`),
  ],
);

/** The template of a recurrence rule, written by a person. */
export interface RecurrenceTemplateValue {
  title: string;
  body: string;
  owner: { kind: RefKind; id: string } | null;
  priority: CardPriority;
  area: string | null;
  labelIds: string[];
  milestoneId: string | null;
  checklist: string[];
}

/** A recurrence rule: a card template with a rule of dates. */
export const recurrenceRules = pgTable(
  'recurrence_rules',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    template: jsonb('template').$type<RecurrenceTemplateValue>().notNull(),
    every: integer('every').notNull(),
    unit: text('unit').$type<RecurrenceUnit>().notNull(),
    weekdays: integer('weekdays')
      .array()
      .notNull()
      .default(sql`'{}'::integer[]`),
    monthDay: integer('month_day'),
    startsOn: date('starts_on', { mode: 'string' }).notNull(),
    dueAfterDays: integer('due_after_days').notNull().default(0),
    nextOn: date('next_on', { mode: 'string' }),
    lastCardId: uuid('last_card_id'),
    pausedAt: at('paused_at'),
    removedAt: at('removed_at'),
    textBy: text('text_by').$type<'user' | 'outside'>().notNull(),
    ...audit(),
  },
  // Typed, so that the keys between tables that name each other do not make a cycle of
  // inferred types.
  (table): PgTableExtraConfigValue[] => [
    uniqueIndex('recurrence_rules_workspace_project_id_key').on(
      table.workspaceId,
      table.projectId,
      table.id,
    ),
    index('recurrence_rules_live_idx')
      .on(table.workspaceId)
      .where(sql`${table.removedAt} is null and ${table.pausedAt} is null`),
    foreignKey({
      name: 'recurrence_rules_workspace_project_fk',
      columns: [table.workspaceId, table.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }),
    // The card a rule made last is a card of its project (0016).
    foreignKey({
      name: 'recurrence_rules_last_card_fk',
      columns: [table.workspaceId, table.projectId, table.lastCardId],
      foreignColumns: [cards.workspaceId, cards.projectId, cards.id],
    }),
    check('recurrence_rules_unit_check', sql`${table.unit} in ('day', 'week', 'month')`),
    check(
      'recurrence_rules_month_day_check',
      sql`${table.monthDay} is null or ${table.monthDay} between 1 and 31`,
    ),
    // ISO weekdays: Monday is 1 and Sunday 7.
    check(
      'recurrence_rules_weekdays_check',
      sql`${table.weekdays} <@ array[1, 2, 3, 4, 5, 6, 7]::integer[]`,
    ),
    check(
      'recurrence_rules_every_check',
      sql`(${table.unit} = 'day' and ${table.every} between 1 and 365) or (${table.unit} = 'week' and ${table.every} between 1 and 52) or (${table.unit} = 'month' and ${table.every} between 1 and 12)`,
    ),
    check('recurrence_rules_due_after_check', sql`${table.dueAfterDays} between 0 and 365`),
    // R78: a rule is written by a person, so its text is never an agent's or the system's.
    check('recurrence_rules_text_by_check', sql`${table.textBy} in ('user', 'outside')`),
  ],
);

/** Minutes a person worked on a card on one day. People only. */
export const timeEntries = pgTable(
  'time_entries',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    cardId: uuid('card_id').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => user.id),
    on: date('on', { mode: 'string' }).notNull(),
    minutes: integer('minutes').notNull(),
    note: text('note'),
    ...audit(),
  },
  (table) => [
    index('time_entries_card_idx').on(table.cardId),
    index('time_entries_project_on_idx').on(table.projectId, table.on),
    foreignKey({
      name: 'time_entries_project_card_fk',
      columns: [table.workspaceId, table.projectId, table.cardId],
      foreignColumns: [cards.workspaceId, cards.projectId, cards.id],
    }),
    check('time_entries_minutes_check', sql`${table.minutes} between 1 and 1440`),
    check(
      'time_entries_note_length_check',
      sql`${table.note} is null or char_length(${table.note}) <= 200`,
    ),
    // R76: an entry is a person's, written by a person.
    check('time_entries_created_by_kind_check', sql`${table.createdByKind} = 'user'`),
  ],
);

/**
 * The post queue. `status` changes only as the table of allowed changes
 * allows, which the service checks with `core.postMoveTarget`. An approval is always a
 * person's, and `approved` always carries one; a change of a field that is sent, or
 * of `manual`, clears it. `rev` goes up on every edit through `PATCH /posts/:id`.
 */
export const posts = pgTable(
  'posts',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    projectId: uuid('project_id').notNull(),
    /** Its key holds the asset in the post's own project (migration 0018). */
    assetId: uuid('asset_id'),
    title: text('title'),
    channel: text('channel').notNull(),
    text: text('text').notNull(),
    thread: text('thread').array(),
    poll: text('poll').array(),
    fileIds: uuid('file_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    scheduledAt: at('scheduled_at'),
    plannedAt: date('planned_at', { mode: 'string' }),
    plannedNote: text('planned_note'),
    manual: boolean('manual').notNull().default(false),
    how: text('how'),
    link: text('link'),
    status: text('status').$type<PostStatus>().notNull(),
    approvedByKind: text('approved_by_kind').$type<'user'>(),
    approvedById: uuid('approved_by_id').references(() => user.id),
    approvedAt: at('approved_at'),
    /**
     * The agent that approved it on the word of the person in `approved_by`, with
     * posts:approve, and the words it quoted. The approval stays
     * that person's, so the job checks their role as for any approval.
     */
    approvedAgentId: uuid('approved_agent_id').references(() => agents.id),
    approvedQuote: text('approved_quote'),
    /**
     * The status a person's Mark posted took the post from, `approved` or `failed`, so that
     * its Undo puts that status back. Null otherwise.
     */
    postedFrom: text('posted_from').$type<'approved' | 'failed'>(),
    /**
     * When it was sent: the job's webhook took it, or a person pressed Mark posted. Set
     * exactly while `status` is `posted`; a post's results count from it.
     */
    postedAt: at('posted_at'),
    /**
     * Its own link on the network, given with Mark posted or later; social connectors match
     * their figures to it. Only while `posted`.
     */
    postedUrl: text('posted_url'),
    result: jsonb('result').$type<{ url?: string; id?: string }>(),
    error: text('error'),
    /**
     * What the webhook's receiver said when it refused the post: at most 300 characters of
     * its answer, cleaned, kept beside Turnkeel's own sentence in `error`.
     * Outside text: read as text, never followed or drawn as markup.
     */
    receiverSaid: text('receiver_said'),
    source: jsonb('source').$type<{ kind: string; ref: string }>(),
    textBy: text('text_by').$type<AuthorMarker>().notNull(),
    textDraft: text('text_draft').$type<DraftMark>(),
    /** A name for posts that belong together, for filtering and grouping; not sent. */
    campaign: text('campaign'),
    rev: integer('rev').notNull().default(1),
    ...audit(),
  },
  (table) => [
    index('posts_project_idx').on(table.projectId),
    // What the publishing job reads every minute: the approved posts, by their time.
    index('posts_status_scheduled_idx').on(table.status, table.scheduledAt),
    index('posts_file_ids_idx').using('gin', table.fileIds),
    // The target of a Signal's key to its post, so the post is in the Signal's own project.
    uniqueIndex('posts_workspace_project_id_key').on(table.workspaceId, table.projectId, table.id),
    foreignKey({
      name: 'posts_workspace_project_fk',
      columns: [table.workspaceId, table.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }),
    // The asset a post goes with is in the post's own workspace and project.
    foreignKey({
      name: 'posts_project_asset_fk',
      columns: [table.workspaceId, table.projectId, table.assetId],
      foreignColumns: [assets.workspaceId, assets.projectId, assets.id],
    }),
    check(
      'posts_status_check',
      sql`${table.status} in ('draft', 'needs_ok', 'approved', 'sending', 'posted', 'skipped', 'failed')`,
    ),
    check('posts_text_by_check', sql`${table.textBy} in ('user', 'outside', 'agent', 'system')`),
    // The link on the network is a posted post's, and one address long at most.
    check(
      'posts_posted_url_check',
      sql`${table.postedUrl} is null or (${table.status} = 'posted' and char_length(${table.postedUrl}) <= 2000)`,
    ),
    check(
      'posts_text_draft_check',
      sql`${table.textDraft} is null or ${table.textDraft} = 'assistant'`,
    ),
    // R17: an approval is a person's; `approved` and `sending` always carry one.
    check(
      'posts_approved_by_check',
      sql`(${table.approvedByKind} is null and ${table.approvedById} is null and ${table.approvedAt} is null) or (${table.approvedByKind} = 'user' and ${table.approvedById} is not null and ${table.approvedAt} is not null)`,
    ),
    check(
      'posts_approval_check',
      sql`${table.status} not in ('approved', 'sending') or ${table.approvedById} is not null`,
    ),
    check(
      'posts_approved_agent_check',
      sql`${table.approvedAgentId} is null or ${table.approvedById} is not null`,
    ),
    check(
      'posts_approved_quote_check',
      sql`${table.approvedQuote} is null or ${table.approvedAgentId} is not null`,
    ),
    check('posts_rev_check', sql`${table.rev} >= 1`),
    // A post has a thread or a poll, not both.
    check('posts_thread_or_poll_check', sql`${table.thread} is null or ${table.poll} is null`),
    check(
      'posts_posted_from_check',
      sql`${table.postedFrom} is null or (${table.status} = 'posted' and ${table.postedFrom} in ('approved', 'failed'))`,
    ),
    // The limits of a post, which the protocol checks first.
    check(
      'posts_lengths_check',
      sql`(${table.title} is null or char_length(${table.title}) <= 140) and char_length(${table.channel}) <= 60 and char_length(${table.text}) <= 10000 and (${table.plannedNote} is null or char_length(${table.plannedNote}) <= 80) and (${table.how} is null or char_length(${table.how}) <= 4000) and (${table.link} is null or char_length(${table.link}) <= 2000)`,
    ),
    check(
      'posts_parts_check',
      sql`(${table.thread} is null or cardinality(${table.thread}) between 1 and 25) and (${table.poll} is null or cardinality(${table.poll}) between 2 and 10) and cardinality(${table.fileIds}) <= 10`,
    ),
    // A post has a time it was sent exactly while it is posted.
    check(
      'posts_posted_at_check',
      sql`(${table.status} = 'posted') = (${table.postedAt} is not null)`,
    ),
    // What the receiver said goes with a failure, and is short.
    check(
      'posts_receiver_said_check',
      sql`${table.receiverSaid} is null or (${table.error} is not null and char_length(${table.receiverSaid}) between 1 and 300)`,
    ),
    // A campaign is one line of at most 60 characters.
    check(
      'posts_campaign_check',
      sql`${table.campaign} is null or char_length(${table.campaign}) between 1 and 60`,
    ),
  ],
);

/**
 * The suggestions of Posts a person put away with Not now, each until a
 * time. One person's view state: writing it appends no event. A suggestion is named
 * by its key (`release:<id>`, `build:<id>`, `channel:<name>`, `post:<id>`).
 */
export const postSuggestionsHidden = pgTable(
  'post_suggestions_hidden',
  {
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    projectId: uuid('project_id').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => user.id),
    key: text('key').notNull(),
    hiddenUntil: at('hidden_until').notNull(),
  },
  (table) => [
    primaryKey({
      name: 'post_suggestions_hidden_pkey',
      columns: [table.projectId, table.userId, table.key],
    }),
    foreignKey({
      name: 'post_suggestions_hidden_workspace_project_fk',
      columns: [table.workspaceId, table.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }),
    check('post_suggestions_hidden_key_check', sql`char_length(${table.key}) between 3 and 70`),
  ],
);

/**
 * When a person last finished a visit to the Review view of a project (ReviewSeen). One
 * person's view state: writing it appends no event.
 */
export const reviewSeen = pgTable(
  'review_seen',
  {
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    projectId: uuid('project_id').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => user.id),
    seenAt: at('seen_at').notNull(),
  },
  (table) => [
    primaryKey({ name: 'review_seen_pkey', columns: [table.projectId, table.userId] }),
    foreignKey({
      name: 'review_seen_workspace_project_fk',
      columns: [table.workspaceId, table.projectId],
      foreignColumns: [projects.workspaceId, projects.id],
    }),
  ],
);

/** A run of a routine: made by the job, started and finished by its agent. */
export const routineRuns = pgTable(
  'routine_runs',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    projectId: uuid('project_id').notNull(),
    routineId: uuid('routine_id').notNull(),
    agentId: uuid('agent_id')
      .notNull()
      .references(() => agents.id),
    /** `slot:<day>` or `event:<event id>`: one run a slot or an event. */
    triggerKey: text('trigger_key').notNull(),
    /**
     * The task as it was when the run was made, and who had set it then: what the run's agent
     * is given, whatever the routine's task or agent became since.
     */
    task: text('task').notNull(),
    taskById: uuid('task_by_id')
      .notNull()
      .references(() => user.id),
    taskAt: at('task_at').notNull(),
    cause: jsonb('cause').$type<RoutineRunCause>().notNull(),
    state: text('state').$type<RoutineRunState>().notNull(),
    startedAt: at('started_at'),
    endedAt: at('ended_at'),
    result: text('result'),
    items: jsonb('items')
      .$type<RoutineRunItem[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    seenAt: at('seen_at'),
    seenById: uuid('seen_by_id').references(() => user.id),
    ...audit(),
  },
  (table) => [
    uniqueIndex('routine_runs_trigger_key').on(table.routineId, table.triggerKey),
    foreignKey({
      name: 'routine_runs_workspace_project_routine_fk',
      columns: [table.workspaceId, table.projectId, table.routineId],
      foreignColumns: [routines.workspaceId, routines.projectId, routines.id],
    }),
    index('routine_runs_routine_idx').on(table.routineId, table.createdAt),
    index('routine_runs_open_idx')
      .on(table.workspaceId, table.agentId)
      .where(sql`${table.state} in ('waiting', 'running')`),
    index('routine_runs_unseen_idx')
      .on(table.workspaceId, table.projectId)
      .where(sql`${table.seenAt} is null and ${table.state} in ('done', 'failed', 'missed')`),
    check(
      'routine_runs_state_check',
      sql`${table.state} in ('waiting', 'running', 'done', 'failed', 'missed', 'cancelled')`,
    ),
    check(
      'routine_runs_result_check',
      sql`${table.result} is null or char_length(${table.result}) between 1 and 2000`,
    ),
    check('routine_runs_items_check', sql`jsonb_typeof(${table.items}) = 'array'`),
    check('routine_runs_task_check', sql`char_length(${table.task}) between 1 and 4000`),
    check(
      'routine_runs_started_check',
      sql`(${table.state} = 'waiting') = (${table.startedAt} is null) or ${table.state} in ('missed', 'cancelled')`,
    ),
    check(
      'routine_runs_ended_check',
      sql`(${table.state} in ('waiting', 'running')) = (${table.endedAt} is null)`,
    ),
    // Only the agent of the run gives it a result, and only once it is done or failed.
    check(
      'routine_runs_result_state_check',
      sql`${table.result} is null or ${table.state} in ('done', 'failed')`,
    ),
    check(
      'routine_runs_seen_check',
      sql`(${table.seenAt} is null) = (${table.seenById} is null) and (${table.seenAt} is null or ${table.state} in ('done', 'failed', 'missed'))`,
    ),
  ],
);
