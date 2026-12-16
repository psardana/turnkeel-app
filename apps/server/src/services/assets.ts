import { createHash } from 'node:crypto';
import { changedSinceDecision, principalRef, type Denied } from '@turnkeel/core';
import {
  toAsset,
  toAssetDecision,
  toAssetGroup,
  toAssetNote,
  toAssetVariant,
  type AssetGroupRow,
  type AssetRow,
  type AssetVariantRow,
  type Executor,
  type WorkspaceRow,
} from '@turnkeel/db';
import type {
  AgentAssetList,
  AgentAssetView,
  AssetDecisionRequest,
  AssetGroup,
  AssetList,
  AssetListQuery,
  AssetNote,
  AssetView,
  AuthorMarker,
  OnWordInput,
  CreateAssetGroupRequest,
  ProposeAssetRequest,
  PutAssetNoteRequest,
  Ref,
  ReviewStatus,
  UpdateAssetGroupRequest,
} from '@turnkeel/protocol';
import { HttpError, assertAllowed, notFound } from '../http/errors.js';
import { messages } from '../messages.js';
import { authorize, openProject, openWorkspace, recordDenied, reposOf } from './access.js';
import { assertDraftUsable } from './assistant.js';
import {
  appendEvent,
  inTransaction,
  keptTransaction,
  requirePerson,
  stampOf,
  type ServiceContext,
  nowOf,
} from './context.js';
import { loadDirectory } from './directory.js';
import { usableFile } from './files.js';
import { projectsToList } from './gates.js';
import { projectOfCall } from './keys.js';
import { openPlace } from './places.js';
import { Labels } from './present.js';
import { assetListForAgent, assetViewForAgent } from './present-items.js';

/*
 * Assets, their groups, variants, the one shared decision and reviewers' notes.
 * The back end of Review. Only a person decides, writes a
 * reviewer's note or archives.
 */

type AssetAnswer = AssetView | AgentAssetView;

function callerRef(ctx: ServiceContext): Ref {
  const ref = principalRef(ctx.caller.principal);
  if (ref.kind === 'system') throw notFound();
  return { kind: ref.kind, id: ref.id };
}

function markerAfter(ctx: ServiceContext, current: AuthorMarker | null): AuthorMarker {
  const kind = ctx.caller.principal.kind;
  if (kind === 'user') return current === 'outside' ? 'outside' : 'user';
  if (current === 'user' || current === 'outside') return current;
  return kind === 'agent' ? 'agent' : 'system';
}

/** Each locale of some variants, in lower case, with its content's sha256. */
export function contentHashes(variants: readonly AssetVariantRow[]): Record<string, string> {
  return Object.fromEntries(
    variants.map((variant) => [variant.locale.toLowerCase(), variant.sha256]),
  );
}

/** The views of some assets: variants, decision, whether it changed since, notes. */
async function viewsOf(
  executor: Executor,
  workspaceId: string,
  rows: readonly AssetRow[],
): Promise<AssetView[]> {
  const repos = reposOf(executor, workspaceId);
  const ids = rows.map((row) => row.id);
  const [variants, decisions, notes, groups] = await Promise.all([
    repos.assets.variants(ids),
    repos.assets.decisions(ids),
    repos.assets.notes(ids),
    repos.assets.groups([...new Set(rows.map((row) => row.projectId))]),
  ]);
  return rows.map((row) => {
    const own = variants.filter((variant) => variant.assetId === row.id);
    const decision = decisions.find((one) => one.assetId === row.id) ?? null;
    const changed = decision ? changedSinceDecision(decision.hashes, contentHashes(own)) : false;
    const status: ReviewStatus = decision === null || changed ? 'waiting' : decision.status;
    const group = groups.find((one) => one.id === row.groupId);
    return {
      asset: toAsset(row),
      group: { id: row.groupId, key: group?.key ?? '', title: group?.title ?? '' },
      variants: own.map(toAssetVariant),
      decision: decision ? toAssetDecision(decision) : null,
      changedSinceDecision: changed,
      status,
      notes: notes.filter((note) => note.assetId === row.id).map(toAssetNote),
    };
  });
}

