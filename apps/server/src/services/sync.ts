import type { Action } from '@turnkeel/core';
import type { ProjectSyncRequest, ProjectSyncResponse } from '@turnkeel/protocol';
import type { Executor } from '@turnkeel/db';
import { HttpError } from '../http/errors.js';
import { messages } from '../messages.js';
import { authorize, openWorkspace } from './access.js';
import { keptTransaction, type ServiceContext } from './context.js';
import { applyGateSync, dryRunOf, parsedGateFiles, SyncProblems } from './gates.js';
import { projectOfCall } from './keys.js';
import { applyListingSync, parsedListingFiles } from './listings.js';

/*
 * `POST /workspaces/:ws/projects/:p/sync`, what `turnkeel sync` calls: the gate files, the
 * listing files and the docs in one transaction, so a
 * sync applies all of it or nothing. Each part sent is under its own action: `gate.sync`,
 * `listing.sync` and `doc.sync`. A part that is null is left as it is, so a project with
 * docs and no gate files syncs its docs alone. The problems of every file
 * are given together, one a line, each with its file and line; none of them changes
 * anything.
 */

/** The actions a sync needs: one for each part it sends. */
export function syncActions(input: Pick<ProjectSyncRequest, 'gates' | 'listings' | 'docs'>) {
  const actions: Action[] = [];
  if (input.gates !== null) actions.push('gate.sync');
  if (input.listings !== null) actions.push('listing.sync');
  if ((input.docs ?? null) !== null) actions.push('doc.sync');
  return actions as ('gate.sync' | 'listing.sync' | 'doc.sync')[];
}

export async function syncProject(
  ctx: ServiceContext,
  slug: string,
  project: string | undefined,
  input: ProjectSyncRequest,
): Promise<ProjectSyncResponse> {
  const workspace = await openWorkspace(ctx, slug);
  const actions = syncActions(input);
  const opened = await projectOfCall(ctx, workspace, project, actions[0] ?? 'gate.sync');
  for (const action of actions) {
    await authorize(ctx, action, { workspaceId: workspace.id, projectId: opened.id });
  }
  const dryRun = input.dryRun === true;
  const options = { dryRun, commit: input.commit ?? null, branch: input.branch ?? null };
  const docsPart = input.docs ?? null;
  // The docs are read in a worker before the transaction opens: a doc that
  // takes long to read holds no lock and no connection.
  const docsRead: { docs: readonly ParsedDoc[] | null; problems: string[] } = {
    docs: null,
    problems: [],
  };
  if (docsPart !== null) {
    try {
      docsRead.docs = await readDocs(docsPart.docs);
    } catch (error) {
      if (!(error instanceof SyncProblems)) throw error;
      docsRead.problems.push(...error.problems);
    }
  }
  const run = async (tx: Executor): Promise<ProjectSyncResponse> => {
    const gateProblems: string[] = [];
    const listingProblems: string[] = [];
    const docProblems: string[] = [...docsRead.problems];
    const collect = async <T>(into: string[], part: () => Promise<T>): Promise<T | null> => {
      try {
        return await part();
      } catch (error) {
        if (!(error instanceof SyncProblems)) throw error;
        into.push(...error.problems);
        return null;
      }
    };
    // Every file is parsed first, so the problems of every kind come back together.
    const gates =
      input.gates === null
        ? null
        : await collect(gateProblems, () => Promise.resolve(parsedGateFiles(input.gates ?? [])));
    const listings =
      input.listings === null
        ? null
        : await collect(listingProblems, () =>
            Promise.resolve(parsedListingFiles(input.listings ?? [])),
          );
    const docs = docsRead.docs;
    const gateAnswer =
      gates === null
        ? null
        : await collect(gateProblems, async () => {
            const answer = await applyGateSync(ctx, tx, workspace.id, opened.id, gates, options);
            // The files as synced, and the pending file changes they bring.
            const delivered = await recordGateFiles(
              ctx,
              tx,
              workspace.id,
              opened.id,
              input.gates ?? [],
              options,
            );
            return { ...answer, delivered };
          });
    const listingAnswer =
      listings === null
        ? null
        : await collect(listingProblems, () =>
            applyListingSync(ctx, tx, workspace.id, opened.id, listings, {
              ...options,
              uploads: input.uploads ?? {},
            }),
          );
    const docAnswer =
      docs === null || docsPart === null
        ? null
        : await collect(docProblems, () =>
            applyDocSync(ctx, tx, workspace.id, opened, docs, {
              ...options,
              images: docsPart.images ?? {},
            }),
          );
    if (gateProblems.length > 0 || listingProblems.length > 0 || docProblems.length > 0) {
      // Thrown inside the transaction, so whatever was written is rolled back.
      throw syncFailed(gateProblems, listingProblems, docProblems);
    }
    return { dryRun, gates: gateAnswer, listings: listingAnswer, docs: docAnswer };
  };
  return dryRun ? dryRunOf(ctx, run) : keptTransaction(ctx, workspace.id, run);
}
