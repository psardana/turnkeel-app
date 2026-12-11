import { randomUUID } from 'node:crypto';
import { can, systemPrincipal } from '@turnkeel/core';
import {
  ConflictError,
  claimDueInstall,
  dueInstalls,
  installForWebhook,
  type ConnectorInstallPatch,
  type ConnectorInstallRow,
  type Database,
  type GateRow,
  type Repositories,
  type Transaction,
} from '@turnkeel/db';
import {
  SYSTEM_PRINCIPAL_ID,
  type ConnectorInfo,
  type ConnectorInstall,
  type ConnectorInstallList,
  type CreateInstallRequest,
  type EventData,
  type GateCheckInstall,
  type RunInstallResponse,
  type TestInstallResponse,
  type UpdateInstallRequest,
} from '@turnkeel/protocol';
import {
  MANUAL_CONNECTOR,
  connectorInfo,
  contextFor,
  hasSecrets,
  openSecrets,
  sealSecrets,
  type ConnectorRuntime,
} from '../connectors/runtime.js';
import { HttpError, notFound } from '../http/errors.js';
import type { Logger } from '../log.js';
import { SecretUnreadableError } from '../secrets/secrets.js';
import { messages } from '../messages.js';
import { authorize, openProject, openWorkspace, reposOf } from './access.js';
import { appendEvent, requirePerson, stampOf, type ServiceContext } from './context.js';
import { openPlace } from './places.js';

/*
 * The connector runtime's services: the installs of a workspace for
 * an Owner or Admin, a run of an install on its schedule or by Run now, and the webhook
 * route. A connector's result is stored here with the system as the principal: its check
 * adds evidence to a gate and, on a gate with `pass: check`, alone sets the state.
 *
 * - Installs are read and changed only under `connector.read` and `connector.manage`,
 *   which are human-only. A read never returns a secret.
 * - An event about an install names the settings and secrets that changed and never their
 *   values.
 */

const time = (value: Date | null) => value?.toISOString() ?? null;

/** The id and name of an install as a gate shows it, with how it last ran. */
export function checkInstallOf(install: ConnectorInstallRow): GateCheckInstall {
  return {
    id: install.id,
    name: install.name,
    lastRunAt: time(install.lastRunAt),
    lastOkAt: time(install.lastOkAt),
    failing: install.lastError !== null,
    disabled: install.disabledAt !== null,
  };
}

/**
 * The install a `pass: check` gate's check runs on: the one its `install`
 * names, or the project's one install of the connector. None when the project has no
 * install of it, or has several and the gate names none.
 */
export function installForGate(
  gate: Pick<GateRow, 'pass' | 'check' | 'projectId'>,
  installs: readonly ConnectorInstallRow[],
): ConnectorInstallRow | null {
  if (gate.pass !== 'check' || gate.check === null) return null;
  const { check } = gate;
  const candidates = installs.filter(
    (one) => one.projectId === gate.projectId && one.connector === check.connector,
  );
  if (check.install !== null) {
    return (
      candidates.find((one) => one.name.toLowerCase() === check.install?.toLowerCase()) ?? null
    );
  }
  return candidates.length === 1 ? (candidates[0] ?? null) : null;
}

function present(row: ConnectorInstallRow, runtime: ConnectorRuntime): ConnectorInstall {
  const connector = runtime.connectors.get(row.connector);
  const takesWebhooks = connector?.webhook !== undefined && connector.verify !== undefined;
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    projectId: row.projectId,
    connector: row.connector,
    name: row.name,
    settings: row.settings,
    secretsSet: [...row.secretNames].sort(),
    schedule: row.schedule,
    lastRunAt: time(row.lastRunAt),
    lastOkAt: time(row.lastOkAt),
    lastError: row.lastError,
    disabledAt: time(row.disabledAt),
    webhookPath: takesWebhooks ? `/webhooks/${row.id}` : null,
    builtIn: row.connector === MANUAL_CONNECTOR,
    createdAt: row.createdAt.toISOString(),
    createdBy: { kind: row.createdByKind, id: row.createdById },
    updatedAt: row.updatedAt.toISOString(),
    updatedBy: { kind: row.updatedByKind, id: row.updatedById },
  };
}

// --- Reading ------------------------------------------------------------------------

