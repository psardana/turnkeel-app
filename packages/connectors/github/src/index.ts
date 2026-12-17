import {
  defineConnector,
  type ChangeOut,
  type ConnectorContext,
  type JsonValue,
  type RunResult,
} from '@turnkeel/connector-sdk';
import { z } from 'zod';
import { readme } from './readme.js';

/*
 * The `github` connector: the pull requests of one repository, with their merge
 * and CI state, as Changes. It polls; it takes no webhook.
 *
 * - Every request goes to GitHub's API at a fixed address, never one an install names, so
 *   the token cannot be sent anywhere else. GitHub Enterprise Server is not supported.
 * - A refusal or a failure is a fixed sentence that names the HTTP status at most, never
 *   GitHub's words and never anything of the token.
 *
 * Not run against a live account: every test runs against a stub (README.md).
 */

/** Where GitHub's API answers. Fixed: no setting can change it. */
export const API_BASE = 'https://api.github.com';

/** Pull requests asked for on one page. */
export const PER_PAGE = 50;

/** Pages read on one run, and on the first run, which has no cursor. */
export const MAX_PAGES = 4;
export const FIRST_RUN_PAGES = 2;

/** Pull requests whose CI is looked up on one run. */
export const MAX_CI_LOOKUPS = 20;

/** The longest title and branch kept. */
export const TITLE_MAX = 300;
export const BRANCH_MAX = 255;

/** `owner/name`, as GitHub allows them, and not `.` or `..` as the name. */
const repoPattern = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/(?!\.\.?$)[A-Za-z0-9._-]{1,100}$/;

const settings = z.object({ repo: z.string().trim().regex(repoPattern) });
const secrets = z.object({ token: z.string().trim().min(1) });

export type GithubSettings = z.infer<typeof settings>;
export type GithubSecrets = z.infer<typeof secrets>;
type Context = ConnectorContext<GithubSettings, GithubSecrets>;

/** A failure the run reports with its own fixed sentence. */
class GithubError extends Error {}

/** The run's cursor: the newest `updated_at` read, as ISO. */
export function readCursor(state: JsonValue | null): string | null {
  if (!state || typeof state !== 'object' || Array.isArray(state)) return null;
  const value = (state as Record<string, JsonValue>).updatedThrough;
  if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) return null;
  return new Date(value).toISOString();
}

/** Text with control characters other than tab and newline taken out, cut to `max`. */
export function clean(value: string, max: number): string {
  let out = '';
  for (const char of value.replace(/\r\n?/g, '\n')) {
    const code = char.codePointAt(0) ?? 0;
    if (code === 9 || code === 10) out += char;
    else if (code < 32 || (code >= 127 && code < 160)) continue;
    else out += char;
  }
  out = out.trim();
  if (out.length <= max) return out;
  let cut = out.slice(0, max);
  const last = cut.charCodeAt(cut.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1);
  return cut.trimEnd();
}

/** A GET of the API. Anything but a 2xx is a sentence with the status alone. */
async function get(ctx: Context, path: string): Promise<unknown> {
  let response: Response;
  try {
    response = await ctx.fetch(new URL(path, API_BASE).toString(), {
      headers: {
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        authorization: `Bearer ${ctx.secrets.token}`,
        'user-agent': 'Turnkeel',
      },
    });
  } catch {
    throw new GithubError('GitHub could not be reached.');
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new GithubError(`GitHub answered with HTTP ${response.status}.`);
  }
  try {
    return await response.json();
  } catch {
    throw new GithubError('GitHub answered with something that is not JSON.');
  }
}

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);

const iso = (value: unknown): string | null => {
  const raw = text(value);
  if (!raw) return null;
  const time = Date.parse(raw);
  return Number.isNaN(time) ? null : new Date(time).toISOString();
};

/** One pull request as read, with what the CI lookup needs. */
interface Pull {
  readonly change: ChangeOut;
  readonly updatedAt: string;
  readonly sha: string | null;
}

/** A pull request of the list as a Change, or null when it lacks what a Change needs. */
export function toPull(repo: string, value: unknown): Pull | null {
  const pr = record(value);
  const number = pr.number;
  const updatedAt = iso(pr.updated_at);
  if (typeof number !== 'number' || !Number.isSafeInteger(number) || number < 1) return null;
  if (!updatedAt) return null;
  const head = record(pr.head);
  const mergedAt = iso(pr.merged_at);
  const state: ChangeOut['state'] = mergedAt ? 'merged' : pr.state === 'closed' ? 'closed' : 'open';
  const ownUrl = `https://github.com/${repo}/pull/${number}`;
  const htmlUrl = text(pr.html_url);
  const sha = text(head.sha);
  return {
    change: {
      repo,
      number,
      title: clean(text(pr.title) ?? '', TITLE_MAX) || `Pull request #${number}`,
      url: htmlUrl && htmlUrl.toLowerCase() === ownUrl.toLowerCase() ? htmlUrl : ownUrl,
      branch: clean(text(head.ref) ?? '', BRANCH_MAX),
      state,
      ...(mergedAt ? { mergedAt } : {}),
    },
    updatedAt,
    sha: sha && /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(sha) ? sha : null,
  };
}

