import { can, principalRef, roleTable } from '@turnkeel/core';
import {
  toBuild,
  toMilestoneBrief,
  toFeature,
  toStep,
  toStepMark,
  toStepNote,
  toStepReply,
  type BuildRow,
  type Executor,
  type FeatureRow,
  type ProjectRow,
  type Repositories,
  type StepRow,
  type WorkspaceRow,
} from '@turnkeel/db';
import type {
  AgentBuildList,
  AgentBuildView,
  AgentFeedback,
  AuthorMarker,
  Build,
  BuildList,
  BuildView,
  Feedback,
  PostStepsRequest,
  ScenarioRequest,
  FeatureInput,
  BuildPlatform,
  PutMarkRequest,
  PutNoteRequest,
  Ref,
  RefOrKind,
  ReplyRequest,
  SetTestersRequest,
  PutNoteAnswer,
  OnWordInput,
} from '@turnkeel/protocol';
import { HUMAN_TEXT_NOTICE } from '@turnkeel/protocol';
import { HttpError, notFound } from '../http/errors.js';
import { messages } from '../messages.js';
import { authorize, openProject, openWorkspace, reposOf } from './access.js';
import {
  appendEvent,
  keptTransaction,
  requirePerson,
  stampOf,
  type ServiceContext,
  nowOf,
} from './context.js';
import { loadDirectory } from './directory.js';
import { usableFile } from './files.js';
import { projectOfCall } from './keys.js';
import { assertLiveProject, openPlace } from './places.js';
import { Labels } from './present.js';
import { buildViewForAgent, feedbackForAgent } from './present-items.js';
import { resolveMilestone } from './plan-refs.js';

/*
 * Builds, their features and steps, and the feedback on them. The back
 * end of Testing. Every write runs in one transaction under
 * the workspace's lock and appends its event there.
 */

type BuildAnswer = BuildView | AgentBuildView;

/** The caller as a ref: a person or an agent. */
function callerRef(ctx: ServiceContext): Ref {
  const ref = principalRef(ctx.caller.principal);
  if (ref.kind === 'system') throw notFound();
  return { kind: ref.kind, id: ref.id };
}

/** An author marker after a write, sticky once a person or an outside source wrote. */
function markerAfter(ctx: ServiceContext, current: AuthorMarker | null): AuthorMarker {
  const kind = ctx.caller.principal.kind;
  if (kind === 'user') return current === 'outside' ? 'outside' : 'user';
  if (current === 'user' || current === 'outside') return current;
  return kind === 'agent' ? 'agent' : 'system';
}

/**
 * The open build, with what the caller may read of it: everyone's notes and
 * marks with `step.notes.read`, else their own; every reply, except for a Tester, who
 * reads the replies under the steps they wrote on.
 */
async function viewOf(
  ctx: ServiceContext,
  executor: Executor,
  build: BuildRow,
): Promise<BuildAnswer> {
  const repos = reposOf(executor, build.workspaceId);
  const { principal } = ctx.caller;
  const [features, steps, notes, marks, replies, seen] = await Promise.all([
    repos.builds.features([build.id]),
    repos.builds.steps([build.id]),
    repos.builds.notes([build.id]),
    repos.builds.marks([build.id]),
    repos.builds.replies([build.id]),
    // A person's own seen marks, which drive the New labels they see.
    principal.kind === 'user'
      ? repos.builds.seenOf([build.id], principal.userId)
      : Promise.resolve(null),
  ]);
  const place = { workspaceId: build.workspaceId, projectId: build.projectId };
  const readsAll = can(principal, 'step.notes.read', place).allowed;
  const self = principal.kind === 'user' ? principal.userId.toLowerCase() : null;
  const mine = (userId: string) => self !== null && userId === self;
  const notedSteps = new Set(notes.filter((note) => mine(note.userId)).map((note) => note.stepId));
  const readsReply = (stepId: string) =>
    can(principal, 'build.read', {
      ...place,
      reply: { onStepTheCallerNoted: notedSteps.has(stepId) },
    }).allowed;

  const milestone =
    build.milestoneId === null ? null : await repos.milestones.get(build.milestoneId);
  const view: BuildView = {
    build: toBuild(build, milestone === null ? null : toMilestoneBrief(milestone)),
    features: features.map((feature) => ({
      feature: toFeature(feature),
      steps: steps
        .filter((step) => step.featureId === feature.id)
        .map((step) => ({
          step: toStep(step),
          replies: readsReply(step.id)
            ? replies.filter((reply) => reply.stepId === step.id).map(toStepReply)
            : [],
          notes: notes
            .filter((note) => note.stepId === step.id && (readsAll || mine(note.userId)))
            .map(toStepNote),
          marks: marks
            .filter((mark) => mark.stepId === step.id && (readsAll || mine(mark.userId)))
            .map(toStepMark),
        })),
      marks: marks
        .filter((mark) => mark.featureId === feature.id && (readsAll || mine(mark.userId)))
        .map(toStepMark),
      ...(seen === null ? {} : { seenAt: seen.get(feature.id)?.toISOString() ?? null }),
    })),
  };
  if (principal.kind === 'user' && !readsAll) return maskedView(view, principal.userId);
  if (principal.kind !== 'agent') return view;
  return buildViewForAgent(view, new Labels(await loadDirectory(executor, build.workspaceId)));
}

/**
 * A ref as a reader who reads only their own notes (a Tester) gets it: the kind alone,
 * unless it is the reader. Who posted, wrote or replied is not theirs to
 * learn: a Tester does not see the member list.
 */
