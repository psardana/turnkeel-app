import { randomUUID } from 'node:crypto';
import type { PostToSend } from '@turnkeel/connector-sdk';
import { can, personPrincipal, readyToSend } from '@turnkeel/core';
import {
  duePosts,
  membershipsOf,
  stuckSendingPosts,
  type ConnectorInstallRow,
  type Database,
  type PostRow,
  type Repositories,
} from '@turnkeel/db';
import { SYSTEM_PRINCIPAL_ID, type EventData, type EventType } from '@turnkeel/protocol';
import { contextFor, type ConnectorRuntime } from '../connectors/runtime.js';
import type { FileStorage } from '../files/storage.js';
import type { Logger } from '../log.js';
import { messages } from '../messages.js';
import { reposOf } from './access.js';
import { inputsOf } from './connectors.js';

/*
 * The publishing job (`posts.publish`, every minute).
 * It is the one caller of a connector's `send()`. For each post that is approved,
 * not `manual` and due, in a project with an outbound webhook:
 *
 * 1. In one transaction it reads the post, locked, with its approval, checks that a
 *    person approved it and still may approve posts there and that every file it
 *    names can be sent, and moves it to `sending`, stamped with the time of that write.
 *    What it sends is what it read then: an edit that arrives after that is refused,
 *    because a post that is `sending` cannot be edited. A post it refuses
 *    goes straight from `approved` to `failed` with the reason; it was never `sending`.
 * 2. Outside any transaction it hands that content to `send()`, signed.
 * 3. In a second transaction it records `posted`, with what the webhook answered, or
 *    `failed`, with the reason in Turnkeel's own words. It does not try again by itself.
 *
 * A post left `sending` by a server that stopped between 1 and 3 is recorded `failed`
 * ten minutes after its claim, so a person can look at the scheduler and try again. When
 * the answer of a send still arrives after that, and nothing else moved the post, the
 * post is recorded `posted` after all: a post the webhook took is never left `failed`.
 *
 * A run sends at most `PUBLISH_CONCURRENCY` posts at once, one at a time of a workspace,
 * the workspaces taking turns, and starts no send after `PUBLISH_RUN_MS`: one slow
 * webhook holds up only its own workspace's posts.
 */

const systemActor = { kind: 'system' as const, id: SYSTEM_PRINCIPAL_ID, name: 'System' };
/** The system's stamp, at the time of the write itself, never the time the run began. */
const systemStamp = (at: Date) => ({
  by: { kind: 'system' as const, id: SYSTEM_PRINCIPAL_ID },
  at,
});

/** How long the URLs of a post's files work for the receiver. */
export const FILE_URL_SECONDS = 60 * 60;

/** How long a post may stay `sending` after its claim before the job takes it for one a stopped server left. */
export const STUCK_SENDING_MS = 10 * 60 * 1000;

/** How many posts one run sends at once, never two of one workspace. */
export const PUBLISH_CONCURRENCY = 4;

export interface PublishDeps {
  readonly db: Database;
  readonly connectors: ConnectorRuntime;
  readonly storage: FileStorage | null;
  readonly logger: Logger;
}

/** What one run did: how many posts it sent, failed, and closed as left `sending`. */
export interface PublishRun {
  readonly posted: number;
  readonly failed: number;
  readonly stuck: number;
}

/** The limits of one run; the tests set them, the job takes the defaults. */
export interface PublishOptions {
  readonly signal?: AbortSignal;
  readonly concurrency?: number;
  readonly runMs?: number;
}

async function appendJobEvent(
  repos: Repositories,
  row: PostRow,
  type: EventType,
  data: EventData,
  at: Date,
  requestId: string,
): Promise<void> {
  await repos.events.append({
    type,
    subject: { type: 'post', id: row.id },
    projectId: row.projectId,
    // Every post event names the post, so Activity can say which one.
    data: { ...postNameOf(row), ...data },
    actor: systemActor,
    via: 'job',
    requestId,
    at,
  });
}

/** Whether the person who approved a post may still approve posts in its project. */
async function approverStillMay(db: Database, row: PostRow): Promise<boolean> {
  if (row.approvedByKind !== 'user' || row.approvedById === null) return false;
  const principal = personPrincipal({
    userId: row.approvedById,
    memberships: await membershipsOf(db, row.approvedById),
  });
  return can(principal, 'post.approve', { workspaceId: row.workspaceId, projectId: row.projectId })
    .allowed;
}

