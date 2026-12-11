import {
  can,
  canCreatePartyInGateSync,
  holdsCheckChange,
  parseGateFiles,
  principalRef,
  weakensGate,
  type ParsedGate,
} from '@turnkeel/core';
import {
  toGate,
  type Executor,
  type GateEvidenceRow,
  type GatePatch,
  type GateRow,
  type ProjectRow,
  type Repositories,
  type Transaction,
  type WorkspaceRow,
} from '@turnkeel/db';
import {
  HUMAN_TEXT_NOTICE,
  partyNameSchema,
  type AgentGateCheckResponse,
  type AgentGateList,
  type Gate,
  type GateCheckRequest,
  type GateCheckResponse,
  type GateList,
  type GateListQuery,
  type AgentGate,
  type GateConfirmRequest,
  type GateStateRequest,
  type GateSyncRequest,
  type GateSyncResponse,
  type HeldChange,
  type Ref,
} from '@turnkeel/protocol';
import { HttpError, notFound } from '../http/errors.js';
import { messages } from '../messages.js';
import { authorize, openWorkspace, reposOf } from './access.js';
import { checkInstallOf, installForGate } from './connectors.js';
import { loadDirectory, type Directory } from './directory.js';
import { usableFile } from './files.js';
import { projectOfCall } from './keys.js';
import { openPlace } from './places.js';
import { Labels } from './present.js';
import { gateForAgent } from './present-items.js';

/*
 * Gates: defined in the product's repository and synced, their checks
 * and their state. The back end of Launch's Checklist.
 * Every sync arrives with an agent token or a person's session, and a sync can never
 * weaken a gate that an agent may not pass.
 */

const time = (value: Date) => value.toISOString();

export async function presentGates(
  _ctx: ServiceContext | null,
  repos: Repositories,
  rows: readonly GateRow[],
): Promise<Gate[]> {
  const evidence = await repos.gates.evidence(rows.map((row) => row.id));
  const byGate = new Map<string, GateEvidenceRow[]>();
  for (const entry of evidence)
    byGate.set(entry.gateId, [...(byGate.get(entry.gateId) ?? []), entry]);
  // The install each `pass: check` gate's check runs on, with how it last ran.
  const checked = [
    ...new Set(rows.filter((row) => row.pass === 'check').map((row) => row.projectId)),
  ];
  const installs = await repos.connectorInstalls.ofProjects(checked);
  return rows.map((row) => {
    const install = installForGate(row, installs);
    return toGate(row, byGate.get(row.id) ?? [], install === null ? null : checkInstallOf(install));
  });
}

// --- Reading ------------------------------------------------------------------------

/** `GET /workspaces/:ws/projects/:p/gates` and `list_gates`, under `gate.read`. */
export async function listGates(
  ctx: ServiceContext,
  slug: string,
  project: string | undefined,
  query: GateListQuery,
): Promise<GateList | AgentGateList> {
  const workspace = await openWorkspace(ctx, slug);
  const projects = await projectsToList(ctx, workspace, project, 'gate.read');
  const repos = reposOf(ctx.db, workspace.id);
  const directory = await loadDirectory(ctx.db, workspace.id);
  let rows = await repos.gates.list(projects.map((one) => one.id));
  if (query.state !== undefined) rows = rows.filter((row) => query.state?.includes(row.state));
  if (query.waitsOn !== undefined) {
    const ref = resolveName(directory, query.waitsOn);
    // As list_cards does: a name nobody has is a 422 that names the field, not the name.
    if (ref === null) throw new HttpError('unknown_holder', messages.items.unknownWaitsOn);
    rows = rows.filter((row) => row.waitsOnKind === ref.kind && row.waitsOnId === ref.id);
  }
  const items = await presentGates(ctx, repos, rows);
  if (ctx.caller.principal.kind !== 'agent') return { items };
  const labels = new Labels(directory);
  return { items: items.map((gate) => gateForAgent(gate, labels)), notice: HUMAN_TEXT_NOTICE };
}

/**
 * The projects a list covers: the one named, or, without `project`, every
 * project the caller reaches; each needs the read action.
 */
