import { randomUUID } from 'node:crypto';
import {
  can,
  canReach,
  canUseFeature,
  catchUpReadsHistory,
  postEditable,
  isFeatureBuilt,
  assistantFeatureTable,
  serverDay,
  type Action,
  type Denied,
} from '@turnkeel/core';
import {
  findCardPlace,
  findItemPlace,
  runningAssistantCalls,
  takeInstallCall,
  type AssistantCallRow,
  type AssistantSettingsRow,
  type AssistantSettingsValues,
  type Database,
  type ProjectRow,
  type Repositories,
  type WorkspaceRow,
} from '@turnkeel/db';
import {
  STATUS_TEXT_MAX,
  SYSTEM_PRINCIPAL_ID,
  assistantFeaturesBuilt,
  type AssistantEffective,
  type AssistantSettings,
  type AssistantState,
  type BuildView,
  type DraftStart,
  type StartDraftRequest,
  type TestAssistantRequest,
  type TestAssistantResponse,
  type UpdateAssistantSettingsRequest,
} from '@turnkeel/protocol';
import {
  AddressRefusedError,
  baseUrlTextAllowed,
  hostKindOf,
  hostOf,
  normaliseBaseUrl,
  type Allowance,
  type HostClient,
} from '../assistant/address.js';
import { catchUpInput } from '../assistant/catch-up.js';
import { frameItem, Letters, type Frame, type FrameInput } from '../assistant/frame.js';
import { summariseFeedbackInput } from '../assistant/summarise-feedback.js';
import {
  DEFAULT_DAILY_CAP,
  DRAFT_USABLE_MS,
  FAILED_TEST_FLOOR_MS,
  IDLE_TIMEOUT_MS,
  INTERRUPTED_AFTER_MS,
  MAX_RUNNING_PER_PERSON,
  MAX_RUNNING_PER_WORKSPACE,
  MAX_TESTS_PER_MINUTE,
  OUTPUT_MAX_CHARS,
  OUTPUT_MAX_TOKENS,
  TEST_TIMEOUT_MS,
  TOTAL_TIMEOUT_MS,
} from '../assistant/limits.js';
import { instructionOf } from '../assistant/prompts.js';
import {
  sourceVariantOf,
  translateAssetInput,
  translatePostInput,
} from '../assistant/translate.js';
import {
  ProviderRefusedError,
  providerFor,
  type AssistantProvider,
} from '../assistant/providers.js';
import type { InstallAssistant } from '../config.js';
import { HttpError, assertAllowed, notFound } from '../http/errors.js';
import type { Logger } from '../log.js';
import { messages } from '../messages.js';
import type { SecretBox } from '../secrets/secrets.js';
import { idOr404, openWorkspace, recordDenied, reposOf } from './access.js';
import { getBuild } from './builds.js';
import { appendEvent, requirePerson, stampOf, type ServiceContext } from './context.js';

/*
 * The assistant: its settings, Test
 * connection, and starting and ending a call. Every endpoint is for a person's session;
 * an agent token is refused on every one. The answer of a call is streamed by the
 * route and stored nowhere.
 */

/** The numbers a test can make shorter. The defaults are those of `limits.ts`. */
export interface AssistantTimings {
  readonly idleMs: number;
  readonly totalMs: number;
  readonly failedTestFloorMs: number;
  readonly testTimeoutMs: number;
}

export const defaultTimings: AssistantTimings = {
  idleMs: IDLE_TIMEOUT_MS,
  totalMs: TOTAL_TIMEOUT_MS,
  failedTestFloorMs: FAILED_TEST_FLOOR_MS,
  testTimeoutMs: TEST_TIMEOUT_MS,
};

/** Counts connection tests per workspace over the last minute, in this process. */
export interface TestLimiter {
  /** True, and the test counted, when the workspace may test now. */
  take(workspaceId: string, now?: number): boolean;
}

export function createTestLimiter(perMinute: number = MAX_TESTS_PER_MINUTE): TestLimiter {
  const seen = new Map<string, number[]>();
  return {
    take(workspaceId, now = Date.now()) {
      const recent = (seen.get(workspaceId) ?? []).filter((at) => now - at < 60_000);
      if (recent.length >= perMinute) {
        seen.set(workspaceId, recent);
        return false;
      }
      recent.push(now);
      seen.set(workspaceId, recent);
      return true;
    },
  };
}

/** What the assistant needs of the install: built once by the runtime. */
export interface AssistantRuntime {
  readonly mode: 'local' | 'server';
  /** The install's default, or null when none is set or sign-up is open. */
  readonly install: InstallAssistant | null;
  /** `TURNKEEL_ASSISTANT_DAILY_CAP`: one count for every workspace that uses the default. */
  readonly installDailyCap: number;
  /** Seals and opens stored keys; null on a server without `TURNKEEL_SECRETS_KEY`. */
  readonly secrets: SecretBox | null;
  /** Where a workspace's own base URL may point. */
  readonly ownAllowance: Allowance;
  /** The HTTP client for a workspace's own base URL, and the one for the install's. */
  readonly hosts: { readonly own: HostClient; readonly install: HostClient };
  readonly tests: TestLimiter;
  readonly timings: AssistantTimings;
  /**
   * The calls running in this process, so that stopping the server can end them. Each
   * stop resolves when its call is recorded as `interrupted` and its page told.
   */
  readonly running: Set<() => Promise<void>>;
}

