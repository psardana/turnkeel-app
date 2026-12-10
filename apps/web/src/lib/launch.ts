import { queryOptions, type QueryClient } from '@tanstack/react-query';
import {
  gateCheckResponseSchema,
  gateFileChangeListSchema,
  gateFileChangeSchema,
  gateFormAnswerSchema,
  gateListSchema,
  gateSchema,
  launchAnswerSchema,
  listingListSchema,
  listingSchema,
  type Gate,
  type GateCheckResponse,
  type GateFileChange,
  type GateFileChangeRequest,
  type GateState,
  type Listing,
} from '@turnkeel/protocol';
import { api, seg } from './api';
import { newIdempotencyKey } from './cards';
import { keys } from './queries';

/*
 * The reads and writes of Launch: the launch answer (Overview and
 * By hand, worked out by the server), a project's gates and its listings, and the writes
 * of Checklist, By hand and Listings. Each write is the item's ordinary endpoint.
 */

const projectKey = (ws: string, project: string) =>
  [...keys.launch(ws), project.toUpperCase()] as const;

/** Overview and By hand (`GET .../launch`). */
export const launchQuery = (ws: string, project: string) =>
  queryOptions({
    queryKey: [...projectKey(ws, project), 'answer'] as const,
    queryFn: ({ signal }) =>
      api('GET', `/workspaces/${seg(ws)}/projects/${seg(project)}/launch`, launchAnswerSchema, {
        signal,
      }),
  });

/** Every gate of the project in file order (Checklist, and the gate's view). */
export const gatesQuery = (ws: string, project: string) =>
  queryOptions({
    queryKey: [...projectKey(ws, project), 'gates'] as const,
    queryFn: ({ signal }) =>
      api('GET', `/workspaces/${seg(ws)}/projects/${seg(project)}/gates`, gateListSchema, {
        signal,
      }),
  });

/** The listings of the project in file order (Listings). */
export const listingsQuery = (ws: string, project: string) =>
  queryOptions({
    queryKey: [...projectKey(ws, project), 'listings'] as const,
    queryFn: ({ signal }) =>
      api('GET', `/workspaces/${seg(ws)}/projects/${seg(project)}/listings`, listingListSchema, {
        signal,
      }),
  });

/**
 * The gates made or edited in the app that wait for the repository: each pending file
 * change with the exact text `turnkeel sync` will write.
 */
export const gateFileChangesQuery = (ws: string, project: string) =>
  queryOptions({
    queryKey: [...projectKey(ws, project), 'gate-file-changes'] as const,
    queryFn: ({ signal }) =>
      api(
        'GET',
        `/workspaces/${seg(ws)}/projects/${seg(project)}/gate-file-changes`,
        gateFileChangeListSchema,
        { signal },
      ),
  });

/** Passed, Failed, Not applicable or Open (`POST /gates/:id/state`, `gate.pass`). */
export function setGateState(id: string, state: GateState): Promise<Gate> {
  return api('POST', `/gates/${seg(id)}/state`, gateSchema, {
    body: { state },
    idempotencyKey: newIdempotencyKey(),
  });
}

/** Applies a held change (`POST /gates/:id/confirm-change`). */
export function confirmGateChange(id: string): Promise<Gate> {
  return api('POST', `/gates/${seg(id)}/confirm-change`, gateSchema, {
    body: {},
    idempotencyKey: newIdempotencyKey(),
  });
}

/**
 * A person's evidence (`POST /gates/:id/check` with no result): it is appended to the
 * gate and sets no state.
 */
export function addEvidence(id: string, text: string): Promise<GateCheckResponse> {
  return api('POST', `/gates/${seg(id)}/check`, gateCheckResponseSchema, {
    body: { evidence: { text } },
    idempotencyKey: newIdempotencyKey(),
  });
}

/** Ticks or unticks a row (`PUT /listings/:id/rows/:key/done`, `listing.mark`). */
export function markRow(listingId: string, rowKey: string, done: boolean): Promise<Listing> {
  return api('PUT', `/listings/${seg(listingId)}/rows/${seg(rowKey)}/done`, listingSchema, {
    body: { done },
  });
}

/** Puts a gate the server answered with into every list of gates that holds it. */
export function storeGate(client: QueryClient, ws: string, gate: Gate): void {
  client.setQueriesData<{ items: Gate[] }>({ queryKey: keys.launch(ws) }, (data) => {
    if (!data || !Array.isArray(data.items) || !data.items.some((one) => one.id === gate.id)) {
      return data;
    }
    return { ...data, items: data.items.map((one) => (one.id === gate.id ? gate : one)) };
  });
}

/** Puts a listing the server answered with into every list of listings that holds it. */
export function storeListing(client: QueryClient, ws: string, listing: Listing): void {
  client.setQueriesData<{ items: Listing[] }>({ queryKey: keys.launch(ws) }, (data) => {
    if (!data || !Array.isArray(data.items) || !data.items.some((one) => one.id === listing.id)) {
      return data;
    }
    return { ...data, items: data.items.map((one) => (one.id === listing.id ? listing : one)) };
  });
}

/** After a write: Launch's answers and the lines of Your turn are read again. */
export function refreshLaunch(client: QueryClient, ws: string): void {
  void client.invalidateQueries({ queryKey: keys.launch(ws) });
  void client.invalidateQueries({ queryKey: keys.turn(ws) });
}

/**
 * The address of a file in the project's repository, for a gate's source file: each gate
 * links to its source file. Turnkeel keeps no commit for a gate, so the
 * address is the file on the repository's default branch (`HEAD`). Only the hosts whose
 * file addresses are known are linked: GitHub, GitLab and Bitbucket. Any other address,
 * and a project with none, gives null, and the path is shown as text.
 */
export function sourceFileUrl(repoUrl: string | null, path: string): string | null {
  if (repoUrl === null) return null;
  let url: URL;
  try {
    url = new URL(repoUrl);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const repo = url.pathname.replace(/\/+$/, '').replace(/\.git$/, '');
  if (repo.split('/').filter(Boolean).length < 2) return null;
  const host = url.hostname.toLowerCase();
  const file = path.split('/').map(encodeURIComponent).join('/');
  const at = (middle: string) => `${url.origin}${repo}/${middle}/HEAD/${file}`;
  if (host === 'github.com' || host === 'www.github.com') return at('blob');
  if (host === 'gitlab.com' || host.startsWith('gitlab.')) return at('-/blob');
  if (host === 'bitbucket.org') return at('src');
  return null;
}