function maskedRef<K extends string>(
  ref: { kind: K; id: string } | { kind: K },
  self: string,
): { kind: K; id: string } | { kind: K } {
  return 'id' in ref && ref.kind === 'user' && ref.id.toLowerCase() === self.toLowerCase()
    ? { kind: ref.kind, id: ref.id }
    : { kind: ref.kind };
}

/** A build as such a reader gets it: `testers` says only whether they are asked. */
function maskedBuild(build: Build, self: string): Build {
  return {
    ...build,
    createdBy: maskedRef(build.createdBy, self),
    updatedBy: maskedRef(build.updatedBy, self),
    postedBy: maskedRef(build.postedBy, self),
    testers: build.testers.filter((id) => id.toLowerCase() === self.toLowerCase()),
  };
}

function maskedView(view: BuildView, self: string): BuildView {
  const mask = (ref: RefOrKind) => maskedRef(ref, self);
  return {
    build: maskedBuild(view.build, self),
    features: view.features.map((entry) => ({
      ...entry,
      feature: {
        ...entry.feature,
        addedBy: entry.feature.addedBy === null ? null : mask(entry.feature.addedBy),
      },
      steps: entry.steps.map((item) => ({
        ...item,
        step: {
          ...item.step,
          agentRun:
            item.step.agentRun === null
              ? null
              : { ...item.step.agentRun, by: mask(item.step.agentRun.by) },
        },
        replies: item.replies.map((reply) => ({ ...reply, by: mask(reply.by) })),
      })),
    })),
  };
}

/**
 * Who wrote a note or a mark, as feedback says it: the person, or the agent with the
 * person whose word it was and the quote (testing:mark).
 */
function feedbackHand(row: { userId: string; agentId: string | null; quote: string | null }): {
  by: Ref;
  onWordOf: Ref | null;
  quote: string | null;
} {
  return row.agentId === null
    ? { by: { kind: 'user', id: row.userId }, onWordOf: null, quote: null }
    : {
        by: { kind: 'agent', id: row.agentId },
        onWordOf: { kind: 'user', id: row.userId },
        quote: row.quote,
      };
}

/** Inside a write: the build, unless it is archived. */
function liveBuild(build: BuildRow | null): BuildRow {
  if (!build) throw notFound();
  if (build.archivedAt !== null) throw new HttpError('conflict', messages.items.buildArchived);
  return build;
}

/** Inside a write: the step, unless it has been removed from its build (409 `step_removed`). */
async function liveStep(repos: Repositories, stepId: string): Promise<StepRow> {
  const step = await repos.builds.getStep(stepId);
  if (!step) throw notFound();
  if (step.removedAt !== null) throw new HttpError('step_removed', messages.items.stepRemoved);
  return step;
}

async function liveProject(repos: Repositories, projectId: string): Promise<ProjectRow> {
  const project = await repos.projects.get(projectId);
  if (!project) throw notFound();
  if (project.archivedAt !== null) {
    throw new HttpError('project_archived', messages.errors.projectArchived);
  }
  return project;
}

/**
 * Who is asked to test a new build: the people with the Tester role on the
 * project; if there are none, the posting agent's owner, or the posting member.
 */
async function defaultTesters(
  ctx: ServiceContext,
  repos: Repositories,
  projectId: string,
): Promise<string[]> {
  const testers = (await repos.projectMembers.list())
    .filter(
      ({ projectMember }) =>
        projectMember.projectId === projectId && projectMember.role === 'tester',
    )
    .map(({ projectMember }) => projectMember.userId);
  if (testers.length > 0) return testers;
  const { principal } = ctx.caller;
  if (principal.kind === 'user') return [principal.userId.toLowerCase()];
  if (principal.kind === 'agent') {
    const agent = await repos.agents.get(principal.agentId);
    return agent ? [agent.ownerUserId] : [];
  }
  return [];
}

/** A feature as a write plans it: its input, and for a person's scenario who added it. */
interface PlannedFeature {
  input: FeatureInput;
  scenario?: { addedById: string; askTesters: boolean; platform: BuildPlatform | null };
}

/** A feature as it stands, with its live steps, as the input that would keep it as it is. */
function asInput(feature: FeatureRow, steps: readonly StepRow[]): FeatureInput {
  return {
    key: feature.key,
    title: feature.title,
    ...(feature.summary === null ? {} : { summary: feature.summary }),
    steps: steps
      .filter((step) => step.featureId === feature.id && step.removedAt === null)
      .sort((a, b) => a.n - b.n)
      .map((step) => ({
        key: step.key,
        text: step.text,
        ...(step.expect === null ? {} : { expect: step.expect }),
      })),
  };
}

/**
 * The one writer of a build's features and steps, for a post of the steps and
 * for a person's scenario alike: the features in the plan's order, their steps
 * numbered through the build. Steps are matched by key within their feature: a changed
 * step is marked changed, and a step of the build the plan leaves out is marked removed
 * with its notes kept. It says whether anything changed, and how many steps were added,
 * changed and removed.
 */