/** `GET /connectors`: the connectors built into this server, for a person. */
export function listConnectors(ctx: ServiceContext, runtime: ConnectorRuntime): ConnectorInfo[] {
  requirePerson(ctx);
  return [...runtime.connectors.values()]
    .map(connectorInfo)
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** `GET /workspaces/:ws/connectors`, under `connector.read`. Never a secret. */
export async function listInstalls(
  ctx: ServiceContext,
  runtime: ConnectorRuntime,
  slug: string,
): Promise<ConnectorInstallList> {
  const workspace = await openWorkspace(ctx, slug);
  await authorize(ctx, 'connector.read', { workspaceId: workspace.id });
  const rows = await reposOf(ctx.db, workspace.id).connectorInstalls.list();
  return {
    items: rows.map((row) => present(row, runtime)),
    canStoreSecrets: runtime.secrets !== null,
  };
}

// --- Changing -------------------------------------------------------------------------

/** The fields of a zod issue list, for a message: names only, never a value. */
function fieldsOf(error: { issues: { path: PropertyKey[] }[] }): string {
  const names = new Set(error.issues.map((issue) => String(issue.path[0] ?? '(all)')));
  return [...names].sort().join(', ');
}

function checkSettings(connector: Connector, settings: Record<string, string>) {
  const parsed = connector.settings.safeParse(settings);
  if (!parsed.success) {
    throw new HttpError(
      'settings_invalid',
      messages.connectors.settingsInvalid(fieldsOf(parsed.error)),
    );
  }
  // Own keys only: `toString` or `constructor` is no field of a schema.
  const unknown = Object.keys(settings).filter(
    (name) => !Object.hasOwn(connector.settings.shape, name),
  );
  if (unknown.length > 0) {
    throw new HttpError(
      'settings_invalid',
      messages.connectors.settingsInvalid(unknown.sort().join(', ')),
    );
  }
}

function checkSecrets(connector: Connector, secrets: Record<string, string>) {
  const unknown = Object.keys(secrets).filter(
    (name) => !Object.hasOwn(connector.secrets.shape, name),
  );
  if (unknown.length > 0) {
    throw new HttpError(
      'secrets_invalid',
      messages.connectors.unknownSecret(unknown.sort().join(', ')),
    );
  }
  const parsed = connector.secrets.safeParse(secrets);
  if (!parsed.success) {
    throw new HttpError(
      'secrets_invalid',
      messages.connectors.secretsInvalid(fieldsOf(parsed.error)),
    );
  }
}

function connectorOf(runtime: ConnectorRuntime, name: string): Connector {
  const connector = runtime.connectors.get(name);
  if (!connector) throw new HttpError('unprocessable', messages.connectors.noSuchConnector);
  return connector;
}

/** A name taken by another install of the connector in the same place is 409. */
async function guardName<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (error instanceof ConflictError)
      throw new HttpError('name_taken', messages.connectors.nameTaken);
    const code =
      (error as { code?: string; cause?: { code?: string } }).cause?.code ??
      (error as { code?: string }).code;
    if (code === '23505') throw new HttpError('name_taken', messages.connectors.nameTaken);
    throw error;
  }
}

/** The most installs a workspace may have, besides its built-in `manual` ones. */
export const INSTALLS_PER_WORKSPACE = 50;

/**
 * `POST /workspaces/:ws/connectors`, under `connector.manage` (Add). The
 * secrets are sealed with the secrets key before they are stored; on a server without
 * it a connector with secrets cannot be installed (409 `secrets_key_missing`). The
 * `manual` connector is never added: every project and the workspace have its install.
 */
export async function createInstall(
  ctx: ServiceContext,
  runtime: ConnectorRuntime,
  slug: string,
  input: CreateInstallRequest,
): Promise<ConnectorInstall> {
  const workspace = await openWorkspace(ctx, slug);
  await authorize(ctx, 'connector.manage', { workspaceId: workspace.id });
  const connector = connectorOf(runtime, input.connector);
  if (connector.name === MANUAL_CONNECTOR) {
    throw new HttpError('conflict', messages.connectors.manualIsBuiltIn);
  }
  const project =
    input.project === null
      ? null
      : await openProject(ctx, workspace, input.project, 'connector.manage');
  if (project?.archivedAt != null) {
    throw new HttpError('project_archived', messages.errors.projectArchived);
  }
  checkSettings(connector, input.settings);
  checkSecrets(connector, input.secrets);
  const box = runtime.secrets;
  if (hasSecrets(connector) && box === null) {
    throw new HttpError('secrets_key_missing', messages.connectors.secretsKeyMissing);
  }
  return guardName(() =>
    ctx.db.transaction(async (tx) => {
      const repos = reposOf(tx, workspace.id);
      await repos.workspace.lock();
      // At most INSTALLS_PER_WORKSPACE installs that a person added, so one workspace cannot
      // fill the scheduled job. The built-in `manual` installs do not count.
      const added = (await repos.connectorInstalls.list()).filter(
        (one) => one.connector !== MANUAL_CONNECTOR,
      );
      // The outbound webhook belongs to a project, and a project has one, so that
      // the publishing job knows where a post goes.
      if (connector.send !== undefined) {
        if (project === null) {
          throw new HttpError('unprocessable', messages.posts.publisherNeedsProject);
        }
        if (added.some((one) => one.connector === connector.name && one.projectId === project.id)) {
          throw new HttpError('conflict', messages.posts.onePublisher);
        }
      }
      if (added.length >= INSTALLS_PER_WORKSPACE) {
        throw new HttpError(
          'conflict',
          messages.connectors.tooManyInstalls(INSTALLS_PER_WORKSPACE),
        );
      }
      const stamp = stampOf(ctx);
      const created = await repos.connectorInstalls.create(
        {
          projectId: project?.id ?? null,
          connector: connector.name,
          name: input.name,
          settings: input.settings,
          schedule: input.schedule ?? connector.schedule,
          secretNames: Object.keys(input.secrets),
        },
        stamp,
      );
      const sealed = box === null ? null : sealSecrets(box, created, input.secrets);
      const row =
        sealed === null
          ? created
          : ((await repos.connectorInstalls.update(created.id, { secrets: sealed }, stamp)) ??
            created);
      await appendEvent(ctx, repos, {
        type: 'connector.installed',
        subject: { type: 'connector_install', id: row.id },
        projectId: row.projectId,
        data: {
          connector: row.connector,
          name: row.name,
          schedule: row.schedule,
          // The names of what was set, never a value.
          settingsSet: Object.keys(input.settings).sort(),
          secretsSet: Object.keys(input.secrets).sort(),
        },
      });
      return present(row, runtime);
    }),
  );
}

