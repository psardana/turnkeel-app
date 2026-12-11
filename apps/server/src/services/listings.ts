import { characterCount, parseListingFiles, type ParsedListing } from '@turnkeel/core';
import type { Executor, FileRow, ListingRow, ListingRowRow, Repositories } from '@turnkeel/db';
import {
  HUMAN_TEXT_NOTICE,
  type AgentListing,
  type AgentListingList,
  type Listing,
  type ListingList,
  type ListingRowDoneRequest,
  type ListingSyncRequest,
  type ListingSyncResponse,
} from '@turnkeel/protocol';
import { HttpError, notFound } from '../http/errors.js';
import { messages } from '../messages.js';
import { authorize, openWorkspace, reposOf } from './access.js';
import { dryRunOf, SyncProblems } from './gates.js';
import { usableFile } from './files.js';
import { projectOfCall } from './keys.js';
import { assertLiveProject, openPlace } from './places.js';

/*
 * Listings: defined in `.turnkeel/listings/*.md` and synced like gates.
 * The definitions are replaced and each row's done mark is kept by its id, unless the
 * row's value, label or files changed: the tick was for what the row said before, so it is
 * cleared. A listing
 * whose file left the repository is marked removed. Only a person ticks a row
 * (`listing.mark` is human-only).
 */

const time = (value: Date | null) => value?.toISOString() ?? null;

/** Every listing of these rows, with its rows and the files they name, as a person reads them. */
async function presentListings(
  repos: Repositories,
  rows: readonly ListingRow[],
): Promise<Listing[]> {
  const rowRows = await repos.listings.rows(rows.map((row) => row.id));
  const fileIds = [...new Set(rowRows.flatMap((row) => row.fileIds))];
  const files = new Map<string, FileRow>();
  for (const id of fileIds) {
    const file = await repos.files.get(id);
    if (file) files.set(id, file);
  }
  return rows.map((listing) => toListing(listing, rowRows, files));
}

function toListing(
  listing: ListingRow,
  rows: readonly ListingRowRow[],
  files: ReadonlyMap<string, FileRow>,
): Listing {
  return {
    id: listing.id,
    workspaceId: listing.workspaceId,
    projectId: listing.projectId,
    key: listing.key,
    title: listing.title,
    store: listing.store,
    intro: listing.intro,
    groups: listing.groups,
    sourceFile: listing.sourceFile,
    removedAt: time(listing.removedAt),
    createdAt: listing.createdAt.toISOString(),
    createdBy: { kind: listing.createdByKind, id: listing.createdById },
    updatedAt: listing.updatedAt.toISOString(),
    updatedBy: { kind: listing.updatedByKind, id: listing.updatedById },
    rows: rows
      .filter((row) => row.listingId === listing.id)
      .map((row) => ({
        key: row.key,
        n: row.n,
        group: row.groupTitle,
        label: row.label,
        value: row.value,
        limit: row.limit,
        locale: row.locale,
        where: row.where,
        do: row.do,
        when: row.when,
        link: row.link,
        note: row.note,
        files: row.files.map((entry) => {
          const file = entry.fileId === null ? undefined : files.get(entry.fileId);
          return {
            path: entry.path,
            fileId: file?.readyAt != null ? file.id : null,
            name: file?.name ?? null,
            mime: file?.mime ?? null,
            width: file?.width ?? null,
            height: file?.height ?? null,
          };
        }),
        doneAt: time(row.doneAt),
        doneBy:
          row.doneByKind === null || row.doneById === null
            ? null
            : { kind: row.doneByKind, id: row.doneById },
        doneAgentId: row.doneAgentId,
        doneQuote: row.doneQuote,
      })),
  };
}

