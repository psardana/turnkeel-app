import type { ConnectorContext, ConnectorSocket, JsonValue } from './contract.js';

/*
 * The fixture test helper. Every connector is tested against
 * recorded or documented responses: a stub `fetch` answers from them and records each
 * request, so a test can check what the connector asked for and what it made of the
 * answer, and nothing leaves the machine.
 */

/** One answer of the stub, for the requests `match` takes. */
export interface FixtureRoute {
  /** The method, `GET` unless given. */
  readonly method?: string;
  /** Takes a request's URL: a whole URL, or a test of it. */
  readonly match: string | RegExp | ((url: URL) => boolean);
  readonly status?: number;
  /** A JSON value, sent with `content-type: application/json`, or text sent as it is. */
  readonly body?: JsonValue | string;
  readonly headers?: Readonly<Record<string, string>>;
}

/** A request the stub received. */
export interface RecordedRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string | null;
}

export interface FixtureFetch {
  readonly fetch: (input: string, init?: RequestInit) => Promise<Response>;
  /** Every request, in order. */
  readonly requests: RecordedRequest[];
}

/**
 * A `fetch` that answers from `routes`, the first that matches, and refuses any request
 * that none matches with an error, so a connector cannot reach a real host in a test.
 */
export function fixtureFetch(routes: readonly FixtureRoute[]): FixtureFetch {
  const requests: RecordedRequest[] = [];
  const fetch = (input: string, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(input);
    const method = (init.method ?? 'GET').toUpperCase();
    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((value, name) => {
      headers[name] = value;
    });
    requests.push({
      method,
      url: url.toString(),
      headers,
      body: typeof init.body === 'string' ? init.body : null,
    });
    const route = routes.find((candidate) => {
      if ((candidate.method ?? 'GET').toUpperCase() !== method) return false;
      const { match } = candidate;
      if (typeof match === 'string') return match === url.toString();
      if (match instanceof RegExp) return match.test(url.toString());
      return match(url);
    });
    if (!route) {
      return Promise.reject(
        new Error(`No fixture answers ${method} ${url.origin}${url.pathname}.`),
      );
    }
    const { body } = route;
    const isText = typeof body === 'string';
    const response = new Response(
      body === undefined ? null : typeof body === 'string' ? body : JSON.stringify(body),
      {
        status: route.status ?? 200,
        headers: {
          ...(route.body === undefined || isText ? {} : { 'content-type': 'application/json' }),
          ...route.headers,
        },
      },
    );
    return Promise.resolve(response);
  };
  return { fetch, requests };
}

/** A context for a test: the settings, the secrets and a stub fetch, with a fixed clock when given. */
export function fixtureContext<Settings, Secrets>(input: {
  settings: Settings;
  secrets: Secrets;
  fetch: (input: string, init?: RequestInit) => Promise<Response>;
  /** A stand-in for `ctx.connect`, such as a fake IMAP server in the same process. */
  connect?: (input: { host: string; port: number }) => Promise<ConnectorSocket>;
  state?: JsonValue | null;
  lastOkAt?: Date | null;
  now?: Date;
}): ConnectorContext<Settings, Secrets> {
  return {
    settings: input.settings,
    secrets: input.secrets,
    fetch: input.fetch,
    ...(input.connect ? { connect: input.connect } : {}),
    state: input.state ?? null,
    lastOkAt: input.lastOkAt ?? null,
    now: () => input.now ?? new Date(),
  };
}