export async function projectsToList(
  ctx: ServiceContext,
  workspace: WorkspaceRow,
  project: string | undefined,
  action: 'gate.read' | 'asset.read' | 'decision.read' | 'build.read' | 'post.read',
): Promise<ProjectRow[]> {
  if (project !== undefined) {
    const one = await projectOfCall(ctx, workspace, project, action);
    await authorize(ctx, action, { workspaceId: workspace.id, projectId: one.id });
    return [one];
  }
  const all = await reposOf(ctx.db, workspace.id).projects.list();
  const readable = all.filter(
    (one) =>
      can(ctx.caller.principal, action, { workspaceId: workspace.id, projectId: one.id }).allowed,
  );
  if (readable.length === 0 && ctx.caller.principal.kind === 'agent') {
    // A token with no scope that reads these: the answer names the rule.
    await authorize(ctx, action, {
      workspaceId: workspace.id,
      projectId: ctx.caller.principal.projectIds[0] ?? null,
    });
  }
  return readable;
}

/** A person, an agent or a party named as in a gate file: `@handle`, `agent:name`, a party's name. */
function resolveName(directory: Directory, name: string): Ref | null {
  if (name.startsWith('@')) {
    const handle = name.slice(1).toLowerCase();
    const person = [...directory.people.values()].find(
      (one) => one.handle?.toLowerCase() === handle,
    );
    return person ? { kind: 'user', id: person.userId } : null;
  }
  if (name.toLowerCase().startsWith('agent:')) {
    const agent = directory.agents.find(
      (one) => one.name.toLowerCase() === name.slice(6).toLowerCase(),
    );
    return agent ? { kind: 'agent', id: agent.id } : null;
  }
  const partyName = name.toLowerCase().startsWith('party:') ? name.slice(6).trim() : name;
  const party = [...directory.parties.values()].find(
    (one) => one.name.toLowerCase() === partyName.toLowerCase(),
  );
  return party ? { kind: 'party', id: party.id } : null;
}

// --- Sync ---------------------------------------------------------------------------

interface Resolved {
  readonly gate: ParsedGate;
  readonly waitsOn: Ref;
  /** The milestone the file names, of the project and not removed. */
  readonly milestoneId: string | null;
}

/** What a sync writes for a gate's definition from its file. */
function definitionOf(item: Resolved) {
  const { gate } = item;
  return {
    area: gate.area,
    title: gate.title,
    body: gate.body,
    order: gate.order,
    waitsOnKind: item.waitsOn.kind,
    waitsOnId: item.waitsOn.id,
    check: gate.check,
    due: gate.due,
    milestoneId: item.milestoneId,
    byHand: gate.byHand,
    where: gate.where,
    link: gate.link,
    sourceFile: gate.sourceFile,
  };
}

/** The problems a sync's files have, one a line, each `file:line: message`. */
export class SyncProblems extends Error {
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(problems.join('\n'));
    this.problems = problems;
  }
}

/** The gate files of a sync, parsed, or their problems. */
export function parsedGateFiles(files: GateSyncRequest['files']): readonly ParsedGate[] {
  const parsed = parseGateFiles(files);
  if (!parsed.ok) {
    throw new SyncProblems(parsed.problems.map((one) => `${one.file}:${one.line}: ${one.message}`));
  }
  return parsed.gates;
}

/** A check as a sync's answer names it: `connector.name`, or null for none. */
const checkName = (check: GateRow['check']) =>
  check === null ? null : `${check.connector}.${check.name}`;

/**
 * `POST /workspaces/:ws/projects/:p/gates/sync`, under `gate.sync`. Every gate
 * file: the definitions are replaced and each gate's state and evidence are kept by `id`.
 * A gate that left the files is marked removed. A file with a problem fails the sync with
 * the file and line, and nothing is changed. `turnkeel sync` sends the gates and the
 * listings together to `POST .../sync` (`syncProject`), which applies both or neither.
 */
