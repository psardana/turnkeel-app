import { readFileSync } from 'node:fs';
import {
  fixtureContext,
  fixtureFetch,
  type FixtureRoute,
  type JsonValue,
} from '@turnkeel/connector-sdk';
import { describe, expect, it } from 'vitest';
import connector, { API_BASE, ciState, clean, readCursor, readme } from './index.js';

/*
 * Every run goes against a stub of GitHub's REST API (`fixtureFetch`). Nothing reaches
 * GitHub: the stub refuses any request it has no answer for.
 */

const fixture = (name: string): JsonValue =>
  JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8')) as JsonValue;

const repo = 'octo-org/app';
const token = 'github_pat_SECRETVALUE';
const now = new Date('2026-11-12T10:00:00Z');

const pulls = (body: JsonValue, page = 1, status = 200): FixtureRoute => ({
  match: (url) =>
    url.origin === API_BASE &&
    url.pathname === `/repos/${repo}/pulls` &&
    url.searchParams.get('page') === String(page),
  status,
  body,
});

const checkRuns = (sha: string, body: JsonValue, status = 200): FixtureRoute => ({
  match: (url) =>
    url.origin === API_BASE && url.pathname === `/repos/${repo}/commits/${sha}/check-runs`,
  status,
  body,
});

const combined = (sha: string, body: JsonValue, status = 200): FixtureRoute => ({
  match: (url) =>
    url.origin === API_BASE && url.pathname === `/repos/${repo}/commits/${sha}/status`,
  status,
  body,
});

/** CI answers for the five pull requests of pulls.json. */
const ciRoutes = (): FixtureRoute[] => [
  checkRuns('a'.repeat(40), fixture('check-runs-running.json')),
  combined('a'.repeat(40), fixture('status-none.json')),
  checkRuns('b'.repeat(40), fixture('check-runs-success.json')),
  combined('b'.repeat(40), fixture('status-success.json')),
  checkRuns('d'.repeat(40), fixture('check-runs-failing.json')),
  combined('d'.repeat(40), fixture('status-none.json')),
  checkRuns('e'.repeat(40), fixture('check-runs-empty.json')),
  combined('e'.repeat(40), fixture('status-none.json')),
];

function run(routes: FixtureRoute[], state: JsonValue | null = null) {
  const stub = fixtureFetch(routes);
  const ctx = fixtureContext({
    settings: { repo },
    secrets: { token },
    fetch: stub.fetch,
    state,
    now,
  });
  if (!connector.poll) throw new Error('no poll');
  return { stub, result: connector.poll(ctx) };
}

/** A page of `count` open pull requests, numbered down from `top`, an hour apart. */
function page(top: number, count: number): JsonValue {
  return Array.from({ length: count }, (_, index) => {
    const number = top - index;
    return {
      number,
      title: `Pull request ${number}`,
      html_url: `https://github.com/${repo}/pull/${number}`,
      state: 'open',
      merged_at: null,
      updated_at: new Date(Date.UTC(2026, 10, 1) + number * 3_600_000).toISOString(),
      head: { ref: `branch-${number}`, sha: number.toString(16).padStart(40, '0') },
    };
  });
}

const pullPaths = (requests: { url: string }[]) =>
  requests
    .map((request) => new URL(request.url))
    .filter((url) => url.pathname.endsWith('/pulls'))
    .map((url) => url.searchParams.get('page'));

describe('the github connector', () => {
  it('polls hourly, has no webhook and no checks, and is not marked live', () => {
    expect(connector.name).toBe('github');
    expect(connector.poll).toBeTypeOf('function');
    expect(connector.webhook).toBeUndefined();
    expect(connector.verify).toBeUndefined();
    expect(connector.checks).toBeUndefined();
    expect(connector.schedule).toBe('hourly');
    expect(connector.live).toBe(false);
    expect(Object.keys(connector.secrets.shape)).toEqual(['token']);
  });

  it('takes a repository as owner/name and nothing else', () => {
    const ok = (repo: string) => connector.settings.safeParse({ repo }).success;
    expect(ok('octo-org/app')).toBe(true);
    expect(ok('octo/app.ios_2-x')).toBe(true);
    for (const bad of [
      'app',
      'octo/app/extra',
      'https://github.com/octo/app',
      'octo/..',
      'octo/.',
      '-octo/app',
      'octo/app?x=1',
      'octo/app#1',
      '',
    ]) {
      expect(ok(bad), bad).toBe(false);
    }
  });

  it('offers the text of its README, which says it has not met a live account', () => {
    const file = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
    expect(readme).toBe(file);
    expect(connector.readme).toBe(file);
    expect(file).toContain('It has not been run against a live account.');
  });
});

