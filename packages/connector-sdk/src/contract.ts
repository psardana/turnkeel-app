import { z } from 'zod';
import { connectorSchedules, isConnectorName, type ConnectorSchedule } from './manifest.js';

/*
 * The contract a connector implements. A connector brings facts in and
 * can act on nothing inside Turnkeel: it never touches the database and never calls a
 * Turnkeel API. The server runs it, gives it `ctx`, and stores what it returns.
 */

/** A JSON value: what `state` may hold. */
export type JsonValue =
  string | number | boolean | null | readonly JsonValue[] | { readonly [key: string]: JsonValue };

/** The largest `state` an install keeps, in bytes of its JSON. */
export const STATE_MAX_BYTES = 16 * 1024;

/** How long one request of `ctx.fetch` may take before it is stopped, unless the server says otherwise. */
export const FETCH_TIMEOUT_MS = 30_000;

/** The most bytes one connection of `ctx.connect` reads before the server closes it. */
export const CONNECTION_MAX_BYTES = 25 * 1024 * 1024;

/** How long one connection of `ctx.connect` may stay open, unless the server says otherwise. */
export const CONNECTION_TIMEOUT_MS = 120_000;

/**
 * A TLS connection that `ctx.connect` opened, for a connector whose vendor speaks
 * a protocol other than HTTP, such as IMAP. What arrives is read from `data`, which ends
 * when the other side closes the connection, when the server stops it (its time or its
 * byte limit) or when `close()` is called.
 */
export interface ConnectorSocket {
  /** Sends bytes or text (UTF-8). Rejects once the connection is closed. */
  write(data: string | Uint8Array): Promise<void>;
  /** The bytes as they arrive. */
  readonly data: AsyncIterable<Uint8Array>;
  /** Closes the connection. Safe to call more than once. */
  close(): void;
}

/** What a connector is given on each run. */
export interface ConnectorContext<Settings, Secrets> {
  /** The install's settings, checked against the connector's schema. */
  readonly settings: Settings;
  /** The install's secrets, decrypted for this run only. */
  readonly secrets: Secrets;
  /** `fetch` with a timeout. The way a connector reaches a vendor that speaks HTTP. */
  readonly fetch: (input: string, init?: RequestInit) => Promise<Response>;
  /**
   * A TLS connection to a host's port, for a vendor that speaks another protocol,
   * such as IMAP. It goes through the same address check as `fetch`: public addresses only,
   * the certificate checked against the name, no plain-text connection, a time limit and a
   * byte limit (`CONNECTION_TIMEOUT_MS`, `CONNECTION_MAX_BYTES`). Absent in a context that
   * gives none, such as a test that needs none.
   */
  readonly connect?: (input: {
    readonly host: string;
    readonly port: number;
  }) => Promise<ConnectorSocket>;
  /** When the install last ran without an error, or null. */
  readonly lastOkAt: Date | null;
  /** What the connector returned as `state` on its last run, or null. */
  readonly state: JsonValue | null;
  /** The server's clock. */
  readonly now: () => Date;
}

/**
 * The kinds of a social network's figures: followers at a moment, and
 * impressions, reach, video views, profile views and engagements counted per day for an
 * account, or since it was posted for one post. Money reads none of them.
 */
export const socialSignalKinds = [
  'followers',
  'impressions',
  'reach',
  'video_views',
  'profile_views',
  'engagements',
] as const;

/**
 * A fact a connector brought in (Signal), for Money and Analytics. A
 * `quota` is the share of a limit used, in percent at a moment, with `dims.limit` naming the
 * limit and `dims.warning` set to `over` once it passes the share the install set;
 * Money reads none of it.
 */
export interface SignalOut {
  readonly kind:
    | 'cost'
    | 'revenue'
    | 'usage'
    | 'subscribers'
    | 'store_state'
    | 'ci'
    | 'review'
    | 'quota'
    | SocialSignalKind;
  readonly key: string;
  readonly from: string;
  readonly to: string;
  readonly value: number;
  readonly unit: string;
  readonly currency?: string;
  readonly dims: Readonly<Record<string, string>>;
  readonly basis: 'actual' | 'projected';
  readonly externalId: string;
  /**
   * The network's own reference of the post a social figure counts for, as
   * `networkPostRef` makes it (`x:1858…`, `youtube:dQw4…`). Only on a social
   * kind. The server names the Turnkeel post of the install's project whose link on the
   * network gives the same reference, and stores the reading without a post otherwise.
   */
  readonly postRef?: string;
}

/** Feedback from outside (InboxItem), stored in the Inbox. */
export interface InboxItemOut {
  readonly source: 'email' | 'appstore_review' | 'play_review';
  readonly externalId: string;
  readonly from?: string;
  readonly subject?: string;
  readonly text: string;
  readonly rating?: number;
  readonly locale?: string;
  readonly receivedAt: string;
  /**
   * A mail's PDF and image attachments, kept for a receipt where the install says so.
   * The server stores each as a file of the project and keeps at most
   * `INBOX_ATTACHMENTS_MAX`, each at most `INBOX_ATTACHMENT_BYTES_MAX`.
   */
  readonly attachments?: readonly AttachmentOut[];
}

