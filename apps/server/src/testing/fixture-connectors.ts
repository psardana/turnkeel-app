import { defineConnector, fixtureFetch, type Connector } from '@turnkeel/connector-sdk';
import { z } from 'zod';

/*
 * The connectors of the browser tests (e2e/support/server-process.mjs). A server started
 * for those tests gets, in place of the real `fetch`, a
 * stub that answers App Store Connect's versions with the 401 of its fixtures and refuses
 * every other request, so neither Run now nor the scheduled job ever reaches Apple or any
 * other host. It also gets one connector that takes webhooks, which no built-in connector
 * of Launch does, so the Connectors screen can show the address to give a vendor. Its
 * `verify()` accepts nothing. Nothing here is used when Turnkeel runs.
 */

/** App Store Connect's answer to a key it does not know (packages/connectors/app-store-connect/fixtures/error-401.json). */
const notAuthorized = {
  errors: [
    {
      status: '401',
      code: 'NOT_AUTHORIZED',
      title: 'Authentication credentials are missing or invalid.',
      detail:
        'Provide a properly configured and signed bearer token, and make sure that it has not expired.',
    },
  ],
};

/** A connector that takes webhooks and accepts none of them. */
const signedWebhook = defineConnector({
  name: 'test-webhook',
  title: 'Signed webhook (test)',
  description: 'Takes signed webhooks from a vendor. Made for the browser tests.',
  settings: z.object({}),
  secrets: z.object({ signingSecret: z.string().min(1) }),
  fields: { signingSecret: { label: 'Signing secret' } },
  schedule: 'none',
  live: false,
  readme: '# Signed webhook (test)\n\nMade for the browser tests. It accepts no request.',
  verify: () => false,
  webhook: () => Promise.resolve({}),
});

/** What a server for the browser tests is given in place of the real connector runtime's parts. */
export function fixtureConnectors(): {
  fetch: (input: string, init?: RequestInit) => Promise<Response>;
  extra: readonly Connector[];
} {
  const stub = fixtureFetch([
    {
      match: (url) =>
        url.hostname === 'api.appstoreconnect.apple.com' &&
        /^\/v1\/apps\/\d+\/(appStoreVersions|builds)$/.test(url.pathname),
      status: 401,
      body: notAuthorized,
    },
  ]);
  return { fetch: stub.fetch, extra: [signedWebhook] };
}