/**
 * The content a publisher sends, from the row the job read. Every file the post names is
 * sent, or nothing is: a file that is missing or not ready, or a server with no file
 * storage, is the reason the post fails (R22: exactly the content approved).
 */
async function contentOf(
  repos: Repositories,
  storage: FileStorage | null,
  row: PostRow,
  now: Date,
): Promise<{ ok: true; content: PostToSend } | { ok: false; reason: string }> {
  const expiresAt = new Date(now.getTime() + FILE_URL_SECONDS * 1000);
  const files: { url: string; name: string; mime: string }[] = [];
  if (row.fileIds.length > 0 && storage === null) {
    return { ok: false, reason: messages.posts.noFileStorage };
  }
  for (const id of row.fileIds) {
    const file = await repos.files.get(id);
    if (!file || file.readyAt === null || storage === null) {
      return { ok: false, reason: messages.posts.fileMissing };
    }
    files.push({
      url: storage.downloadUrl(
        file.storageKey,
        { name: file.name, mime: file.mime, inline: true },
        expiresAt,
      ),
      name: file.name,
      mime: file.mime,
    });
  }
  return {
    ok: true,
    content: {
      id: row.id,
      title: row.title,
      text: row.text,
      thread: row.thread,
      poll: row.poll,
      channel: row.channel,
      link: row.link,
      scheduledAt: row.scheduledAt?.toISOString() ?? null,
      files,
      approvedBy: { kind: 'user', id: row.approvedById ?? '' },
      approvedAt: row.approvedAt?.toISOString() ?? now.toISOString(),
    },
  };
}

type Claimed =
  | { kind: 'skip' }
  | { kind: 'refused' }
  | { kind: 'send'; row: PostRow; install: ConnectorInstallRow; content: PostToSend };

/**
 * Step 1: in one transaction, the post read locked with its approval and moved to
 * `sending`. A post that is no longer approved, due or sent by the job is left. A
 * post whose approver may no longer approve, or whose files cannot all be sent, goes
 * from `approved` to `failed` with the reason, and no `post.sending` is written.
 */
async function claim(
  deps: PublishDeps,
  workspaceId: string,
  postId: string,
  now: Date,
  requestId: string,
  requested: EventData,
  onlyPersonApproved: boolean,
  sendNow: boolean,
): Promise<Claimed> {
  return deps.db.transaction(async (tx) => {
    const repos = reposOf(tx, workspaceId);
    await repos.workspace.lock();
    const workspace = await repos.workspace.get();
    if (!workspace || workspace.deletedAt !== null) return { kind: 'skip' };
    const row = await repos.posts.getForUpdate(postId);
    if (!row) return { kind: 'skip' };
    const project = await repos.projects.get(row.projectId);
    if (!project || project.archivedAt !== null) return { kind: 'skip' };
    // An agent's Send now takes only a post a person approved themselves, checked here,
    // under the lock that the send is claimed under.
    if (onlyPersonApproved && row.approvedAgentId !== null) return { kind: 'skip' };
    const install = await publisherOf(repos, row.projectId);
    const approvedBy =
      row.approvedByKind === 'user' && row.approvedById !== null
        ? { kind: 'user' as const, id: row.approvedById }
        : null;
    if (
      !readyToSend(
        {
          status: row.status,
          manual: row.manual,
          publisher: install !== null,
          approvedBy,
          scheduledAt: row.scheduledAt,
        },
        now,
        sendNow,
      ) ||
      install === null
    ) {
      return { kind: 'skip' };
    }
    const refuse = async (reason: string): Promise<Claimed> => {
      const at = new Date();
      const failed = await repos.posts.update(
        row.id,
        { status: 'failed', error: reason },
        systemStamp(at),
        { status: 'approved', rev: row.rev },
      );
      if (!failed) return { kind: 'skip' };
      await appendJobEvent(
        repos,
        failed,
        'post.failed',
        { status: ['approved', 'failed'], error: reason },
        at,
        requestId,
      );
      return { kind: 'refused' };
    };
    // R17: a person approved it, and that person may still approve posts here. Otherwise
    // nothing is sent, and the post fails with the reason, for a person to approve again.
    if (!(await approverStillMay(tx, row))) return refuse(messages.posts.approverGone);
    const at = new Date();
    const content = await contentOf(repos, deps.storage, row, at);
    if (!content.ok) return refuse(content.reason);
    const sending = await repos.posts.update(row.id, { status: 'sending' }, systemStamp(at), {
      status: 'approved',
      rev: row.rev,
    });
    if (!sending) return { kind: 'skip' };
    await appendJobEvent(
      repos,
      sending,
      'post.sending',
      { status: ['approved', 'sending'], rev: row.rev, install: install.id, ...requested },
      at,
      requestId,
    );
    return { kind: 'send', row: sending, install, content: content.content };
  });
}

