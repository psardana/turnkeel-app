import { addDays, utcDay, type Action } from '@turnkeel/core';
import {
  postSignalsRequestSchema,
  assetListQuerySchema,
  decisionListQuerySchema,
  gateListQuerySchema,
  createCardRequestSchema,
  postStepsRequestSchema,
  proposeAssetRequestSchema,
  recordDecisionInputSchema,
  markStepInputSchema,
  noteStepInputSchema,
  decideInputSchema,
  archiveCardInputSchema,
  triageInboxInputSchema,
  publishReleaseInputSchema,
  updateCardRequestSchema,
  reportSessionRequestSchema,
  changeChecklistRequestSchema,
  milestoneKeySchema,
  epicKeySchema,
  proposeEpicRequestSchema,
  saveEpicRequestSchema,
  planCardRequestSchema,
  saveLabelRequestSchema,
  saveMilestoneRequestSchema,
  postListQuerySchema,
  savePostInputSchema,
  saveReleaseInputSchema,
  releaseListQuerySchema,
  inboxListQuerySchema,
  createInboxItemRequestSchema,
  addLinkRequestSchema,
  repoPathSchema,
  decideAssetInputSchema,
  noteAssetInputSchema,
  approvePostInputSchema,
  postOnWordInputSchema,
  agentRunsQuerySchema,
  finishRoutineRunRequestSchema,
  appMetricsQuerySchema,
} from '@turnkeel/protocol';
import { tools, toolVisible, type ToolName, type ToolOutcome } from '@turnkeel/mcp';
import type { WorkspaceRow } from '@turnkeel/db';
import { HttpError, notFound } from '../http/errors.js';
import { runKeyedWrite } from '../http/idempotency.js';
import { parseBody } from '../http/validate.js';
import { messages } from '../messages.js';
import { listCards } from '../services/list-cards.js';
import * as planning from '../services/planning.js';
import * as assets from '../services/assets.js';
import * as builds from '../services/builds.js';
import {
  addStatusByKey,
  cardIdOf,
  checkGateByKey,
  feedbackOfBuildKey,
  moveCardByKey,
  replyByKeys,
  markByKeys,
  noteByKeys,
  checkKeptMarkByKeys,
  checkKeptNoteByKeys,
} from '../services/by-key.js';
import * as cards from '../services/cards.js';
import * as decisions from '../services/decisions.js';
import * as gates from '../services/gates.js';
import * as posts from '../services/posts.js';
import { projectOfCall } from '../services/keys.js';
import { listPeople } from '../services/people.js';
import { reportSession } from '../services/sessions.js';
import { whoseTurn } from '../services/turn.js';

/*
 * Each MCP tool as a call of the services REST uses, with the same
 * permission checks and events. Cards are named by
 * key; builds, gates and assets by key in `project`. The input is checked again with the
 * schemas of `@turnkeel/protocol`. A refusal comes back as an error that names its rule.
 */

const str = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);

/** The days `read_app_metrics` reads when none are named, as Analytics' default. */
const APP_METRICS_DAYS = 30;

/**
 * The action each tool stands for, asked of `core.can` when the token's scopes
 * do not show the tool, so the refusal names its rule and is recorded.
 * `whose_turn` and `list_people` are shown for any read scope; refused, they ask for
 * the reads they stand for.
 */
