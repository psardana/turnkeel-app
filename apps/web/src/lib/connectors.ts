import { queryOptions } from '@tanstack/react-query';
import {
  connectorInstallListSchema,
  connectorInstallSchema,
  connectorListSchema,
  runInstallResponseSchema,
  testInstallResponseSchema,
  type ConnectorInstall,
  type CreateInstallRequest,
  type RunInstallResponse,
  type TestInstallResponse,
  type UpdateInstallRequest,
} from '@turnkeel/protocol';
import { z } from 'zod';
import { api, seg } from './api';
import { keys } from './queries';

/*
 * The reads and writes of the Connectors screen. A read never
 * returns a secret: an install says only which of its secrets are set.
 */

/** The connectors this server has (`GET /connectors`). */
export const connectorsQuery = queryOptions({
  queryKey: ['connectors'] as const,
  queryFn: ({ signal }) => api('GET', '/connectors', connectorListSchema, { signal }),
  staleTime: Infinity,
});

/** The installs of the workspace (`GET /workspaces/:ws/connectors`). */
export const installsQuery = (ws: string) =>
  queryOptions({
    queryKey: [...keys.connectors(ws), 'installs'] as const,
    queryFn: ({ signal }) =>
      api('GET', `/workspaces/${seg(ws)}/connectors`, connectorInstallListSchema, { signal }),
  });

export function createInstall(ws: string, body: CreateInstallRequest): Promise<ConnectorInstall> {
  return api('POST', `/workspaces/${seg(ws)}/connectors`, connectorInstallSchema, { body });
}

export function updateInstall(id: string, body: UpdateInstallRequest): Promise<ConnectorInstall> {
  return api('PATCH', `/connector-installs/${seg(id)}`, connectorInstallSchema, { body });
}

export function removeInstall(id: string): Promise<{ removed: true }> {
  return api('DELETE', `/connector-installs/${seg(id)}`, z.object({ removed: z.literal(true) }));
}

export function runInstall(id: string): Promise<RunInstallResponse> {
  return api('POST', `/connector-installs/${seg(id)}/run`, runInstallResponseSchema, { body: {} });
}

/** Test connection: whether the install's credentials work. Stores nothing. */
export function testInstall(id: string): Promise<TestInstallResponse> {
  return api('POST', `/connector-installs/${seg(id)}/test`, testInstallResponseSchema, {
    body: {},
  });
}