async function answerOf(
  ctx: ServiceContext,
  executor: Executor,
  row: AssetRow,
): Promise<AssetAnswer> {
  const [view] = await viewsOf(executor, row.workspaceId, [row]);
  if (!view) throw notFound();
  if (ctx.caller.principal.kind !== 'agent') return view;
  return assetViewForAgent(view, new Labels(await loadDirectory(executor, row.workspaceId)));
}

/**
 * `GET /workspaces/:ws/projects/:p/assets` and `read_reviews`, under `asset.read`: groups
 * and assets with their decisions and reviewers' notes, filtered by asset and review status.
 */
export async function listAssets(
  ctx: ServiceContext,
  slug: string,
  project: string | undefined,
  query: AssetListQuery,
): Promise<AssetList | AgentAssetList> {
  const workspace = await openWorkspace(ctx, slug);
  const projects = await projectsToList(ctx, workspace, project, 'asset.read');
  const repos = reposOf(ctx.db, workspace.id);
  const projectIds = projects.map((one) => one.id);
  let rows = await repos.assets.list(projectIds, { archived: query.archived === 'true' });
  if (query.asset !== undefined)
    rows = rows.filter((row) => row.key.toLowerCase() === query.asset?.toLowerCase());
  let items = await viewsOf(ctx.db, workspace.id, rows);
  if (query.status !== undefined)
    items = items.filter((item) => query.status?.includes(item.status));
  // ReviewSeen: a person's own mark for the one project asked about.
  const { principal } = ctx.caller;
  const seen =
    principal.kind === 'user' && project !== undefined && projects.length === 1 && projects[0]
      ? await repos.reviewSeen.get(projects[0].id, principal.userId)
      : null;
  const list: AssetList = {
    groups: (await repos.assets.groups(projectIds)).map(toAssetGroup),
    items,
    seenAt: seen?.seenAt.toISOString() ?? null,
  };
  if (principal.kind !== 'agent') return list;
  return assetListForAgent(list, new Labels(await loadDirectory(ctx.db, workspace.id)));
}

const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

/**
 * `PUT /workspaces/:ws/projects/:p/assets/:key` and `propose_asset`, under
 * `asset.propose`. Creates or updates an asset and sets its `proposedBy`. A
 * group that does not exist is created, titled `groupTitle` or its key, with
 * `asset_group.changed`. The variants given are the asset's variants: a changed one gets
 * a new version, a new locale is added and a locale left out is removed, so an earlier
 * approval stops counting. A propose that changes nothing writes nothing.
 */