export async function syncGates(
  ctx: ServiceContext,
  slug: string,
  project: string | undefined,
  input: GateSyncRequest,
): Promise<GateSyncResponse> {
  const workspace = await openWorkspace(ctx, slug);
  const opened = await projectOfCall(ctx, workspace, project, 'gate.sync');
  await authorize(ctx, 'gate.sync', { workspaceId: workspace.id, projectId: opened.id });
  const run = async (tx: Executor) => {
    try {
      const options = {
        dryRun: input.dryRun === true,
        commit: input.commit ?? null,
        branch: input.branch ?? null,
      };
      const answer = await applyGateSync(
        ctx,
        tx,
        workspace.id,
        opened.id,
        parsedGateFiles(input.files),
        options,
      );
      // The files as synced, and the pending file changes they bring.
      const delivered = await recordGateFiles(
        ctx,
        tx,
        workspace.id,
        opened.id,
        input.files,
        options,
      );
      return { ...answer, delivered };
    } catch (error) {
      if (error instanceof SyncProblems) {
        throw new HttpError('sync_failed', messages.items.syncFailed(error.problems));
      }
      throw error;
    }
  };
  return input.dryRun === true ? dryRunOf(ctx, run) : keptTransaction(ctx, workspace.id, run);
}

/** A dry run reads in a transaction it rolls back, so it can never write. */
export async function dryRunOf<T>(
  ctx: ServiceContext,
  run: (tx: Transaction) => Promise<T>,
): Promise<T> {
  let answer: T | null = null;
  await ctx.db
    .transaction(async (tx) => {
      answer = await run(tx);
      throw new DryRunDone();
    })
    .catch((error: unknown) => {
      if (!(error instanceof DryRunDone)) throw error;
    });
  return answer as T;
}

class DryRunDone extends Error {}

/**
 * A gate sync inside `tx`, which the caller opened. Throws `SyncProblems`
 * before it writes anything when a gate names what cannot be found.
 *
 * - R34: a change that would weaken a gate an agent may not pass is held on the gate and
 *   applies when a person confirms it: its `pass` moving away from `human` or `check`, a
 *   new check on a gate that stays `pass: check` (connector, name, install or params), and
 *   the removal of such a gate. While a change of `pass` or check is held the gate keeps
 *   both. Everything else applies. A held change that this sync no longer
 *   asks for is dropped.
 * - R35: a passed gate whose title, body, `pass` or check changes stays passed and is
 *   marked "Changed since it was passed".
 * - `dryRun` changes nothing and appends no event.
 */