// --- Settings in effect -----------------------------------------------------------------

/** The binding a stored key is sealed for: its row, its provider and its whole base URL. */
export function keyBinding(workspaceId: string, provider: string, baseUrl: string): string {
  return `assistant_settings|${workspaceId.toLowerCase()}|api_key|${provider}|${baseUrl}`;
}

/** What a call would use now (`effective`), with how it reaches the provider. */
interface Effective extends AssistantEffective {
  readonly baseUrl: string;
  readonly viaInstall: boolean;
}

const defaultValues: AssistantSettingsValues = {
  source: 'install',
  provider: null,
  baseUrl: null,
  model: null,
  apiKey: null,
  onForHost: null,
  dailyCap: DEFAULT_DAILY_CAP,
};

function valuesOf(row: AssistantSettingsRow | null): AssistantSettingsValues {
  if (!row) return { ...defaultValues };
  return {
    source: row.source,
    provider: row.provider,
    baseUrl: row.baseUrl,
    model: row.model,
    apiKey: row.apiKey,
    onForHost: row.onForHost,
    dailyCap: row.dailyCap,
  };
}

function effectiveOf(rt: AssistantRuntime, values: AssistantSettingsValues): Effective | null {
  if (values.source === 'install') {
    const install = rt.install;
    if (!install) return null;
    return {
      provider: install.provider,
      baseUrl: install.baseUrl,
      host: hostOf(install.baseUrl),
      hostKind: hostKindOf(install.baseUrl),
      model: install.model,
      viaInstall: true,
    };
  }
  const { provider, baseUrl, model } = values;
  if (provider === null || baseUrl === null || model === null) return null;
  // The Anthropic API needs a key; without one the provider is not complete.
  if (provider === 'anthropic' && values.apiKey === null) return null;
  return {
    provider,
    baseUrl,
    host: hostOf(baseUrl),
    hostKind: hostKindOf(baseUrl),
    model,
    viaInstall: false,
  };
}

function isAvailable(
  workspace: WorkspaceRow,
  values: AssistantSettingsValues,
  effective: Effective | null,
): boolean {
  return (
    !workspace.demo &&
    effective !== null &&
    values.onForHost !== null &&
    values.onForHost === effective.host
  );
}

/** The cap the workspace counts to: its own, or the install's limit when that is lower. */
function capInEffect(rt: AssistantRuntime, values: AssistantSettingsValues): number {
  return values.source === 'install' && rt.install
    ? Math.min(values.dailyCap, rt.installDailyCap)
    : values.dailyCap;
}

function startOfToday(now: Date = new Date()): { day: string; start: Date } {
  const { today } = serverDay(now);
  return { day: today, start: new Date(`${today}T00:00:00.000Z`) };
}

// --- Who may ask -----------------------------------------------------------------------

/**
 * R61: an agent token of the workspace is refused with 403 naming R61, and the refusal
 * is recorded. A token of another workspace never got here: `openWorkspace`
 * answered it with the one 404.
 */
async function refuseAgent(ctx: ServiceContext, action: Action): Promise<void> {
  if (ctx.caller.principal.kind !== 'agent') return;
  const decision: Denied = {
    allowed: false,
    kind: 'forbidden',
    reason: messages.assistant.agentRefused,
    rule: 'R61',
  };
  await recordDenied(ctx, action, decision, { projectId: null });
  assertAllowed(decision);
}

/**
 * The first check of every assistant route, before its body is read: the workspace
 * as the caller may open it, and an agent token of the workspace refused with 403 naming
 * R61 and one `access.denied`. The services make the same check again, which passes.
 */
export async function refuseAgentOnAssistant(
  ctx: ServiceContext,
  slug: string,
  action: 'assistant.draft' | 'assistant.manage',
): Promise<void> {
  await openWorkspace(ctx, slug);
  await refuseAgent(ctx, action);
}

async function openForManage(ctx: ServiceContext, slug: string): Promise<WorkspaceRow> {
  const workspace = await openWorkspace(ctx, slug);
  await refuseAgent(ctx, 'assistant.manage');
  requirePerson(ctx);
  assertAllowed(can(ctx.caller.principal, 'assistant.manage', { workspaceId: workspace.id }));
  return workspace;
}

// --- GET /workspaces/:ws/assistant ----------------------------------------------------

/**
 * Whether the assistant is available, and to a person who may ask for a draft in some
 * project or manage it, the host, its kind, the model and the features built.
 */
export async function getAssistantState(
  ctx: ServiceContext,
  rt: AssistantRuntime,
  slug: string,
): Promise<AssistantState> {
  const workspace = await openWorkspace(ctx, slug);
  await refuseAgent(ctx, 'assistant.draft');
  const { principal } = requirePerson(ctx);
  const repos = reposOf(ctx.db, workspace.id);
  const values = valuesOf(await repos.assistantSettings.get());
  const effective = effectiveOf(rt, values);
  if (!effective || !isAvailable(workspace, values, effective)) return { available: false };
  const manages = can(principal, 'assistant.manage', { workspaceId: workspace.id }).allowed;
  const drafts =
    manages ||
    (await repos.projects.list()).some(
      (project) =>
        can(principal, 'assistant.draft', { workspaceId: workspace.id, projectId: project.id })
          .allowed,
    );
  if (!drafts) return { available: false };
  return {
    available: true,
    host: effective.host,
    hostKind: effective.hostKind,
    model: effective.model,
    features: [...assistantFeaturesBuilt],
  };
}