describe('a first run', () => {
  it('reads the pull requests as Changes with their merge and CI state', async () => {
    const { stub, result } = run([pulls(fixture('pulls.json')), ...ciRoutes()]);
    const out = await result;
    expect(out.error).toBeUndefined();
    expect(out.changes).toEqual([
      {
        repo,
        number: 42,
        title: 'APP-12 Share sheet closes on rotate',
        url: 'https://github.com/octo-org/app/pull/42',
        branch: 'app-12-share-sheet',
        state: 'open',
        ci: 'running',
      },
      {
        repo,
        number: 41,
        title: 'APP-9 Offline mode for the reader',
        url: 'https://github.com/octo-org/app/pull/41',
        branch: 'app-9-offline',
        state: 'merged',
        mergedAt: '2026-11-11T16:00:00.000Z',
        ci: 'passing',
      },
      {
        repo,
        number: 40,
        title: 'Try a new font',
        url: 'https://github.com/octo-org/app/pull/40',
        branch: 'try-font',
        state: 'closed',
      },
      {
        repo,
        number: 39,
        title: 'Fix[31m crash on launch',
        url: 'https://github.com/octo-org/app/pull/39',
        branch: 'fix-crash',
        state: 'open',
        ci: 'failing',
      },
      {
        repo,
        number: 38,
        title: 'Bump the build number',
        url: 'https://github.com/octo-org/app/pull/38',
        branch: 'bump-build',
        state: 'merged',
        mergedAt: '2026-11-01T10:00:00.000Z',
      },
    ]);
    expect(out.state).toEqual({ updatedThrough: '2026-11-12T09:00:00.000Z' });

    const first = stub.requests[0]!;
    const url = new URL(first.url);
    expect(url.origin + url.pathname).toBe('https://api.github.com/repos/octo-org/app/pulls');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      state: 'all',
      sort: 'updated',
      direction: 'desc',
      per_page: '50',
      page: '1',
    });
    expect(first.headers).toMatchObject({
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      authorization: `Bearer ${token}`,
      'user-agent': 'Turnkeel',
    });
  });

  it('looks up CI for open pull requests first, then the newest merged, never a closed one', async () => {
    const { stub, result } = run([pulls(fixture('pulls.json')), ...ciRoutes()]);
    await result;
    const order = stub.requests
      .map((request) => new URL(request.url).pathname)
      .filter((path) => path.endsWith('/check-runs'))
      .map((path) => path.split('/')[5]?.charAt(0));
    expect(order).toEqual(['a', 'd', 'b', 'e']);
    const runs = stub.requests.find((request) => request.url.includes('/check-runs'))!;
    expect(new URL(runs.url).searchParams.get('per_page')).toBe('100');
  });

  it('reads a pending or failed combined status as running or failing', async () => {
    const cases: [string, string][] = [
      ['status-pending.json', 'running'],
      ['status-failure.json', 'failing'],
    ];
    for (const [file, ci] of cases) {
      const { result } = run(
        [
          pulls(fixture('pulls.json')),
          checkRuns('a'.repeat(40), fixture('check-runs-success.json')),
          combined('a'.repeat(40), fixture(file)),
        ],
        { updatedThrough: '2026-11-11T16:00:05Z' },
      );
      const out = await result;
      expect(out.changes).toEqual([expect.objectContaining({ number: 42, ci })]);
    }
  });

  it('reads at most two pages when there is no cursor', async () => {
    const { stub, result } = run([
      pulls(page(400, 50), 1),
      pulls(page(350, 50), 2),
      pulls(page(300, 50), 3),
    ]);
    const out = await result;
    expect(pullPaths(stub.requests)).toEqual(['1', '2']);
    expect(out.changes).toHaveLength(100);
  });
});

describe('a later run', () => {
  it('stops at the first pull request updated at or before the cursor', async () => {
    const { stub, result } = run([pulls(fixture('pulls.json')), ...ciRoutes()], {
      updatedThrough: '2026-11-10T12:00:00Z',
    });
    const out = await result;
    expect(out.changes?.map((change) => change.number)).toEqual([42, 41]);
    expect(out.state).toEqual({ updatedThrough: '2026-11-12T09:00:00.000Z' });
    expect(pullPaths(stub.requests)).toEqual(['1']);
  });

  it('keeps the cursor when nothing is newer', async () => {
    const { result } = run([pulls(fixture('pulls.json')), ...ciRoutes()], {
      updatedThrough: '2026-11-12T09:00:00.000Z',
    });
    const out = await result;
    expect(out.changes).toEqual([]);
    expect(out.state).toEqual({ updatedThrough: '2026-11-12T09:00:00.000Z' });
  });

  it('reads at most four pages', async () => {
    const routes = [1, 2, 3, 4, 5].map((n) => pulls(page(1000 - (n - 1) * 50, 50), n));
    const { stub, result } = run(routes, { updatedThrough: '2026-01-01T00:00:00Z' });
    const out = await result;
    expect(pullPaths(stub.requests)).toEqual(['1', '2', '3', '4']);
    expect(out.changes).toHaveLength(200);
  });

  it('looks up CI for at most 20 pull requests a run', async () => {
    const { stub, result } = run([pulls(page(400, 30), 1)], {
      updatedThrough: '2026-01-01T00:00:00Z',
    });
    const out = await result;
    expect(out.error).toBeUndefined();
    const lookups = stub.requests.filter((request) => request.url.includes('/commits/'));
    expect(lookups).toHaveLength(40);
    expect(out.changes).toHaveLength(30);
  });
});