/** Conclusions of a check run that make CI failing. */
const failedConclusions = new Set([
  'failure',
  'timed_out',
  'cancelled',
  'action_required',
  'startup_failure',
]);

/** The CI state of a commit from its check runs and its combined status. */
export function ciState(checkRuns: unknown, combined: unknown): ChangeOut['ci'] | undefined {
  const runs = Array.isArray(record(checkRuns).check_runs)
    ? (record(checkRuns).check_runs as unknown[]).map(record)
    : [];
  const status = record(combined);
  const statuses = Array.isArray(status.statuses) ? status.statuses : [];
  const statusCount = typeof status.total_count === 'number' ? status.total_count : statuses.length;
  const combinedState = text(status.state);

  if (runs.some((run) => failedConclusions.has(text(run.conclusion) ?? ''))) return 'failing';
  if (combinedState === 'failure' || combinedState === 'error') return 'failing';
  if (runs.some((run) => run.status !== 'completed')) return 'running';
  if (combinedState === 'pending' && statusCount > 0) return 'running';
  if (runs.some((run) => run.conclusion === 'success')) return 'passing';
  if (combinedState === 'success' && statusCount > 0) return 'passing';
  return undefined;
}

/** The CI state of one commit, or undefined when it cannot be read. */
async function lookUpCi(ctx: Context, sha: string): Promise<ChangeOut['ci'] | undefined> {
  const base = `/repos/${ctx.settings.repo}/commits/${sha}`;
  try {
    const [runs, combined] = await Promise.all([
      get(ctx, `${base}/check-runs?per_page=100`),
      get(ctx, `${base}/status`),
    ]);
    return ciState(runs, combined);
  } catch {
    return undefined;
  }
}

/** Open pull requests first, newest update first; then merged ones, newest merge first. */
export function ciOrder(pulls: readonly Pull[]): Pull[] {
  const open = pulls.filter((pull) => pull.change.state === 'open');
  const merged = pulls
    .filter((pull) => pull.change.state === 'merged')
    .sort((a, b) => (b.change.mergedAt ?? '').localeCompare(a.change.mergedAt ?? ''));
  return [...open, ...merged].filter((pull) => pull.sha).slice(0, MAX_CI_LOOKUPS);
}

async function poll(ctx: Context): Promise<RunResult> {
  const repo = ctx.settings.repo;
  const cursor = readCursor(ctx.state);
  const pages = cursor ? MAX_PAGES : FIRST_RUN_PAGES;
  const pulls: Pull[] = [];
  const seen = new Set<number>();
  let error: string | null = null;

  for (let page = 1; page <= pages; page += 1) {
    let list: unknown;
    try {
      list = await get(
        ctx,
        `/repos/${repo}/pulls?state=all&sort=updated&direction=desc&per_page=${PER_PAGE}&page=${page}`,
      );
    } catch (thrown) {
      error = thrown instanceof GithubError ? thrown.message : 'GitHub could not be read.';
      break;
    }
    if (!Array.isArray(list)) {
      error = 'GitHub answered with something that is not a list of pull requests.';
      break;
    }
    let reachedCursor = false;
    for (const entry of list) {
      const pull = toPull(repo, entry);
      if (!pull) continue;
      if (cursor && pull.updatedAt <= cursor) {
        reachedCursor = true;
        break;
      }
      // A pull request updated while the pages were read can appear on two of them.
      if (seen.has(pull.change.number)) continue;
      seen.add(pull.change.number);
      pulls.push(pull);
    }
    if (reachedCursor || list.length < PER_PAGE) break;
  }

  const ci = new Map<number, ChangeOut['ci']>();
  for (const pull of ciOrder(pulls)) {
    const state = await lookUpCi(ctx, pull.sha ?? '');
    if (state) ci.set(pull.change.number, state);
  }

  const changes = pulls.map((pull) => {
    const state = ci.get(pull.change.number);
    return state ? { ...pull.change, ci: state } : pull.change;
  });

  // After a failed page the pages before it are kept, and the cursor stays where it was,
  // so the next run reads the pull requests that page held.
  const newest = pulls.reduce<string | null>(
    (max, pull) => (max === null || pull.updatedAt > max ? pull.updatedAt : max),
    null,
  );
  const through = error ? cursor : newest && (!cursor || newest > cursor) ? newest : cursor;
  return {
    changes,
    ...(through ? { state: { updatedThrough: through } } : {}),
    ...(error ? { error: { message: error } } : {}),
  };
}

export default defineConnector({
  name: 'github',
  title: 'GitHub',
  description: 'Reads the pull requests of one repository, with their merge and CI state.',
  settings,
  secrets,
  fields: {
    repo: {
      label: 'Repository',
      help: 'The owner and the name of the repository, such as octo-org/app.',
    },
    token: {
      label: 'Access token',
      help: 'A fine-grained personal access token with read access to this one repository.',
    },
  },
  schedule: 'hourly',
  live: false,
  readme,
  poll,
});

export { readme };
