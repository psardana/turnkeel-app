import type { Agent, AgentKind, CreateTokenResponse } from '@turnkeel/protocol';
import { expect } from 'vitest';
import { bodyOf, type Session, type TestServer } from './harness.js';

/** An agent made through the API, as an Owner does it. */
export async function makeAgent(
  t: TestServer,
  owner: Session,
  name: string,
  kind: AgentKind = 'claude-code',
  options: { ws?: string; ownerUserId?: string } = {},
): Promise<Agent> {
  const response = await t.post(
    `/api/v1/workspaces/${options.ws ?? 'acme'}/agents`,
    { name, kind, ...(options.ownerUserId ? { ownerUserId: options.ownerUserId } : {}) },
    owner,
  );
  expect(response.status).toBe(201);
  return bodyOf<Agent>(response);
}

/** A token of an agent, made through the API. Its value is in `value`. */
export async function makeToken(
  t: TestServer,
  owner: Session,
  agentId: string,
  scopes: string[],
  projectIds: string[],
  options: { workspaceWide?: boolean; spendCap?: { amount: number; currency: string } } = {},
): Promise<CreateTokenResponse> {
  const response = await t.post(
    `/api/v1/agents/${agentId}/tokens`,
    { name: 'test', scopes, projectIds, ...options },
    owner,
  );
  expect(response.status).toBe(201);
  return bodyOf<CreateTokenResponse>(response);
}

/** Requests with a bearer token, as an agent or the CLI makes them. */
export interface AgentClient {
  readonly value: string;
  get(path: string, headers?: Record<string, string>): Promise<Response>;
  post(path: string, json: unknown, headers?: Record<string, string>): Promise<Response>;
  put(path: string, json: unknown, headers?: Record<string, string>): Promise<Response>;
  patch(path: string, json: unknown): Promise<Response>;
  delete(path: string): Promise<Response>;
}

export function asAgent(t: TestServer, token: CreateTokenResponse | string): AgentClient {
  const value = typeof token === 'string' ? token : token.value;
  const auth = (headers: Record<string, string> = {}) => ({
    authorization: `Bearer ${value}`,
    ...headers,
  });
  return {
    value,
    get: (path, headers) => t.request('GET', path, { headers: auth(headers) }),
    post: (path, json, headers) => t.request('POST', path, { json, headers: auth(headers) }),
    put: (path, json, headers) => t.request('PUT', path, { json, headers: auth(headers) }),
    patch: (path, json) => t.request('PATCH', path, { json, headers: auth() }),
    delete: (path) => t.request('DELETE', path, { headers: auth() }),
  };
}
