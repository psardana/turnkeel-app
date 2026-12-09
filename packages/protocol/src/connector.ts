import { z } from 'zod';
import { commonFields } from './common.js';
import { idSchema, timestampSchema } from './ids.js';

/*
 * The connector runtime: the connectors built into the server, and
 * the installs of a workspace. A read never returns a secret: an install says only which
 * of its secrets are set. Only an Owner or Admin reads or changes installs (`connector.read`,
 * `connector.manage`), and no agent token can.
 */

export const connectorScheduleValues = ['hourly', 'daily', 'none'] as const;

export type ConnectorScheduleValue = (typeof connectorScheduleValues)[number];

/** A connector's name: lower case with hyphens. One letter is a name: `x`. */
export const connectorNameSchema = z
  .string()
  .min(1)
  .max(60)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'Use lower case letters, digits and single hyphens.');

/** An install's name: how a gate file names it. */
export const installNameSchema = z
  .string()
  .min(1)
  .max(40)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'Use lower case letters, digits and single hyphens.');

/** One field of a connector's settings or secrets, as the Connectors screen draws it. */
export const connectorFieldSchema = z.strictObject({
  name: z.string(),
  label: z.string(),
  help: z.string().nullable(),
  optional: z.boolean(),
  kind: z.enum(['text', 'textarea', 'select']),
  options: z.array(z.string()).readonly(),
});

export type ConnectorField = z.infer<typeof connectorFieldSchema>;

/** A connector built into the server (`GET /connectors`). */
export const connectorInfoSchema = z.strictObject({
  name: connectorNameSchema,
  title: z.string(),
  description: z.string(),
  schedule: z.enum(connectorScheduleValues),
  settings: z.array(connectorFieldSchema),
  secrets: z.array(connectorFieldSchema),
  checks: z.array(z.string()),
  /** It takes webhooks, at `/webhooks/<install id>`. */
  webhooks: z.boolean(),
  polls: z.boolean(),
  /** It has Test connection. */
  tests: z.boolean(),
  /** Whether it has been run against a live account, or only against fixtures. */
  live: z.boolean(),
  /** Its README, as Markdown. */
  readme: z.string(),
  /** Only one install of it per project, made with the project, and it cannot be added or removed (`manual`). */
  builtIn: z.boolean(),
});

export type ConnectorInfo = z.infer<typeof connectorInfoSchema>;

export const connectorListSchema = z.strictObject({ items: z.array(connectorInfoSchema) });

export type ConnectorList = z.infer<typeof connectorListSchema>;

/** A value of a setting: text. A connector's settings are a small map of text values. */
const settingsValueSchema = z.record(z.string(), z.string().max(2000));

/** An install of a connector, as an Owner or Admin reads it. Never its secrets. */
export const connectorInstallSchema = z.strictObject({
  ...commonFields,
  /** Null for the workspace's own install. */
  projectId: idSchema.nullable(),
  connector: connectorNameSchema,
  name: installNameSchema,
  settings: settingsValueSchema,
  /** The names of the secrets that are set. Their values are never returned. */
  secretsSet: z.array(z.string()),
  schedule: z.enum(connectorScheduleValues),
  lastRunAt: timestampSchema.nullable(),
  lastOkAt: timestampSchema.nullable(),
  /** The last error in full, as the connector or the runtime said it. */
  lastError: z.string().nullable(),
  disabledAt: timestampSchema.nullable(),
  /** The path to give the vendor, for a connector that takes webhooks. */
  webhookPath: z.string().nullable(),
  /** The `manual` install of a project or of the workspace: it cannot be removed. */
  builtIn: z.boolean(),
});

export type ConnectorInstall = z.infer<typeof connectorInstallSchema>;

/** `GET /workspaces/:ws/connectors`. */
export const connectorInstallListSchema = z.strictObject({
  items: z.array(connectorInstallSchema),
  /**
   * False on a server without `TURNKEEL_SECRETS_KEY`: no connector with secrets can be
   * installed there. Local mode makes its own key, so it is true there.
   */
  canStoreSecrets: z.boolean(),
});

export type ConnectorInstallList = z.infer<typeof connectorInstallListSchema>;

/** `POST /workspaces/:ws/connectors`, under `connector.manage`. */
export const createInstallRequestSchema = z.strictObject({
  connector: connectorNameSchema,
  name: installNameSchema,
  /** A project's slug or key, or null for the workspace. */
  project: z.string().min(1).max(40).nullable(),
  settings: settingsValueSchema.default({}),
  secrets: z.record(z.string(), z.string().max(20_000)).default({}),
  schedule: z.enum(connectorScheduleValues).optional(),
});

export type CreateInstallRequest = z.infer<typeof createInstallRequestSchema>;

/**
 * `PATCH /connector-installs/:id`, under `connector.manage`. A secret given as text sets
 * or replaces it, null removes it, and one left out stays. `disabled` disables or enables
 * the install.
 */
export const updateInstallRequestSchema = z.strictObject({
  name: installNameSchema.optional(),
  settings: settingsValueSchema.optional(),
  secrets: z.record(z.string(), z.string().max(20_000).nullable()).optional(),
  schedule: z.enum(connectorScheduleValues).optional(),
  disabled: z.boolean().optional(),
});

export type UpdateInstallRequest = z.infer<typeof updateInstallRequestSchema>;

/** `POST /connector-installs/:id/run` (Run now): the install after its run, and what the run did. */
export const runInstallResponseSchema = z.strictObject({
  install: connectorInstallSchema,
  ok: z.boolean(),
  /** How many gate checks ran, and how many set a gate's state. */
  checks: z.number().int().nonnegative(),
  statesSet: z.number().int().nonnegative(),
});

export type RunInstallResponse = z.infer<typeof runInstallResponseSchema>;

export type TestInstallResponse = z.infer<typeof testInstallResponseSchema>;