const toolActions = {
  move_card: 'card.move',
  add_status: 'card.status.add',
  post_test_steps: 'build.post',
  read_feedback: 'feedback.read',
  reply_to_step: 'step.reply',
  mark_step: 'step.mark',
  note_step: 'step.note',
  propose_asset: 'asset.propose',
  check_gate: 'gate.check',
  pass_gate: 'gate.pass',
  confirm_gate_change: 'gate.confirm_change',
  mark_listing_row: 'listing.mark',
  record_decision: 'decision.propose',
  read_decisions: 'decision.read',
  decide: 'decision.relay',
  edit_card: 'card.update',
  whose_turn: 'card.read',
  list_cards: 'card.read',
  create_card: 'card.create',
  list_gates: 'gate.read',
  read_reviews: 'asset.read',
  list_people: 'people.read',
  report_session: 'session.write',
  plan_card: 'card.update',
  update_checklist: 'card.update',
  read_plan: 'card.read',
  save_milestone: 'milestone.write',
  save_label: 'label.write',
  list_epics: 'card.read',
  propose_epic: 'epic.propose',
  save_epic: 'epic.write',
  list_posts: 'post.read',
  read_app_metrics: 'post.read',
  save_post: 'post.write',
  list_releases: 'release.read',
  save_release: 'release.write',
  list_changes: 'release.read',
  list_inbox: 'inbox.read',
  add_inbox_item: 'inbox.write',
  archive_card: 'card.archive',
  triage_inbox_item: 'inbox.triage',
  publish_release: 'release.publish',
  report_signals: 'signal.write',
  read_money: 'money.read',
  list_docs: 'doc.read',
  read_doc: 'doc.read',
  list_link_groups: 'link_group.read',
  add_link: 'link.add',
  ...moneyToolActions,
  // On a person's word.
  decide_asset: 'asset.decide',
  note_asset: 'asset.note',
  approve_post: 'post.approve',
  skip_post: 'post.skip',
  send_post: 'post.send',
  // Routines: the runs of the token's own agent.
  list_routine_runs: 'routine.run',
  start_routine_run: 'routine.run',
  finish_routine_run: 'routine.run',
} as const satisfies Record<ToolName, Action>;

/** Refuses a call to a tool the token's scopes do not show, through the permission check. */
async function refuseHidden(ctx: ServiceContext, workspace: WorkspaceRow, tool: ToolName) {
  const { principal } = ctx.caller;
  const projectId = principal.kind === 'agent' ? (principal.projectIds[0] ?? null) : null;
  await authorize(
    ctx,
    toolActions[tool],
    {
      workspaceId: workspace.id,
      projectId,
      ...(principal.kind === 'agent' ? { agentId: principal.agentId } : {}),
    },
    // A call the token is not shown is a refused request, read or write: it is recorded.
    { write: true },
  );
  // A scope that does not show the tool never allows its action; should it, the tool
  // was hidden by mistake, and it is still not run.
  throw new HttpError('forbidden', messages.items.toolHidden, 'R12');
}

const docPathInputSchema = z.strictObject({ path: repoPathSchema });

/** Runs one tool for the caller of `ctx`, in the token's workspace. */
export async function runTool(
  ctx: ServiceContext,
  workspace: WorkspaceRow,
  tool: ToolName,
  input: Record<string, unknown>,
): Promise<ToolOutcome> {
  const slug = workspace.slug;
  try {
    const definition = tools.find((one) => one.name === tool);
    const { principal } = ctx.caller;
    if (
      !definition ||
      !toolVisible(definition, principal.kind === 'agent' ? principal.scopes : [])
    ) {
      await refuseHidden(ctx, workspace, tool);
    }
    const { idempotencyKey, ...rest } = input as { idempotencyKey?: unknown } & Record<
      string,
      unknown
    >;
    // Every tool that writes takes an idempotency key.
    const key = definition?.writes === true ? str(idempotencyKey) : undefined;
    const run = (keyed: KeyedWrite | null) =>
      dispatch({ ...ctx, keyed }, workspace, slug, tool, rest);
    if (key === undefined) return { ok: true, value: await run(null) };
    const answer = await runKeyedWrite(
      ctx.db,
      ctx.caller,
      {
        scope: `mcp ${tool}`,
        key,
        status: 200,
        body: rest,
        reusedMessage: messages.items.idempotencyKeyReused,
        // A kept answer is given again only to a caller who still reaches the workspace
        // and may still do what the tool stands for there.
        check: async (workspaceId) => {
          if (workspaceId !== workspace.id) throw notFound();
          await checkKeptTool(ctx, tool, rest, workspaceId);
        },
      },
      run,
    );
    return { ok: true, value: answer.body };
  } catch (error) {
    if (error instanceof HttpError) {
      return {
        ok: false,
        error: {
          code: error.code,
          message: error.message,
          ...(error.rule === undefined ? {} : { rule: error.rule }),
        },
      };
    }
    // Anything else is logged with the request id, and the agent gets one fixed sentence:
    // a database's or a library's own words never reach it.
    ctx.logger.error(messages.log.toolFailed(ctx.requestId, tool), error);
    return {
      ok: false,
      error: { code: 'internal', message: messages.items.toolInternal(ctx.requestId) },
    };
  }
}