export async function applyGateSync(
  ctx: ServiceContext,
  tx: Executor,
  workspaceId: string,
  projectId: string,
  parsedGates: readonly ParsedGate[],
  input: { dryRun: boolean; commit: string | null; branch: string | null },
): Promise<GateSyncResponse> {
  const { dryRun } = input;
  const repos = reposOf(tx, workspaceId);
  await repos.workspace.lock();
  const projectRow = await repos.projects.get(projectId);
  if (!projectRow) throw notFound();
  if (projectRow.archivedAt !== null) {
    throw new HttpError('project_archived', messages.errors.projectArchived);
  }
  const directory = await loadDirectory(tx, workspaceId);
  const owners = (await repos.members.list())
    .filter(({ member }) => member.role === 'owner')
    .sort((a, b) => a.member.createdAt.getTime() - b.member.createdAt.getTime());
  const problems: string[] = [];
  /** The parties this sync made, by the key of the gate that named them (no event of their own). */
  const newParties = new Map<string, { id: string; name: string }>();
  const resolved: Resolved[] = [];
  const installs = await repos.connectorInstalls.ofProjects([projectId]);
  const stamp = stampOf(ctx, now);
  const known = [...ctx.connectors.connectors.keys()].sort().join(', ');
  for (const gate of parsedGates) {
    // Each problem names the line of the field it is about, or the gate's heading.
    const at = (field: string) => `${gate.sourceFile}:${gate.fieldLines[field] ?? gate.line}`;
    if (gate.pass === 'check' && gate.check) {
      // Which install a check runs on: a connector the server has, a check
      // it declares, and an install the gate names or the project's one install. With no
      // install yet the gate syncs and shows "No install of <connector> yet".
      const { check } = gate;
      const connector = ctx.connectors.connectors.get(check.connector);
      if (!connector) {
        problems.push(`${at('check')}: ${messages.items.noConnector(known)}`);
        continue;
      }
      if (!Object.hasOwn(connector.checks ?? {}, check.name)) {
        const declared = Object.keys(connector.checks ?? {})
          .sort()
          .map((name) => `${check.connector}.${name}`)
          .join(', ');
        problems.push(`${at('check')}: ${messages.items.noSuchCheck(declared)}`);
        continue;
      }
      const ofConnector = installs.filter((one) => one.connector === check.connector);
      if (
        check.install !== null &&
        !ofConnector.some((one) => one.name.toLowerCase() === check.install?.toLowerCase())
      ) {
        const names = ofConnector.map((one) => one.name).sort();
        problems.push(`${at('install')}: ${messages.items.noSuchInstall(names.join(', '))}`);
        continue;
      }
      if (check.install === null && ofConnector.length > 1) {
        problems.push(`${at('check')}: ${messages.items.installRequired}`);
        continue;
      }
    }
    const name = gate.waitsOn.trim();
    let ref: Ref | null;
    if (name.toLowerCase() === '@owner') {
      // In a gate file @owner is always the workspace Owner who has held the role longest.
      const first = owners[0];
      ref = first ? { kind: 'user', id: first.member.userId } : null;
      if (!ref) problems.push(`${at('waitsOn')}: ${messages.items.noOwner}`);
    } else {
      ref = resolveName(directory, name);
      if (!ref && name.startsWith('@'))
        problems.push(`${at('waitsOn')}: ${messages.items.unknownHandleInFile}`);
      else if (!ref && name.toLowerCase().startsWith('agent:')) {
        problems.push(`${at('waitsOn')}: ${messages.items.unknownAgentInFile}`);
      } else if (!ref) {
        const partyName = name.toLowerCase().startsWith('party:') ? name.slice(6).trim() : name;
        const parsedName = partyNameSchema.safeParse(partyName);
        if (!makesParties) {
          problems.push(`${at('waitsOn')}: ${messages.items.newPartyInGateFile}`);
        } else if (!parsedName.success) {
          // Never repeats the name.
          problems.push(`${at('waitsOn')}: ${messages.items.badPartyNameInFile}`);
        } else if (nameOfSomeone(directory, parsedName.data)) {
          // A new party never takes a person's or an agent's name.
          problems.push(`${at('waitsOn')}: ${messages.items.partyNameOfSomeoneInFile}`);
        } else if (!dryRun) {
          const made = await repos.parties.findOrCreate(parsedName.data, stamp);
          if (made.created) {
            newParties.set(gate.key.toLowerCase(), { id: made.party.id, name: made.party.name });
            answerParties.push(made.party.name);
          }
          ref = { kind: 'party', id: made.party.id };
        } else {
          const wanted = parsedName.data.toLowerCase();
          if (!wouldMake.has(wanted)) wouldMake.set(wanted, parsedName.data);
          ref = { kind: 'party', id: '00000000-0000-4000-8000-000000000000' };
        }
      }
    }
    // R74: a milestone the project does not have, or one that is removed, fails the sync.
    let milestoneId: string | null = null;
    if (gate.milestone !== null) {
      const milestone = await repos.milestones.findByKey(projectId, gate.milestone);
      if (!milestone) {
        problems.push(`${at('milestone')}: ${messages.planning.unknownMilestone(gate.milestone)}`);
        continue;
      }
      milestoneId = milestone.id;
    }
    if (ref) resolved.push({ gate, waitsOn: ref, milestoneId });
  }
  if (problems.length > 0) throw new SyncProblems(problems);

  const answer: GateSyncResponse = {
    dryRun,
    created: [],
    updated: [],
    removed: [],
    held: [],
    dropped: [],
    changedSincePassed: [],
    unchanged: 0,
    partiesCreated: dryRun ? [...wouldMake.values()] : answerParties,
    delivered: [],
  };
  const existing = await repos.gates.list([projectId]);
  const byKey = new Map(existing.map((row) => [row.key.toLowerCase(), row]));
  const by = principalRef(ctx.caller.principal);
  const heldChange = (change: Pick<HeldChange, 'pass' | 'check' | 'remove'>): HeldChange => ({
    ...change,
    at: time(now),
    by,
    commit: input.commit,
  });
  const synced = async (row: GateRow, data: Record<string, unknown>) => {
    if (dryRun) return;
    const party = newParties.get(row.key.toLowerCase());
    await appendEvent(ctx, repos, {
      type: 'gate.synced',
      subject: { type: 'gate', id: row.id },
      projectId: row.projectId,
      data: {
        ...data,
        commit: input.commit,
        branch: input.branch,
        ...(party ? { partiesCreated: [party] } : {}),
      },
    });
  };

  for (const item of resolved) {
    const { gate } = item;
    const current = byKey.get(gate.key.toLowerCase());
    const definition = definitionOf(item);
    if (!current) {
      answer.created.push(gate.key);
      if (dryRun) continue;
      const row = await repos.gates.create(
        { projectId, key: gate.key, ...definition, pass: gate.pass },
        stamp,
      );
      await synced(row, { created: true, ...definition, pass: gate.pass });
      continue;
    }
    byKey.delete(gate.key.toLowerCase());
    // R34: what the file asks of `pass` and the check, and whether a person must confirm it.
    const passChanged = gate.pass !== current.pass;
    const checkChanged = !sameJson(current.check, gate.check);
    const holds =
      (passChanged && weakensGate(current.pass, gate.pass)) ||
      holdsCheckChange(current.pass, gate.pass, checkChanged);
    const patch: GatePatch = {};
    const changes: Record<string, [unknown, unknown]> = {};
    for (const [field, after] of Object.entries(definition)) {
      // A held change keeps the gate's check as it is until a person confirms it.
      if (field === 'check' && holds) continue;
      const before = (current as Record<string, unknown>)[field];
      if (!sameJson(before, after)) {
        changes[field] = [before ?? null, after ?? null];
        (patch as Record<string, unknown>)[field] = after;
      }
    }
    if (current.removedAt !== null) {
      changes.removedAt = [time(current.removedAt), null];
      patch.removedAt = null;
    }
    let held = current.heldChange;
    const asked: Pick<HeldChange, 'pass' | 'check'> = {
      ...(passChanged ? { pass: gate.pass } : {}),
      ...(checkChanged ? { check: gate.check } : {}),
    };
    if (holds) {
      // The same held change again keeps when and by whom it was first asked for.
      const same =
        held !== null &&
        held.remove !== true &&
        held.pass === asked.pass &&
        sameJson(held.check, asked.check) &&
        Object.hasOwn(held, 'check') === Object.hasOwn(asked, 'check');
      if (!same) {
        held = heldChange(asked);
        answer.held.push({
          key: gate.key,
          change: passChanged ? 'pass' : 'check',
          ...(passChanged ? { pass: gate.pass } : {}),
          ...(checkChanged ? { check: checkName(gate.check) } : {}),
        });
      }
    } else {
      if (passChanged) {
        changes.pass = [current.pass, gate.pass];
        patch.pass = gate.pass;
      }
      // The file asks for nothing that waits: a held change is no longer asked for.
      held = null;
    }
    if (!sameJson(held, current.heldChange)) {
      if (held === null) answer.dropped.push(gate.key);
      patch.heldChange = held;
    }
    // R35: a passed gate whose title, body, pass or check changes keeps its state, marked.
    const meaningful = ['title', 'body', 'pass', 'check'].some((field) => field in changes);
    if (current.state === 'passed' && meaningful && current.changedSincePassedAt === null) {
      patch.changedSincePassedAt = now;
      answer.changedSincePassed.push(gate.key);
    }
    if (Object.keys(patch).length === 0) {
      answer.unchanged += 1;
      continue;
    }
    if (Object.keys(changes).length > 0) answer.updated.push(gate.key);
    if (dryRun) continue;
    const row = (await repos.gates.update(current.id, patch, stamp)) ?? current;
    await synced(row, {
      ...changes,
      ...(answer.dropped.includes(gate.key) ? { droppedHeldChange: current.heldChange } : {}),
    });
    if (held !== null && !sameJson(held, current.heldChange)) {
      await appendEvent(ctx, repos, {
        type: 'gate.change_held',
        subject: { type: 'gate', id: row.id },
        projectId: row.projectId,
        data: {
          ...(held.pass === undefined ? {} : { pass: [current.pass, held.pass] }),
          ...(held.check === undefined ? {} : { check: [current.check, held.check] }),
        },
      });
    }
  }

  // A gate that left the files: removed, or, for a gate an agent may not pass, held.
  for (const current of byKey.values()) {
    if (current.removedAt !== null) continue;
    if (weakensGate(current.pass, 'removed')) {
      if (current.heldChange?.remove === true) {
        answer.unchanged += 1;
        continue;
      }
      answer.held.push({ key: current.key, change: 'remove' });
      if (dryRun) continue;
      const row =
        (await repos.gates.update(
          current.id,
          { heldChange: heldChange({ remove: true }) },
          stamp,
        )) ?? current;
      await appendEvent(ctx, repos, {
        type: 'gate.change_held',
        subject: { type: 'gate', id: row.id },
        projectId: row.projectId,
        data: { remove: true },
      });
      continue;
    }
    answer.removed.push(current.key);
    if (dryRun) continue;
    const row =
      (await repos.gates.update(current.id, { removedAt: now, heldChange: null }, stamp)) ??
      current;
    await synced(row, { removedAt: [null, time(now)] });
  }
  return answer;
}