type Outcome =
  | { ok: true; result: { url?: string; id?: string } }
  | { ok: false; error: string; said?: string | null };

/**
 * Step 3: `sending` to `posted` or `failed`, with what the webhook answered. Under the
 * workspace's lock and the post's, as the stuck pass is, so the two are decided one after
 * the other. A post the stuck pass recorded `failed` while its send was still on its way,
 * and that nothing moved since, is recorded `posted` when the webhook took it. True
 * when it wrote.
 */
async function record(
  deps: PublishDeps,
  workspaceId: string,
  postId: string,
  outcome: Outcome,
  requestId: string,
): Promise<boolean> {
  return deps.db.transaction(async (tx) => {
    const repos = reposOf(tx, workspaceId);
    await repos.workspace.lock();
    const row = await repos.posts.getForUpdate(postId);
    if (!row) return false;
    const closedAsStuck =
      row.status === 'failed' &&
      row.error === messages.posts.stuckSending &&
      row.updatedByKind === 'system';
    if (row.status !== 'sending' && !(outcome.ok && closedAsStuck)) return false;
    const patch = outcome.ok
      ? { status: 'posted' as const, result: outcome.result, error: null, receiverSaid: null }
      : { status: 'failed' as const, error: outcome.error, receiverSaid: outcome.said ?? null };
    const at = new Date();
    const after = await repos.posts.update(row.id, patch, systemStamp(at), {
      status: row.status,
      rev: row.rev,
    });
    if (!after) return false;
    await appendJobEvent(
      repos,
      after,
      outcome.ok ? 'post.posted' : 'post.failed',
      outcome.ok
        ? { status: [row.status, 'posted'], by: 'job', result: outcome.result }
        : {
            status: [row.status, 'failed'],
            error: outcome.error,
            ...(outcome.said ? { receiverSaid: outcome.said } : {}),
          },
      at,
      requestId,
    );
    return true;
  });
}

/**
 * A failure's reason in Turnkeel's words: a publisher's own sentence, else a fixed one;
 * and what the receiver said, when the publisher read it.
 */
function reasonOf(error: unknown): { error: string; said: string | null } {
  if (error instanceof Error && error.name === 'SendFailed') {
    const said = (error as Error & { receiverSaid?: unknown }).receiverSaid;
    return { error: error.message, said: typeof said === 'string' && said !== '' ? said : null };
  }
  return { error: messages.posts.sendFailed, said: null };
}

/**
 * Sends one post: the claim, the one call of `send()`, and the record. Each step is its
 * own transaction, and nothing is held open while the webhook answers. A post counts as
 * posted or failed only when that was recorded.
 */