async function openInstall(
  ctx: ServiceContext,
  idParam: string,
): Promise<{ workspaceId: string; install: ConnectorInstallRow }> {
  const place = await openPlace(ctx, 'connector_install', idParam, 'connector.manage');
  await authorize(ctx, 'connector.manage', { workspaceId: place.workspace.id });
  const install = await reposOf(ctx.db, place.workspace.id).connectorInstalls.get(place.id);
  if (!install) throw notFound();
  return { workspaceId: place.workspace.id, install };
}

/**
 * `PATCH /connector-installs/:id`, under `connector.manage` (Edit and Disable).
 * A secret is replaced by sending it again and is never shown; null removes it. The
 * event names what changed and never a value. The `manual` install keeps its name
 * and is never disabled.
 */
export async function updateInstall(
  ctx: ServiceContext,
  runtime: ConnectorRuntime,
  idParam: string,
  input: UpdateInstallRequest,
): Promise<ConnectorInstall> {
  const { workspaceId, install: opened } = await openInstall(ctx, idParam);
  const connector = connectorOf(runtime, opened.connector);
  const builtIn = opened.connector === MANUAL_CONNECTOR;
  if (builtIn && (input.name !== undefined || input.disabled !== undefined)) {
    throw new HttpError('conflict', messages.connectors.manualIsBuiltIn);
  }
  if (input.settings !== undefined) checkSettings(connector, input.settings);
  const box = runtime.secrets;
  // Without the key no secret is set, replaced or removed: removing one would have to
  // write the others again, which cannot be read.
  if (input.secrets !== undefined && Object.keys(input.secrets).length > 0 && box === null) {
    throw new HttpError('secrets_key_missing', messages.connectors.secretsKeyMissing);
  }
  return guardName(() =>
    ctx.db.transaction(async (tx) => {
      const repos = reposOf(tx, workspaceId);
      await repos.workspace.lock();
      const install = await repos.connectorInstalls.get(opened.id);
      if (!install) throw notFound();
      const changed: string[] = [];
      const patch: ConnectorInstallPatch = {};
      if (input.name !== undefined && input.name !== install.name) {
        patch.name = input.name;
        changed.push('name');
      }
      if (input.schedule !== undefined && input.schedule !== install.schedule) {
        patch.schedule = input.schedule;
        changed.push('schedule');
      }
      if (input.settings !== undefined) {
        const names = new Set([...Object.keys(install.settings), ...Object.keys(input.settings)]);
        for (const name of [...names].sort()) {
          if (install.settings[name] !== input.settings[name]) changed.push(`settings.${name}`);
        }
        patch.settings = input.settings;
      }
      if (input.secrets !== undefined && Object.keys(input.secrets).length > 0 && box !== null) {
        let current: Record<string, string>;
        try {
          current = openSecrets(box, install);
        } catch (error) {
          if (!(error instanceof SecretUnreadableError) && !(error instanceof SyntaxError))
            throw error;
          // The stored secrets do not open with this key: they are replaced only all
          // together, so nothing of the old value is kept or needed.
          const declared = fieldNames(connector.secrets);
          const given = declared.filter(
            (name) => typeof input.secrets?.[name] === 'string' && input.secrets[name] !== '',
          );
          if (given.length < declared.length) {
            throw new HttpError('conflict', messages.connectors.secretsUnreadable);
          }
          current = {};
        }
        const next: Record<string, string> = { ...current };
        for (const [name, value] of Object.entries(input.secrets)) {
          if (value === null) delete next[name];
          else next[name] = value;
          changed.push(`secrets.${name}`);
        }
        checkSecrets(connector, next);
        patch.secrets = sealSecrets(box, install, next);
        patch.secretNames = Object.keys(next);
      }
      if (input.disabled !== undefined && input.disabled !== (install.disabledAt !== null)) {
        patch.disabledAt = input.disabled ? new Date() : null;
        changed.push('disabledAt');
      }
      if (changed.length === 0) return present(install, runtime);
      const row =
        (await repos.connectorInstalls.update(install.id, patch, stampOf(ctx))) ?? install;
      await appendEvent(ctx, repos, {
        type: 'connector.updated',
        subject: { type: 'connector_install', id: row.id },
        projectId: row.projectId,
        data: {
          connector: row.connector,
          name: row.name,
          changed,
          ...(changed.includes('disabledAt') ? { disabled: row.disabledAt !== null } : {}),
        },
      });
      return present(row, runtime);
    }),
  );
}