// --- GET and PUT /workspaces/:ws/assistant/settings ------------------------------------

async function settingsView(
  rt: AssistantRuntime,
  workspace: WorkspaceRow,
  repos: Repositories,
): Promise<AssistantSettings> {
  const values = valuesOf(await repos.assistantSettings.get());
  const effective = effectiveOf(rt, values);
  const { start } = startOfToday();
  const install = rt.install;
  return {
    source: values.source,
    provider: values.provider,
    baseUrl: values.baseUrl,
    model: values.model,
    keySet: values.apiKey !== null,
    dailyCap: values.dailyCap,
    capInEffect: capInEffect(rt, values),
    usedToday: await repos.assistantCalls.countSince(start),
    onForHost: values.onForHost,
    effective:
      effective === null
        ? null
        : {
            provider: effective.provider,
            host: effective.host,
            hostKind: effective.hostKind,
            model: effective.model,
          },
    available: isAvailable(workspace, values, effective),
    install: install
      ? {
          set: true,
          provider: install.provider,
          host: hostOf(install.baseUrl),
          hostKind: hostKindOf(install.baseUrl),
          model: install.model,
          dailyCap: rt.installDailyCap,
        }
      : { set: false },
    canStoreKey: rt.secrets !== null,
    localAddressAllowed: rt.mode === 'local',
    demo: workspace.demo,
    features: [...assistantFeaturesBuilt],
  };
}

export async function getAssistantSettings(
  ctx: ServiceContext,
  rt: AssistantRuntime,
  slug: string,
): Promise<AssistantSettings> {
  const workspace = await openForManage(ctx, slug);
  return settingsView(rt, workspace, reposOf(ctx.db, workspace.id));
}

/** The host of a base URL for an event, or null. The path is never in an event. */
const hostOrNull = (baseUrl: string | null) => (baseUrl === null ? null : hostOf(baseUrl));

/**
 * `PUT /workspaces/:ws/assistant/settings`. The body is never logged, and
 * a base URL is checked by its text alone, with no name looked up.
 */
export async function updateAssistantSettings(
  ctx: ServiceContext,
  rt: AssistantRuntime,
  slug: string,
  input: UpdateAssistantSettingsRequest,
): Promise<AssistantSettings> {
  const workspace = await openForManage(ctx, slug);
  if (workspace.demo) throw new HttpError('conflict', messages.assistant.demo);

  let baseUrlInput: string | null | undefined = input.baseUrl;
  if (typeof baseUrlInput === 'string') {
    const normalised = normaliseBaseUrl(baseUrlInput);
    if (normalised === null || !baseUrlTextAllowed(normalised, rt.ownAllowance)) {
      throw new HttpError(
        'base_url_not_allowed',
        messages.assistant.baseUrlNotAllowed(
          rt.mode === 'local' ? 'local' : rt.ownAllowance.namedHttpsOnly ? 'open' : 'server',
        ),
        'R68',
      );
    }
    baseUrlInput = normalised;
  }
  if (typeof input.apiKey === 'string' && rt.secrets === null) {
    throw new HttpError('secrets_key_missing', messages.assistant.secretsKeyMissing);
  }
  if (input.source === 'install' && rt.install === null) {
    throw new HttpError('unprocessable', messages.assistant.noInstallDefault, 'R70');
  }

  return ctx.db.transaction(async (tx) => {
    const repos = reposOf(tx, workspace.id);
    await repos.workspace.lock();
    const before = valuesOf(await repos.assistantSettings.get());
    const next: AssistantSettingsValues = { ...before };
    if (input.source !== undefined) next.source = input.source;
    if (input.provider !== undefined) next.provider = input.provider;
    if (baseUrlInput !== undefined) next.baseUrl = baseUrlInput;
    if (input.model !== undefined) next.model = input.model;
    if (input.dailyCap !== undefined) next.dailyCap = input.dailyCap;

    // R64: a key belongs to the provider and the whole base URL it was saved with.
    const addressChanged = next.provider !== before.provider || next.baseUrl !== before.baseUrl;
    let keyChange: 'set' | 'replaced' | 'removed' | null = null;
    if (typeof input.apiKey === 'string') {
      if (next.provider === null || next.baseUrl === null) {
        throw new HttpError('unprocessable', messages.assistant.keyNeedsAddress);
      }
      next.apiKey = rt.secrets!.seal(
        input.apiKey,
        keyBinding(workspace.id, next.provider, next.baseUrl),
      );
      keyChange = before.apiKey === null ? 'set' : 'replaced';
    } else if (before.apiKey !== null && (input.apiKey === null || addressChanged)) {
      next.apiKey = null;
      keyChange = 'removed';
    }

    const effectiveBefore = effectiveOf(rt, before);
    const effective = effectiveOf(rt, next);
    if (input.on === true) {
      if (!effective) {
        // An Anthropic provider that has all but its key says so.
        const onlyKeyMissing =
          next.source === 'own' &&
          next.provider === 'anthropic' &&
          next.baseUrl !== null &&
          next.model !== null &&
          next.apiKey === null;
        throw new HttpError(
          'unprocessable',
          onlyKeyMissing ? messages.assistant.keyMissing : messages.assistant.nothingInEffect,
          'R60',
        );
      }
      next.onForHost = effective.host;
    } else if (input.on === false) {
      next.onForHost = null;
    } else if (effective?.host !== effectiveBefore?.host) {
      // A request that changes the host and does not carry `on: true` leaves it off.
      next.onForHost = null;
    }

    const data: Record<string, unknown> = {};
    const pair = (name: string, a: unknown, b: unknown) => {
      if (a !== b) data[name] = [a, b];
    };
    pair('source', before.source, next.source);
    pair('provider', before.provider, next.provider);
    if (before.baseUrl !== next.baseUrl) {
      const hosts = [hostOrNull(before.baseUrl), hostOrNull(next.baseUrl)];
      // When only the path changed, `baseUrl` is named with no value.
      data.baseUrl = hosts[0] === hosts[1] ? null : hosts;
    }
    pair('model', before.model, next.model);
    pair('dailyCap', before.dailyCap, next.dailyCap);
    pair('onForHost', before.onForHost, next.onForHost);
    if (keyChange !== null) data.apiKey = keyChange;

    const existed = (await repos.assistantSettings.get()) !== null;
    if (Object.keys(data).length > 0 || !existed) {
      await repos.assistantSettings.save(next, stampOf(ctx));
    }
    if (Object.keys(data).length > 0) {
      await appendEvent(ctx, repos, {
        type: 'assistant.settings_changed',
        subject: { type: 'workspace', id: workspace.id },
        projectId: null,
        data,
      });
    }
    return settingsView(rt, workspace, repos);
  });
}

