import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { TOKEN_VARIABLE } from '@turnkeel/protocol';
import { messages } from '../messages.js';

/*
 * What the CLI reads: `TURNKEEL_URL` and `TURNKEEL_TOKEN` from the environment,
 * and `url`, `workspace` and `project` from `.turnkeel/turnkeel.yml`. The token is an
 * agent token. The CLI stores no person credential and writes the token nowhere.
 */

export class CliError extends Error {
  override readonly name = 'CliError';
  readonly exitCode: number;
  constructor(message: string, exitCode = 1) {
    super(message);
    this.exitCode = exitCode;
  }
}

/** Who named the server: the person (`TURNKEEL_URL`, `--url`) or the repository (`turnkeel.yml`). */
export type UrlSource = 'env' | 'flag' | 'file';

export interface ProjectConfig {
  /** The folder that holds `.turnkeel/`: the repository's root. */
  readonly root: string;
  readonly url: string;
  readonly urlFrom: UrlSource;
  readonly workspace: string;
  readonly project: string;
}

/**
 * Reads `turnkeel.yml`: three lines of `name: value`, with comments. It is not a YAML
 * parser, because the file holds three plain values and nothing else.
 */
export function parseTurnkeelYml(
  text: string,
): Partial<Record<'url' | 'workspace' | 'project', string>> {
  const values: Partial<Record<'url' | 'workspace' | 'project', string>> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\s+#.*$/, '').trim();
    if (line === '' || line.startsWith('#')) continue;
    const match = /^(url|workspace|project):\s*(.*)$/.exec(line);
    if (!match) continue;
    const value = (match[2] ?? '').replace(/^["']|["']$/g, '').trim();
    values[match[1] as 'url' | 'workspace' | 'project'] = value;
  }
  return values;
}

/** The folder of `.turnkeel/turnkeel.yml`, from `start` up to the root of the file system. */
export function findRoot(start: string): string | null {
  let dir = path.resolve(start);
  for (;;) {
    if (existsSync(path.join(dir, '.turnkeel', 'turnkeel.yml'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/**
 * Checks a file under `.turnkeel/` before it is read or sent: it must be a regular
 * file and not a symbolic link, and its real path must stay inside the real `.turnkeel`
 * folder, which must not be a link itself. A repository cannot so make the CLI send a
 * file from elsewhere on the machine.
 */
export function checkTurnkeelFile(root: string, file: string): void {
  const folder = path.join(root, '.turnkeel');
  const name = path.relative(root, file).split(path.sep).join('/');
  const refuse = () => new CliError(messages.client.notInTurnkeel(name));
  let inside: boolean;
  try {
    if (lstatSync(folder).isSymbolicLink()) throw refuse();
    if (!lstatSync(file).isFile()) throw refuse();
    inside = realpathSync(file).startsWith(`${realpathSync(folder)}${path.sep}`);
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw new CliError(messages.client.noFile(name));
  }
  if (!inside) throw refuse();
}

/** The project this repository talks to. `TURNKEEL_URL` takes the place of `url`. */
export function projectConfig(cwd: string, env: NodeJS.ProcessEnv): ProjectConfig {
  const root = findRoot(cwd);
  if (root === null) throw new CliError(messages.client.noConfig);
  const file = readYml(root);
  const fromEnv = env.TURNKEEL_URL?.trim();
  const url = fromEnv || file.url;
  if (!url) throw new CliError(messages.client.noUrl);
  if (!file.workspace || !file.project) throw new CliError(messages.client.configMissing);
  return {
    root,
    url: checkedUrl(url),
    urlFrom: fromEnv ? 'env' : 'file',
    workspace: file.workspace,
    project: file.project,
  };
}

/**
 * The server's address alone, for commands that need no workspace: `--url`, else
 * `TURNKEEL_URL`, else the file's `url`; with who named it. It is not checked here.
 */
export function serverUrl(
  cwd: string,
  env: NodeJS.ProcessEnv,
  flag?: string,
): { url: string; from: UrlSource } {
  if (flag?.trim()) return { url: flag.trim().replace(/\/+$/, ''), from: 'flag' };
  const fromEnv = env.TURNKEEL_URL?.trim();
  if (fromEnv) return { url: fromEnv.replace(/\/+$/, ''), from: 'env' };
  const root = findRoot(cwd);
  const url = root === null ? undefined : readYml(root).url;
  if (!url) throw new CliError(messages.client.noUrl);
  return { url: url.replace(/\/+$/, ''), from: 'file' };
}

/** The agent token, from the environment and nowhere else. */
export function tokenOf(env: NodeJS.ProcessEnv): string {
  const token = env[TOKEN_VARIABLE]?.trim();
  if (!token) throw new CliError(messages.client.noToken);
  return token;
}