async function writeFeatures(
  repos: Repositories,
  build: BuildRow,
  plan: readonly PlannedFeature[],
  context: {
    features: readonly FeatureRow[];
    steps: readonly StepRow[];
    now: Date;
    by: Ref;
    agentRunFiles?: (ids: readonly string[], attached: readonly string[]) => Promise<string[]>;
  },
): Promise<{ changed: boolean; counts: { added: number; changed: number; removed: number } }> {
  const { features, steps, now, by } = context;
  let changed = false;
  const counts = { added: 0, changed: 0, removed: 0 };
  const keptFeatures = new Set<string>();
  const keptSteps = new Set<string>();
  let n = 0;
  for (const [order, planned] of plan.entries()) {
    const featureInput = planned.input;
    const scenario = planned.scenario;
    let feature: FeatureRow | undefined = features.find(
      (one) => one.key.toLowerCase() === featureInput.key.toLowerCase(),
    );
    const summary = featureInput.summary ?? null;
    if (!feature) {
      feature = await repos.builds.createFeature({
        buildId: build.id,
        key: featureInput.key,
        title: featureInput.title,
        summary,
        order,
        ...(scenario ?? {}),
      });
      changed = true;
    } else if (
      feature.title !== featureInput.title ||
      feature.summary !== summary ||
      feature.order !== order ||
      (scenario !== undefined &&
        (feature.addedById !== scenario.addedById ||
          feature.askTesters !== scenario.askTesters ||
          feature.platform !== scenario.platform))
    ) {
      await repos.builds.updateFeature(feature.id, {
        title: featureInput.title,
        summary,
        order,
        ...(scenario ?? {}),
      });
      changed = true;
    }
    keptFeatures.add(feature.id);
    const featureId = feature.id;
    for (const stepInput of featureInput.steps) {
      n += 1;
      const current: StepRow | undefined = steps.find(
        (one) =>
          one.featureId === featureId && one.key.toLowerCase() === stepInput.key.toLowerCase(),
      );
      const expect = stepInput.expect ?? null;
      const agentRun =
        stepInput.agentRun === undefined || context.agentRunFiles === undefined
          ? (current?.agentRun ?? null)
          : {
              result: stepInput.agentRun.result,
              note: stepInput.agentRun.note ?? null,
              fileIds: await context.agentRunFiles(
                stepInput.agentRun.fileIds,
                current?.agentRun?.fileIds ?? [],
              ),
              at: now.toISOString(),
              by,
            };
      if (!current) {
        await repos.builds.createStep({
          buildId: build.id,
          featureId,
          key: stepInput.key,
          n,
          text: stepInput.text,
          expect,
          createdAt: now,
          agentRun,
        });
        counts.added += 1;
        changed = true;
        continue;
      }
      keptSteps.add(current.id);
      const textChanged = current.text !== stepInput.text || current.expect !== expect;
      const runChanged =
        stepInput.agentRun !== undefined &&
        JSON.stringify([
          current.agentRun?.result,
          current.agentRun?.note,
          current.agentRun?.fileIds,
        ]) !== JSON.stringify([agentRun?.result, agentRun?.note, agentRun?.fileIds]);
      const back = current.removedAt !== null;
      if (textChanged || runChanged || back || current.n !== n) {
        await repos.builds.updateStep(current.id, {
          n,
          text: stepInput.text,
          expect,
          agentRun: runChanged ? agentRun : current.agentRun,
          ...(textChanged || back ? { changedAt: now, removedAt: null } : {}),
        });
        if (textChanged || back) counts.changed += 1;
        changed = changed || textChanged || runChanged || back;
      }
    }
  }
  // A step left out is marked removed, and its notes are kept.
  for (const step of steps) {
    if (step.removedAt !== null) continue;
    const featureKept = keptFeatures.has(step.featureId);
    if (featureKept && keptSteps.has(step.id)) continue;
    await repos.builds.updateStep(step.id, { removedAt: now });
    counts.removed += 1;
    changed = true;
  }
  return { changed, counts };
}

// --- Posting steps ------------------------------------------------------------------

/**
 * `post_test_steps` and `PUT /workspaces/:ws/projects/:p/builds/:key`, under `build.post`.
 * Creates or updates the build and sets its `postedBy`. Steps are
 * matched by key within their feature: a changed step is marked changed, and a step left
 * out is marked removed with its notes kept. A post that changes nothing writes nothing
 * and appends no event.
 */