async function dispatch(
  ctx: ServiceContext,
  workspace: WorkspaceRow,
  slug: string,
  tool: ToolName,
  input: Record<string, unknown>,
): Promise<unknown> {
  const project = str(input.project);
  switch (tool) {
    case 'move_card': {
      const { card, ...fields } = input;
      return moveCardByKey(ctx, workspace, str(card) ?? '', fields);
    }
    case 'add_status':
      return addStatusByKey(ctx, workspace, str(input.card) ?? '', input);
    case 'create_card': {
      const opened = await projectOfCall(ctx, workspace, project, 'card.create');
      const { project: _project, blockedBy, ...fields } = input;
      void _project;
      const blockers = Array.isArray(blockedBy)
        ? await Promise.all(blockedBy.map((one) => cardIdOf(ctx, workspace, String(one))))
        : undefined;
      const body = parseBody(createCardRequestSchema, {
        ...fields,
        ...(blockers ? { blockedBy: blockers } : {}),
      });
      return cards.createCard(ctx, slug, opened.key, body);
    }
    case 'list_cards':
      return listCards(ctx, workspace, input);
    case 'whose_turn':
      return whoseTurn(ctx, slug, {
        list: 'mine',
        limit: 50,
        ...(project === undefined ? {} : { project }),
        ...(str(input.after) === undefined ? {} : { after: str(input.after) }),
      });
    case 'list_people':
      return listPeople(ctx, slug, project === undefined ? {} : { project });
    // Routines: the runs of the token's own agent, as REST gives them.
    case 'list_routine_runs':
      return routines.listAgentRuns(
        ctx,
        slug,
        parseBody(agentRunsQuerySchema, {
          ...(project === undefined ? {} : { project }),
          ...(str(input.state) === undefined ? {} : { state: str(input.state) }),
        }),
      );
    case 'start_routine_run':
      return routines.startRun(ctx, str(input.run) ?? '');
    case 'finish_routine_run': {
      const { run, ...body } = input;
      return routines.finishRun(
        ctx,
        str(run) ?? '',
        parseBody(finishRoutineRunRequestSchema, body),
      );
    }
    case 'post_test_steps': {
      const { project: _project, ...body } = input;
      void _project;
      return builds.postSteps(ctx, slug, project, parseBody(postStepsRequestSchema, body));
    }
    case 'read_feedback': {
      // It only reads unless the caller asks to mark; peek is still taken.
      const options = { all: input.all === true, move: input.markRead === true };
      const build = str(input.build);
      if (build !== undefined) return feedbackOfBuildKey(ctx, slug, project, build, options);
      return builds.feedback(ctx, { slug, project }, options);
    }
    case 'reply_to_step':
      return replyByKeys(ctx, slug, project, input);
    // testing:mark: a tester's mark or note, on their word.
    case 'mark_step': {
      const parsed = parseBody(markStepInputSchema, input);
      return markByKeys(ctx, slug, parsed.project, parsed);
    }
    case 'note_step': {
      const parsed = parseBody(noteStepInputSchema, input);
      return noteByKeys(ctx, slug, parsed.project, parsed);
    }
    case 'propose_asset': {
      const { project: _project, key, ...body } = input;
      void _project;
      return assets.proposeAsset(
        ctx,
        slug,
        project,
        str(key) ?? '',
        parseBody(proposeAssetRequestSchema, body),
      );
    }
    case 'check_gate':
      return checkGateByKey(ctx, slug, project, str(input.gate) ?? '', input);
    // gates:pass, on a person's word.
    case 'pass_gate':
      return (
        await gatesOnWord.setGateStateByKey(ctx, slug, project, str(input.gate) ?? '', input)
      ).run(ctx);
    case 'confirm_gate_change':
      return (
        await gatesOnWord.confirmGateChangeByKey(ctx, slug, project, str(input.gate) ?? '', input)
      ).run(ctx);
    case 'mark_listing_row':
      return (
        await gatesOnWord.markListingRowByKey(
          ctx,
          slug,
          project,
          str(input.listing) ?? '',
          str(input.row) ?? '',
          input,
        )
      ).run(ctx);
    case 'record_decision': {
      const parsed = parseBody(recordDecisionInputSchema, input);
      // With a token that lists several projects, project or workspaceWide; never a fallback.
      let target: string | undefined = parsed.project;
      if (target === undefined && parsed.workspaceWide !== true) {
        target = (await projectOfCall(ctx, workspace, undefined, 'decision.propose')).key;
      }
      // accept: true without onWordOf is a mistake of the call, not a refusal.
      if (parsed.accept === true && parsed.onWordOf === undefined) {
        throw new HttpError('unprocessable', messages.items.acceptNeedsOnWordOf);
      }
      const { workspaceWide: _wide, idempotencyKey: _key, accept, ...fields } = parsed;
      void _wide;
      void _key;
      // accept: true records it as accepted on the word of onWordOf.
      return decisions.recordDecision(ctx, slug, {
        ...fields,
        ...(accept === true ? { status: 'accepted' } : {}),
        ...(target === undefined ? {} : { project: target }),
      });
    }
    case 'decide': {
      const parsed = parseBody(decideInputSchema, input);
      return decisions.decideDecision(ctx, parsed.decisionId, {
        status: parsed.status,
        onWordOf: parsed.onWordOf,
        ...(parsed.quote === undefined ? {} : { quote: parsed.quote }),
        ...(parsed.rev === undefined ? {} : { rev: parsed.rev }),
      });
    }
    case 'edit_card': {
      const { card, ...fields } = input;
      return cards.updateCard(
        ctx,
        await cardIdOf(ctx, workspace, str(card) ?? ''),
        parseBody(updateCardRequestSchema.pick({ rev: true, title: true, body: true }), fields),
      );
    }
    case 'read_decisions': {
      const list = (value: unknown) =>
        Array.isArray(value) && value.length > 0 ? value.join(',') : undefined;
      const query = decisionListQuerySchema.parse(
        clean({
          query: str(input.query),
          status: list(input.status),
          tags: list(input.tags),
          project,
        }),
      );
      return decisions.listDecisions(ctx, slug, query);
    }
    case 'list_gates': {
      const state =
        Array.isArray(input.state) && input.state.length > 0 ? input.state.join(',') : undefined;
      const query = gateListQuerySchema.parse(clean({ state, waitsOn: str(input.waitsOn) }));
      return gates.listGates(ctx, slug, project, query);
    }
    case 'read_reviews': {
      const status =
        Array.isArray(input.status) && input.status.length > 0 ? input.status.join(',') : undefined;
      const query = assetListQuerySchema.parse(clean({ asset: str(input.asset), status }));
      return assets.listAssets(ctx, slug, project, query);
    }
    case 'report_session':
      return reportSession(ctx, slug, parseBody(reportSessionRequestSchema, input));
    case 'plan_card': {
      const { card, ...fields } = input;
      return planning.planCardByKey(
        ctx,
        workspace,
        str(card) ?? '',
        parseBody(planCardRequestSchema, fields),
      );
    }
    case 'update_checklist': {
      const { card, ...fields } = input;
      return planning.changeChecklistByKey(
        ctx,
        workspace,
        str(card) ?? '',
        parseBody(changeChecklistRequestSchema, fields),
      );
    }
    case 'read_plan':
      return planning.readPlan(ctx, slug, project);
    case 'save_milestone': {
      const { project: _project, key, ...fields } = input;
      void _project;
      return planning.saveMilestone(
        ctx,
        slug,
        project,
        parseBody(milestoneKeySchema, key),
        parseBody(saveMilestoneRequestSchema, fields),
      );
    }
    case 'save_label': {
      const { project: _project, ...fields } = input;
      void _project;
      return planning.saveLabel(ctx, slug, project, parseBody(saveLabelRequestSchema, fields));
    }
    case 'list_epics':
      return epics.listEpics(ctx, slug, project);
    case 'propose_epic': {
      const { project: _project, ...fields } = input;
      void _project;
      const body = parseBody(proposeEpicRequestSchema, fields);
      return epics.createEpic(ctx, slug, project, { ...body, state: 'proposed' });
    }
    case 'save_epic': {
      const { project: _project, key, ...fields } = input;
      void _project;
      return epics.saveEpic(
        ctx,
        slug,
        project,
        parseBody(epicKeySchema, key),
        parseBody(saveEpicRequestSchema, fields),
      );
    }
    case 'list_posts': {
      const status =
        Array.isArray(input.status) && input.status.length > 0 ? input.status.join(',') : undefined;
      return posts.listPosts(
        ctx,
        slug,
        project,
        parseBody(
          postListQuerySchema,
          clean({
            status,
            post: typeof input.post === 'string' ? input.post : undefined,
            after: typeof input.after === 'string' ? input.after : undefined,
          }),
        ),
      );
    }
    case 'read_app_metrics': {
      // Analytics' App section, under post.read; the last 30 days unless named.
      const opened = await projectOfCall(ctx, workspace, project, 'post.read');
      const to = str(input.to) ?? utcDay(nowOf(ctx));
      const from = str(input.from) ?? addDays(to, -(APP_METRICS_DAYS - 1));
      return insights.appMetrics(
        ctx,
        slug,
        opened.key,
        parseBody(appMetricsQuerySchema, { from, to }),
      );
    }
    case 'save_post': {
      const { project: _project, ...fields } = input;
      void _project;
      return posts.savePost(ctx, slug, project, parseBody(savePostInputSchema, fields));
    }
    // On a person's word: the REST writes, with onWordOf.
    case 'decide_asset': {
      const { asset, project: named, note, ...fields } = parseBody(decideAssetInputSchema, input);
      const id = await assets.assetIdOfKey(ctx, workspace, named, asset, 'asset.decide');
      return assets.decideAssetOnWord(ctx, workspace, id, {
        ...fields,
        ...(note === undefined ? {} : { note }),
      });
    }
    case 'note_asset': {
      const { asset, project: named, ...fields } = parseBody(noteAssetInputSchema, input);
      const id = await assets.assetIdOfKey(ctx, workspace, named, asset, 'asset.note');
      return assets.putAssetNote(ctx, id, fields);
    }
    case 'approve_post': {
      const { post, ...fields } = parseBody(approvePostInputSchema, input);
      return posts.movePost(ctx, post, 'approve', fields);
    }
    case 'skip_post': {
      const { post, ...fields } = parseBody(postOnWordInputSchema, input);
      return posts.movePost(ctx, post, 'skip', fields);
    }
    case 'send_post': {
      const { post, ...fields } = parseBody(postOnWordInputSchema, input);
      return posts.sendPostNow(ctx, post, fields);
    }
    case 'list_releases':
      return releases.listReleases(
        ctx,
        slug,
        project,
        parseBody(
          releaseListQuerySchema,
          clean({
            release: typeof input.release === 'string' ? input.release : undefined,
            after: typeof input.after === 'string' ? input.after : undefined,
          }),
        ),
      );
    case 'save_release': {
      const { project: _project, ...fields } = input;
      void _project;
      return releases.saveRelease(ctx, slug, project, parseBody(saveReleaseInputSchema, fields));
    }
    case 'list_changes':
      return releases.listChanges(ctx, slug, project, {
        ...(input.unreleased === true ? { unreleased: 'true' as const } : {}),
      });
    case 'list_inbox': {
      const status =
        Array.isArray(input.status) && input.status.length > 0 ? input.status.join(',') : undefined;
      return inbox.listInbox(
        ctx,
        slug,
        project,
        parseBody(
          inboxListQuerySchema,
          clean({ status, after: typeof input.after === 'string' ? input.after : undefined }),
        ),
      );
    }
    // --- On a person's word ---
    case 'archive_card': {
      const { card, onWordOf, quote } = parseBody(archiveCardInputSchema, input);
      return cards.archiveCard(ctx, await cardIdOf(ctx, workspace, card), {
        onWordOf,
        ...(quote === undefined ? {} : { quote }),
      });
    }
    case 'triage_inbox_item': {
      const parsed = parseBody(triageInboxInputSchema, input);
      const word = {
        onWordOf: parsed.onWordOf,
        ...(parsed.quote === undefined ? {} : { quote: parsed.quote }),
      };
      return parsed.action === 'card'
        ? inbox.makeCard(ctx, parsed.item, word)
        : inbox.archiveItem(ctx, parsed.item, word);
    }
    case 'publish_release': {
      const parsed = parseBody(publishReleaseInputSchema, input);
      const id = await releases.releaseIdOf(ctx, slug, parsed.project, parsed.release);
      const word = {
        onWordOf: parsed.onWordOf,
        ...(parsed.quote === undefined ? {} : { quote: parsed.quote }),
      };
      return parsed.action === 'publish'
        ? releases.publishRelease(ctx, id, {
            ...word,
            ...(parsed.rev === undefined ? {} : { rev: parsed.rev }),
          })
        : releases.unpublishRelease(ctx, id, word);
    }
    case 'add_inbox_item': {
      const { project: _project, ...fields } = input;
      void _project;
      return inbox.addInboxItem(
        ctx,
        slug,
        project,
        parseBody(createInboxItemRequestSchema, fields),
      );
    }
    case 'report_signals': {
      // Signals go to the manual install the server picks.
      const wide = input.workspaceWide === true;
      const opened = wide ? null : await projectOfCall(ctx, workspace, project, 'signal.write');
      return money.postSignals(
        ctx,
        slug,
        parseBody(postSignalsRequestSchema, {
          ...(opened ? { project: opened.key } : {}),
          signals: input.signals,
        }),
      );
    }
    case 'read_money': {
      const opened = await projectOfCall(ctx, workspace, project, 'money.read');
      return money.moneyOf(ctx, slug, opened.key);
    }
    // money:write and spend:commit, on a person's word.
    case 'save_cost_line':
    case 'save_price_plan':
    case 'save_rates':
    case 'commit_spend':
    case 'suggest_cost_line':
      return runMoneyTool(ctx, workspace, tool, input);
    // Docs are read; a link is added to a group, and that is all.
    case 'list_docs':
      return docs.listDocs(ctx, slug, project);
    case 'read_doc': {
      const path = parseBody(docPathInputSchema, { path: input.path }).path;
      return docs.getDocByPath(ctx, slug, project, path);
    }
    case 'list_link_groups':
      return links.listLinkGroupNames(ctx, slug, project);
    case 'add_link': {
      const { group, ...fields } = input;
      return links.addLink(ctx, str(group) ?? '', parseBody(addLinkRequestSchema, fields));
    }
  }
}

/** Leaves out the keys whose value is undefined. */
function clean(values: Record<string, string | undefined>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(values).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
}