/** A listing as an agent reads it: every text is from a repository file. */
export function listingForAgent(listing: Listing, labels: Labels): AgentListing {
  const label = byFile(listing.sourceFile);
  const text = (value: string) => wrap(value, label);
  const maybe = (value: string | null) => (value === null ? null : text(value));
  return {
    ...listing,
    title: text(listing.title),
    intro: maybe(listing.intro),
    groups: listing.groups.map((group) => ({
      title: text(group.title),
      intro: maybe(group.intro),
    })),
    rows: listing.rows.map((row) => ({
      ...row,
      group: text(row.group),
      label: text(row.label),
      value: text(row.value),
      where: maybe(row.where),
      do: maybe(row.do),
      when: maybe(row.when),
      link: maybe(row.link),
      note: maybe(row.note),
      // The quote an agent gave with a tick on a person's word is the agent's.
      doneQuote:
        row.doneQuote === null
          ? null
          : wrap(
              row.doneQuote,
              row.doneAgentId === null ? BY_UNKNOWN : labels.quotedBy(row.doneAgentId),
            ),
      // A file's name was given by whoever uploaded it (file names are wrapped for an agent).
      files: row.files.map((file) => ({
        ...file,
        name: file.name === null ? null : wrap(file.name, BY_UNKNOWN),
      })),
    })),
  };
}

// --- Reading ------------------------------------------------------------------------

/** `GET /workspaces/:ws/projects/:p/listings`, under `listing.read`: the listings not removed, in file order. */
export async function listListings(
  ctx: ServiceContext,
  slug: string,
  project: string | undefined,
): Promise<ListingList | AgentListingList> {
  const workspace = await openWorkspace(ctx, slug);
  const opened = await projectOfCall(ctx, workspace, project, 'listing.read');
  await authorize(ctx, 'listing.read', { workspaceId: workspace.id, projectId: opened.id });
  const repos = reposOf(ctx.db, workspace.id);
  const rows = (await repos.listings.list([opened.id])).filter((row) => row.removedAt === null);
  const items = await presentListings(repos, rows);
  if (ctx.caller.principal.kind !== 'agent') return { items };
  const labels = new Labels(await loadDirectory(ctx.db, workspace.id));
  return { items: items.map((item) => listingForAgent(item, labels)), notice: HUMAN_TEXT_NOTICE };
}

// --- Sync -----------------------------------------------------------------------------

/** What a sync writes for one row from its file. */
function rowValues(
  row: ParsedListing['rows'][number],
  files: { path: string; fileId: string | null }[],
) {
  return {
    key: row.key,
    n: row.n,
    groupTitle: row.group,
    label: row.label,
    value: row.value,
    limit: row.limit,
    locale: row.locale,
    where: row.where,
    do: row.do,
    when: row.when,
    link: row.link,
    note: row.note,
    files,
    fileIds: files.flatMap((file) => (file.fileId === null ? [] : [file.fileId])),
  };
}

/** The listing files of a sync, parsed, or their problems. */
export function parsedListingFiles(files: ListingSyncRequest['files']): readonly ParsedListing[] {
  const parsed = parseListingFiles(files);
  if (!parsed.ok) {
    throw new SyncProblems(parsed.problems.map((one) => `${one.file}:${one.line}: ${one.message}`));
  }
  return parsed.listings;
}

/**
 * `POST /workspaces/:ws/projects/:p/listings/sync`, under `listing.sync`. Every
 * listing file: the definitions are replaced and each row's done mark is kept by its id.
 * A file with a problem fails the sync with the file and line, and nothing is changed.
 * `turnkeel sync` sends the listings with the gates to `POST .../sync` (`syncProject`).
 */
export async function syncListings(
  ctx: ServiceContext,
  slug: string,
  project: string | undefined,
  input: ListingSyncRequest,
): Promise<ListingSyncResponse> {
  const workspace = await openWorkspace(ctx, slug);
  const opened = await projectOfCall(ctx, workspace, project, 'listing.sync');
  await authorize(ctx, 'listing.sync', { workspaceId: workspace.id, projectId: opened.id });
  const run = async (tx: Executor) => {
    try {
      return await applyListingSync(
        ctx,
        tx,
        workspace.id,
        opened.id,
        parsedListingFiles(input.files),
        {
          dryRun: input.dryRun === true,
          uploads: input.uploads ?? {},
          commit: input.commit ?? null,
          branch: input.branch ?? null,
        },
      );
    } catch (error) {
      if (error instanceof SyncProblems) {
        throw new HttpError('sync_failed', messages.items.listingSyncFailed(error.problems));
      }
      throw error;
    }
  };
  return input.dryRun === true ? dryRunOf(ctx, run) : keptTransaction(ctx, workspace.id, run);
}

