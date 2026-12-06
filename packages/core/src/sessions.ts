import {
  SESSION_TITLE_MAX,
  type NeedsKind,
  type ReconcileEntry,
  type ReportedSessionState,
  type SessionState,
} from '@turnkeel/protocol';

/*
 * Agent sessions: what a hook event, a reconcile entry or a
 * `report_session` call does to a session. Pure: the hook receiver, the report and the
 * reconcile read the session, ask here, and write what comes back. Every phrase a session
 * shows is fixed here and chosen by the kind of event, never copied from a message.
 */

/** The status line of each state. A session that needs you shows its `needs` phrase. */
export const sessionLines = {
  working: 'Working',
  idle: 'Finished its turn',
  failed: 'Stopped with an error',
  done: 'Session ended',
  stale: 'No report for 10 minutes',
} as const;

/** What a session needs, by kind. */
export const needsPhrases: Readonly<Record<NeedsKind, string>> = {
  permission: 'Needs your permission to continue',
  input: 'Waiting for your answer',
  form: 'Waiting for you to fill in a form',
  other: 'Waiting for you',
};

/** How long a working session with no open tool call may be silent before it is stale. */
export const STALE_AFTER_MS = 10 * 60 * 1000;

/** The hook events the receiver reads. Any other is answered and dropped. */
export const hookEvents = [
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'Notification',
  'Stop',
  'StopFailure',
  'SessionEnd',
] as const;

export type HookEventName = (typeof hookEvents)[number];

/** The notification types that mean the session needs its owner. Others are heartbeats. */
const notificationNeeds: Readonly<Record<string, NeedsKind>> = {
  permission_prompt: 'permission',
  agent_needs_input: 'input',
  elicitation_dialog: 'form',
};

/** The part of a session a report can change. */
export interface SessionStatus {
  readonly state: SessionState;
  readonly line: string;
  readonly needsKind: NeedsKind | null;
  readonly openToolCalls: number;
}

/** The fields of one hook event that the receiver reads, and no others. */
export interface HookFields {
  readonly event: HookEventName;
  readonly notificationType?: string | undefined;
}

/** What a report does: the session's status after it, and whether a person sees a change. */
export interface SessionChange {
  readonly next: SessionStatus;
  /** The state, the line or what it needs changed: not a heartbeat, so an event is appended. */
  readonly visible: boolean;
  /** The event the change appends, when it is visible. */
  readonly eventType: 'session.updated' | 'session.needs_you' | 'session.ended' | null;
  /** True when the session ended with this report: `endedAt` is set. */
  readonly ended: boolean;
}

function status(state: SessionState, needsKind: NeedsKind | null, openToolCalls: number) {
  const line =
    state === 'needs_you'
      ? needsPhrases[needsKind ?? 'other']
      : state === 'dismissed'
        ? sessionLines.idle
        : sessionLines[state];
  return {
    state,
    line,
    needsKind: state === 'needs_you' ? (needsKind ?? 'other') : null,
    openToolCalls,
  };
}

function changeOf(before: SessionStatus | null, next: SessionStatus): SessionChange {
  const visible =
    before === null ||
    before.state !== next.state ||
    before.line !== next.line ||
    before.needsKind !== next.needsKind;
  const eventType = !visible
    ? null
    : next.state === 'needs_you' && before?.state !== 'needs_you'
      ? 'session.needs_you'
      : next.state === 'done' && before?.state !== 'done'
        ? 'session.ended'
        : 'session.updated';
  return { next, visible, eventType, ended: next.state === 'done' && before?.state !== 'done' };
}

/**
 * A tool hook brings a `stale` or `needs_you` session back to `working`, and so
 * does it a session that was `done` or `dismissed`: a session comes back when it reports
 * again.
 */
const revives = (state: SessionState) =>
  state === 'stale' || state === 'needs_you' || state === 'done' || state === 'dismissed';

/** A session that ended or was dismissed: a heartbeat notification brings it back as idle. */
const finished = (state: SessionState) => state === 'done' || state === 'dismissed';

/**
 * What one hook event does to a session (the hook table). `before` is null
 * for a session the receiver has not seen yet; the first event creates it.
 */