// --- POST /workspaces/:ws/assistant/test --------------------------------------------------

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Test connection: one request for the provider's list of models with the
 * values in the form. It generates nothing, is not counted against the cap and appends no
 * event. A failure is answered no sooner than 3 seconds after it started.
 */
export async function testAssistant(
  ctx: ServiceContext,
  rt: AssistantRuntime,
  slug: string,
  input: TestAssistantRequest,
): Promise<TestAssistantResponse> {
  const startedAt = Date.now();
  const workspace = await openForManage(ctx, slug);
  if (workspace.demo) throw new HttpError('conflict', messages.assistant.demo);
  if (!rt.tests.take(workspace.id)) {
    throw new HttpError('assistant_tests_limit', messages.assistant.tooManyTests, 'R69');
  }
  const stored = valuesOf(await reposOf(ctx.db, workspace.id).assistantSettings.get());

  const failed = async (
    kind: 'refused' | 'timed_out',
    status?: number,
  ): Promise<TestAssistantResponse> => {
    const wait = rt.timings.failedTestFloorMs - (Date.now() - startedAt);
    if (wait > 0) await sleep(wait);
    return status === undefined ? { ok: false, kind } : { ok: false, kind, status };
  };

  let provider: AssistantProvider;
  let wanted: string | null;
  if (input.source === 'install') {
    const install = rt.install;
    if (!install) throw new HttpError('unprocessable', messages.assistant.noInstallDefault, 'R70');
    // The install's key goes to the install's own base URL and nowhere else.
    provider = providerFor(
      {
        kind: install.provider,
        baseUrl: install.baseUrl,
        model: install.model,
        apiKey: install.apiKey,
      },
      rt.hosts.install,
    );
    wanted = install.model;
  } else {
    const baseUrl = normaliseBaseUrl(input.baseUrl);
    if (baseUrl === null || !baseUrlTextAllowed(baseUrl, rt.ownAllowance)) {
      ctx.logger.warn(messages.log.assistantAddressRefused(ctx.requestId, 'test'));
      return failed('refused');
    }
    let apiKey: string | null = input.apiKey ?? null;
    // A stored key is used only for the very same provider and base URL.
    if (
      apiKey === null &&
      stored.apiKey !== null &&
      stored.provider === input.provider &&
      stored.baseUrl === baseUrl &&
      rt.secrets !== null
    ) {
      apiKey = rt.secrets.open(stored.apiKey, keyBinding(workspace.id, input.provider, baseUrl));
    }
    provider = providerFor(
      { kind: input.provider, baseUrl, model: input.model ?? '', apiKey },
      rt.hosts.own,
    );
    wanted = input.model ?? stored.model;
  }

  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), rt.timings.testTimeoutMs);
  try {
    const models = await provider.listModels(abort.signal);
    return { ok: true, models, modelListed: wanted !== null && models.includes(wanted) };
  } catch (error) {
    const kind = abort.signal.aborted ? 'timed_out' : 'refused';
    const status = error instanceof ProviderRefusedError ? error.status : undefined;
    if (error instanceof AddressRefusedError) {
      ctx.logger.warn(messages.log.assistantAddressRefused(ctx.requestId, 'test'));
    }
    return failed(kind, status);
  } finally {
    clearTimeout(timer);
  }
}

// --- POST /workspaces/:ws/assistant/drafts ------------------------------------------------