/** One attachment of an inbox item: its name, its media type and its bytes. */
export interface AttachmentOut {
  readonly name: string;
  readonly mime: string;
  readonly bytes: Uint8Array;
}

/** A pull request (Change), as the `github` connector brings it in. */
export interface ChangeOut {
  readonly repo: string;
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly branch: string;
  readonly state: 'open' | 'merged' | 'closed';
  readonly mergedAt?: string;
  readonly ci?: 'passing' | 'failing' | 'running';
}

/**
 * What `poll()` and `webhook()` return. A result
 * with data and an `error` keeps the data and records the error, so one failed page does
 * not throw away the pages before it.
 */
export interface RunResult {
  readonly signals?: readonly SignalOut[];
  readonly inboxItems?: readonly InboxItemOut[];
  readonly changes?: readonly ChangeOut[];
  readonly state?: JsonValue;
  readonly error?: { readonly message: string };
  /**
   * Secrets the vendor replaced during the run, such as an access token and a refresh token
   * that a refresh gave back. Only names the connector's `secrets` declare
   * are kept; the server seals them as it seals what a person typed, and they are never in
   * `state`, a log or an event.
   */
  readonly secrets?: Readonly<Record<string, string>>;
}

/**
 * What Test connection answers: whether the credentials work, in one plain
 * sentence that never holds a secret or the vendor's own words. It may carry secrets a
 * refresh replaced, as a run's result does.
 */
export interface TestResult {
  readonly ok: boolean;
  readonly message: string;
  readonly secrets?: Readonly<Record<string, string>>;
}

/** What a named check returns. On a gate with `pass: check` the result sets its state. */
export interface CheckResult {
  readonly result: 'pass' | 'fail';
  readonly evidence: { readonly text: string; readonly url?: string };
}

/**
 * A request that arrived at `/webhooks/<install id>`: the body exactly as its bytes
 * arrived, the same body decoded as UTF-8, and the headers, in lower case. A signature is
 * checked over `rawBody`, because decoding can change bytes that are not valid UTF-8.
 */
export interface WebhookRequest {
  readonly rawBody: Uint8Array;
  readonly body: string;
  readonly headers: Readonly<Record<string, string>>;
}

/**
 * The fields of a post that a publisher sends: its id,
 * the fields that are sent, short-lived URLs for its files, who approved it and when. The
 * publishing job builds it from the post it read in the same transaction that moved the
 * post to `sending`, so it is exactly the content a person approved.
 */
export interface PostToSend {
  readonly id: string;
  readonly title: string | null;
  readonly text: string;
  readonly thread: readonly string[] | null;
  readonly poll: readonly string[] | null;
  readonly channel: string;
  readonly link: string | null;
  readonly scheduledAt: string | null;
  /** Each file with a URL that works for a short while. */
  readonly files: readonly { readonly url: string; readonly name: string; readonly mime: string }[];
  /** Always a person. */
  readonly approvedBy: { readonly kind: 'user'; readonly id: string };
  readonly approvedAt: string;
}

/** How a field of the settings or the secrets is shown in the Connectors screen. */
export interface FieldLabel {
  readonly label: string;
  /** One sentence under the field. */
  readonly help?: string;
  /** A field of several lines, such as a key file. */
  readonly multiline?: boolean;
}

type AnyObject = z.ZodObject<z.ZodRawShape>;

/** Everything a connector can have. */
export interface ConnectorDefinition<
  SettingsSchema extends AnyObject = AnyObject,
  SecretsSchema extends AnyObject = AnyObject,