export async function proposeAsset(
  ctx: ServiceContext,
  slug: string,
  project: string | undefined,
  key: string,
  input: ProposeAssetRequest,
): Promise<AssetAnswer> {
  const workspace = await openWorkspace(ctx, slug);
  const opened = await projectOfCall(ctx, workspace, project, 'asset.propose');
  await authorize(ctx, 'asset.propose', { workspaceId: workspace.id, projectId: opened.id });
  const by = callerRef(ctx);
  const drafts = input.variants.filter((variant) => variant.draft !== undefined);
  // R67: only a person's save names an assistant call; an agent token cannot cause a mark.
  if (drafts.length > 0 && ctx.caller.principal.kind === 'agent') {
    const decision: Denied = {
      allowed: false,
      kind: 'forbidden',
      reason: messages.assistant.draftByAgent,
      rule: 'R67',
    };
    await recordDenied(ctx, 'asset.propose', decision, { projectId: opened.id });
    assertAllowed(decision);
  }
  return keptTransaction(ctx, workspace.id, async (tx) => {
    const repos = reposOf(tx, workspace.id);
    await repos.workspace.lock();
    const projectRow = await repos.projects.get(opened.id);
    if (!projectRow) throw notFound();
    if (projectRow.archivedAt !== null)
      throw new HttpError('project_archived', messages.errors.projectArchived);
    const now = nowOf(ctx);
    const stamp = stampOf(ctx, now);

    let group: AssetGroupRow | null = await repos.assets.findGroup(opened.id, input.group);
    if (!group) {
      group = await repos.assets.createGroup(
        {
          projectId: opened.id,
          key: input.group,
          title: input.groupTitle ?? input.group,
          intro: null,
          order: 0,
          hidden: false,
        },
        stamp,
      );
      await appendEvent(ctx, repos, {
        type: 'asset_group.changed',
        subject: { type: 'asset_group', id: group.id },
        projectId: opened.id,
        data: { created: true, key: group.key, title: group.title },
      });
    }

    const existing = await repos.assets.findByKey(opened.id, key);
    if (existing?.archivedAt) throw new HttpError('conflict', messages.items.assetArchived);
    const fields = {
      groupId: group.id,
      title: input.title,
      kind: input.kind,
      note: input.note ?? null,
      flags: input.flags ?? [],
    };
    const textBy = markerAfter(ctx, existing?.textBy ?? null);
    let asset: AssetRow;
    let changed: boolean;
    if (!existing) {
      asset = await repos.assets.create(
        {
          projectId: opened.id,
          key,
          ...fields,
          order: 0,
          proposedByKind: by.kind,
          proposedById: by.id,
          textBy,
        },
        stamp,
      );
      changed = true;
    } else {
      asset = existing;
      changed =
        existing.groupId !== fields.groupId ||
        existing.title !== fields.title ||
        existing.kind !== fields.kind ||
        existing.note !== fields.note ||
        JSON.stringify(existing.flags) !== JSON.stringify(fields.flags);
    }

    // Variants: a file for an image or a video, a text for a text asset. Every content
    // that is new to the asset takes the asset's next version, one number for the whole
    // propose, so no number is given twice, not even to a locale removed and added again.
    const current = existing ? await repos.assets.variants([existing.id]) : [];
    // Draft in <language>: a call names this asset, the feature that fills a
    // variant's text, and the locale it was asked for; a call marks one save.
    for (const variant of drafts) {
      if (!existing)
        throw new HttpError('draft_not_usable', messages.assistant.draftNotUsable, 'R67');
      await assertDraftUsable(repos, variant.draft ?? '', {
        userId: ctx.caller.principal.kind === 'user' ? ctx.caller.principal.userId : '',
        subjectId: existing.id,
        feature: 'translate_asset',
        locale: variant.locale,
      });
    }
    const draftOf = new Map(
      drafts.map((variant) => [variant.locale.toLowerCase(), (variant.draft ?? '').toLowerCase()]),
    );
    const marksDrafts: string[] = [];
    const nextVersion = asset.lastVersion + 1;
    const versionsUp: string[] = [];
    const seen = new Set<string>();
    for (const variant of input.variants) {
      const locale = variant.locale;
      seen.add(locale.toLowerCase());
      if ((input.kind === 'text') !== (variant.text !== undefined)) {
        throw new HttpError('unprocessable', messages.items.variantKind);
      }
      const before = current.find((one) => one.locale.toLowerCase() === locale.toLowerCase());
      let content: {
        fileId: string | null;
        text: string | null;
        sha256: string;
        width: number | null;
        height: number | null;
        bytes: number | null;
      };
      if (variant.fileId !== undefined) {
        const file = await usableFile(ctx, repos, variant.fileId, {
          projectId: opened.id,
          purpose: 'asset_variant',
          attachedHere: (fileId) => current.some((one) => one.fileId === fileId),
        });
        content = {
          fileId: file.id,
          text: null,
          sha256: file.sha256,
          width: file.width,
          height: file.height,
          bytes: file.bytes,
        };
      } else {
        const text = variant.text ?? '';
        content = {
          fileId: null,
          text,
          sha256: sha256(text),
          width: null,
          height: null,
          bytes: Buffer.byteLength(text),
        };
      }
      const drafted = draftOf.has(locale.toLowerCase());
      if (drafted) marksDrafts.push(locale);
      if (!before) {
        await repos.assets.createVariant({
          assetId: asset.id,
          locale,
          ...content,
          version: nextVersion,
          changedAt: now,
          posterFileId: null,
          draft: drafted ? 'assistant' : null,
        });
        versionsUp.push(locale);
        continue;
      }
      // The same content is no change, even as another upload of the same bytes: the
      // variant keeps the file it has. A draft mark is sticky.
      if (before.sha256 !== content.sha256) {
        await repos.assets.updateVariant(before.id, {
          ...content,
          version: nextVersion,
          changedAt: now,
          ...(drafted ? { draft: 'assistant' as const } : {}),
        });
        versionsUp.push(locale);
      }
    }
    const removed = current.filter((one) => !seen.has(one.locale.toLowerCase()));
    for (const variant of removed) await repos.assets.removeVariant(variant.id);
    if (versionsUp.length > 0 || removed.length > 0) changed = true;
    if (!changed) return answerOf(ctx, tx, asset);

    asset =
      (await repos.assets.update(
        asset.id,
        {
          ...fields,
          textBy,
          proposedByKind: by.kind,
          proposedById: by.id,
          ...(versionsUp.length > 0 ? { lastVersion: nextVersion } : {}),
        },
        stamp,
      )) ?? asset;
    await appendEvent(ctx, repos, {
      type: existing ? 'asset.changed' : 'asset.proposed',
      subject: { type: 'asset', id: asset.id },
      projectId: opened.id,
      data: {
        key: asset.key,
        title: asset.title,
        kind: asset.kind,
        versionsUp,
        ...(removed.length > 0 ? { localesRemoved: removed.map((one) => one.locale) } : {}),
        // The link from a saved text back to the call it came from.
        ...(marksDrafts.length > 0
          ? {
              draft: Object.fromEntries(
                marksDrafts.map((locale) => [locale, draftOf.get(locale.toLowerCase())]),
              ),
            }
          : {}),
      },
    });
    return answerOf(ctx, tx, asset);
  });
}