export async function postSteps(
  ctx: ServiceContext,
  slug: string,
  projectAddress: string | undefined,
  input: PostStepsRequest,
): Promise<BuildAnswer> {
  const workspace = await openWorkspace(ctx, slug);
  const opened = await projectOfCall(ctx, workspace, projectAddress, 'build.post');
  await authorize(ctx, 'build.post', { workspaceId: workspace.id, projectId: opened.id });
  const by = callerRef(ctx);
  return keptTransaction(ctx, workspace.id, async (tx) => {
    const repos = reposOf(tx, workspace.id);
    await repos.workspace.lock();
    const project = await liveProject(repos, opened.id);
    const now = nowOf(ctx);
    const stamp = stampOf(ctx, now);
    const existing = await repos.builds.findByKey(project.id, input.build.key);
    if (existing?.archivedAt) throw new HttpError('conflict', messages.items.buildArchived);
    // A step template makes the text repository text; that only makes text more guarded.
    const textBy: AuthorMarker =
      input.sourceFile !== undefined ? 'outside' : markerAfter(ctx, existing?.textBy ?? null);

    // Files of an agent's run: ready, in this project, for a step's run, and the caller's.
    const fileIdsOf = async (ids: readonly string[], attached: readonly string[]) => {
      for (const id of ids) {
        await usableFile(ctx, repos, id, {
          projectId: project.id,
          purpose: 'step_run',
          attachedHere: (fileId) => attached.includes(fileId),
        });
      }
      return ids.map((id) => id.toLowerCase());
    };

    let build: BuildRow;
    let changed = false;
    const fields = {
      title: input.build.title,
      note: input.build.note ?? null,
      platform: input.build.platform,
      version: input.build.version ?? null,
      sourceFile: input.sourceFile ?? existing?.sourceFile ?? null,
    };
    if (!existing) {
      build = await repos.builds.create(
        {
          projectId: project.id,
          key: input.build.key,
          ...fields,
          testers: await defaultTesters(ctx, repos, project.id),
          postedByKind: by.kind,
          postedById: by.id,
          textBy,
        },
        stamp,
      );
      changed = true;
    } else {
      build = existing;
    }

    // A scenario a person added in Testing stays when a post leaves it out.
    const features = await repos.builds.features([build.id]);
    const steps = await repos.builds.steps([build.id]);
    const named = new Set(input.features.map((feature) => feature.key.toLowerCase()));
    const plan: PlannedFeature[] = [
      ...input.features.map((feature) => ({ input: feature })),
      ...features
        .filter((feature) => feature.addedById !== null && !named.has(feature.key.toLowerCase()))
        .map((feature) => ({ input: asInput(feature, steps) }))
        .filter((planned) => planned.input.steps.length > 0),
    ];
    const written = await writeFeatures(repos, build, plan, {
      features,
      steps,
      now,
      by,
      agentRunFiles: fileIdsOf,
    });
    if (written.changed) changed = true;
    const counts = written.counts;

    // A post that names a milestone sets it; one that names none leaves it.
    let milestoneChange: [string | null, string | null] | null = null;
    if (input.build.milestone !== undefined) {
      const next =
        input.build.milestone === null
          ? null
          : (await resolveMilestone(repos, project, input.build.milestone)).id;
      if (next !== build.milestoneId) {
        milestoneChange = [build.milestoneId, next];
        build = (await repos.builds.update(build.id, { milestoneId: next }, stamp)) ?? build;
        changed = true;
      }
    }

    if (existing) {
      const headerChanged =
        existing.title !== fields.title ||
        existing.note !== fields.note ||
        existing.platform !== fields.platform ||
        existing.version !== fields.version ||
        existing.sourceFile !== fields.sourceFile ||
        existing.textBy !== textBy;
      if (headerChanged || changed) {
        build =
          (await repos.builds.update(
            existing.id,
            { ...fields, textBy, postedByKind: by.kind, postedById: by.id },
            stamp,
          )) ?? existing;
        changed = true;
      }
    }

    if (changed) {
      await appendEvent(ctx, repos, {
        type: 'build.posted',
        subject: { type: 'build', id: build.id },
        projectId: project.id,
        data: {
          key: build.key,
          title: build.title,
          created: !existing,
          ...counts,
          ...(input.sourceFile === undefined ? {} : { sourceFile: input.sourceFile }),
          ...(milestoneChange === null ? {} : { milestoneId: milestoneChange }),
        },
      });
    }
    return viewOf(ctx, tx, build);
  });
}

// --- A person's scenario -------------------------------------------------------

/** A key for a new scenario: its title in letters, digits and hyphens, not taken in the build. */
export function scenarioKey(title: string, taken: readonly string[]): string {
  const base =
    title
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60)
      .replace(/-+$/, '') || 'scenario';
  const used = new Set(taken.map((key) => key.toLowerCase()));
  if (!used.has(base)) return base;
  for (let index = 2; ; index += 1) {
    const key = `${base}-${index}`;
    if (!used.has(key)) return key;
  }
}

// --- Reading ------------------------------------------------------------------------

/** The build `/builds/:id` names, for a caller who may do `action` on it. */
async function openBuild(
  ctx: ServiceContext,
  idParam: string,
  action: 'build.read' | 'build.archive' | 'build.testers' | 'feedback.read' | 'build.post',
): Promise<{ workspace: WorkspaceRow; build: BuildRow }> {
  const place = await openPlace(ctx, 'build', idParam, action);
  const build = await reposOf(ctx.db, place.workspace.id).builds.get(place.id);
  if (!build) throw notFound();
  await authorize(ctx, action, { workspaceId: place.workspace.id, projectId: build.projectId });
  return { workspace: place.workspace, build };
}

/** `GET /builds/:id`, under `build.read`. */
export async function getBuild(ctx: ServiceContext, idParam: string): Promise<BuildAnswer> {
  const { build } = await openBuild(ctx, idParam, 'build.read');
  return viewOf(ctx, ctx.db, build);
}

/**
 * `GET /workspaces/:ws/projects/:p/builds`, under `build.read`: the builds not archived,
 * newest first; with `?archived=true` the archived ones too, which a link to one opens.
 */
export async function listBuilds(
  ctx: ServiceContext,
  slug: string,
  address: string,
  options: { archived?: boolean } = {},
): Promise<BuildList | AgentBuildList> {
  const workspace = await openWorkspace(ctx, slug);
  const project = await openProject(ctx, workspace, address, 'build.read');
  await authorize(ctx, 'build.read', { workspaceId: workspace.id, projectId: project.id });
  const rows = await reposOf(ctx.db, workspace.id).builds.list([project.id], {
    archived: options.archived === true,
  });
  const milestones = new Map(
    (await reposOf(ctx.db, workspace.id).milestones.list(project.id, { removed: true })).map(
      (row) => [row.id, toMilestoneBrief(row)],
    ),
  );
  const items = rows.map((row) =>
    toBuild(row, row.milestoneId === null ? null : (milestones.get(row.milestoneId) ?? null)),
  );
  const { principal } = ctx.caller;
  if (principal.kind === 'user') {
    const place = { workspaceId: workspace.id, projectId: project.id };
    return can(principal, 'step.notes.read', place).allowed
      ? { items }
      : { items: items.map((item) => maskedBuild(item, principal.userId)) };
  }
  if (principal.kind !== 'agent') return { items };
  const views = await Promise.all(rows.map((row) => viewOf(ctx, ctx.db, row)));
  return {
    items: views.map((view) => (view as AgentBuildView).build),
    notice: HUMAN_TEXT_NOTICE,
  };
}