// --- Checks and state -----------------------------------------------------------------

async function openGate(
  ctx: ServiceContext,
  idParam: string,
  action: 'gate.check' | 'gate.pass' | 'gate.confirm_change',
): Promise<{ workspace: WorkspaceRow; gate: GateRow }> {
  const place = await openPlace(ctx, 'gate', idParam, action);
  const gate = await reposOf(ctx.db, place.workspace.id).gates.get(place.id);
  if (!gate) throw notFound();
  return { workspace: place.workspace, gate };
}

/** The gate a key names in a project (`check_gate`, and `pass_gate` with its action). */
export async function gateIdByKey(
  ctx: ServiceContext,
  slug: string,
  project: string | undefined,
  key: string,
  action: 'gate.check' | 'gate.pass' | 'gate.confirm_change' = 'gate.check',
): Promise<string> {
  const workspace = await openWorkspace(ctx, slug);
  const opened = await projectOfCall(ctx, workspace, project, action);
  const gate = await reposOf(ctx.db, workspace.id).gates.findByKey(opened.id, key);
  if (!gate) throw notFound();
  return gate.id;
}

/**
 * `POST /gates/:id/check` and `check_gate`, under `gate.check`. Adds the
 * evidence and sets the state only on a `pass: agent` gate. On a `pass: human` gate the
 * state stays and the answer says `needsHuman`; on a `pass: check` gate it says
 * `needsCheck`, because only its connector check sets that state. While a change that
 * would weaken a human gate is held, the gate is still human.
 */