/** A call that was started: what the stream's `start` says, and how to run it. */
export interface StartedCall {
  readonly workspaceId: string;
  readonly projectId: string;
  /** The item's key, such as `APP-12`, for the call's event. */
  readonly subjectKey: string;
  /** The most characters of answer the field it is for holds. */
  readonly maxChars: number;
  readonly row: AssistantCallRow;
  readonly start: DraftStart;
  readonly provider: AssistantProvider;
  readonly instruction: string;
  readonly frame: Frame;
}

/**
 * Starts a call: the checks, in the order the specification gives, then the
 * call recorded as `running` under the workspace's lock. Nothing has been sent
 * to the provider when this returns or throws.
 */
export async function startDraft(
  ctx: ServiceContext,
  rt: AssistantRuntime,
  slug: string,
  input: StartDraftRequest,
): Promise<StartedCall> {
  const workspace = await openWorkspace(ctx, slug);
  await refuseAgent(ctx, 'assistant.draft');
  const { principal, user } = requirePerson(ctx);

  // A feature whose step is not built, or an item of another kind than its feature's,
  // is 422 before any item is looked up. Only Ask sends a request.
  const row = assistantFeatureTable[input.feature];
  if (
    !isFeatureBuilt(input.feature) ||
    row.subject !== input.subject.type ||
    (input.request !== undefined) !== (input.feature === 'draft_posts')
  ) {
    throw new HttpError('unprocessable', messages.assistant.featureDoesNotFit);
  }

  // Then the subject: one the caller may not read is the one 404.
  const subject =
    input.subject.type === 'build'
      ? await buildSubject(ctx, workspace.id, input.subject.id)
      : input.subject.type === 'asset'
        ? await assetSubject(ctx, workspace.id, input.subject.id, input.locale)
        : input.subject.type === 'post'
          ? await postSubject(ctx, workspace.id, input.subject.id, input.locale)
          : input.subject.type === 'inbox_item'
            ? await inboxSubject(ctx, workspace.id, input.subject.id, input.feature)
            : input.subject.type === 'release'
              ? await releaseSubject(ctx, workspace.id, input.subject.id)
              : input.subject.type === 'project'
                ? await projectSubject(ctx, workspace.id, input.subject.id, input.request)
                : await cardSubject(ctx, workspace.id, input.subject.id);
  const { place, project } = subject;
  const repos = reposOf(ctx.db, workspace.id);

  // Then who may use the feature on it (403), and whether it fits (422).
  assertAllowed(canUseFeature(principal, input.feature, place));
  if (subject.archived || project.archivedAt !== null || subject.fits === false) {
    throw new HttpError('unprocessable', messages.assistant.featureDoesNotFit);
  }
  // The two translate features name one of the project's locales.
  const translates = input.feature === 'translate_asset' || input.feature === 'translate_post';
  const locale = translates
    ? project.locales.find((one) => one.toLowerCase() === (input.locale ?? '').toLowerCase())
    : undefined;
  if (translates && locale === undefined) {
    throw new HttpError('unprocessable', messages.assistant.featureDoesNotFit);
  }

  // R60: nothing is sent while the assistant is not available.
  const values = valuesOf(await repos.assistantSettings.get());
  const effective = effectiveOf(rt, values);
  if (!effective || !isAvailable(workspace, values, effective)) {
    throw new HttpError('assistant_unavailable', messages.assistant.notSetUp, 'R60');
  }

  // What is sent, read as the person.
  const letters = new Letters();
  const frame = frameItem(await subject.text(letters));

  // R65, R69: under the workspace's lock, count and record. Nothing is sent before.
  const now = new Date();
  const started = await ctx.db.transaction(async (tx) => {
    const locked = reposOf(tx, workspace.id);
    await locked.workspace.lock();
    const running = await locked.assistantCalls.runningNow(user.id);
    if (
      running.person >= MAX_RUNNING_PER_PERSON ||
      running.workspace >= MAX_RUNNING_PER_WORKSPACE
    ) {
      throw new HttpError('assistant_busy', messages.assistant.busy, 'R69');
    }
    const { day, start } = startOfToday(now);
    const used = await locked.assistantCalls.countSince(start);
    if (used >= capInEffect(rt, values)) {
      throw new HttpError('assistant_cap_reached', messages.assistant.overCap, 'R65');
    }
    if (effective.viaInstall && !(await takeInstallCall(tx, day, rt.installDailyCap))) {
      throw new HttpError('assistant_cap_reached', messages.assistant.overCap, 'R70');
    }
    return locked.assistantCalls.start({
      projectId: project.id,
      feature: input.feature,
      subjectType: input.subject.type,
      subjectId: subject.id,
      locale: locale ?? null,
      provider: effective.provider,
      host: effective.host,
      model: effective.model,
      viaInstall: effective.viaInstall,
      startedBy: user.id,
      startedAt: now,
      inputCut: frame.inputCut,
    });
  });

  let apiKey: string | null = null;
  try {
    if (effective.viaInstall) apiKey = rt.install?.apiKey ?? null;
    else if (values.apiKey !== null && rt.secrets !== null) {
      apiKey = rt.secrets.open(
        values.apiKey,
        keyBinding(workspace.id, effective.provider, effective.baseUrl),
      );
    }
  } catch {
    apiKey = null;
  }
  const provider = providerFor(
    { kind: effective.provider, baseUrl: effective.baseUrl, model: effective.model, apiKey },
    effective.viaInstall ? rt.hosts.install : rt.hosts.own,
  );
  return {
    workspaceId: workspace.id,
    projectId: project.id,
    subjectKey: subject.key,
    maxChars: answerMaxChars(input.feature),
    row: started,
    start: {
      callId: started.id,
      provider: effective.provider,
      host: effective.host,
      hostKind: effective.hostKind,
      model: effective.model,
      inputCut: frame.inputCut,
      legend: letters.legend(),
    },
    provider,
    instruction: instructionOf(input.feature),
    frame,
  };
}