async function openAsset(
  ctx: ServiceContext,
  idParam: string,
  action: 'asset.decide' | 'asset.note' | 'asset.archive' | 'asset.read',
): Promise<{ workspace: WorkspaceRow; asset: AssetRow }> {
  const place = await openPlace(ctx, 'asset', idParam, action);
  const asset = await reposOf(ctx.db, place.workspace.id).assets.get(place.id);
  if (!asset) throw notFound();
  await authorize(ctx, action, { workspaceId: place.workspace.id, projectId: asset.projectId });
  return { workspace: place.workspace, asset };
}

/**
 * An asset opened for a decision or a note, which a person takes directly and an agent
 * with assets:decide on the word of a person who may take it there. The answer names that
 * person for an agent, and null for a person.
 */
async function openAssetOnWord(
  ctx: ServiceContext,
  idParam: string,
  action: 'asset.decide' | 'asset.note',
  input: OnWordInput,
): Promise<{ workspace: WorkspaceRow; asset: AssetRow; onWord: OnWord | null }> {
  const place = await openPlace(ctx, 'asset', idParam, action);
  const asset = await reposOf(ctx.db, place.workspace.id).assets.get(place.id);
  if (!asset) throw notFound();
  const onWord = await authorizeOnWord(
    ctx,
    action,
    { workspaceId: place.workspace.id, projectId: asset.projectId },
    input,
  );
  return { workspace: place.workspace, asset, onWord };
}

function liveAsset(asset: AssetRow | null): AssetRow {
  if (!asset) throw notFound();
  if (asset.archivedAt !== null) throw new HttpError('conflict', messages.items.assetArchived);
  return asset;
}

/**
 * `POST /assets/:id/decision`, under `asset.decide`: a person, or an agent with
 * assets:decide on the word of a person who may decide assets there. One
 * shared decision: a new one replaces it, with every locale's version at that moment.
 * On a person's word the decision is that person's, `by`, and keeps the agent and
 * the quote beside it; a later change of a variant makes it stop counting, as any.
 */