export function applyHookEvent(before: SessionStatus | null, fields: HookFields): SessionChange {
  const current = before ?? status('working', null, 0);
  const keep = (openToolCalls: number): SessionStatus => ({ ...current, openToolCalls });
  switch (fields.event) {
    case 'UserPromptSubmit':
      return changeOf(before, status('working', null, 0));
    case 'PreToolUse': {
      const open = current.openToolCalls + 1;
      return changeOf(before, revives(current.state) ? status('working', null, open) : keep(open));
    }
    case 'PostToolUse': {
      const open = Math.max(0, current.openToolCalls - 1);
      return changeOf(before, revives(current.state) ? status('working', null, open) : keep(open));
    }
    case 'Notification': {
      const kind = notificationNeeds[fields.notificationType ?? ''];
      if (kind !== undefined) {
        return changeOf(before, status('needs_you', kind, current.openToolCalls));
      }
      // A heartbeat such as idle_prompt says the session is there and waits for nothing:
      // a session first seen this way, or one that had ended, is idle.
      if (before === null || finished(before.state)) {
        return changeOf(before, status('idle', null, current.openToolCalls));
      }
      return changeOf(before, keep(current.openToolCalls));
    }
    case 'Stop':
      return changeOf(before, status('idle', null, 0));
    case 'StopFailure':
      return changeOf(before, status('failed', null, 0));
    case 'SessionEnd':
      return changeOf(before, status('done', null, 0));
  }
}

/**
 * `report_session`: a state, and a kind of need with `needs_you`. Repeating the
 * same report changes nothing and appends no event.
 */
export function applyReport(
  before: SessionStatus | null,
  state: ReportedSessionState,
  needs: NeedsKind | undefined,
): SessionChange {
  const open = state === 'working' ? (before?.openToolCalls ?? 0) : 0;
  return changeOf(before, status(state, state === 'needs_you' ? (needs ?? 'other') : null, open));
}

/** A person's Dismiss: from Needs you to Idle and finished. */
export function dismissed(before: SessionStatus): SessionStatus {
  return {
    state: 'dismissed',
    line: before.line,
    needsKind: null,
    openToolCalls: before.openToolCalls,
  };
}

/** The job that marks a session stale. */
export function isStale(
  session: { state: SessionState; openToolCalls: number; lastEventAt: Date },
  now: Date,
): boolean {
  return (
    session.state === 'working' &&
    session.openToolCalls === 0 &&
    now.getTime() - session.lastEventAt.getTime() >= STALE_AFTER_MS
  );
}

export function staleStatus(before: SessionStatus): SessionStatus {
  return {
    state: 'stale',
    line: sessionLines.stale,
    needsKind: null,
    openToolCalls: before.openToolCalls,
  };
}

/**
 * `waitingFor` of `claude agents --json` as a kind of need. Claude Code writes
 * `permission prompt`, `input needed`, `dialog open`, `sandbox request` and
 * `worker request`; the first three are kinds of 5.2, the rest are "Waiting for you".
 * The text itself is never stored.
 */
export function needsOfWaitingFor(waitingFor: string | undefined): NeedsKind {
  switch (waitingFor?.trim().toLowerCase()) {
    case 'permission prompt':
      return 'permission';
    case 'input needed':
      return 'input';
    case 'dialog open':
      return 'form';
    default:
      return 'other';
  }
}

/**
 * One reconcile entry as a state (the reconcile table). The first row that
 * fits decides. Null when no row fits: the session is left as it is.
 */
export function reconcileState(
  entry: Pick<ReconcileEntry, 'state' | 'status' | 'waitingFor'>,
): { state: ReportedSessionState; needs?: NeedsKind } | null {
  const state = entry.state?.toLowerCase();
  const stat = entry.status?.toLowerCase();
  if (state === 'failed') return { state: 'failed' };
  if (state === 'stopped') return { state: 'done' };
  if (state === 'blocked' || stat === 'waiting') {
    return { state: 'needs_you', needs: needsOfWaitingFor(entry.waitingFor) };
  }
  if (state === 'working' && stat === 'busy') return { state: 'working' };
  if (state === 'done' || stat === 'idle') return { state: 'idle' };
  return null;
}

/** A reconcile entry as a session status, with open tool calls back to 0. */
export function applyReconcile(
  before: SessionStatus | null,
  target: { state: ReportedSessionState; needs?: NeedsKind },
): SessionChange {
  return changeOf(before, status(target.state, target.needs ?? null, 0));
}

/**
 * The last row of the reconcile table: a session of this agent that the output does not
 * hold, that Turnkeel holds as working, needing you or stale, and that has been silent
 * for 10 minutes, becomes done.
 */
export function missingFromReconcile(
  session: { state: SessionState; lastEventAt: Date },
  now: Date,
): boolean {
  return (
    (session.state === 'working' || session.state === 'needs_you' || session.state === 'stale') &&
    now.getTime() - session.lastEventAt.getTime() >= STALE_AFTER_MS
  );
}

