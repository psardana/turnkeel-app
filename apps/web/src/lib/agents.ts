import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query';
import {
  agentSchema,
  agentSessionSchema,
  agentTokenSchema,
  agentWithTokensSchema,
  createTokenResponseSchema,
  sessionListSchema,
  SESSION_PAGE_SIZE,
  type AgentSession,
  type CreateAgentRequest,
  type CreateTokenRequest,
  type CreateTokenResponse,
  type SessionList,
  type SessionState,
  type UpdateAgentRequest,
  type UpdateTokenRequest,
} from '@turnkeel/protocol';
import { z } from 'zod';
import { messages } from '@/messages';
import { api, seg } from './api';
import { dayBoundary, formatDateTime } from './dates';
import { keys } from './queries';

/*
 * The Agents tab and Agents and tokens: sessions with Dismiss, and agents with
 * their tokens. The token's value is in the answer that made it and nowhere else.
 */

export const agentKeys = {
  sessions: (ws: string) => [...keys.workspace(ws), 'sessions'] as const,
  agents: (ws: string) => [...keys.workspace(ws), 'agents'] as const,
};

/**
 * The sessions, a page of `SESSION_PAGE_SIZE` at a time, newest report first. The first
 * page says when the last event arrived and how many hook events were refused.
 */
export const sessionsQuery = (ws: string) =>
  infiniteQueryOptions({
    queryKey: agentKeys.sessions(ws),
    queryFn: ({ pageParam, signal }) => {
      const query = new URLSearchParams({ limit: String(SESSION_PAGE_SIZE) });
      if (pageParam !== null) query.set('after', pageParam);
      return api('GET', `/workspaces/${seg(ws)}/sessions?${query.toString()}`, sessionListSchema, {
        signal,
      });
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextAfter,
  });

/** The sessions of every page read so far. */
export const sessionsOf = (pages: readonly SessionList[] | undefined): AgentSession[] =>
  pages?.flatMap((page) => page.items) ?? [];

export const agentsQuery = (ws: string) =>
  queryOptions({
    queryKey: agentKeys.agents(ws),
    queryFn: ({ signal }) =>
      api('GET', `/workspaces/${seg(ws)}/agents`, z.array(agentWithTokensSchema), { signal }),
  });

export function dismissSession(id: string): Promise<AgentSession> {
  return api('POST', `/sessions/${seg(id)}/dismiss`, agentSessionSchema, { body: {} });
}

export function createAgent(ws: string, body: CreateAgentRequest) {
  return api('POST', `/workspaces/${seg(ws)}/agents`, agentSchema, { body });
}

export function updateAgent(id: string, body: UpdateAgentRequest) {
  return api('PATCH', `/agents/${seg(id)}`, agentSchema, { body });
}

export function createToken(
  agentId: string,
  body: CreateTokenRequest,
): Promise<CreateTokenResponse> {
  return api('POST', `/agents/${seg(agentId)}/tokens`, createTokenResponseSchema, { body });
}

/**
 * Changes a working token's standard scopes and turns its opt-in scopes on and off, an
 * Owner only. The token's value and projects stay as made.
 */
export function updateTokenScopes(id: string, body: UpdateTokenRequest) {
  return api('PATCH', `/tokens/${seg(id)}`, agentTokenSchema, { body });
}

export function revokeToken(id: string) {
  return api('DELETE', `/tokens/${seg(id)}`, agentTokenSchema);
}

/** The groups of the Agents tab: Needs you, Working, Idle and finished. */
export function groupOf(state: SessionState): 'needs_you' | 'working' | 'idle' {
  if (state === 'needs_you' || state === 'failed' || state === 'stale') return 'needs_you';
  if (state === 'working') return 'working';
  return 'idle';
}

/** Ten minutes without an event while a session is working: the page warns. */
export const SILENT_AFTER_MS = 10 * 60 * 1000;

export function isSilent(
  lastEventAt: string | null,
  sessions: readonly AgentSession[],
  now: number,
): boolean {
  if (lastEventAt === null) return false;
  return (
    sessions.some((session) => session.state === 'working') &&
    now - new Date(lastEventAt).getTime() >= SILENT_AFTER_MS
  );
}

/** How long ago, in words: "just now", "4 min ago", "2 h ago", "3 days ago". */
export function ago(iso: string, now: number): { minutes: number } {
  return { minutes: Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60_000)) };
}

/** A token that expires on a day the viewer picked ends with that day in their time zone. */
export const expiryOf = (day: string): string => dayBoundary(day, 'end');

/**
 * A session's title. The default one, "<agent>, started <time>", is written here from the
 * agent's name and the start, in the viewer's time zone.
 */
export function sessionTitle(
  session: { title: string; titleIsDefault: boolean; startedAt: string },
  agentName: string,
): string {
  return session.titleIsDefault
    ? messages.agents.defaultTitle(agentName, formatDateTime(session.startedAt))
    : session.title;
}