export async function decideAsset(
  ctx: ServiceContext,
  idParam: string,
  input: AssetDecisionRequest,
): Promise<AssetAnswer> {
  const {
    workspace,
    asset: opened,
    onWord,
  } = await openAssetOnWord(ctx, idParam, 'asset.decide', input);
  const by: Ref = onWord === null ? callerRef(ctx) : { kind: 'user', id: onWord.userId };
  const agent = onWordAgent(ctx, onWord);
  return keptTransaction(ctx, workspace.id, async (tx) => {
    const repos = reposOf(tx, workspace.id);
    await repos.workspace.lock();
    const asset = liveAsset(await repos.assets.get(opened.id));
    const variants = await repos.assets.variants([asset.id]);
    const versions = Object.fromEntries(
      variants.map((variant) => [variant.locale.toLowerCase(), variant.version]),
    );
    // A decision covers what the person saw. When the page names the versions it drew
    // and the asset changed since (a version, or a locale that came or went), nothing is
    // written, and the answer carries the asset as it is now (as for posts).
    if (input.versions !== undefined && !sameVersions(input.versions, versions)) {
      throw new HttpError('rev_mismatch', messages.items.assetChangedSinceSeen, 'R51', {
        current: await answerOf(ctx, tx, asset),
      });
    }
    const hashes = contentHashes(variants);
    const before = (await repos.assets.decisions([asset.id]))[0] ?? null;
    await repos.assets.setDecision({
      assetId: asset.id,
      status: input.status,
      byKind: by.kind,
      byId: by.id,
      at: nowOf(ctx),
      versions,
      hashes,
      agentId: agent.agentId,
      quote: agent.quote,
    });
    await appendEvent(ctx, repos, {
      type: 'asset.decided',
      subject: { type: 'asset', id: asset.id },
      projectId: asset.projectId,
      data: { status: [before?.status ?? null, input.status], versions, ...onWordEvent(onWord) },
    });
    return answerOf(ctx, tx, asset);
  });
}

/** Whether the versions a person saw are those of the asset now: the same locales, each at its version. */
function sameVersions(seen: Record<string, number>, now: Record<string, number>): boolean {
  const lower = Object.fromEntries(
    Object.entries(seen).map(([locale, version]) => [locale.toLowerCase(), version]),
  );
  const locales = Object.keys(now);
  return (
    Object.keys(lower).length === locales.length &&
    locales.every((locale) => lower[locale] === now[locale])
  );
}

/** `DELETE /assets/:id/decision`, under `asset.decide`: anyone who may decide clears it. */
export async function clearAssetDecision(
  ctx: ServiceContext,
  idParam: string,
): Promise<AssetAnswer> {
  const { workspace, asset: opened } = await openAsset(ctx, idParam, 'asset.decide');
  return keptTransaction(ctx, workspace.id, async (tx) => {
    const repos = reposOf(tx, workspace.id);
    await repos.workspace.lock();
    const asset = liveAsset(await repos.assets.get(opened.id));
    const before = (await repos.assets.decisions([asset.id]))[0];
    if (!before || !(await repos.assets.clearDecision(asset.id))) {
      throw new HttpError('conflict', messages.items.noDecision);
    }
    await appendEvent(ctx, repos, {
      type: 'asset.decision_cleared',
      subject: { type: 'asset', id: asset.id },
      projectId: asset.projectId,
      data: { status: [before.status, null] },
    });
    return answerOf(ctx, tx, asset);
  });
}

/**
 * `PUT /assets/:id/note`, under `asset.note`: a person's own note, with its `rev`;
 * or, with assets:decide, the note of the person an agent names, on their word. The note is
 * that person's, and keeps the agent and the quote beside it until the
 * person saves it themselves.
 */
export async function putAssetNote(
  ctx: ServiceContext,
  idParam: string,
  input: PutAssetNoteRequest,
): Promise<AssetNote> {
  const {
    workspace,
    asset: opened,
    onWord,
  } = await openAssetOnWord(ctx, idParam, 'asset.note', input);
  const user = onWord === null ? requirePerson(ctx).user : { id: onWord.userId };
  const agent = onWordAgent(ctx, onWord);
  return keptTransaction(ctx, workspace.id, async (tx) => {
    const repos = reposOf(tx, workspace.id);
    await repos.workspace.lock();
    const asset = liveAsset(await repos.assets.get(opened.id));
    const current = await repos.assets.findNote(asset.id, user.id);
    if (current && input.rev !== undefined && input.rev !== current.rev) {
      throw new HttpError('rev_mismatch', messages.items.noteRevMismatch, 'R51', {
        current: toAssetNote(current),
      });
    }
    if (
      current &&
      current.text === input.text &&
      current.agentId === agent.agentId &&
      current.quote === agent.quote
    ) {
      return toAssetNote(current);
    }
    const note = await repos.assets.putNote(
      { assetId: asset.id, userId: user.id, text: input.text, at: nowOf(ctx), ...agent },
      current,
    );
    await appendEvent(ctx, repos, {
      type: 'asset.noted',
      subject: { type: 'asset', id: asset.id, owner: { kind: 'user', id: user.id } },
      projectId: asset.projectId,
      data: { rev: [current?.rev ?? null, note.rev], text: note.text, ...onWordEvent(onWord) },
    });
    return toAssetNote(note);
  });
}