// --- Writes of a person ---------------------------------------------------------------

/** `POST /builds/:id/archive`, under `build.archive`, which only a person may do. */
export async function archiveBuild(ctx: ServiceContext, idParam: string): Promise<BuildAnswer> {
  const { workspace, build: opened } = await openBuild(ctx, idParam, 'build.archive');
  return keptTransaction(ctx, workspace.id, async (tx) => {
    const repos = reposOf(tx, workspace.id);
    await repos.workspace.lock();
    await assertLiveProject(repos, opened.projectId);
    const build = liveBuild(await repos.builds.get(opened.id));
    const stamp = stampOf(ctx);
    const row = await repos.builds.update(build.id, { archivedAt: stamp.at ?? new Date() }, stamp);
    if (!row) throw notFound();
    await appendEvent(ctx, repos, {
      type: 'build.archived',
      subject: { type: 'build', id: row.id },
      projectId: row.projectId,
      data: { archivedAt: [null, row.archivedAt?.toISOString() ?? null] },
    });
    return viewOf(ctx, tx, row);
  });
}

/**
 * `PUT /builds/:id/testers`, under `build.testers`. Everyone listed must be
 * able to write notes in the project.
 */
export async function setTesters(
  ctx: ServiceContext,
  idParam: string,
  input: SetTestersRequest,
): Promise<BuildAnswer> {
  const { workspace, build: opened } = await openBuild(ctx, idParam, 'build.testers');
  return keptTransaction(ctx, workspace.id, async (tx) => {
    const repos = reposOf(tx, workspace.id);
    await repos.workspace.lock();
    await assertLiveProject(repos, opened.projectId);
    const build = liveBuild(await repos.builds.get(opened.id));
    const directory = await loadDirectory(tx, workspace.id);
    const testers = [...new Set(input.testers.map((id) => id.toLowerCase()))];
    for (const userId of testers) {
      const role = directory.roleIn(userId, build.projectId);
      if (role === null || !roleTable['step.note'].roles.includes(role)) {
        throw new HttpError('unprocessable', messages.items.testersMustNote);
      }
    }
    if (JSON.stringify([...build.testers].sort()) === JSON.stringify([...testers].sort())) {
      return viewOf(ctx, tx, build);
    }
    const row = await repos.builds.update(build.id, { testers }, stampOf(ctx));
    if (!row) throw notFound();
    await appendEvent(ctx, repos, {
      type: 'build.testers_changed',
      subject: { type: 'build', id: row.id },
      projectId: row.projectId,
      data: { testers: [build.testers, testers] },
    });
    return viewOf(ctx, tx, row);
  });
}

/**
 * Who may write a note or a mark in a project: a person their own, or an
 * agent with testing:mark the note or mark of the person it names in `onWordOf`, on their
 * word. The answer is that person and their quote for an agent, null for
 * a person. The agent always writes the named person's own note or mark, so `ownerId` is
 * left out for it: `core.can` asks the person for `step.note` or `step.mark` there.
 */
async function authorizeNoteOrMark(
  ctx: ServiceContext,
  action: 'step.note' | 'step.mark',
  place: { workspaceId: string; projectId: string },
  input: OnWordInput,
): Promise<OnWord | null> {
  const own = ctx.caller.principal.kind === 'user' ? ctx.caller.principal.userId : undefined;
  return authorizeOnWord(
    ctx,
    action,
    { ...place, ...(own === undefined ? {} : { ownerId: own }) },
    input,
  );
}

/** The step `/steps/:id` names, with its build, for a caller who may do `action` there. */
async function openStep(
  ctx: ServiceContext,
  idParam: string,
  action: 'step.note' | 'step.mark' | 'step.reply',
  input: OnWordInput = {},
): Promise<{ workspace: WorkspaceRow; build: BuildRow; step: StepRow; onWord: OnWord | null }> {
  const place = await openPlace(ctx, 'step', idParam, action);
  const repos = reposOf(ctx.db, place.workspace.id);
  const step = await repos.builds.getStep(place.id);
  if (!step) throw notFound();
  const build = await repos.builds.get(step.buildId);
  if (!build) throw notFound();
  const where = { workspaceId: place.workspace.id, projectId: build.projectId };
  if (action === 'step.reply') {
    await authorize(ctx, action, where);
    return { workspace: place.workspace, build, step, onWord: null };
  }
  const onWord = await authorizeNoteOrMark(ctx, action, where, input);
  return { workspace: place.workspace, build, step, onWord };
}

/**
 * Before the kept answer of a note or a mark is given again: the same checks now,
 * the person's word included, so a replay after testing:mark was turned off, or after the
 * person lost the right to mark, is refused like a new call.
 */
export async function checkKeptNoteOrMark(
  ctx: ServiceContext,
  target: 'note' | 'step' | 'feature',
  idParam: string,
  input: OnWordInput,
  workspaceId: string,
): Promise<void> {
  const opened =
    target === 'feature'
      ? await openFeature(ctx, idParam, input)
      : await openStep(ctx, idParam, target === 'note' ? 'step.note' : 'step.mark', input);
  if (opened.workspace.id !== workspaceId) throw notFound();
}

/**
 * `PUT /steps/:id/note`, under `step.note`: a person's own note, saved as they type.
 * With `rev` it must be the stored note's, or nothing is written and the
 * answer is 409 with the note as it is now (R51's rule, for notes). Appends `step.noted`.
 */