/** `DELETE /connector-installs/:id`, under `connector.manage` (Remove). Never a `manual` install. */
export async function removeInstall(
  ctx: ServiceContext,
  idParam: string,
): Promise<{ removed: true }> {
  const { workspaceId, install } = await openInstall(ctx, idParam);
  if (install.connector === MANUAL_CONNECTOR) {
    throw new HttpError('conflict', messages.connectors.manualIsBuiltIn);
  }
  await ctx.db.transaction(async (tx) => {
    const repos = reposOf(tx, workspaceId);
    await repos.workspace.lock();
    await repos.connectorInstalls.remove(install.id);
    await appendEvent(ctx, repos, {
      type: 'connector.removed',
      subject: { type: 'connector_install', id: install.id },
      projectId: install.projectId,
      data: { connector: install.connector, name: install.name },
    });
  });
  return { removed: true };
}

/**
 * Keeps the secrets a run or Test connection got from the vendor, such as a refreshed
 * access token and refresh token. Only names the connector declares, as
 * text of at most 20,000 characters, are taken; they are merged into the stored secrets,
 * checked against the connector's schema and sealed as a person's are. When a person
 * changed the secrets while the run was going, theirs are kept and the run's dropped. No
 * value reaches a log, the state or an event; it is run bookkeeping and appends none.
 * Answers an error for the install's last error, or null.
 */
export async function storeReturnedSecrets(
  db: Database,
  runtime: ConnectorRuntime,
  connector: Connector,
  install: ConnectorInstallRow,
  given: Readonly<Record<string, string>>,
): Promise<string | null> {
  const declared = new Set(fieldNames(connector.secrets));
  const picked = Object.entries(given).filter(
    ([name, value]) =>
      declared.has(name) && typeof value === 'string' && value !== '' && value.length <= 20_000,
  );
  if (picked.length === 0) return null;
  const box = runtime.secrets;
  if (box === null) return messages.connectors.refreshedSecretsNotKept;
  return db.transaction(async (tx: Transaction) => {
    const repos = reposOf(tx, install.workspaceId);
    await repos.workspace.lock();
    const current = await repos.connectorInstalls.get(install.id);
    // Removed, or a person saved other secrets meanwhile: theirs stay.
    if (!current || current.secrets !== install.secrets) return null;
    let values: Record<string, string>;
    try {
      values = openSecrets(box, current);
    } catch {
      return messages.connectors.refreshedSecretsNotKept;
    }
    const next = { ...values, ...Object.fromEntries(picked) };
    if (!connector.secrets.safeParse(next).success) {
      return messages.connectors.refreshedSecretsRefused;
    }
    const sealed = sealSecrets(box, current, next);
    if (sealed === null) return null;
    await repos.connectorInstalls.storeSecrets(
      install.id,
      { sealed, names: Object.keys(next) },
      install.secrets,
    );
    return null;
  });
}

/** `POST /connector-installs/:id/run`, under `connector.manage` (Run now). */
export async function runInstallNow(
  ctx: ServiceContext,
  runtime: ConnectorRuntime,
  idParam: string,
): Promise<RunInstallResponse> {
  const { workspaceId, install } = await openInstall(ctx, idParam);
  if (install.disabledAt !== null) throw new HttpError('conflict', messages.connectors.disabled);
  if (install.projectId !== null) {
    const project = await reposOf(ctx.db, workspaceId).projects.get(install.projectId);
    if (project?.archivedAt != null) {
      throw new HttpError('project_archived', messages.errors.projectArchived);
    }
  }
  // Run now has a deadline of its own, so the request always answers.
  const outcome = await runInstall(ctx.db, runtime, ctx.logger, install, {
    signal: AbortSignal.timeout(RUN_NOW_MS),
  });
  const after = (await reposOf(ctx.db, workspaceId).connectorInstalls.get(install.id)) ?? install;
  return { install: present(after, runtime), ...outcome };
}