/**
 * A listing sync inside `tx`, which the caller opened.
 *
 * - When a row's value, label or files change, its done mark is cleared: the tick was for
 *   what the row said before.
 * - Every value over its limit is reported.
 * - The files the rows name: a dry run answers with each path and the SHA-256 of the
 *   file the server holds for it, and the call that applies takes `uploads`, the map of
 *   path to the `fileId` the CLI uploaded with the purpose `listing_file`. A path
 *   with neither an upload nor a file held throws `SyncProblems` with its row's file and
 *   line.
 * - A listing that left the files is marked removed, and comes back when its file does.
 */
export async function applyListingSync(
  ctx: ServiceContext,
  tx: Executor,
  workspaceId: string,
  projectId: string,
  parsedListings: readonly ParsedListing[],
  input: {
    dryRun: boolean;
    uploads: Readonly<Record<string, string>>;
    commit: string | null;
    branch: string | null;
  },
): Promise<ListingSyncResponse> {
  const { dryRun } = input;
  const uploads = new Map(
    Object.entries(input.uploads).map(([path, id]) => [path, id.toLowerCase()]),
  );
  const repos = reposOf(tx, workspaceId);
  await repos.workspace.lock();
  await assertLiveProject(repos, projectId);
  const now = nowOf(ctx);
  const stamp = stampOf(ctx, now);
  const answer: ListingSyncResponse = {
    dryRun,
    created: [],
    updated: [],
    removed: [],
    unchanged: 0,
    overLimit: [],
    untick: [],
    files: [],
  };
  const existing = await repos.listings.list([projectId]);
  const existingRows = await repos.listings.rows(existing.map((row) => row.id));
  const byKey = new Map(existing.map((row) => [row.key.toLowerCase(), row]));
  const keyOfListing = new Map(existing.map((row) => [row.id, row.key.toLowerCase()]));

  // The file the server holds for each path the project's rows name now.
  const held = new Map<string, string>();
  for (const row of existingRows) {
    for (const entry of row.files) if (entry.fileId !== null) held.set(entry.path, entry.fileId);
  }
  // The listings that name each path in this sync: a file another person uploaded may be
  // given again only for a listing it is already attached to.
  const naming = new Map<string, Set<string>>();
  for (const listing of parsedListings) {
    for (const row of listing.rows) {
      for (const path of row.files) {
        naming.set(path, (naming.get(path) ?? new Set()).add(listing.key.toLowerCase()));
      }
    }
  }
  const paths = [...naming.keys()].sort();
  for (const path of paths) {
    const fileId = held.get(path);
    const file = fileId === undefined ? null : await repos.files.get(fileId);
    answer.files.push({ path, sha256: file?.readyAt != null ? file.sha256 : null });
  }

  // On the call that applies, every path has a file: the one uploaded now, or the one held.
  const fileOf = new Map<string, string | null>();
  for (const path of paths) {
    const uploaded = uploads.get(path);
    if (uploaded !== undefined) {
      if (!dryRun) {
        const listings = naming.get(path) ?? new Set<string>();
        await usableFile(ctx, repos, uploaded, {
          projectId,
          purpose: 'listing_file',
          attachedHere: (id) =>
            existingRows.some(
              (row) =>
                row.fileIds.includes(id) && listings.has(keyOfListing.get(row.listingId) ?? ''),
            ),
        });
      }
      fileOf.set(path, uploaded);
    } else fileOf.set(path, held.get(path) ?? null);
  }
  if (!dryRun) {
    const missing = parsedListings.flatMap((listing) =>
      listing.rows.flatMap((row) =>
        row.files
          .filter((path) => fileOf.get(path) == null)
          .map(
            (path) =>
              `${listing.sourceFile}:${row.fileLines[path] ?? row.line}: ${messages.items.listingFileNotUploaded}`,
          ),
      ),
    );
    if (missing.length > 0) throw new SyncProblems(missing);
  }

  for (const listing of parsedListings) {
    for (const row of listing.rows) {
      if (row.limit !== null && characterCount(row.value) > row.limit) {
        answer.overLimit.push({
          listing: listing.key,
          row: row.key,
          file: listing.sourceFile,
          line: row.line,
          length: characterCount(row.value),
          limit: row.limit,
        });
      }
    }
    const current = byKey.get(listing.key.toLowerCase());
    const definition = {
      title: listing.title,
      store: listing.store,
      intro: listing.intro,
      groups: [...listing.groups],
      sourceFile: listing.sourceFile,
    };
    const filesOf = (row: ParsedListing['rows'][number]) =>
      row.files.map((path) => ({ path, fileId: fileOf.get(path) ?? null }));
    if (!current) {
      answer.created.push(listing.key);
      if (dryRun) continue;
      const created = await repos.listings.create(
        { projectId, key: listing.key, ...definition },
        stamp,
      );
      for (const row of listing.rows)
        await repos.listings.addRow(created.id, rowValues(row, filesOf(row)));
      await appendEvent(ctx, repos, {
        type: 'listing.synced',
        subject: { type: 'listing', id: created.id },
        projectId,
        data: {
          created: true,
          key: listing.key,
          rows: listing.rows.length,
          commit: input.commit,
          branch: input.branch,
        },
      });
      continue;
    }
    byKey.delete(listing.key.toLowerCase());
    const changes: Record<string, [unknown, unknown]> = {};
    for (const [field, after] of Object.entries(definition)) {
      const before = (current as Record<string, unknown>)[field];
      if (!sameJson(before, after)) changes[field] = [before ?? null, after ?? null];
    }
    if (current.removedAt !== null) changes.removedAt = [time(current.removedAt), null];
    const own = existingRows.filter((row) => row.listingId === current.id);
    const ownByKey = new Map(own.map((row) => [row.key.toLowerCase(), row]));
    const rowChanges: string[] = [];
    const writes: (() => Promise<unknown>)[] = [];
    for (const row of listing.rows) {
      const values = rowValues(row, filesOf(row));
      const before = ownByKey.get(row.key.toLowerCase());
      if (!before) {
        rowChanges.push(row.key);
        writes.push(() => repos.listings.addRow(current.id, values));
        continue;
      }
      ownByKey.delete(row.key.toLowerCase());
      const differs = (Object.entries(values) as [keyof typeof values, unknown][]).some(
        ([field, after]) => !sameJson((before as Record<string, unknown>)[field], after),
      );
      if (!differs) continue;
      rowChanges.push(row.key);
      // A new value, label or file clears the done mark, which was given for
      // what the row said before. A new note, limit or place keeps it.
      const untick =
        before.doneAt !== null &&
        (before.value !== values.value ||
          before.label !== values.label ||
          !sameJson(before.files, values.files));
      if (untick) answer.untick.push({ listing: listing.key, row: row.key });
      writes.push(() =>
        repos.listings.updateRow(before.id, {
          ...values,
          ...(untick
            ? { doneAt: null, doneByKind: null, doneById: null, doneAgentId: null, doneQuote: null }
            : {}),
        }),
      );
    }
    for (const gone of ownByKey.values()) {
      rowChanges.push(gone.key);
      writes.push(() => repos.listings.removeRow(gone.id));
    }
    if (Object.keys(changes).length === 0 && rowChanges.length === 0) {
      answer.unchanged += 1;
      continue;
    }
    answer.updated.push(listing.key);
    if (dryRun) continue;
    // Rows are renumbered in the order of the file; their places move first, out of the way.
    for (const write of writes) await write();
    await repos.listings.update(current.id, { ...definition, removedAt: null }, stamp);
    await appendEvent(ctx, repos, {
      type: 'listing.synced',
      subject: { type: 'listing', id: current.id },
      projectId,
      data: {
        ...changes,
        rows: rowChanges,
        untick: answer.untick.filter((one) => one.listing === listing.key).map((one) => one.row),
        commit: input.commit,
        branch: input.branch,
      },
    });
  }

  for (const gone of byKey.values()) {
    if (gone.removedAt !== null) continue;
    answer.removed.push(gone.key);
    if (dryRun) continue;
    await repos.listings.update(gone.id, { removedAt: now }, stamp);
    await appendEvent(ctx, repos, {
      type: 'listing.synced',
      subject: { type: 'listing', id: gone.id },
      projectId,
      data: {
        removedAt: [null, now.toISOString()],
        commit: input.commit,
        branch: input.branch,
      },
    });
  }
  return answer;
}