export async function checkGate(
  ctx: ServiceContext,
  idParam: string,
  input: GateCheckRequest,
): Promise<GateCheckResponse | AgentGateCheckResponse> {
  const { workspace, gate: opened } = await openGate(ctx, idParam, 'gate.check');
  const setsState = opened.pass === 'agent' && input.result !== undefined;
  await authorize(ctx, 'gate.check', {
    workspaceId: workspace.id,
    projectId: opened.projectId,
    pass: opened.pass,
    setsState,
  });
  return keptTransaction(ctx, workspace.id, async (tx) => {
    const repos = reposOf(tx, workspace.id);
    await repos.workspace.lock();
    const gate = await repos.gates.get(opened.id);
    if (!gate) throw notFound();
    if (gate.removedAt !== null) throw new HttpError('conflict', messages.items.gateRemoved);
    const now = nowOf(ctx);
    const by = principalRef(ctx.caller.principal);
    const earlier = await repos.gates.evidence([gate.id]);
    if (input.evidence.fileId !== undefined) {
      await usableFile(ctx, repos, input.evidence.fileId, {
        projectId: gate.projectId,
        purpose: 'gate_evidence',
        attachedHere: (fileId) => earlier.some((entry) => entry.fileId === fileId),
      });
    }
    const next = input.result === 'pass' ? 'passed' : 'failed';
    const stateChanged = gate.pass === 'agent' && input.result !== undefined && gate.state !== next;
    // The same check again, by the same principal, with nothing new, changes nothing and
    // appends no event: the newest evidence already says it.
    const newest = earlier.reduce<(typeof earlier)[number] | null>(
      (latest, entry) => (latest === null || entry.at >= latest.at ? entry : latest),
      null,
    );
    const repeat =
      !stateChanged &&
      newest !== null &&
      newest.byKind === by.kind &&
      newest.byId === by.id.toLowerCase() &&
      newest.result === (input.result ?? null) &&
      newest.text === input.evidence.text &&
      newest.url === (input.evidence.url ?? null) &&
      newest.fileId === (input.evidence.fileId?.toLowerCase() ?? null);
    if (repeat) return checkAnswer(ctx, tx, workspace.id, gate, false);
    const evidence = await repos.gates.addEvidence({
      gateId: gate.id,
      at: now,
      byKind: by.kind,
      byId: by.id,
      text: input.evidence.text,
      url: input.evidence.url ?? null,
      fileId: input.evidence.fileId?.toLowerCase() ?? null,
      result: input.result ?? null,
    });
    await appendEvent(ctx, repos, {
      type: 'gate.checked',
      subject: { type: 'gate', id: gate.id },
      projectId: gate.projectId,
      data: {
        result: input.result ?? null,
        evidenceId: evidence.id,
        text: evidence.text,
        url: evidence.url,
        fileId: evidence.fileId,
      },
    });
    let row = gate;
    if (stateChanged) {
      row =
        (await repos.gates.update(
          gate.id,
          {
            state: next,
            stateAt: now,
            stateByKind: by.kind,
            stateById: by.id,
            // An agent's own check is its own, on nobody's word.
            stateAgentId: null,
            stateQuote: null,
            changedSincePassedAt: null,
          },
          stampOf(ctx, now),
        )) ?? gate;
      await appendEvent(ctx, repos, {
        type: 'gate.state_changed',
        subject: { type: 'gate', id: gate.id },
        projectId: gate.projectId,
        data: { state: [gate.state, next] },
      });
    }
    return checkAnswer(ctx, tx, workspace.id, row, stateChanged);
  });
}