/** The item a call is for, read as the person who pressed. */
interface DraftSubject {
  readonly id: string;
  readonly place: { workspaceId: string; projectId: string };
  readonly project: ProjectRow;
  /** The item's key, for the call's event: `APP-12`, or a build's key. */
  readonly key: string;
  readonly archived: boolean;
  /** False when the item does not fit the feature (422). */
  readonly fits?: boolean;
  /** What the feature sends of it. */
  text(letters: Letters): Promise<FrameInput>;
}

/** A card, for Catch me up: one the caller may not read is the one 404. */
async function cardSubject(
  ctx: ServiceContext,
  workspaceId: string,
  idParam: string,
): Promise<DraftSubject> {
  const { principal } = ctx.caller;
  const cardId = idOr404(idParam);
  const place = await findCardPlace(ctx.db, cardId);
  if (!place || place.workspaceId !== workspaceId.toLowerCase()) throw notFound();
  if (!canReach(principal, place).allowed) throw notFound();
  if (!can(principal, 'card.read', place).allowed) throw notFound();
  const repos = reposOf(ctx.db, workspaceId);
  const [card, project] = await Promise.all([
    repos.cards.get(cardId),
    repos.projects.get(place.projectId),
  ]);
  if (!card || !project) throw notFound();
  const key = `${project.key}-${card.number}`;
  return {
    id: card.id,
    place,
    project,
    key,
    archived: card.archivedAt !== null,
    async text(letters) {
      const lines = await repos.statusLines.listForCard(card.id);
      const history = catchUpReadsHistory(principal, place)
        ? (
            await repos.events.list({
              subjectId: card.id,
              projectId: project.id,
              types: ['card.created', 'card.moved', 'card.updated'],
              limit: 500,
            })
          ).items
        : [];
      const blockerIds = history.flatMap((event) => {
        const value: unknown = event.data.blockedBy;
        const after: unknown = Array.isArray(value) ? (value as unknown[])[1] : undefined;
        return Array.isArray(after)
          ? after.filter((id): id is string => typeof id === 'string')
          : [];
      });
      const blockers = await repos.cards.getMany([...new Set(blockerIds)]);
      const keyById = new Map(
        blockers.map((other) => [other.id, `${project.key}-${other.number}`]),
      );
      return catchUpInput({
        key,
        card,
        lines,
        events: history,
        letters,
        keyOf: (id) => keyById.get(id.toLowerCase()) ?? keyById.get(id) ?? null,
      });
    },
  };
}

/**
 * A build, for Summarise feedback: one the caller may not read is the one 404. Its
 * text is the build as the person reads it through `GET /builds/:id`, so a note they may
 * not read is not sent.
 */
async function buildSubject(
  ctx: ServiceContext,
  workspaceId: string,
  idParam: string,
): Promise<DraftSubject> {
  const { principal } = ctx.caller;
  const buildId = idOr404(idParam);
  const found = await findItemPlace(ctx.db, 'build', buildId);
  if (!found || found.projectId === null || found.workspaceId !== workspaceId.toLowerCase()) {
    throw notFound();
  }
  const place = { workspaceId: found.workspaceId, projectId: found.projectId };
  if (!canReach(principal, place).allowed) throw notFound();
  if (!can(principal, 'build.read', place).allowed) throw notFound();
  const repos = reposOf(ctx.db, workspaceId);
  const [build, project] = await Promise.all([
    repos.builds.get(buildId),
    repos.projects.get(place.projectId),
  ]);
  if (!build || !project) throw notFound();
  return {
    id: build.id,
    place,
    project,
    key: build.key,
    archived: build.archivedAt !== null,
    async text(letters) {
      const view = (await getBuild(ctx, build.id)) as BuildView;
      return summariseFeedbackInput(view, letters);
    },
  };
}

/**
 * A text asset, for Draft in <language>: one the caller may not read is the
 * one 404. It fits when it is a text asset, the locale asked for is not its source,
 * and another locale of the project has text (`sourceVariantOf`). What is sent is its
 * title and note, the source text and the two tags.
 */