export async function publishOne(
  deps: PublishDeps,
  due: { id: string; workspaceId: string },
  now: Date,
  signal: AbortSignal | undefined,
  /**
   * Send now: who asked for this one post to go at once, and on whose
   * word, which `post.sending` carries. The job's own runs pass nothing.
   */
  requested: EventData = {},
  /** True for an agent's Send now: a post approved on a word is not sent. */
  onlyPersonApproved = false,
  /** Send now: a post with no date goes too. The job's runs pass false. */
  sendNow = false,
): Promise<'posted' | 'failed' | 'skipped'> {
  const requestId = randomUUID();
  const claimed = await claim(
    deps,
    due.workspaceId,
    due.id,
    now,
    requestId,
    requested,
    onlyPersonApproved,
    sendNow,
  );
  if (claimed.kind === 'skip') return 'skipped';
  if (claimed.kind === 'refused') return 'failed';
  const connector = deps.connectors.connectors.get(claimed.install.connector);
  const inputs = connector ? inputsOf(deps.connectors, connector, claimed.install) : null;
  let outcome: Outcome;
  if (!connector?.send || !inputs?.ok) {
    outcome = { ok: false, error: messages.posts.publisherUnreadable };
  } else {
    try {
      const ctx = contextFor(deps.connectors, {
        settings: inputs.settings,
        secrets: inputs.secrets,
        lastOkAt: claimed.install.lastOkAt,
        state: null,
        ...(signal ? { signal } : {}),
      });
      const result = await connector.send(ctx as never, claimed.content);
      outcome = {
        ok: true,
        result: {
          ...(result.url ? { url: result.url } : {}),
          ...(result.id ? { id: result.id } : {}),
        },
      };
    } catch (error) {
      outcome = { ok: false, ...reasonOf(error) };
    }
  }
  if (!(await record(deps, due.workspaceId, due.id, outcome, requestId))) {
    if (outcome.ok) deps.logger.warn(messages.log.sentButMoved(due.id));
    return 'skipped';
  }
  return outcome.ok ? 'posted' : 'failed';
}

/**
 * One run of the job: first the posts a stopped server left `sending`, then the posts
 * that are due, `concurrency` at a time, never two of one workspace at once, the
 * workspaces taking turns. No send starts after `runMs`; what is left stays due for the
 * next run. A post that fails stays failed; one whose run throws is logged and the run
 * goes on.
 */
export async function publishDuePosts(
  deps: PublishDeps,
  now: Date = new Date(),
  options: PublishOptions = {},
): Promise<PublishRun> {
  let stuck = 0;
  for (const one of await stuckSendingPosts(deps.db, new Date(now.getTime() - STUCK_SENDING_MS))) {
    if (
      await record(
        deps,
        one.workspaceId,
        one.id,
        { ok: false, error: messages.posts.stuckSending },
        randomUUID(),
      )
    ) {
      stuck += 1;
    }
  }

  const queues = new Map<string, { id: string; workspaceId: string }[]>();
  for (const due of await duePosts(deps.db, now)) {
    const queue = queues.get(due.workspaceId) ?? [];
    queue.push(due);
    queues.set(due.workspaceId, queue);
  }
  const order = [...queues.keys()];
  const deadline = Date.now() + (options.runMs ?? PUBLISH_RUN_MS);
  const stopped = () => options.signal?.aborted === true || Date.now() >= deadline;
  const busy = new Set<string>();
  let turn = 0;
  let waiting: (() => void)[] = [];
  const take = () => {
    for (let i = 0; i < order.length; i += 1) {
      const workspaceId = order[(turn + i) % order.length] ?? '';
      const next = busy.has(workspaceId) ? undefined : queues.get(workspaceId)?.shift();
      if (next === undefined) continue;
      turn = (turn + i + 1) % order.length;
      busy.add(workspaceId);
      return next;
    }
    return null;
  };
  const release = (workspaceId: string) => {
    busy.delete(workspaceId);
    const wake = waiting;
    waiting = [];
    for (const one of wake) one();
  };
  const left = () => [...queues.values()].some((queue) => queue.length > 0);

  let posted = 0;
  let failed = 0;
  const worker = async () => {
    while (!stopped() && left()) {
      const due = take();
      if (due === null) {
        // What is left belongs to workspaces with a send under way: wait for one to end.
        if (busy.size === 0) return;
        await new Promise<void>((resolve) => waiting.push(resolve));
        continue;
      }
      try {
        const done = await publishOne(deps, due, now, options.signal);
        if (done === 'posted') posted += 1;
        if (done === 'failed') failed += 1;
      } catch (error) {
        deps.logger.error(messages.log.publishFailed(due.id), error);
      } finally {
        release(due.workspaceId);
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.max(1, options.concurrency ?? PUBLISH_CONCURRENCY) }, worker),
  );
  if (posted + failed + stuck > 0) deps.logger.info(messages.log.published(posted, failed + stuck));
  return { posted, failed, stuck };
}