/** The answer of a check: the gate as it is, whether the state changed, and what it still needs. */
async function checkAnswer(
  ctx: ServiceContext,
  tx: Executor,
  workspaceId: string,
  gate: GateRow,
  stateChanged: boolean,
): Promise<GateCheckResponse | AgentGateCheckResponse> {
  const repos = reposOf(tx, workspaceId);
  const [present] = await presentGates(ctx, repos, [gate]);
  const answer: GateCheckResponse = {
    gate: present!,
    stateChanged,
    ...(gate.pass === 'human' ? { needsHuman: true as const } : {}),
    ...(gate.pass === 'check' ? { needsCheck: true as const } : {}),
  };
  if (ctx.caller.principal.kind !== 'agent') return answer;
  const labels = new Labels(await loadDirectory(tx, workspaceId));
  return { ...answer, gate: gateForAgent(answer.gate, labels), notice: HUMAN_TEXT_NOTICE };
}

/** A gate as the caller reads it: an agent's with its texts wrapped and the closing line. */
export type GateAnswer = Gate | (AgentGate & { notice: string });

/**
 * `POST /gates/:id/state`, under `gate.pass`: passed, failed, not applicable,
 * or open again. A person sets it directly; an agent with gates:pass sets it on the word
 * of `onWordOf`, a person who may set it there, and the gate then keeps that person in
 * `stateBy` and the agent and its quote beside them. Refused with 409
 * naming R16 on a `pass: check` gate. Clears "Changed since it was passed".
 */