> {
  /** Lower case with hyphens. How gate files and installs name the connector. */
  readonly name: string;
  readonly title: string;
  /** One sentence: what it brings in. */
  readonly description: string;
  /** Not secret. Shown and edited in the Connectors screen, never in an event. */
  readonly settings: SettingsSchema;
  /** Encrypted before they are stored; never returned by a read and never in an event. */
  readonly secrets: SecretsSchema;
  /** How the screen labels each field of the settings and the secrets, by its name. */
  readonly fields?: Readonly<Record<string, FieldLabel>>;
  /** The default schedule of an install, which the install can change. */
  readonly schedule: ConnectorSchedule;
  /**
   * Whether it has been run against a live account. False until
   * someone has; the Connectors screen says which.
   */
  readonly live: boolean;
  /** The connector's README, as Markdown text, which the Connectors screen offers. */
  readonly readme: string;
  /**
   * Test connection: one or two cheap reads that tell whether the
   * credentials and permissions work. Stores nothing but replaced secrets.
   */
  readonly test?: (
    ctx: ConnectorContext<z.infer<SettingsSchema>, z.infer<SecretsSchema>>,
  ) => Promise<TestResult>;
  /** Called on the schedule and by Run now. */
  readonly poll?: (
    ctx: ConnectorContext<z.infer<SettingsSchema>, z.infer<SecretsSchema>>,
  ) => Promise<RunResult>;
  /** Named checks that a gate with `pass: check` points at: `check: <connector>.<name>`. */
  readonly checks?: Readonly<
    Record<
      string,
      (
        ctx: ConnectorContext<z.infer<SettingsSchema>, z.infer<SecretsSchema>>,
        params: Readonly<Record<string, string>>,
      ) => Promise<CheckResult>
    >
  >;
  /**
   * Required whenever `webhook()` is there. Checks the vendor's signature, or the
   * shared secret, over the raw body and the headers.
   */
  readonly verify?: (
    request: WebhookRequest,
    secrets: z.infer<SecretsSchema>,
  ) => boolean | Promise<boolean>;
  /** Called only after `verify()` accepted the request. */
  readonly webhook?: (
    ctx: ConnectorContext<z.infer<SettingsSchema>, z.infer<SecretsSchema>>,
    request: WebhookRequest,
  ) => Promise<RunResult>;
  /** Only publishers have it, and only the publishing job calls it. */
  readonly send?: (
    ctx: ConnectorContext<z.infer<SettingsSchema>, z.infer<SecretsSchema>>,
    post: PostToSend,
  ) => Promise<{ url?: string; id?: string }>;
}

/** A connector as the server holds it: its definition, checked. */
export type Connector = ConnectorDefinition & { readonly kind: 'turnkeel-connector' };

const checkName = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** Why a definition is refused. */
export class ConnectorDefinitionError extends Error {
  override readonly name = 'ConnectorDefinitionError';
}

/**
 * Checks a connector's definition and returns it as the server takes it. A name that is
 * not lower case with hyphens, a schedule the contract does not have, a check whose name
 * is not lower case with hyphens, a `webhook()` without `verify()`, and a connector with
 * none of `poll()`, `checks`, `webhook()` and `send()` are refused.
 */
export function defineConnector<SettingsSchema extends AnyObject, SecretsSchema extends AnyObject>(
  definition: ConnectorDefinition<SettingsSchema, SecretsSchema>,
): Connector {
  if (!isConnectorName(definition.name)) {
    throw new ConnectorDefinitionError(`"${definition.name}" is not lower case with hyphens.`);
  }
  if (!(connectorSchedules as readonly string[]).includes(definition.schedule)) {
    throw new ConnectorDefinitionError(
      `${definition.name}: the schedule is hourly, daily or none.`,
    );
  }
  for (const name of Object.keys(definition.checks ?? {})) {
    if (!checkName.test(name)) {
      throw new ConnectorDefinitionError(
        `${definition.name}: the check "${name}" is not lower case with hyphens.`,
      );
    }
  }
  if (definition.webhook && !definition.verify) {
    throw new ConnectorDefinitionError(
      `${definition.name}: a connector with webhook() needs verify() (R57).`,
    );
  }
  const parts = [definition.poll, definition.webhook, definition.send].filter(Boolean).length;
  if (parts === 0 && Object.keys(definition.checks ?? {}).length === 0) {
    throw new ConnectorDefinitionError(
      `${definition.name}: a connector has one or more of poll(), checks, webhook() and send().`,
    );
  }
  return { ...(definition as unknown as ConnectorDefinition), kind: 'turnkeel-connector' };
}

/** One field of the settings or the secrets, as the Connectors screen draws it. */
export interface FieldDescriptor {
  readonly name: string;
  readonly label: string;
  readonly help: string | null;
  readonly optional: boolean;
  /** `select` for an enum, `textarea` for a field marked multiline, else `text`. */
  readonly kind: 'text' | 'textarea' | 'select';
  readonly options: readonly string[];
}

/** The fields of a settings or secrets schema, in the order of its shape. */
export function describeFields(
  schema: AnyObject,
  labels: Readonly<Record<string, FieldLabel>> = {},
): FieldDescriptor[] {
  return Object.entries(schema.shape).map(([name, field]) => {
    let inner: z.ZodType = field as z.ZodType;
    let optional = false;
    while (inner instanceof z.ZodOptional || inner instanceof z.ZodDefault) {
      optional = true;
      inner = (inner as z.ZodOptional<z.ZodType>).unwrap();
    }
    const label = labels[name];
    const options = inner instanceof z.ZodEnum ? (inner.options as string[]).map(String) : [];
    return {
      name,
      label: label?.label ?? name,
      help: label?.help ?? null,
      optional,
      kind: options.length > 0 ? 'select' : label?.multiline ? 'textarea' : 'text',
      options,
    };
  });
}

/** The names a settings or secrets schema has. */
export function fieldNames(schema: AnyObject): string[] {
  return Object.keys(schema.shape);
}

export type { ConnectorSchedule };