export async function putStepNote(
  ctx: ServiceContext,
  idParam: string,
  input: PutNoteRequest,
): Promise<PutNoteAnswer> {
  // The permission check first, so an agent without testing:mark is refused with R19, and
  // one that names nobody's word with R83, and its refusal recorded.
  const { workspace, build, step, onWord } = await openStep(ctx, idParam, 'step.note', input);
  // The person whose note it is: the caller, or the person whose word the agent acts on.
  const user = { id: actingPerson(ctx, onWord) };
  const hand = onWordAgent(ctx, onWord);
  const word = onWordEvent(onWord);
  return keptTransaction(ctx, workspace.id, async (tx) => {
    const repos = reposOf(tx, workspace.id);
    await repos.workspace.lock();
    await assertLiveProject(repos, build.projectId);
    liveBuild(await repos.builds.get(build.id));
    await liveStep(repos, step.id);
    const current = await repos.builds.findNote(step.id, user.id);
    // A save based on no note carries rev 0; any other rev needs that note.
    if (input.rev !== undefined && input.rev !== (current?.rev ?? 0)) {
      throw new HttpError('rev_mismatch', messages.items.noteRevMismatch, 'R51', {
        current: current === null ? null : toStepNote(current),
      });
    }
    // A note of white space alone is no note: the person's note is deleted, so the step
    // counts as not written on again.
    if (input.text.trim() === '') {
      if (current !== null) {
        await repos.builds.deleteNote(current.id);
        await appendEvent(ctx, repos, {
          type: 'step.noted',
          subject: { type: 'step', id: step.id, owner: { kind: 'user', id: user.id } },
          projectId: build.projectId,
          data: { rev: [current.rev, null], text: '', ...word },
        });
      }
      return { stepId: step.id, userId: user.id, deleted: true };
    }
    // The same text by the same hand changes nothing; a person's own save over an agent's
    // note on their word makes it theirs.
    if (
      current &&
      current.text === input.text &&
      current.agentId === hand.agentId &&
      current.quote === hand.quote
    ) {
      return toStepNote(current);
    }
    const note = await repos.builds.putNote(
      {
        buildId: build.id,
        stepId: step.id,
        userId: user.id,
        text: input.text,
        at: nowOf(ctx),
        ...hand,
      },
      current,
    );
    await appendEvent(ctx, repos, {
      type: 'step.noted',
      subject: { type: 'step', id: step.id, owner: { kind: 'user', id: user.id } },
      projectId: build.projectId,
      data: { rev: [current?.rev ?? null, note.rev], text: note.text, ...word },
    });
    return toStepNote(note);
  });
}

/**
 * `PUT /steps/:id/mark` and `PUT /features/:id/mark`: a person's own done mark, or, with
 * testing:mark, an agent's on the word of the person it names. The
 * mark is that person's (`userId`), and keeps the agent and the quote beside it; a
 * person's own mark afterwards clears them. Appends `step.marked` or `feature.marked`
 * when the mark or its hand changes.
 */
export async function putMark(
  ctx: ServiceContext,
  target: 'step' | 'feature',
  idParam: string,
  input: PutMarkRequest,
): Promise<BuildAnswer> {
  let workspace: WorkspaceRow;
  let build: BuildRow;
  let stepId: string | null = null;
  let featureId: string | null = null;
  let onWord: OnWord | null;
  if (target === 'step') {
    const opened = await openStep(ctx, idParam, 'step.mark', input);
    ({ workspace, build, onWord } = opened);
    stepId = opened.step.id;
  } else {
    const opened = await openFeature(ctx, idParam, input);
    ({ workspace, build, onWord, featureId } = opened);
  }
  const user = { id: actingPerson(ctx, onWord) };
  const hand = onWordAgent(ctx, onWord);
  return keptTransaction(ctx, workspace.id, async (tx) => {
    const repos = reposOf(tx, workspace.id);
    await repos.workspace.lock();
    await assertLiveProject(repos, build.projectId);
    liveBuild(await repos.builds.get(build.id));
    if (stepId !== null) await liveStep(repos, stepId);
    const { row, before, beforeAgentId } = await repos.builds.putMark({
      buildId: build.id,
      stepId,
      featureId,
      userId: user.id,
      done: input.done,
      at: nowOf(ctx),
      ...hand,
    });
    if (before !== input.done || beforeAgentId !== hand.agentId) {
      await appendEvent(ctx, repos, {
        type: target === 'step' ? 'step.marked' : 'feature.marked',
        subject: {
          type: target,
          id: stepId ?? featureId ?? row.id,
          owner: { kind: 'user', id: user.id },
        },
        projectId: build.projectId,
        data: { done: [before, input.done], ...onWordEvent(onWord) },
      });
    }
    return viewOf(ctx, tx, build);
  });
}

/** `POST /steps/:id/replies` and `reply_to_step`, under `step.reply`. Appends `step.replied`. */
export async function addReply(
  ctx: ServiceContext,
  idParam: string,
  input: ReplyRequest,
): Promise<BuildAnswer> {
  const { workspace, build, step } = await openStep(ctx, idParam, 'step.reply');
  const by = callerRef(ctx);
  return ctx.db.transaction(async (tx) => {
    const repos = reposOf(tx, workspace.id);
    await repos.workspace.lock();
    await assertLiveProject(repos, build.projectId);
    const live = liveBuild(await repos.builds.get(build.id));
    const reply = await repos.builds.addReply({
      buildId: build.id,
      stepId: step.id,
      byKind: by.kind,
      byId: by.id,
      text: input.text,
      at: nowOf(ctx),
    });
    // Who wrote a note on the step: a Tester's stream carries the reply only to them.
    const noteAuthors = (await repos.builds.notes([build.id]))
      .filter((note) => note.stepId === step.id)
      .map((note) => note.userId);
    await appendEvent(ctx, repos, {
      type: 'step.replied',
      subject: { type: 'step', id: step.id },
      projectId: build.projectId,
      data: { replyId: reply.id, text: reply.text, noteAuthors },
    });
    const body = await viewOf(ctx, tx, live);
    await ctx.keyed?.save(tx, workspace.id, body);
    return body;
  });
}

