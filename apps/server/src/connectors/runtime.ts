import { connect as tlsConnect } from 'node:tls';
import appStoreConnect from '@turnkeel/connector-app-store-connect';
import {
  CONNECTION_MAX_BYTES,
  CONNECTION_TIMEOUT_MS,
  FETCH_TIMEOUT_MS,
  describeFields,
  fieldNames,
  type Connector,
  type ConnectorContext,
  type ConnectorSocket,
  type JsonValue,
} from '@turnkeel/connector-sdk';
import manual from '@turnkeel/connector-manual';
import type { ConnectorInfo } from '@turnkeel/protocol';
import type { SecretBox } from '../secrets/secrets.js';

/*
 * The connector runtime: the connectors built into
 * the server, the sealing of an install's secrets with the key of the
 * assistant's (`src/secrets`), and the context a connector runs with. The services in
 * `services/connectors.ts` run installs, store what they return and append the events; a
 * connector never touches the database and never calls a Turnkeel API.
 */

/**
 * The connectors built into the server: `manual` and `app-store-connect`, the outbound
 * webhook, `webhook-publisher`, `github` and the Inbox's `email-imap`, `app-store-reviews`
 * and `google-play-reviews`, the connectors of Money, and the social networks with
 * Geoapify and Neon.
 */
export const builtInConnectors: readonly Connector[] = [
  manual,
  appStoreConnect,
  webhookPublisher,
  github,
  emailImap,
  appStoreReviews,
  googlePlayReviews,
  // Money.
  anthropicUsage,
  appStoreSales,
  appleSearchAds,
  awsCostExplorer,
  azureCostManagement,
  cloudflare,
  digitalocean,
  gcpBilling,
  githubBilling,
  googleAds,
  googlePlaySales,
  lemonSqueezy,
  metaAds,
  netlify,
  openaiUsage,
  openrouter,
  paddle,
  postmark,
  resend,
  revenuecat,
  sentry,
  stripe,
  vercel,
  // The social networks, for Marketing's Analytics, and two more
  // usage sources of Money.
  instagram,
  threads,
  xConnector,
  youtube,
  tiktok,
  geoapify,
  neon,
];

/** The connector every project and workspace has one install of, which cannot be added or
 * removed. */
export const MANUAL_CONNECTOR = 'manual';

export interface ConnectorRuntime {
  /** The connectors this server has, by name. */
  readonly connectors: ReadonlyMap<string, Connector>;
  /** The secrets key; null on a server without `TURNKEEL_SECRETS_KEY`. */
  readonly secrets: SecretBox | null;
  /** What `ctx.fetch` calls. The real `fetch`; a test passes a stub, so nothing leaves the machine. */
  readonly fetch: (input: string, init?: RequestInit) => Promise<Response>;
  /** What `ctx.connect` calls. A test passes a fake server, so nothing leaves the machine. */
  readonly connect: ConnectorConnect;
  /** How long one request of a connector may take. */
  readonly timeoutMs: number;
  /**
   * Where a mail's receipt files are stored; without it, a run keeps none.
   * The connector never sees it: the services store what a run returned.
   */
  readonly storage: FileStorage | null;
}

export function createConnectorRuntime(input: {
  secrets: SecretBox | null;
  /** Connectors a test adds, such as one that takes webhooks. */
  extra?: readonly Connector[];
  fetch?: (input: string, init?: RequestInit) => Promise<Response>;
  connect?: ConnectorConnect;
  timeoutMs?: number;
  storage?: FileStorage | null;
}): ConnectorRuntime {
  const connectors = new Map<string, Connector>();
  for (const connector of [...builtInConnectors, ...(input.extra ?? [])]) {
    connectors.set(connector.name, connector);
  }
  return {
    connectors,
    secrets: input.secrets,
    fetch: input.fetch ?? createConnectorFetch(),
    connect: input.connect ?? createConnectorConnect(),
    timeoutMs: input.timeoutMs ?? FETCH_TIMEOUT_MS,
    storage: input.storage ?? null,
  };
}

const hostNamePattern =
  /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i;

/** What `GET /connectors` says of a connector. */
export function connectorInfo(connector: Connector): ConnectorInfo {
  return {
    name: connector.name,
    title: connector.title,
    description: connector.description,
    schedule: connector.schedule,
    settings: describeFields(connector.settings, connector.fields),
    secrets: describeFields(connector.secrets, connector.fields),
    checks: Object.keys(connector.checks ?? {}).sort(),
    webhooks: connector.webhook !== undefined && connector.verify !== undefined,
    polls: connector.poll !== undefined,
    tests: connector.test !== undefined,
    live: connector.live,
    readme: connector.readme,
    builtIn: connector.name === MANUAL_CONNECTOR,
  };
}

/** Whether a connector has secrets at all. */
export function hasSecrets(connector: Connector): boolean {
  return fieldNames(connector.secrets).length > 0;
}

/**
 * What an install's secrets are bound to (`secrets/`): its
 * workspace, its id and its connector, so a sealed value copied to another row does not
 * open there.
 */
function bindingOf(install: { workspaceId: string; id: string; connector: string }): string {
  return `connector-install:${install.workspaceId}:${install.id}:${install.connector}`;
}

/** Seals the install's secrets as one value, or null when it has none. */
export function sealSecrets(
  box: SecretBox,
  install: { workspaceId: string; id: string; connector: string },
  values: Readonly<Record<string, string>>,
): string | null {
  if (Object.keys(values).length === 0) return null;
  return box.seal(JSON.stringify(values), bindingOf(install));
}

/** Opens what `sealSecrets` made for this install. Throws `SecretUnreadableError` otherwise. */
export function openSecrets(
  box: SecretBox,
  install: { workspaceId: string; id: string; connector: string; secrets: string | null },
): Record<string, string> {
  if (install.secrets === null) return {};
  const parsed = JSON.parse(box.open(install.secrets, bindingOf(install))) as unknown;
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  return Object.fromEntries(
    Object.entries(parsed as Record<string, unknown>).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string',
    ),
  );
}

/** The context of one run. */
export function contextFor<Settings, Secrets>(
  runtime: ConnectorRuntime,
  input: {
    settings: Settings;
    secrets: Secrets;
    lastOkAt: Date | null;
    state: unknown;
    /** Stops every request of the run: the scheduled job's own signal and its time limit. */
    signal?: AbortSignal;
  },
): ConnectorContext<Settings, Secrets> {
  return {
    settings: input.settings,
    secrets: input.secrets,
    lastOkAt: input.lastOkAt,
    state: (input.state ?? null) as JsonValue | null,
    now: () => new Date(),
    connect: (target) => runtime.connect(target, input.signal ? { signal: input.signal } : {}),
    fetch: (url, init = {}) => {
      const signals = [AbortSignal.timeout(runtime.timeoutMs)];
      if (init.signal) signals.push(init.signal);
      if (input.signal) signals.push(input.signal);
      const signal = signals.length === 1 ? signals[0]! : AbortSignal.any(signals);
      return runtime.fetch(url, { ...init, signal });
    },
  };
}