// --- Running ---------------------------------------------------------------------------

/** What every event a run appends says about who acted: the system, through a connector. */
/** Cuts a text a connector returned to `max` characters, without control characters but tab and line breaks. */
function cleanText(value: string, max: number, oneLine = false): string {
  const cleaned = value
    .replace(oneLine ? /[\p{Cc}\p{Zl}\p{Zp}]/gu : /[^\P{Cc}\t\n\r]/gu, oneLine ? ' ' : '')
    .replace(/[\u202A-\u202E\u2066-\u2069]/g, '')
    .trim();
  return cleaned.length > max ? cleaned.slice(0, max) : cleaned;
}

function systemEvent(requestId: string) {
  return {
    actor: { kind: 'system' as const, id: SYSTEM_PRINCIPAL_ID, name: 'System' },
    via: 'connector' as const,
    tokenId: null,
    requestId,
  };
}

/** A message of an error as an install keeps it: one line, at most 1,000 characters. */
function errorText(error: unknown): string {
  const raw = error instanceof Error ? error.message : '';
  // eslint-disable-next-line no-control-regex -- the control characters are what it removes
  const line = raw.replace(/[\u0000-\u001F\u007F-\u009F]+/g, ' ').trim();
  return (line === '' ? messages.connectors.runThrew : line).slice(0, 1000);
}

/** The settings and secrets of an install, checked and opened, or why they cannot be. */
export function inputsOf(
  runtime: ConnectorRuntime,
  connector: Connector,
  install: ConnectorInstallRow,
): { ok: true; settings: unknown; secrets: unknown } | { ok: false; error: string } {
  const settings = connector.settings.safeParse(install.settings);
  if (!settings.success) return { ok: false, error: messages.connectors.runSettings };
  let values: Record<string, string> = {};
  if (hasSecrets(connector)) {
    if (install.secrets === null)
      return { ok: false, error: messages.connectors.runSecretsMissing };
    if (runtime.secrets === null) return { ok: false, error: messages.connectors.runSecretsKey };
    try {
      values = openSecrets(runtime.secrets, install);
    } catch {
      return { ok: false, error: messages.connectors.runSecretsKey };
    }
  }
  const secrets = connector.secrets.safeParse(values);
  if (!secrets.success) return { ok: false, error: messages.connectors.runSecretsMissing };
  return { ok: true, settings: settings.data, secrets: secrets.data };
}

/** What bounds one run of an install: a signal that stops it, and how many checks it may run. */
export interface RunLimits {
  /** Aborted when the run must stop: the job's own signal or its time limit. */
  readonly signal?: AbortSignal;
  /** The most checks this run may start; the job passes what is left of its own budget. */
  readonly maxChecks?: number;
}

/** The most checks one run of one install starts. The rest wait for the next run. */
export const CHECKS_PER_INSTALL_RUN = 50;

/** Resolves as the promise does, or rejects when `signal` is aborted first. */
function untilStopped<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(new RunStoppedError());
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(new RunStoppedError());
    signal.addEventListener('abort', stop, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', stop);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', stop);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

/** A run that its signal stopped: the job's time limit, or the server stopping. */
class RunStoppedError extends Error {
  override readonly name = 'RunStoppedError';
}

/**
 * One run of an install: its `poll()` when it has one, then every check that a
 * gate of its project points at on this install. What the connector returns is stored
 * with the system as principal, through a connector (`via: connector`). A failure stays
 * on the install: its `lastError`, and `connector.failed` when it starts failing and
 * `connector.recovered` when it works again. Nothing else stops ("Failures stay
 * local").
 *
 * The time of the run, its state and its error are run bookkeeping, like a session's
 * heartbeat: they append no event of their own.
 *
 * `limits.signal` stops the run's requests and its checks; a run stopped so records that
 * it was stopped. At most `CHECKS_PER_INSTALL_RUN` checks run, or `limits.maxChecks`.
 *
 * Inbox items and changes that a poll returns are stored (`storeFindings`), and Signals
 * with Money (`storeRunSignals`).
 */