/** Before the kept answer of a reply is given again: `step.reply` on that step now. */
export async function checkKeptReply(ctx: ServiceContext, idParam: string): Promise<void> {
  await openStep(ctx, idParam, 'step.reply');
}

/** The step a build, a feature and a step key name, in a project (`reply_to_step`). */
export async function stepByKeys(
  ctx: ServiceContext,
  slug: string,
  project: string | undefined,
  keys: { build: string; feature: string; step: string },
): Promise<{ stepId: string; workspaceId: string }> {
  const workspace = await openWorkspace(ctx, slug);
  const opened = await projectOfCall(ctx, workspace, project, 'step.reply');
  const repos = reposOf(ctx.db, workspace.id);
  const build = await repos.builds.findByKey(opened.id, keys.build);
  if (!build) throw notFound();
  const feature = (await repos.builds.features([build.id])).find(
    (one) => one.key.toLowerCase() === keys.feature.toLowerCase(),
  );
  const step = (await repos.builds.steps([build.id])).find(
    (one) => one.featureId === feature?.id && one.key.toLowerCase() === keys.step.toLowerCase(),
  );
  if (!step) throw notFound();
  return { stepId: step.id, workspaceId: workspace.id };
}

/** The feature a build and a feature key name, in a project (`mark_step` without a step). */
export async function featureByKeys(
  ctx: ServiceContext,
  slug: string,
  project: string | undefined,
  keys: { build: string; feature: string },
): Promise<{ featureId: string; workspaceId: string }> {
  const workspace = await openWorkspace(ctx, slug);
  const opened = await projectOfCall(ctx, workspace, project, 'step.mark');
  const repos = reposOf(ctx.db, workspace.id);
  const build = await repos.builds.findByKey(opened.id, keys.build);
  if (!build) throw notFound();
  const feature = (await repos.builds.features([build.id])).find(
    (one) => one.key.toLowerCase() === keys.feature.toLowerCase(),
  );
  if (!feature) throw notFound();
  return { featureId: feature.id, workspaceId: workspace.id };
}

/** `POST /features/:id/seen`: a person's own seen mark, view state with no event. */
export async function markFeatureSeen(
  ctx: ServiceContext,
  idParam: string,
): Promise<{ seenAt: string }> {
  const { user } = requirePerson(ctx);
  const place = await openPlace(ctx, 'feature', idParam, 'build.read');
  const repos = reposOf(ctx.db, place.workspace.id);
  const feature = await repos.builds.getFeature(place.id);
  if (!feature) throw notFound();
  const build = await repos.builds.get(feature.buildId);
  if (!build) throw notFound();
  await authorize(ctx, 'build.read', {
    workspaceId: place.workspace.id,
    projectId: build.projectId,
  });
  const at = nowOf(ctx);
  return keptTransaction(ctx, place.workspace.id, async (tx) => {
    await reposOf(tx, place.workspace.id).builds.markSeen(feature.id, user.id, at);
    return { seenAt: at.toISOString() };
  });
}

// --- Feedback -----------------------------------------------------------------------

/**
 * The feedback on builds: every note and mark, each with its step's text,
 * and whether it is New, newer than the build's `agentReadAt`. Without `all` only what is
 * New. With `move` (the POSTs) `agentReadAt` moves to the server's time on each build
 * that had something New, and `feedback.read` is appended for it; the GETs move nothing,
 * whoever calls them.
 */