describe('failures', () => {
  it('stops on a refusal with the status and none of GitHub’s words or the token', async () => {
    const { result } = run([pulls(fixture('error-401.json'), 1, 401)]);
    const out = await result;
    expect(out.error).toEqual({ message: 'GitHub answered with HTTP 401.' });
    expect(out.changes).toEqual([]);
    expect(out.state).toBeUndefined();
    expect(JSON.stringify(out)).not.toContain('Bad credentials');
    expect(JSON.stringify(out)).not.toContain('SECRETVALUE');
  });

  it('keeps the pages before a failed page, and does not move the cursor', async () => {
    const { result } = run([pulls(page(400, 50), 1), pulls({ message: 'Server Error' }, 2, 502)], {
      updatedThrough: '2026-01-01T00:00:00.000Z',
    });
    const out = await result;
    expect(out.changes).toHaveLength(50);
    expect(out.error).toEqual({ message: 'GitHub answered with HTTP 502.' });
    expect(out.state).toEqual({ updatedThrough: '2026-01-01T00:00:00.000Z' });
  });

  it('sets no cursor when a later page of the first run fails', async () => {
    const { result } = run([pulls(page(400, 50), 1), pulls('<html>oops</html>', 2)]);
    const out = await result;
    expect(out.changes).toHaveLength(50);
    expect(out.error).toEqual({ message: 'GitHub answered with something that is not JSON.' });
    expect(out.state).toBeUndefined();
  });

  it('turns a network failure into a fixed sentence', async () => {
    const { result } = run([]);
    const out = await result;
    expect(out.error).toEqual({ message: 'GitHub could not be reached.' });
  });

  it('leaves ci out when the CI lookup fails, and does not fail the run', async () => {
    const { result } = run([
      pulls(fixture('pulls.json')),
      checkRuns('a'.repeat(40), { message: 'Resource not accessible' }, 403),
      combined('a'.repeat(40), fixture('status-success.json')),
    ]);
    const out = await result;
    expect(out.error).toBeUndefined();
    expect(out.changes).toHaveLength(5);
    for (const change of out.changes ?? []) expect(change.ci).toBeUndefined();
  });

  it('sends every request to api.github.com and nowhere else', async () => {
    const { stub, result } = run([pulls(fixture('pulls.json')), ...ciRoutes()]);
    await result;
    expect(stub.requests.length).toBeGreaterThan(1);
    for (const request of stub.requests) {
      expect(new URL(request.url).host).toBe('api.github.com');
      expect(request.method).toBe('GET');
    }
  });
});

describe('the CI state', () => {
  const runs = (...list: [string, string | null][]) => ({
    check_runs: list.map(([status, conclusion]) => ({ status, conclusion })),
  });
  const status = (state: string, count: number) => ({
    state,
    total_count: count,
    statuses: Array.from({ length: count }, () => ({ state })),
  });

  it('is failing on a failed run or a failed combined status', () => {
    for (const conclusion of [
      'failure',
      'timed_out',
      'cancelled',
      'action_required',
      'startup_failure',
    ]) {
      expect(ciState(runs(['completed', conclusion]), status('pending', 0))).toBe('failing');
    }
    expect(ciState(runs(['completed', 'success']), status('failure', 1))).toBe('failing');
    expect(ciState(runs(), status('error', 1))).toBe('failing');
    expect(ciState(runs(['in_progress', null], ['completed', 'failure']), {})).toBe('failing');
  });

  it('is running while a run is not completed or a status is pending', () => {
    expect(ciState(runs(['queued', null]), status('pending', 0))).toBe('running');
    expect(ciState(runs(['completed', 'success']), status('pending', 1))).toBe('running');
  });

  it('is passing with at least one success, and absent with no CI', () => {
    expect(ciState(runs(['completed', 'success'], ['completed', 'skipped']), {})).toBe('passing');
    expect(ciState(runs(), status('success', 1))).toBe('passing');
    expect(ciState(runs(), status('pending', 0))).toBeUndefined();
    expect(ciState(runs(['completed', 'neutral']), status('pending', 0))).toBeUndefined();
  });
});

describe('helpers', () => {
  it('reads a cursor only when it is a date', () => {
    expect(readCursor({ updatedThrough: '2026-11-10T12:00:00Z' })).toBe('2026-11-10T12:00:00.000Z');
    expect(readCursor({ updatedThrough: 'yesterday' })).toBeNull();
    expect(readCursor(null)).toBeNull();
    expect(readCursor([1])).toBeNull();
  });

  it('takes out control characters and cuts long text', () => {
    expect(clean('a\u0000b\u001bc\u009fd\te\r\nf', 100)).toBe('abcd\te\nf');
    expect(clean('x'.repeat(400), 300)).toHaveLength(300);
    expect(clean(`${'x'.repeat(299)}😀`, 300)).toBe('x'.repeat(299));
  });
});