// --- The done mark ----------------------------------------------------------------------

/** Before the kept answer of a tick is given again: the same checks now. */
export async function checkKeptListingMark(
  ctx: ServiceContext,
  idParam: string,
  input: ListingRowDoneRequest,
  workspaceId: string,
): Promise<void> {
  const place = await openPlace(ctx, 'listing', idParam, 'listing.mark');
  if (place.workspace.id !== workspaceId) throw notFound();
  await authorizeOnWord(
    ctx,
    'listing.mark',
    { workspaceId: place.workspace.id, projectId: place.projectId },
    input,
  );
}

/**
 * `PUT /listings/:id/rows/:key/done`, under `listing.mark`: `done: true` ticks the
 * row and `false` unticks it. By hand's Undo is the same call with the other value. The
 * same value again changes nothing and appends nothing. A person ticks it
 * directly; an agent with gates:pass on the word of `onWordOf`, and the row then keeps that
 * person in `doneBy` and the agent and its quote beside them.
 */
export async function markListingRow(
  ctx: ServiceContext,
  idParam: string,
  rowKey: string,
  input: ListingRowDoneRequest,
): Promise<Listing | AgentListingAnswer> {
  const place = await openPlace(ctx, 'listing', idParam, 'listing.mark');
  const onWord = await authorizeOnWord(
    ctx,
    'listing.mark',
    { workspaceId: place.workspace.id, projectId: place.projectId },
    input,
  );
  return keptTransaction(ctx, place.workspace.id, async (tx) => {
    const repos = reposOf(tx, place.workspace.id);
    await repos.workspace.lock();
    const listing = await repos.listings.get(place.id);
    if (!listing) throw notFound();
    await assertLiveProject(repos, listing.projectId);
    if (listing.removedAt !== null) throw new HttpError('conflict', messages.items.listingRemoved);
    const row = (await repos.listings.rows([listing.id])).find(
      (one) => one.key.toLowerCase() === rowKey.toLowerCase(),
    );
    if (!row) throw new HttpError('not_found', messages.items.noSuchRow);
    if ((row.doneAt !== null) !== input.done) {
      const now = nowOf(ctx);
      const agent = onWordAgent(ctx, onWord);
      await repos.listings.updateRow(
        row.id,
        input.done
          ? {
              doneAt: now,
              // The person whose word it was, or the person who ticked it.
              doneByKind: 'user',
              doneById: actingPerson(ctx, onWord),
              doneAgentId: agent.agentId,
              doneQuote: agent.quote,
            }
          : { doneAt: null, doneByKind: null, doneById: null, doneAgentId: null, doneQuote: null },
      );
      await repos.listings.touch(listing.id, stampOf(ctx, now));
      await appendEvent(ctx, repos, {
        type: 'listing.row_marked',
        subject: { type: 'listing', id: listing.id },
        projectId: listing.projectId,
        data: { row: row.key, done: input.done, ...onWordEvent(onWord) },
      });
    }
    const fresh = (await repos.listings.get(listing.id)) ?? listing;
    const present = (await presentListings(repos, [fresh]))[0]!;
    if (ctx.caller.principal.kind !== 'agent') return present;
    const labels = new Labels(await loadDirectory(tx, place.workspace.id));
    return { ...listingForAgent(present, labels), notice: HUMAN_TEXT_NOTICE };
  });
}

/** A listing as an agent reads it after a tick, with the closing line. */
export type AgentListingAnswer = AgentListing & { notice: string };

/** The listings of the projects with how many rows of each are not marked done, for Your turn and By hand. */
export async function openRowsOf(
  executor: Executor,
  workspaceId: string,
  projectIds: readonly string[],
): Promise<{ listing: ListingRow; left: number }[]> {
  const repos = reposOf(executor, workspaceId);
  const listings = (await repos.listings.list(projectIds)).filter((row) => row.removedAt === null);
  const rows = await repos.listings.rows(listings.map((row) => row.id));
  return listings.map((listing) => ({
    listing,
    left: rows.filter((row) => row.listingId === listing.id && row.doneAt === null).length,
  }));
}