export async function feedback(
  ctx: ServiceContext,
  target: { build: string } | { slug: string; project: string | undefined },
  options: { all: boolean; move: boolean },
): Promise<Feedback | AgentFeedback> {
  let workspace: WorkspaceRow;
  let builds: BuildRow[];
  // The projects the read covers: a read that moves agentReadAt writes to each.
  let projectIds: string[];
  if ('build' in target) {
    const opened = await openBuild(ctx, target.build, 'feedback.read');
    workspace = opened.workspace;
    builds = [opened.build];
    projectIds = [opened.build.projectId];
  } else {
    workspace = await openWorkspace(ctx, target.slug);
    const projects =
      target.project === undefined && ctx.caller.principal.kind === 'agent'
        ? await Promise.all(
            ctx.caller.principal.projectIds.map((id) =>
              reposOf(ctx.db, workspace.id).projects.get(id),
            ),
          ).then((rows) =>
            rows.filter((row): row is ProjectRow => row !== null && row.archivedAt === null),
          )
        : [await projectOfCall(ctx, workspace, target.project, 'feedback.read')];
    for (const project of projects) {
      await authorize(ctx, 'feedback.read', { workspaceId: workspace.id, projectId: project.id });
    }
    projectIds = projects.map((project) => project.id);
    builds = await reposOf(ctx.db, workspace.id).builds.list(projectIds);
  }
  const read = async (executor: Executor) => {
    const repos = reposOf(executor, workspace.id);
    const ids = builds.map((build) => build.id);
    const [features, steps, notes, marks] = await Promise.all([
      repos.builds.features(ids),
      repos.builds.steps(ids),
      repos.builds.notes(ids),
      repos.builds.marks(ids),
    ]);
    const answer: Feedback = { builds: [] };
    const now = nowOf(ctx);
    for (const build of builds) {
      const readAt = build.agentReadAt?.getTime() ?? -Infinity;
      const featureOf = (id: string) => features.find((feature) => feature.id === id);
      const stepOf = (id: string) => steps.find((step) => step.id === id);
      const items: Feedback['builds'][number]['items'] = [];
      for (const note of notes.filter((one) => one.buildId === build.id)) {
        const step = stepOf(note.stepId);
        const feature = step ? featureOf(step.featureId) : undefined;
        if (!step || !feature) continue;
        items.push({
          kind: 'note',
          feature: { key: feature.key, title: feature.title },
          step: { key: step.key, n: step.n, text: step.text },
          // An agent's note on a person's word is the agent's, on their word.
          ...feedbackHand(note),
          text: note.text,
          done: null,
          at: note.at.toISOString(),
          new: note.at.getTime() > readAt,
        });
      }
      for (const mark of marks.filter((one) => one.buildId === build.id)) {
        const step = mark.stepId ? stepOf(mark.stepId) : undefined;
        const feature = featureOf(step?.featureId ?? mark.featureId ?? '');
        if (!feature) continue;
        items.push({
          kind: step ? 'mark' : 'feature_mark',
          feature: { key: feature.key, title: feature.title },
          step: step ? { key: step.key, n: step.n, text: step.text } : null,
          ...feedbackHand(mark),
          text: null,
          done: mark.done,
          at: mark.at.toISOString(),
          new: mark.at.getTime() > readAt,
        });
      }
      items.sort((a, b) => a.at.localeCompare(b.at));
      const hasNew = items.some((item) => item.new);
      const moved = options.move && hasNew;
      if (moved) {
        await repos.builds.setAgentReadAt(build.id, now);
        await appendEvent(ctx, repos, {
          type: 'feedback.read',
          subject: { type: 'build', id: build.id },
          projectId: build.projectId,
          data: { agentReadAt: [build.agentReadAt?.toISOString() ?? null, now.toISOString()] },
        });
      }
      answer.builds.push({
        buildId: build.id,
        key: build.key,
        title: build.title,
        moved,
        agentReadAt: moved ? now.toISOString() : (build.agentReadAt?.toISOString() ?? null),
        items: options.all ? items : items.filter((item) => item.new),
      });
    }
    return answer;
  };
  const present = async (executor: Executor, answer: Awaited<ReturnType<typeof read>>) => {
    if (ctx.caller.principal.kind !== 'agent') return answer;
    const directory = await loadDirectory(executor, workspace.id);
    const scenarioRows = await reposOf(executor, workspace.id).builds.features(
      builds.map((build) => build.id),
    );
    return feedbackForAgent(
      answer,
      new Map(
        builds.map((build) => [
          build.id,
          {
            textBy: build.textBy,
            sourceFile: build.sourceFile,
            projectId: build.projectId,
            // A person's scenario is their text, wrapped by its own feature.
            scenarios: new Map(
              scenarioRows
                .filter((feature) => feature.buildId === build.id && feature.addedById !== null)
                .map((feature) => [feature.key.toLowerCase(), feature.addedById ?? '']),
            ),
          },
        ]),
      ),
      new Labels(directory),
    );
  };
  // A read that moves agentReadAt is a write: its answer, as the caller gets it, is kept
  // with its idempotency key.
  if (!options.move) return present(ctx.db, await read(ctx.db));
  return keptTransaction(ctx, workspace.id, async (tx) => {
    const repos = reposOf(tx, workspace.id);
    await repos.workspace.lock();
    for (const projectId of projectIds) await assertLiveProject(repos, projectId);
    return present(tx, await read(tx));
  });
}

/**
 * `PUT /builds/:id/milestone`, under `build.post`: a milestone key, or
 * null. A milestone the project does not have is refused with 422. Appends
 * `build.milestone_changed`; a change to the milestone it has writes nothing.
 */
export async function setBuildMilestone(
  ctx: ServiceContext,
  idParam: string,
  input: { milestone: string | null },
): Promise<BuildAnswer> {
  const place = await openPlace(ctx, 'build', idParam, 'build.post');
  const opened = await reposOf(ctx.db, place.workspace.id).builds.get(place.id);
  if (!opened) throw notFound();
  await authorize(ctx, 'build.post', {
    workspaceId: place.workspace.id,
    projectId: opened.projectId,
  });
  return keptTransaction(ctx, place.workspace.id, async (tx) => {
    const repos = reposOf(tx, place.workspace.id);
    await repos.workspace.lock();
    const project = await liveProject(repos, opened.projectId);
    const build = await repos.builds.get(opened.id);
    if (!build) throw notFound();
    if (build.archivedAt !== null) throw new HttpError('conflict', messages.items.buildArchived);
    const next =
      input.milestone === null ? null : await resolveMilestone(repos, project, input.milestone);
    const nextId = next?.id ?? null;
    if (nextId === build.milestoneId) return viewOf(ctx, tx, build);
    const before =
      build.milestoneId === null ? null : await repos.milestones.get(build.milestoneId);
    const updated = await repos.builds.update(build.id, { milestoneId: nextId }, stampOf(ctx));
    if (!updated) throw notFound();
    await appendEvent(ctx, repos, {
      type: 'build.milestone_changed',
      subject: { type: 'build', id: build.id },
      projectId: project.id,
      data: { key: build.key, milestone: [before?.key ?? null, next?.key ?? null] },
    });
    return viewOf(ctx, tx, updated);
  });
}
