import { execFileSync } from 'node:child_process';
import {
  closeSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  writeSync,
} from 'node:fs';
import path from 'node:path';
import { TOKEN_VARIABLE, hookEventNames, httpHookEntry, tokenLike } from '@turnkeel/protocol';
import { messages } from '../messages.js';
import { CliError } from './config.js';

/*
 * `turnkeel hooks install` and `turnkeel hooks remove`: http
 * hooks for the seven events of an agent session in a Claude Code settings file. The entry names
 * `$TURNKEEL_TOKEN` and lets Claude Code fill it in through `allowedEnvVars`; the token
 * itself is never written. The committed `.claude/settings.json` is never written.
 */

type Json = Record<string, unknown>;

interface HookGroup {
  matcher?: string;
  hooks?: Json[];
}

/** The settings file a command writes: the local one of a repository, or the user's with `--user`. */
export function settingsFile(options: { user: boolean; dir: string; home: string }): string {
  return options.user
    ? path.join(options.home, '.claude', 'settings.json')
    : path.join(options.dir, '.claude', 'settings.local.json');
}

const isLink = (file: string) => {
  try {
    return lstatSync(file).isSymbolicLink();
  } catch {
    return false;
  }
};

/**
 * Refuses a settings file that is a symbolic link, and, for a repository's own file,
 * a `.claude` folder that is one, so a repository cannot point the write elsewhere.
 */
export function assertNoLink(file: string, options: { user: boolean }): void {
  const folder = path.dirname(file);
  if (isLink(file) || (!options.user && isLink(folder))) {
    throw new CliError(messages.client.settingsLink(isLink(file) ? file : folder));
  }
}

function readSettings(file: string): Json {
  if (!existsSync(file)) return {};
  const text = readFileSync(file, 'utf8');
  if (text.trim() === '') return {};
  try {
    const parsed = JSON.parse(text) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
      throw new Error('not an object');
    return parsed as Json;
  } catch {
    throw new CliError(messages.client.settingsNotJson(file));
  }
}

/**
 * Whether a hook is the one `hooks install` wrote for this server: an http hook to the
 * exact URL with the exact Authorization header. A hook to another server, or with another
 * header, is somebody else's and is left alone.
 */
function oursFor(serverUrl: string): (hook: Json) => boolean {
  const entry = httpHookEntry(serverUrl);
  return (hook) =>
    hook.type === 'http' &&
    hook.url === entry.url &&
    typeof hook.headers === 'object' &&
    hook.headers !== null &&
    (hook.headers as Record<string, unknown>).Authorization === entry.headers.Authorization;
}

/** The settings with Turnkeel's hooks in place: one group per event, kept beside every other hook. */
export function withHooks(settings: Json, serverUrl: string): Json {
  const entry = httpHookEntry(serverUrl) as unknown as Json;
  const isOurs = oursFor(serverUrl);
  const hooks = { ...((settings.hooks as Record<string, HookGroup[]> | undefined) ?? {}) };
  for (const event of hookEventNames) {
    const groups = [...(hooks[event] ?? [])];
    const index = groups.findIndex((group) => (group.hooks ?? []).some(isOurs));
    if (index === -1) {
      groups.push({ hooks: [entry] });
    } else {
      const group = groups[index] ?? {};
      groups[index] = {
        ...group,
        hooks: (group.hooks ?? []).map((hook) => (isOurs(hook) ? entry : hook)),
      };
    }
    hooks[event] = groups;
  }
  return { ...settings, hooks };
}

/** The settings without Turnkeel's hooks for this server; empty groups and events go too. */
export function withoutHooks(settings: Json, serverUrl: string): Json {
  const isOurs = oursFor(serverUrl);
  const hooks = (settings.hooks as Record<string, HookGroup[]> | undefined) ?? {};
  const kept: Record<string, HookGroup[]> = {};
  for (const [event, groups] of Object.entries(hooks)) {
    const left = groups
      .map((group) => ({ ...group, hooks: (group.hooks ?? []).filter((hook) => !isOurs(hook)) }))
      .filter((group) => group.hooks.length > 0);
    if (left.length > 0) kept[event] = left;
  }
  const { hooks: _hooks, ...rest } = settings;
  void _hooks;
  return Object.keys(kept).length > 0 ? { ...rest, hooks: kept } : rest;
}

/**
 * R53: refuses settings that hold a token, whatever the command was given: a string that
 * looks like an agent token, or the value of `TURNKEEL_TOKEN` itself.
 */
export function assertNoToken(text: string, env: NodeJS.ProcessEnv): void {
  const value = env[TOKEN_VARIABLE]?.trim();
  if (tokenLike.test(text) || (value !== undefined && value.length >= 8 && text.includes(value))) {
    throw new CliError(messages.client.tokenInSettings);
  }
}

/** `*` in a pattern of `allowedHttpHookUrls` stands for anything. */
function matches(pattern: string, url: string): boolean {
  const regex = new RegExp(
    `^${pattern
      .split('*')
      .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
      .join('.*')}$`,
    'i',
  );
  return regex.test(url);
}

/**
 * Settings that would stop the hook: `allowedHttpHookUrls` without the server's
 * URL, or `httpHookAllowedEnvVars` without `TURNKEEL_TOKEN`, in any settings file in force.
 * The CLI says which setting and which value to add, and changes neither.
 */
