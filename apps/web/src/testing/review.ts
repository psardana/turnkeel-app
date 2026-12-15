import {
  postTrackingKey,
  type AssetView,
  type AssetVariant,
  type Me,
  type Post,
  type PostView,
  type ProjectRole,
  type WorkspaceRole,
} from '@turnkeel/protocol';
import { testId } from './events';

/*
 * Assets, posts and people for the tests of Review: the same shapes the server
 * answers with, built from a few fields.
 */

export const WORKSPACE = testId(1);
export const PROJECT = testId(2);
export const AT = '2026-11-12T08:00:00.000Z';
export const VIEWER = testId(10);
export const SAM = testId(11);
export const BUILDER = testId(12);

const stamp = { kind: 'user' as const, id: VIEWER };

/** A person signed in with a workspace role, or only project roles. */
export function meWith(
  role: WorkspaceRole | null,
  projectRoles: Record<string, ProjectRole> = {},
): Me {
  return {
    user: { id: VIEWER, name: 'Pat', email: 'pat@example.com', emailVerified: true, createdAt: AT },
    local: false,
    canCreateWorkspace: false,
    workspaces: [
      {
        workspace: {
          id: WORKSPACE,
          workspaceId: WORKSPACE,
          createdAt: AT,
          createdBy: stamp,
          updatedAt: AT,
          updatedBy: stamp,
          name: 'Acme',
          slug: 'acme',
          baseCurrency: 'USD',
          timeZone: 'UTC',
          planning: { recurring: true, timeTracking: true, gantt: true, savedViews: true },
          tabsOff: [],
          tabsKeptAt: null,
          demo: false,
          deletedAt: null,
        },
        role,
        handle: 'pat',
        projectRoles,
        view: { hiddenTabs: [], introsSeen: [], start: 'new' },
      },
    ],
  };
}

export function variant(locale: string, fields: Partial<AssetVariant> = {}): AssetVariant {
  return {
    id: testId(300 + locale.length + locale.charCodeAt(0)),
    assetId: testId(200),
    locale,
    fileId: null,
    text: `Text in ${locale}`,
    posterFileId: null,
    width: null,
    height: null,
    bytes: null,
    sha256: `hash-${locale}`,
    version: 1,
    changedAt: '2026-11-11T09:00:00.000Z',
    draft: null,
    ...fields,
  };
}

export function asset(
  fields: Partial<AssetView> & { kind?: 'image' | 'video' | 'text' } = {},
): AssetView {
  const { kind = 'text', ...rest } = fields;
  return {
    asset: {
      id: testId(200),
      workspaceId: WORKSPACE,
      createdAt: '2026-11-10T09:00:00.000Z',
      createdBy: { kind: 'agent', id: BUILDER },
      updatedAt: '2026-11-11T09:00:00.000Z',
      updatedBy: { kind: 'agent', id: BUILDER },
      projectId: PROJECT,
      key: 'short-description',
      groupId: testId(201),
      title: 'Short description',
      kind,
      note: 'German headline is one word longer.',
      flags: [],
      order: 0,
      proposedBy: { kind: 'agent', id: BUILDER },
      textBy: 'agent',
      archivedAt: null,
    },
    group: { id: testId(201), key: 'play', title: 'Google Play' },
    variants: [variant('en')],
    decision: null,
    changedSinceDecision: false,
    status: 'waiting',
    notes: [],
    ...rest,
  };
}

export function post(fields: Partial<Post> = {}): Post {
  return {
    id: testId(400),
    workspaceId: WORKSPACE,
    createdAt: '2026-11-10T09:00:00.000Z',
    createdBy: { kind: 'agent', id: BUILDER },
    updatedAt: '2026-11-11T09:00:00.000Z',
    updatedBy: { kind: 'agent', id: BUILDER },
    projectId: PROJECT,
    assetId: null,
    title: 'Export any note as a PDF',
    channel: 'X',
    text: 'Open a note, choose Share, then Export as PDF.',
    thread: null,
    poll: null,
    fileIds: [],
    scheduledAt: null,
    plannedAt: null,
    plannedNote: null,
    manual: false,
    how: null,
    link: null,
    status: 'needs_ok',
    postedAt: null,
    postedUrl: null,
    approvedBy: null,
    approvedAt: null,
    approvedAgentId: null,
    approvedQuote: null,
    result: null,
    error: null,
    receiverSaid: null,
    source: null,
    textBy: 'agent',
    textDraft: null,
    campaign: null,
    rev: 3,
    ...fields,
  };
}

export function postView(
  fields: Partial<Post> = {},
  publisher = true,
  results: Partial<NonNullable<PostView['results']>> | null = null,
): PostView {
  const one = post(fields);
  return {
    post: one,
    asset: null,
    files: [],
    publisher,
    trackingKey: postTrackingKey(one.id),
    // Every figure a test leaves out is one nothing reported.
    results:
      results === null
        ? null
        : {
            clicks: null,
            signups: null,
            views: null,
            likes: null,
            comments: null,
            shares: null,
            ...results,
          },
    networkRef: null,
  };
}

/** The people the tests name: Sam, a Reviewer, and builder, an agent. */
export const people = {
  people: [
    { userId: VIEWER, name: 'Pat', handle: 'pat' },
    { userId: SAM, name: 'Sam', handle: 'sam' },
  ],
  agents: [{ id: BUILDER, name: 'builder', kind: 'claude-code' as const }],
  parties: [],
};

/** A request the page made: its method, its path, and its body. */
export interface Sent {
  method: string;
  path: string;
  body: unknown;
}

/**
 * Answers the page's requests from `answer` (by method and path), and records every
 * request that writes. An answer may be a Response, for a stream or an error.
 */
export function mockApi(
  answer: (method: string, path: string, body: unknown) => unknown,
  fetchSpy: (impl: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>) => void,
): Sent[] {
  const sent: Sent[] = [];
  fetchSpy((input, init) => {
    const href = input instanceof Request ? input.url : input.toString();
    const url = new URL(href, 'http://localhost');
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : null;
    if (method !== 'GET') sent.push({ method, path: url.pathname + url.search, body });
    const value = answer(method, url.pathname + url.search, body);
    if (value instanceof Response) return Promise.resolve(value);
    return Promise.resolve(
      new Response(JSON.stringify(value ?? {}), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
  });
  return sent;
}

/** A draft's stream as the server sends it: a start, one piece of text, and done. */
export function draftStream(callId: string, text: string): Response {
  const events: [string, unknown][] = [
    [
      'start',
      {
        callId,
        provider: 'anthropic',
        host: 'example.com',
        hostKind: 'other',
        model: 'm',
        inputCut: false,
        legend: [],
      },
    ],
    ['delta', { text }],
    ['done', { outcome: 'ok', truncated: false }],
  ];
  return new Response(
    events.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join(''),
    { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
  );
}
