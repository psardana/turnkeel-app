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
import webhookPublisher from '@turnkeel/connector-webhook-publisher';
import type { ConnectorInfo } from '@turnkeel/protocol';
import {
  AddressRefusedError,
  LookupFailedError,
  checkedAddresses,
  systemResolver,
  createHostClient,
  type HostClient,
  type HostRequest,
  type Resolver,
} from '../assistant/address.js';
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

/** The largest answer a connector's request may read: 5 MB. A larger one stops the request. */
export const CONNECTOR_RESPONSE_MAX_BYTES = 5 * 1024 * 1024;

/** Why a connector's request was not made or not read. Its message is what the install's last error says. */
export class ConnectorFetchError extends Error {
  override readonly name = 'ConnectorFetchError';
}

/** The statuses whose answer has no body, which `Response` refuses one for. */
const noBodyStatuses = new Set([101, 103, 204, 205, 304]);

const methods = new Set<HostRequest['method']>(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD']);

/**
 * The `fetch` a connector's `ctx.fetch` calls on a running server: every request
 * goes through the assistant's address check (`assistant/address.ts`), to a public
 * address over `https` only, never to this machine, a private network or a cloud
 * metadata address, whatever the name resolves to. No redirect is followed: a 3xx
 * comes back as it is. An answer over `maxBytes` stops the request and is an error. The
 * body of a request is text.
 */
export function createConnectorFetch(
  options: { client?: HostClient; resolve?: Resolver; maxBytes?: number } = {},
): (input: string, init?: RequestInit) => Promise<Response> {
  const client =
    options.client ??
    createHostClient({
      allowance: { localAllowed: false },
      ...(options.resolve ? { resolve: options.resolve } : {}),
    });
  const maxBytes = options.maxBytes ?? CONNECTOR_RESPONSE_MAX_BYTES;
  return async (input, init = {}) => {
    let url: URL;
    try {
      url = new URL(input);
    } catch {
      throw new ConnectorFetchError('A connector asked for an address that is not a URL.');
    }
    if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') {
      throw new ConnectorFetchError('A connector reaches https addresses only.');
    }
    const method = (init.method ?? 'GET').toUpperCase() as HostRequest['method'];
    if (!methods.has(method)) {
      throw new ConnectorFetchError(`A connector cannot send a ${method} request.`);
    }
    const body = init.body;
    if (body !== undefined && body !== null && typeof body !== 'string') {
      if (!(body instanceof URLSearchParams)) {
        throw new ConnectorFetchError('A connector sends a request body as text.');
      }
    }
    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((value, name) => {
      headers[name] = value;
    });
    if (body instanceof URLSearchParams && headers['content-type'] === undefined) {
      headers['content-type'] = 'application/x-www-form-urlencoded;charset=UTF-8';
    }
    const signal = init.signal ?? new AbortController().signal;
    let response;
    try {
      response = await client.request({
        url,
        method,
        headers,
        ...(body === undefined || body === null ? {} : { body: String(body) }),
        signal,
      });
    } catch (error) {
      if (error instanceof AddressRefusedError) {
        throw new ConnectorFetchError(
          `${url.hostname} is not an address a connector may reach: only public addresses are.`,
        );
      }
      if (error instanceof LookupFailedError) {
        throw new ConnectorFetchError(`${url.hostname} could not be found.`);
      }
      throw error;
    }
    const chunks: Buffer[] = [];
    let total = 0;
    try {
      for await (const chunk of response.body) {
        total += chunk.length;
        if (total > maxBytes) {
          response.close();
          throw new ConnectorFetchError(
            `${url.hostname} answered with more than ${Math.floor(maxBytes / (1024 * 1024))} MB, which a connector does not read.`,
          );
        }
        chunks.push(chunk);
      }
    } catch (error) {
      response.close();
      throw error;
    }
    const answerHeaders = new Headers();
    for (const [name, value] of Object.entries(response.headers ?? {})) {
      if (value === undefined) continue;
      for (const one of Array.isArray(value) ? value : [value]) answerHeaders.append(name, one);
    }
    const status = response.status;
    if (status < 200 || status > 599) {
      throw new ConnectorFetchError(`${url.hostname} answered with HTTP ${status}.`);
    }
    return new Response(noBodyStatuses.has(status) ? null : Buffer.concat(chunks), {
      status,
      headers: answerHeaders,
    });
  };
}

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