const emailPattern = /[^\s@<>()[\]"']+@[^\s@<>()[\]"']+\.[^\s@<>()[\]"']+/g;
/**
 * An absolute path: a word that starts with `/`, `~`, `\\` or a drive such as `C:\`. A
 * file name and a relative path (`src/app.ts`) are kept.
 */
const absolutePathPattern = /(?<=^|\s)(?:[/~]|\\\\|[A-Za-z]:[\\/])\S*/g;
/**
 * A run of letters, digits and the characters of base64, 16 or more, without the
 * separators that join words (`-`, `_`, `.`), with any short prefix such as `tk_` or
 * `sk-` before it.
 */
const runPattern = /(?:[A-Za-z0-9]{1,12}[_-])*[A-Za-z0-9+/=]{16,}/g;

/** True when the long run at the end holds both letters and digits: a key, not a word or a number. */
const tokenLike = (match: string) => {
  const run = match.split(/[_-]/).at(-1) ?? '';
  return /\d/.test(run) && /[A-Za-z]/.test(run);
};

/**
 * Cleans a session's title before it is stored: email addresses, absolute
 * paths and long, high-entropy, token-like strings are taken out, so are control and
 * format characters; words, hyphenated words and file names are kept, and the rest is cut
 * to 140 characters, however long it was. Empty when nothing is left.
 */
export function cleanSessionTitle(title: string): string {
  const cleaned = title
    .replace(/\p{Cf}/gu, '')
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' ')
    .replace(emailPattern, ' ')
    .replace(absolutePathPattern, ' ')
    .replace(runPattern, (run) => (tokenLike(run) ? ' ' : run))
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length > SESSION_TITLE_MAX
    ? cleaned.slice(0, SESSION_TITLE_MAX).trimEnd()
    : cleaned;
}

/** The title of a session that sent none: "<agent name>, started <time>", in UTC. */
export function defaultSessionTitle(agentName: string, startedAt: Date): string {
  const at = startedAt.toISOString();
  return `${agentName}, started ${at.slice(0, 10)} ${at.slice(11, 16)} UTC`;
}

/** The Agents tab's group of a session. */
export function sessionGroup(state: SessionState): 'needs_you' | 'working' | 'idle' {
  if (state === 'needs_you' || state === 'failed' || state === 'stale') return 'needs_you';
  if (state === 'working') return 'working';
  return 'idle';
}

/** The tool names of Turnkeel's own MCP tools, as Claude Code sends them: `mcp__turnkeel__<tool>`. */
export const TURNKEEL_TOOL_PREFIX = 'mcp__turnkeel__';

/**
 * The same tools when the server comes from the plugin `turnkeel` in `plugins/turnkeel`,
 * whose server is also named `turnkeel`: the client puts the plugin's name in front.
 */
export const TURNKEEL_PLUGIN_TOOL_PREFIX = 'mcp__plugin_turnkeel_turnkeel__';

/**
 * The one key a Turnkeel tool takes that links a session ("Linking a session to
 * its work"): `card` for `move_card` and `add_status`, `gate` for `check_gate`, `build`
 * for `read_feedback` and `reply_to_step`, and the `key` inside `build` for
 * `post_test_steps`. Nothing else of `tool_input` is read.
 */
export function linkOfToolCall(
  toolName: string,
  toolInput: unknown,
): { kind: 'card' | 'gate' | 'build'; key: string; project: string | null } | null {
  const tool = turnkeelToolName(toolName);
  if (tool === null) return null;
  if (typeof toolInput !== 'object' || toolInput === null) return null;
  const input = toolInput as Record<string, unknown>;
  const text = (value: unknown) =>
    typeof value === 'string' && value.length > 0 && value.length <= 80 ? value : null;
  const project = text(input.project);
  let kind: 'card' | 'gate' | 'build';
  let key: string | null;
  switch (tool) {
    case 'move_card':
    case 'add_status':
      kind = 'card';
      key = text(input.card);
      break;
    case 'check_gate':
      kind = 'gate';
      key = text(input.gate);
      break;
    case 'read_feedback':
    case 'reply_to_step':
      kind = 'build';
      key = text(input.build);
      break;
    case 'post_test_steps': {
      kind = 'build';
      const build = input.build;
      key =
        typeof build === 'object' && build !== null
          ? text((build as Record<string, unknown>).key)
          : null;
      break;
    }
    default:
      return null;
  }
  return key === null ? null : { kind, key, project };
}