async function assetSubject(
  ctx: ServiceContext,
  workspaceId: string,
  idParam: string,
  locale: string | undefined,
): Promise<DraftSubject> {
  const { principal } = ctx.caller;
  const assetId = idOr404(idParam);
  const found = await findItemPlace(ctx.db, 'asset', assetId);
  if (!found || found.projectId === null || found.workspaceId !== workspaceId.toLowerCase()) {
    throw notFound();
  }
  const place = { workspaceId: found.workspaceId, projectId: found.projectId };
  if (!canReach(principal, place).allowed) throw notFound();
  if (!can(principal, 'asset.read', place).allowed) throw notFound();
  const repos = reposOf(ctx.db, workspaceId);
  const [asset, project] = await Promise.all([
    repos.assets.get(assetId),
    repos.projects.get(place.projectId),
  ]);
  if (!asset || !project) throw notFound();
  const variants = await repos.assets.variants([asset.id]);
  const source = sourceVariantOf(project.locales, locale ?? '', variants);
  return {
    id: asset.id,
    place,
    project,
    key: asset.key,
    archived: asset.archivedAt !== null,
    fits: asset.kind === 'text' && source !== null,
    text() {
      return Promise.resolve(
        translateAssetInput({
          key: asset.key,
          title: asset.title,
          note: asset.note,
          sourceLocale: source?.locale ?? '',
          targetLocale: locale ?? '',
          sourceText: source?.text ?? '',
        }),
      );
    },
  };
}

/**
 * A post, for Draft in…: one the caller may not read is the one 404. It
 * fits when it can be edited and has no thread and no poll. What is sent is its text and
 * the tag asked for, and nothing else of it.
 */
async function postSubject(
  ctx: ServiceContext,
  workspaceId: string,
  idParam: string,
  locale: string | undefined,
): Promise<DraftSubject> {
  const { principal } = ctx.caller;
  const postId = idOr404(idParam);
  const found = await findItemPlace(ctx.db, 'post', postId);
  if (!found || found.projectId === null || found.workspaceId !== workspaceId.toLowerCase()) {
    throw notFound();
  }
  const place = { workspaceId: found.workspaceId, projectId: found.projectId };
  if (!canReach(principal, place).allowed) throw notFound();
  if (!can(principal, 'post.read', place).allowed) throw notFound();
  const repos = reposOf(ctx.db, workspaceId);
  const [post, project] = await Promise.all([
    repos.posts.get(postId),
    repos.projects.get(place.projectId),
  ]);
  if (!post || !project) throw notFound();
  return {
    id: post.id,
    place,
    project,
    // A post has no key; its event names no key.
    key: '',
    archived: false,
    fits: postEditable(post.status) && post.thread === null && post.poll === null,
    text() {
      return Promise.resolve(translatePostInput({ targetLocale: locale ?? '', text: post.text }));
    },
  };
}

/**
 * A project, for Ask in Posts: one the caller may not read posts of
 * is the one 404. What is sent is what the person typed, the channels the project's
 * posts used and today's date: no post, no name and nothing else of the project.
 */
async function projectSubject(
  ctx: ServiceContext,
  workspaceId: string,
  idParam: string,
  request: string | undefined,
): Promise<DraftSubject> {
  const { principal } = ctx.caller;
  const projectId = idOr404(idParam);
  const repos = reposOf(ctx.db, workspaceId);
  const project = await repos.projects.get(projectId);
  if (!project) throw notFound();
  const place = { workspaceId: project.workspaceId, projectId: project.id };
  if (!canReach(principal, place).allowed) throw notFound();
  if (!can(principal, 'post.read', place).allowed) throw notFound();
  return {
    id: project.id,
    place,
    project,
    key: project.key,
    archived: project.archivedAt !== null,
    fits: request !== undefined,
    async text() {
      const channels = await repos.posts.channels([project.id]);
      return askPostsInput({
        request: request ?? '',
        channels,
        today: new Date().toISOString().slice(0, 10),
      });
    },
  };
}

/** How a call ended, as the route saw it. */
export interface CallEnd {
  outcome: 'ok' | 'stopped' | 'refused' | 'timed_out' | 'interrupted';
  truncated: boolean;
  /** Some text reached the page. */
  textReturned: boolean;
  inputTokens: number | null;
  outputTokens: number | null;
}

/**
 * The most characters of answer a feature's field holds: for `catch_up` a status line's
 * 2,000, so that Add as status line takes the whole suggestion. The server reads no
 * more than `OUTPUT_MAX_CHARS` in any case.
 */
export function answerMaxChars(feature: StartDraftRequest['feature']): number {
  return feature === 'catch_up' ? Math.min(STATUS_TEXT_MAX, OUTPUT_MAX_CHARS) : OUTPUT_MAX_CHARS;
}

function calledData(
  row: AssistantCallRow,
  key: string | null,
  extra: Record<string, unknown> = {},
) {
  return {
    callId: row.id,
    // The item's key, so that Activity names the card.
    ...(key === null ? {} : { key }),
    feature: row.feature,
    provider: row.provider,
    host: row.host,
    model: row.model,
    outcome: row.outcome,
    truncated: row.truncated,
    inputCut: row.inputCut,
    ...(row.inputTokens === null ? {} : { inputTokens: row.inputTokens }),
    ...(row.outputTokens === null ? {} : { outputTokens: row.outputTokens }),
    ...extra,
  };
}

/**
 * Ends a call: completes its row and appends its one `assistant.called` event, in one
 * transaction. A call that ended already, which the job may have closed, is left
 * as it is.
 */