export async function runInstall(
  db: Database,
  runtime: ConnectorRuntime,
  logger: Logger,
  install: ConnectorInstallRow,
  limits: RunLimits = {},
): Promise<{ ok: boolean; checks: number; statesSet: number }> {
  const errors: string[] = [];
  let state: unknown;
  let checks = 0;
  let statesSet = 0;
  const { signal } = limits;
  // A function, so each look reads the signal as it is then.
  const stopped = () => signal?.aborted === true;
  const maxChecks = Math.min(limits.maxChecks ?? CHECKS_PER_INSTALL_RUN, CHECKS_PER_INSTALL_RUN);
  const failed = (gate: string | null, error: unknown) =>
    errors.push(
      error instanceof RunStoppedError || stopped()
        ? messages.connectors.runStopped
        : messages.connectors.runFailed(gate, errorText(error)),
    );
  const connector = runtime.connectors.get(install.connector);
  const inputs = connector
    ? inputsOf(runtime, connector, install)
    : ({ ok: false, error: messages.connectors.runNoConnector(install.connector) } as const);
  if (!inputs.ok) errors.push(inputs.error);
  if (connector && inputs.ok) {
    const ctx = contextFor(runtime, {
      settings: inputs.settings,
      secrets: inputs.secrets,
      lastOkAt: install.lastOkAt,
      state: install.state,
      ...(signal ? { signal } : {}),
    });
    if (connector.poll) {
      try {
        const result: RunResult = await untilStopped(connector.poll(ctx as never), signal);
        // Tokens the vendor replaced are kept first, so a failure below loses none.
        if (result.secrets !== undefined) {
          const kept = await storeReturnedSecrets(db, runtime, connector, install, result.secrets);
          if (kept !== null) errors.push(kept);
        }
        const stored = await storeFindings(db, install, result, runtime.storage, logger);
        if (stored !== null) errors.push(stored);
        if (result.state !== undefined) {
          if (JSON.stringify(result.state).length > STATE_MAX_BYTES) {
            errors.push(messages.connectors.runStateTooLarge);
          } else state = result.state;
        }
        if (result.error) errors.push(errorText(new Error(result.error.message)));
      } catch (error) {
        failed(null, error);
      }
    }
    if (install.projectId !== null && connector.checks && !stopped()) {
      const repos = reposOf(db, install.workspaceId);
      const [gates, installs] = await Promise.all([
        repos.gates.list([install.projectId]),
        repos.connectorInstalls.ofProjects([install.projectId], install.connector),
      ]);
      for (const gate of gates) {
        if (gate.removedAt !== null || gate.check === null) continue;
        if (installForGate(gate, installs)?.id !== install.id) continue;
        const check = Object.hasOwn(connector.checks, gate.check.name)
          ? connector.checks[gate.check.name]
          : undefined;
        if (!check) {
          errors.push(messages.connectors.runNoCheck(gate.key, gate.check.name));
          continue;
        }
        if (stopped()) {
          errors.push(messages.connectors.runStopped);
          break;
        }
        if (checks >= maxChecks) {
          errors.push(messages.connectors.runTooManyChecks(maxChecks));
          break;
        }
        checks += 1;
        try {
          const result = await untilStopped(check(ctx as never, gate.check.params), signal);
          if (await recordCheck(db, install, gate.id, result)) statesSet += 1;
        } catch (error) {
          failed(gate.key, error);
        }
      }
    }
  }
  await recordRun(db, install, errors, state);
  if (errors.length > 0) logger.warn(messages.log.connectorRunFailed(install.id));
  return { ok: errors.length === 0, checks, statesSet };
}

/**
 * A check's result on its gate: its evidence is added and, on a gate with
 * `pass: check`, the state is set from the result and "Changed since it was passed" is
 * cleared. The same result with the same evidence as the system's newest changes
 * nothing and appends nothing, so a check on a schedule does not fill the log. Answers
 * whether the state changed. An install that was removed or disabled while its run was
 * going stores nothing more.
 */