export function blockingSettings(files: readonly string[], hookUrl: string): string[] {
  const warnings: string[] = [];
  for (const file of files) {
    let settings: Json;
    try {
      settings = readSettings(file);
    } catch {
      continue;
    }
    const urls = settings.allowedHttpHookUrls;
    if (
      Array.isArray(urls) &&
      !urls.some((pattern) => typeof pattern === 'string' && matches(pattern, hookUrl))
    ) {
      warnings.push(messages.client.urlNotAllowed(file, hookUrl));
    }
    const vars = settings.httpHookAllowedEnvVars;
    if (Array.isArray(vars) && !vars.includes(TOKEN_VARIABLE)) {
      warnings.push(messages.client.envNotAllowed(file));
    }
  }
  return warnings;
}

/**
 * The settings without the one place a token may already be: `env.TURNKEEL_TOKEN`, where
 * Claude Code takes the variable from for the hooks and the MCP server.
 * `hooks install` leaves that entry as it is and never prints it; everything else, the
 * hooks first of all, must hold no token.
 */
function withoutTokenEnv(settings: Json): Json {
  const env = settings.env;
  if (typeof env !== 'object' || env === null || Array.isArray(env)) return settings;
  if (!Object.hasOwn(env, TOKEN_VARIABLE)) return settings;
  const { [TOKEN_VARIABLE]: _token, ...rest } = env as Record<string, unknown>;
  void _token;
  return { ...settings, env: rest };
}

/**
 * What `hooks install` would write: the file, its new text, and the hooks it will hold,
 * which is what the plan shows. The plan never shows the rest of the file: its `env` may
 * hold the token, which the CLI never prints.
 */
export function planInstall(
  file: string,
  serverUrl: string,
  env: NodeJS.ProcessEnv,
): { before: string; after: string; hooks: string } {
  const current = readSettings(file);
  const next = withHooks(current, serverUrl);
  // R53: a token anywhere in what is written, but for the env entry that already holds it,
  // is refused; the hooks themselves name $TURNKEEL_TOKEN only.
  assertNoToken(JSON.stringify(withoutTokenEnv(next)), env);
  const after = `${JSON.stringify(next, null, 2)}\n`;
  return {
    before: existsSync(file) ? readFileSync(file, 'utf8') : '',
    after,
    hooks: JSON.stringify({ hooks: next.hooks }, null, 2),
  };
}

/** Writes the file, and never through a symbolic link. */
export function writeSettings(file: string, text: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const fd = openSync(
    file,
    constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    writeSync(fd, text);
  } finally {
    closeSync(fd);
  }
}

export function planRemove(
  file: string,
  serverUrl: string,
): { before: string; after: string } | null {
  if (!existsSync(file)) return null;
  const before = readFileSync(file, 'utf8');
  const settings = readSettings(file);
  const kept = withoutHooks(settings, serverUrl);
  // Nothing of ours in it: the file stays as it is, however it is laid out.
  if (JSON.stringify(kept) === JSON.stringify(settings)) return { before, after: before };
  return { before, after: `${JSON.stringify(kept, null, 2)}\n` };
}

/** The line `hooks install` adds to `.gitignore`. */
export const IGNORE_LINE = '.claude/settings.local.json';

/** Whether a line of `.gitignore` already keeps `.claude/settings.local.json` out. */
function ignoresSettings(raw: string): boolean {
  const line = raw.trim();
  if (line === '' || line.startsWith('#') || line.startsWith('!')) return false;
  if (line === 'settings.local.json' || line === '**/settings.local.json') return true;
  const pattern = line
    .replace(/^\//, '')
    .replace(/^\*\*\//, '')
    .replace(/\/(\*\*?)?$/, '');
  return pattern === '.claude' || pattern === IGNORE_LINE;
}

/**
 * Whether git ignores the settings file in `dir` already, by any rule it reads: a
 * `.gitignore` anywhere on the way, `.git/info/exclude` or the global excludes file.
 * A file git tracks is not ignored, whatever the rules say. True or false from `git
 * check-ignore`; null when git cannot say, as
 * outside a working tree or without git, and then the `.gitignore` lines decide. git
 * runs with the file system monitor off, so no program a repository names runs.
 */
export function gitIgnoresSettings(dir: string): boolean | null {
  try {
    execFileSync(
      'git',
      ['-C', dir, '-c', 'core.fsmonitor=false', 'check-ignore', '-q', '--', IGNORE_LINE],
      { stdio: 'ignore' },
    );
    return true;
  } catch (error) {
    // check-ignore exits with 1 when the path is not ignored, and with 128 when it cannot tell.
    return (error as { status?: number }).status === 1 ? false : null;
  }
}

/**
 * In a git repository (a `.git` folder or file in `dir`) where nothing keeps the
 * settings file out yet, the `.gitignore` and the text to append to it. `ignored` when git
 * ignores it already by another rule, and null outside a repository or when
 * `.gitignore` has a line for it.
 */
export function planGitignore(dir: string): { file: string; append: string } | 'ignored' | null {
  if (!existsSync(path.join(dir, '.git'))) return null;
  const file = path.join(dir, '.gitignore');
  if (isLink(file)) throw new CliError(messages.client.settingsLink(file));
  const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
  if (text.split(/\r?\n/).some(ignoresSettings)) return null;
  if (gitIgnoresSettings(dir) === true) return 'ignored';
  return { file, append: `${text === '' || text.endsWith('\n') ? '' : '\n'}${IGNORE_LINE}\n` };
}

/** Appends to `.gitignore`, never through a symbolic link. */
export function appendGitignore(plan: { file: string; append: string }): void {
  const fd = openSync(
    plan.file,
    constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | constants.O_NOFOLLOW,
    0o644,
  );
  try {
    writeSync(fd, plan.append);
  } finally {
    closeSync(fd);
  }
}