export async function setGateState(
  ctx: ServiceContext,
  idParam: string,
  input: GateStateRequest,
): Promise<GateAnswer> {
  const { workspace, gate: opened } = await openGate(ctx, idParam, 'gate.pass');
  const onWord = await authorizeGateState(ctx, workspace.id, opened, input);
  return keptTransaction(ctx, workspace.id, async (tx) => {
    const repos = reposOf(tx, workspace.id);
    await repos.workspace.lock();
    const gate = await repos.gates.get(opened.id);
    if (!gate) throw notFound();
    if (gate.removedAt !== null) throw new HttpError('conflict', messages.items.gateRemoved);
    if (gate.state === input.state && gate.changedSincePassedAt === null) {
      return gateAnswer(ctx, tx, workspace.id, gate);
    }
    const now = nowOf(ctx);
    const agent = onWordAgent(ctx, onWord);
    const row =
      (await repos.gates.update(
        gate.id,
        {
          state: input.state,
          stateAt: now,
          // The person whose word it was, or the person who pressed it.
          stateByKind: 'user',
          stateById: actingPerson(ctx, onWord),
          stateAgentId: agent.agentId,
          stateQuote: agent.quote,
          changedSincePassedAt: null,
        },
        stampOf(ctx, now),
      )) ?? gate;
    await appendEvent(ctx, repos, {
      type: 'gate.state_changed',
      subject: { type: 'gate', id: gate.id },
      projectId: gate.projectId,
      data: { state: [gate.state, input.state], ...onWordEvent(onWord) },
    });
    return gateAnswer(ctx, tx, workspace.id, row);
  });
}

/** Before the kept answer of a confirm is given again: the same checks now. */
export async function checkKeptGateConfirm(
  ctx: ServiceContext,
  idParam: string,
  input: GateConfirmRequest,
  workspaceId: string,
): Promise<void> {
  const { workspace, gate } = await openGate(ctx, idParam, 'gate.confirm_change');
  if (workspace.id !== workspaceId) throw notFound();
  await authorizeOnWord(
    ctx,
    'gate.confirm_change',
    { workspaceId: workspace.id, projectId: gate.projectId },
    input,
  );
}

/**
 * `POST /gates/:id/confirm-change`, under `gate.confirm_change`: applies the held change.
 * A person confirms directly; an agent with gates:pass only on the word of a person
 * who may confirm, and `gate.change_confirmed` names that person and the quote. The change
 * is held until then: a sync alone still never weakens a human gate.
 */
export async function confirmGateChange(
  ctx: ServiceContext,
  idParam: string,
  input: GateConfirmRequest = {},
): Promise<GateAnswer> {
  const { workspace, gate: opened } = await openGate(ctx, idParam, 'gate.confirm_change');
  const onWord = await authorizeOnWord(
    ctx,
    'gate.confirm_change',
    { workspaceId: workspace.id, projectId: opened.projectId },
    input,
  );
  return keptTransaction(ctx, workspace.id, async (tx) => {
    const repos = reposOf(tx, workspace.id);
    await repos.workspace.lock();
    const gate = await repos.gates.get(opened.id);
    if (!gate) throw notFound();
    const held = gate.heldChange;
    if (!held) throw new HttpError('conflict', messages.items.gateNoHeldChange);
    const now = nowOf(ctx);
    const patch: GatePatch = { heldChange: null };
    if (held.remove === true) patch.removedAt = now;
    if (held.pass !== undefined) patch.pass = held.pass;
    // A held check applies with the pass it came with.
    if (held.check !== undefined) patch.check = held.check;
    // R35: a passed gate whose pass or check now changes keeps its state, marked.
    if ((held.pass !== undefined || held.check !== undefined) && gate.state === 'passed') {
      patch.changedSincePassedAt = now;
    }
    const row = (await repos.gates.update(gate.id, patch, stampOf(ctx, now))) ?? gate;
    await appendEvent(ctx, repos, {
      type: 'gate.change_confirmed',
      subject: { type: 'gate', id: gate.id },
      projectId: gate.projectId,
      data: {
        ...(held.pass === undefined ? {} : { pass: [gate.pass, held.pass] }),
        ...(held.check === undefined ? {} : { check: [gate.check, held.check] }),
        ...(held.remove === true ? { removed: true } : {}),
        ...onWordEvent(onWord),
      },
    });
    return gateAnswer(ctx, tx, workspace.id, row);
  });
}