async function recordCheck(
  db: Database,
  install: ConnectorInstallRow,
  gateId: string,
  result: CheckResult,
): Promise<boolean> {
  const text = result.evidence.text.trim().slice(0, 4000) || result.result;
  const url =
    result.evidence.url !== undefined && /^https?:\/\//.test(result.evidence.url)
      ? result.evidence.url.slice(0, 2000)
      : null;
  return db.transaction(async (tx: Transaction) => {
    const repos = reposOf(tx, install.workspaceId);
    await repos.workspace.lock();
    const current = await repos.connectorInstalls.get(install.id);
    if (!current || current.disabledAt !== null) return false;
    const gate = await repos.gates.get(gateId);
    if (!gate || gate.removedAt !== null || gate.pass !== 'check') return false;
    // The install the gate's check runs on now, which a sync may have changed meanwhile.
    const installs = await repos.connectorInstalls.ofProjects([gate.projectId], current.connector);
    if (installForGate(gate, installs)?.id !== current.id) return false;
    const decision = can(systemPrincipal, 'gate.check', {
      workspaceId: install.workspaceId,
      projectId: gate.projectId,
      pass: gate.pass,
      setsState: true,
    });
    if (!decision.allowed) return false;
    const next = result.result === 'pass' ? 'passed' : 'failed';
    const stateChanged = gate.state !== next || gate.changedSincePassedAt !== null;
    const earlier = await repos.gates.evidence([gate.id]);
    const newest = earlier.filter((entry) => entry.byKind === 'system').at(-1);
    const repeat =
      !stateChanged &&
      newest !== undefined &&
      newest.result === result.result &&
      newest.text === text &&
      newest.url === url;
    if (repeat) return false;
    const now = new Date();
    const requestId = randomUUID();
    const evidence = await repos.gates.addEvidence({
      gateId: gate.id,
      at: now,
      byKind: 'system',
      byId: SYSTEM_PRINCIPAL_ID,
      text,
      url,
      fileId: null,
      result: result.result,
    });
    await repos.events.append({
      type: 'gate.checked',
      subject: { type: 'gate', id: gate.id },
      projectId: gate.projectId,
      data: { result: result.result, evidenceId: evidence.id, text, url, installId: install.id },
      at: now,
      ...systemEvent(requestId),
    });
    if (!stateChanged) return false;
    await repos.gates.update(
      gate.id,
      {
        state: next,
        stateAt: now,
        stateByKind: 'system',
        stateById: SYSTEM_PRINCIPAL_ID,
        stateAgentId: null,
        stateQuote: null,
        changedSincePassedAt: null,
      },
      { by: { kind: 'system', id: SYSTEM_PRINCIPAL_ID }, at: now },
    );
    await repos.events.append({
      type: 'gate.state_changed',
      subject: { type: 'gate', id: gate.id },
      projectId: gate.projectId,
      data: { state: [gate.state, next], installId: install.id },
      at: now,
      ...systemEvent(requestId),
    });
    return gate.state !== next;
  });
}

/** What a run leaves on the install, with `connector.failed` or `connector.recovered` when that changed. */
async function recordRun(
  db: Database,
  install: ConnectorInstallRow,
  errors: readonly string[],
  state: unknown,
): Promise<void> {
  const now = new Date();
  const lastError = errors.length === 0 ? null : errors.join(' ').slice(0, 2000);
  await db.transaction(async (tx) => {
    const repos: Repositories = reposOf(tx, install.workspaceId);
    await repos.workspace.lock();
    // An install removed meanwhile is not written again.
    const current = await repos.connectorInstalls.get(install.id);
    if (!current) return;
    await repos.connectorInstalls.recordRun(install.id, {
      lastRunAt: now,
      lastError,
      ...(lastError === null ? { lastOkAt: now } : {}),
      ...(state === undefined ? {} : { state }),
    });
    const wasFailing = current.lastError !== null;
    if (wasFailing === (lastError !== null)) return;
    const data: EventData = { connector: current.connector, name: current.name };
    await repos.events.append({
      type: lastError === null ? 'connector.recovered' : 'connector.failed',
      subject: { type: 'connector_install', id: install.id },
      projectId: install.projectId,
      data,
      at: now,
      ...systemEvent(randomUUID()),
    });
  });
}

/** How long one run of the scheduled job may take: four minutes, inside its five. */
export const JOB_RUN_MS = 4 * 60 * 1000;

/** The most installs one run of the scheduled job runs, and of one workspace. */
export const INSTALLS_PER_JOB_RUN = 100;
export const INSTALLS_PER_WORKSPACE_PER_JOB_RUN = 10;

/** The most checks one run of the scheduled job starts, over all its installs. */
export const CHECKS_PER_JOB_RUN = 500;

/** What bounds one run of the scheduled job; tests pass smaller ones. */
export interface JobLimits {
  readonly signal?: AbortSignal;
  readonly runMs?: number;
  readonly installs?: number;
  readonly installsPerWorkspace?: number;
  readonly checks?: number;
}

/**
 * The installs in the order the job runs them: one of each workspace in turn, the one
 * that has waited longest first, so a workspace with many installs does not hold the
 * others back.
 */
function takeTurns(
  due: readonly ConnectorInstallRow[],
  perWorkspace: number,
): ConnectorInstallRow[] {
  const queues = new Map<string, ConnectorInstallRow[]>();
  for (const install of due) {
    const queue = queues.get(install.workspaceId) ?? [];
    if (queue.length < perWorkspace) queue.push(install);
    queues.set(install.workspaceId, queue);
  }
  const order: ConnectorInstallRow[] = [];
  for (let round = 0; round < perWorkspace; round += 1) {
    for (const queue of queues.values()) {
      const next = queue[round];
      if (next) order.push(next);
    }
  }
  return order;
}