/** `POST /assets/:id/archive`, under `asset.archive`, a person only. */
export async function archiveAsset(ctx: ServiceContext, idParam: string): Promise<AssetAnswer> {
  const { workspace, asset: opened } = await openAsset(ctx, idParam, 'asset.archive');
  return keptTransaction(ctx, workspace.id, async (tx) => {
    const repos = reposOf(tx, workspace.id);
    await repos.workspace.lock();
    const asset = liveAsset(await repos.assets.get(opened.id));
    const stamp = stampOf(ctx);
    const row =
      (await repos.assets.update(asset.id, { archivedAt: stamp.at ?? new Date() }, stamp)) ?? asset;
    await appendEvent(ctx, repos, {
      type: 'asset.archived',
      subject: { type: 'asset', id: asset.id },
      projectId: asset.projectId,
      data: { archivedAt: [null, row.archivedAt?.toISOString() ?? null] },
    });
    return answerOf(ctx, tx, row);
  });
}

/** `POST /workspaces/:ws/projects/:p/asset-groups`, under `asset_group.write`, a person only. */
export async function createAssetGroup(
  ctx: ServiceContext,
  slug: string,
  address: string,
  input: CreateAssetGroupRequest,
): Promise<AssetGroup> {
  const workspace = await openWorkspace(ctx, slug);
  const project = await openProject(ctx, workspace, address, 'asset_group.write');
  await authorize(ctx, 'asset_group.write', { workspaceId: workspace.id, projectId: project.id });
  return keptTransaction(ctx, workspace.id, async (tx) => {
    const repos = reposOf(tx, workspace.id);
    await repos.workspace.lock();
    if (await repos.assets.findGroup(project.id, input.key)) {
      throw new HttpError('key_taken', messages.items.groupKeyTaken(input.key));
    }
    const group = await repos.assets.createGroup(
      {
        projectId: project.id,
        key: input.key,
        title: input.title,
        intro: input.intro ?? null,
        order: input.order ?? 0,
        hidden: input.hidden ?? false,
      },
      stampOf(ctx),
    );
    await appendEvent(ctx, repos, {
      type: 'asset_group.changed',
      subject: { type: 'asset_group', id: group.id },
      projectId: project.id,
      data: { created: true, key: group.key, title: group.title },
    });
    return toAssetGroup(group);
  });
}

/** `PATCH /asset-groups/:id`, under `asset_group.write`. */
export async function updateAssetGroup(
  ctx: ServiceContext,
  idParam: string,
  input: UpdateAssetGroupRequest,
): Promise<AssetGroup> {
  const place = await openPlace(ctx, 'asset_group', idParam, 'asset_group.write');
  const group = await reposOf(ctx.db, place.workspace.id).assets.getGroup(place.id);
  if (!group) throw notFound();
  await authorize(ctx, 'asset_group.write', {
    workspaceId: place.workspace.id,
    projectId: group.projectId,
  });
  return keptTransaction(ctx, place.workspace.id, async (tx) => {
    const repos = reposOf(tx, place.workspace.id);
    await repos.workspace.lock();
    const changes: Record<string, [unknown, unknown]> = {};
    for (const [field, after] of Object.entries(input)) {
      const before = (group as Record<string, unknown>)[field];
      if (after !== undefined && before !== after) changes[field] = [before, after];
    }
    if (Object.keys(changes).length === 0) return toAssetGroup(group);
    const row = (await repos.assets.updateGroup(group.id, input, stampOf(ctx))) ?? group;
    await appendEvent(ctx, repos, {
      type: 'asset_group.changed',
      subject: { type: 'asset_group', id: group.id },
      projectId: group.projectId,
      data: changes,
    });
    return toAssetGroup(row);
  });
}
