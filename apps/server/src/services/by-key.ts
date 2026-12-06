import {
  addStatusRequestSchema,
  gateCheckRequestSchema,
  moveCardRequestSchema,
  replyRequestSchema,
  type OnWordInput,
} from '@turnkeel/protocol';
import type { WorkspaceRow } from '@turnkeel/db';
import { notFound } from '../http/errors.js';
import { parseBody } from '../http/validate.js';
import { openWorkspace, reposOf } from './access.js';
import * as builds from './builds.js';
import * as cards from './cards.js';
import type { ServiceContext } from './context.js';
import * as gates from './gates.js';
import { cardByKey, projectOfCall } from './keys.js';

/*
 * The writes that agents name by key, shared by the MCP tools and the REST
 * routes the CLI calls (`/workspaces/:ws/cards/:key/…`, `…/gates/:key/check`,
 * `…/builds/:build/replies`, `…/builds/:build/feedback`). Each needs exactly the scope
 * of its MCP tool: a card is found by key in the projects the caller reaches, and the
 * write itself asks for its own action, so `card status` needs `cards:write` and no
 * `cards:read` to list the Board first.
 */

/** A card named by key (`APP-12`) or by id, as an id. */
export async function cardIdOf(
  ctx: ServiceContext,
  workspace: WorkspaceRow,
  keyOrId: string,
): Promise<string> {
  if (/^[0-9a-f-]{36}$/i.test(keyOrId)) return keyOrId;
  return (await cardByKey(ctx, workspace, keyOrId)).card.id;
}

const str = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);

/** `move_card` and `POST /workspaces/:ws/cards/:key/move`: blockers and places named by key. */
export async function moveCardByKey(
  ctx: ServiceContext,
  workspace: WorkspaceRow,
  key: string,
  input: Record<string, unknown>,
) {
  const id = await cardIdOf(ctx, workspace, key);
  const ids = (list: unknown): Promise<unknown> =>
    Array.isArray(list)
      ? Promise.all(list.map((one) => cardIdOf(ctx, workspace, String(one))))
      : Promise.resolve(list);
  const body = parseBody(moveCardRequestSchema, {
    ...(input.owner === undefined ? {} : { owner: input.owner }),
    ...(input.column === undefined ? {} : { column: input.column }),
    ...(input.waitingFor === undefined ? {} : { waitingFor: input.waitingFor }),
    ...(input.addBlockedBy === undefined ? {} : { addBlockedBy: await ids(input.addBlockedBy) }),
    ...(input.removeBlockedBy === undefined
      ? {}
      : { removeBlockedBy: await ids(input.removeBlockedBy) }),
    ...(input.before === undefined
      ? {}
      : { before: await cardIdOf(ctx, workspace, str(input.before) ?? '') }),
    ...(input.after === undefined
      ? {}
      : { after: await cardIdOf(ctx, workspace, str(input.after) ?? '') }),
  });
  return cards.moveCard(ctx, id, body);
}

/** `add_status` and `POST /workspaces/:ws/cards/:key/status`. */
export async function addStatusByKey(
  ctx: ServiceContext,
  workspace: WorkspaceRow,
  key: string,
  input: Record<string, unknown>,
) {
  const id = await cardIdOf(ctx, workspace, key);
  return cards.addStatusLine(
    ctx,
    id,
    parseBody(addStatusRequestSchema, {
      text: input.text,
      // Only the REST route's body can carry it; an agent's is refused.
      ...(input.draft === undefined ? {} : { draft: input.draft }),
    }),
  );
}

/** `check_gate` and `POST /workspaces/:ws/projects/:p/gates/:key/check`. */
export async function checkGateByKey(
  ctx: ServiceContext,
  slug: string,
  project: string | undefined,
  key: string,
  input: Record<string, unknown>,
) {
  const id = await gates.gateIdByKey(ctx, slug, project, key);
  return gates.checkGate(
    ctx,
    id,
    parseBody(gateCheckRequestSchema, { result: input.result, evidence: input.evidence }),
  );
}

/** `reply_to_step` and `POST /workspaces/:ws/projects/:p/builds/:build/replies`. */
export async function replyByKeys(
  ctx: ServiceContext,
  slug: string,
  project: string | undefined,
  input: Record<string, unknown>,
) {
  const { stepId } = await builds.stepByKeys(ctx, slug, project, {
    build: str(input.build) ?? '',
    feature: str(input.feature) ?? '',
    step: str(input.step) ?? '',
  });
  return builds.addReply(ctx, stepId, parseBody(replyRequestSchema, { text: input.text }));
}

/** The keys of a step in a build, and the person's word an agent acts on. */
interface MarkKeys {
  build: string;
  feature: string;
  step?: string | undefined;
}

/** `read_feedback` with a build, and `GET`/`POST …/projects/:p/builds/:build/feedback[/read]`. */
export async function feedbackOfBuildKey(
  ctx: ServiceContext,
  slug: string,
  project: string | undefined,
  build: string,
  options: { all: boolean; move: boolean },
) {
  const workspace = await openWorkspace(ctx, slug);
  const opened = await projectOfCall(ctx, workspace, project, 'feedback.read');
  const row = await reposOf(ctx.db, workspace.id).builds.findByKey(opened.id, build);
  if (!row) throw notFound();
  return builds.feedback(ctx, { build: row.id }, options);
}