/**
 * The scheduled job: runs the installs that are due, each on its own.
 *
 * - An install is claimed before it runs: its `last_run_at` is set, so a run that
 *   overlaps does not run it too, and one whose run fails is not first again next time.
 * - A run that throws is recorded on its install as an error, and the next install runs.
 * - A run of the job stops starting installs after `JOB_RUN_MS`, `INSTALLS_PER_JOB_RUN`
 *   installs or `CHECKS_PER_JOB_RUN` checks, and takes at most
 *   `INSTALLS_PER_WORKSPACE_PER_JOB_RUN` of one workspace, in turns. What is left stays due
 *   for the next run. The job's signal and the time limit stop the run that is going.
 */
export async function runDueInstalls(
  db: Database,
  runtime: ConnectorRuntime,
  logger: Logger,
  now: Date = new Date(),
  limits: JobLimits = {},
): Promise<number> {
  // A connector with nothing to run on a schedule is never claimed.
  const runnable = [...runtime.connectors.values()]
    .filter((one) => one.poll !== undefined || Object.keys(one.checks ?? {}).length > 0)
    .map((one) => one.name);
  const due = await dueInstalls(db, now, runnable);
  const deadline = AbortSignal.timeout(limits.runMs ?? JOB_RUN_MS);
  const signal = limits.signal ? AbortSignal.any([limits.signal, deadline]) : deadline;
  const order = takeTurns(due, limits.installsPerWorkspace ?? INSTALLS_PER_WORKSPACE_PER_JOB_RUN);
  const maxInstalls = limits.installs ?? INSTALLS_PER_JOB_RUN;
  let checksLeft = limits.checks ?? CHECKS_PER_JOB_RUN;
  let ran = 0;
  for (const candidate of order) {
    if (signal.aborted || ran >= maxInstalls || checksLeft <= 0) break;
    const install = await claimDueInstall(db, candidate.id, now);
    if (!install) continue;
    ran += 1;
    try {
      const outcome = await runInstall(db, runtime, logger, install, {
        signal,
        maxChecks: checksLeft,
      });
      checksLeft -= outcome.checks;
    } catch {
      logger.warn(messages.log.connectorRunFailed(install.id));
      try {
        await recordRun(db, install, [messages.connectors.runCrashed], undefined);
      } catch {
        // The install keeps the claim's time, so it waits its turn and the job goes on.
      }
    }
  }
  if (ran > 0) logger.info(messages.log.connectorsRan(ran));
  return ran;
}

/**
 * `POST /webhooks/:installId`: the raw body and the headers go to the
 * connector's `verify()` first, and `webhook()` is called only when it accepts. An
 * unknown install, a disabled one, one whose connector declares no `verify()`, and a
 * request that fails the check all answer the same: false, which the route turns into
 * the one 404. What `webhook()` returns is stored as a poll's is, and a failure stays on
 * the install.
 */
export async function receiveWebhook(
  db: Database,
  runtime: ConnectorRuntime,
  logger: Logger,
  installId: string,
  request: WebhookRequest,
): Promise<boolean> {
  const install = await installForWebhook(db, installId);
  if (!install || install.disabledAt !== null) return false;
  const connector = runtime.connectors.get(install.connector);
  if (!connector?.verify || !connector.webhook) return false;
  if (install.projectId !== null) {
    const project = await reposOf(db, install.workspaceId).projects.get(install.projectId);
    if (!project || project.archivedAt !== null) return false;
  }
  const inputs = inputsOf(runtime, connector, install);
  if (!inputs.ok) return false;
  let accepted: boolean;
  try {
    accepted = (await connector.verify(request, inputs.secrets as never)) === true;
  } catch {
    accepted = false;
  }
  if (!accepted) return false;
  const errors: string[] = [];
  let state: unknown;
  try {
    const ctx = contextFor(runtime, {
      settings: inputs.settings,
      secrets: inputs.secrets,
      lastOkAt: install.lastOkAt,
      state: install.state,
    });
    const result = await connector.webhook(ctx as never, request);
    const stored = await storeFindings(db, install, result, runtime.storage, logger);
    if (stored !== null) errors.push(stored);
    if (result.state !== undefined) {
      if (JSON.stringify(result.state).length > STATE_MAX_BYTES) {
        errors.push(messages.connectors.runStateTooLarge);
      } else state = result.state;
    }
    if (result.error) errors.push(errorText(new Error(result.error.message)));
  } catch (error) {
    errors.push(messages.connectors.runFailed(null, errorText(error)));
  }
  await recordRun(db, install, errors, state);
  if (errors.length > 0) logger.warn(messages.log.connectorRunFailed(install.id));
  return true;
}
