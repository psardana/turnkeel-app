import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { messages } from '../messages.js';
import { CliError, type UrlSource } from './config.js';

/*
 * The hosts a person trusts with their token. A server named by `TURNKEEL_URL` or
 * `--url` is the person's own choice. A server named only by `.turnkeel/turnkeel.yml` was
 * named by whoever wrote the repository, so the token goes there only once the person has
 * trusted its origin: at a terminal the CLI asks once and remembers a yes in
 * `~/.config/turnkeel/trusted-hosts`; without a terminal it refuses. Nothing is written
 * to `~/.claude`.
 */

/** `~/.config/turnkeel/trusted-hosts`: one origin per line; `#` starts a comment. */
export function trustedHostsFile(home: string): string {
  return path.join(home, '.config', 'turnkeel', 'trusted-hosts');
}

const originOf = (value: string): string | null => {
  try {
    const { origin } = new URL(value);
    return origin === 'null' ? null : origin;
  } catch {
    return null;
  }
};

export function trustedOrigins(home: string): Set<string> {
  const file = trustedHostsFile(home);
  if (!existsSync(file)) return new Set();
  const origins = new Set<string>();
  for (const raw of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    const origin = line === '' ? null : originOf(line);
    if (origin) origins.add(origin);
  }
  return origins;
}

function trust(home: string, origin: string): void {
  const file = trustedHostsFile(home);
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  appendFileSync(file, `${origin}\n`, { mode: 0o600 });
}

export interface TrustDeps {
  readonly home: string;
  readonly isTerminal: boolean;
  readonly confirm: (question: string) => Promise<boolean>;
  readonly output: { err: (line: string) => void };
}

/** Throws unless the token may go to `url`, asking once at a terminal when the repository named it. */
export async function ensureTrusted(url: string, from: UrlSource, deps: TrustDeps): Promise<void> {
  if (from !== 'file') return;
  const origin = originOf(url);
  if (origin === null) throw new CliError(messages.client.notHttps(url));
  if (trustedOrigins(deps.home).has(origin)) return;
  const file = trustedHostsFile(deps.home);
  if (!deps.isTerminal) throw new CliError(messages.client.untrusted(origin, file));
  deps.output.err(messages.client.namedByRepository(origin));
  if (!(await deps.confirm(messages.client.askTrust(origin)))) {
    throw new CliError(messages.client.notTrusted(origin, file));
  }
  trust(deps.home, origin);
  deps.output.err(messages.client.trusted(origin, file));
}