export async function finishCall(
  ctx: ServiceContext,
  call: StartedCall,
  end: CallEnd,
): Promise<void> {
  const record = (counts: Pick<CallEnd, 'inputTokens' | 'outputTokens'>) =>
    ctx.db.transaction(async (tx) => {
      const repos = reposOf(tx, call.workspaceId);
      const row = await repos.assistantCalls.finish(call.row.id, {
        ...end,
        ...counts,
        endedAt: new Date(),
      });
      if (!row) return;
      await appendEvent(ctx, repos, {
        type: 'assistant.called',
        subject: { type: eventSubjectOf(row), id: row.subjectId },
        projectId: row.projectId,
        data: calledData(
          row,
          typeof call.subjectKey === 'string' && call.subjectKey !== '' ? call.subjectKey : null,
        ),
      });
    });
  try {
    await record(end);
  } catch (error) {
    // A call always ends, with its one event: a write that failed with the counts
    // the provider reported is made again without them.
    if (end.inputTokens === null && end.outputTokens === null) throw error;
    await record({ inputTokens: null, outputTokens: null });
  }
}

/** Runs a call's provider request, with its output limit. */
export function generate(call: StartedCall, signal: AbortSignal) {
  return call.provider.generate({
    instruction: call.instruction,
    data: call.frame.data,
    maxOutputTokens: OUTPUT_MAX_TOKENS,
    signal,
  });
}

/**
 * A job: a call still `running` ten minutes after it started was left by a
 * server that stopped. It is closed as `interrupted`, and its `assistant.called` is
 * appended with the system as actor, `via: job` and who started it in `data`.
 */
export async function closeInterruptedCalls(
  db: Database,
  logger: Logger,
  now: Date = new Date(),
): Promise<number> {
  const before = new Date(now.getTime() - INTERRUPTED_AFTER_MS);
  let closed = 0;
  for (const { id, workspaceId } of await runningAssistantCalls(db, before)) {
    await db.transaction(async (tx) => {
      const repos = reposOf(tx, workspaceId);
      await repos.workspace.lock();
      const row = await repos.assistantCalls.finish(id, {
        outcome: 'interrupted',
        endedAt: now,
        inputTokens: null,
        outputTokens: null,
        truncated: false,
        textReturned: false,
      });
      if (!row) return;
      const key = await subjectKeyOf(repos, row);
      await repos.events.append({
        type: 'assistant.called',
        subject: { type: eventSubjectOf(row), id: row.subjectId },
        projectId: row.projectId,
        data: calledData(row, key, { startedBy: row.startedBy }),
        actor: { kind: 'system', id: SYSTEM_PRINCIPAL_ID, name: 'System' },
        via: 'job',
        requestId: randomUUID(),
        at: now,
      });
      closed += 1;
    });
  }
  if (closed > 0) logger.info(messages.log.closedAssistantCalls(closed));
  return closed;
}

/** The type of a call's item, as its event's subject names it. */
function eventSubjectOf(row: AssistantCallRow): 'card' | 'build' | 'asset' | 'post' | 'project' {
  if (
    row.subjectType === 'build' ||
    row.subjectType === 'asset' ||
    row.subjectType === 'post' ||
    row.subjectType === 'project'
  ) {
    return row.subjectType;
  }
  return 'card';
}

/** The key of a call's item, as its event names it: `APP-12`, or a build's key. */
async function subjectKeyOf(repos: Repositories, row: AssistantCallRow): Promise<string | null> {
  if (row.subjectType === 'build') return (await repos.builds.get(row.subjectId))?.key ?? null;
  if (row.subjectType === 'asset') return (await repos.assets.get(row.subjectId))?.key ?? null;
  // A post has no key.
  if (row.subjectType === 'post') return null;
  if (row.subjectType === 'project') return (await repos.projects.get(row.subjectId))?.key ?? null;
  const [card, project] = await Promise.all([
    repos.cards.get(row.subjectId),
    repos.projects.get(row.projectId),
  ]);
  return card && project ? `${project.key}-${card.number}` : null;
}

// --- The draft mark ------------------------------------------------------------------

/**
 * Whether a save may name a call, and takes it if so: the same person started it,
 * for this item and the feature that fills this field, some of its text reached the
 * page, it ended `ok`, `stopped` or `timed_out` at most 24 hours ago, and it has marked
 * no save yet. A call marks one save. Otherwise 422 `draft_not_usable`, and the
 * save writes nothing. Called in the save's own transaction.
 */
export async function assertDraftUsable(
  repos: Repositories,
  callId: string,
  expected: {
    userId: string;
    subjectId: string;
    feature: StartDraftRequest['feature'];
    /** For a variant: the locale the call was for. */
    locale?: string;
  },
  now: Date = new Date(),
): Promise<void> {
  const id = idOrNull(callId);
  const taken =
    id !== null &&
    expected.userId !== '' &&
    (await repos.assistantCalls.takeForMark(id, {
      userId: expected.userId,
      subjectId: expected.subjectId,
      feature: expected.feature,
      ...(expected.locale === undefined ? {} : { locale: expected.locale }),
      endedSince: new Date(now.getTime() - DRAFT_USABLE_MS),
      at: now,
    }));
  if (!taken) throw new HttpError('draft_not_usable', messages.assistant.draftNotUsable, 'R67');
}

function idOrNull(value: string): string | null {
  try {
    return idOr404(value);
  } catch {
    return null;
  }
}
