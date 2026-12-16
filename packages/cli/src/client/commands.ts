import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  claudeCodeMcpEntry,
  claudeMcpAddJsonCommand,
  HOOKS_PATH,
  LISTING_FILE_MAX_BYTES,
  listingFileType,
  listingFileTypes,
  mcpClientConfig,
  mcpClients,
  releaseStatuses,
  releaseStores,
  APP_METRIC_PREFIX,
  DEV_APP_METRIC_PREFIX,
  type McpClient,
} from '@turnkeel/protocol';
import type { Output } from '../launcher.js';
import { createApi, type Api, type Fetch } from './api.js';
import { filesNamedIn } from './listing-paths.js';
import {
  checkedUrl,
  isLoopback,
  plainUrl,
  urlText,
  checkTurnkeelFile,
  CliError,
  projectConfig,
  readTurnkeelFile,
  serverUrl,
  tokenOf,
  underTurnkeel,
  type ProjectConfig,
} from './config.js';
import {
  appendGitignore,
  assertNoLink,
  blockingSettings,
  planGitignore,
  planInstall,
  planRemove,
  settingsFile,
  writeSettings,
} from './hooks.js';
import { parseStepTemplate, TemplateError } from './templates.js';
import { ensureTrusted } from './trust.js';

/** What the client commands need from the process. Tests pass their own. */
export interface ClientDeps {
  readonly output: Output;
  readonly env: NodeJS.ProcessEnv;
  readonly cwd: string;
  readonly home: string;
  readonly fetch: Fetch;
  readonly version: string;
  /** Asks a yes-or-no question at the terminal. Without a terminal the answer is no. */
  readonly confirm: (question: string) => Promise<boolean>;
  /** Whether a person is at a terminal to answer `confirm`. */
  readonly isTerminal: boolean;
  /** Runs `claude agents --json --all` and gives its output. */
  readonly claudeAgents: () => Promise<string>;
  readonly openBrowser: (url: string) => Promise<boolean>;
}

/** The commands the client has. `--help` lists them. */
export const clientCommands = [
  'init',
  'hooks',
  'mcp',
  'sync',
  'post-steps',
  'feedback',
  'reply',
  'card',
  'cards',
  'epics',
  'gate',
  'listing',
  'asset',
  'posts',
  'post',
  'releases',
  'release',
  'inbox',
  'money',
  'cost',
  'receipt',
  'plan',
  'rate',
  'spend',
  'step',
  'signal',
  'link',
  'sessions',
  'routines',
  'routine',
  'export',
] as const;

interface Flags {
  positional: string[];
  values: Map<string, string[]>;
  switches: Set<string>;
}

/** Reads `--name value`, `--name=value` and `--switch`. Names not in the lists are refused with exit code 2. */
function parseFlags(
  argv: readonly string[],
  spec: { values?: string[]; switches?: string[] },
): Flags {
  const flags: Flags = { positional: [], values: new Map(), switches: new Set() };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? '';
    if (!arg.startsWith('--')) {
      flags.positional.push(arg);
      continue;
    }
    const [name = '', inline] = arg.slice(2).split(/=(.*)/s, 2);
    if (spec.switches?.includes(name) && inline === undefined) {
      flags.switches.add(name);
    } else if (spec.values?.includes(name)) {
      const value = inline ?? argv[(index += 1)];
      if (value === undefined) throw new CliError(messages.client.needsValue(name), 2);
      flags.values.set(name, [...(flags.values.get(name) ?? []), value]);
    } else {
      throw new CliError(messages.unknownOption(`--${name}`), 2);
    }
  }
  return flags;
}

const one = (flags: Flags, name: string) => flags.values.get(name)?.at(-1);

/** The project and a client for its server, once the token may go there. */
async function connect(
  deps: ClientDeps,
  config: ProjectConfig = projectConfig(deps.cwd, deps.env),
): Promise<{ api: Api; config: ProjectConfig }> {
  const token = tokenOf(deps.env);
  await ensureTrusted(config.url, config.urlFrom, deps);
  const api = createApi({ url: config.url, token, version: deps.version, fetch: deps.fetch });
  return { api, config };
}

/** A path segment, encoded. */
const seg = encodeURIComponent;
const ws = (config: ProjectConfig) => `/workspaces/${seg(config.workspace)}`;
const proj = (config: ProjectConfig) => `${ws(config)}/projects/${seg(config.project)}`;

/** Runs a client command. Returns the exit code. */
export async function runClient(
  command: string,
  argv: readonly string[],
  given: ClientDeps,
): Promise<number> {
  // Every line printed is cleaned, whatever the server put in it.
  const deps: ClientDeps = {
    ...given,
    output: {
      out: (line) => given.output.out(clean(line)),
      err: (line) => given.output.err(clean(line)),
    },
  };
  const out = (lines: string | readonly string[]) => {
    for (const line of typeof lines === 'string' ? [lines] : lines) deps.output.out(line);
  };
  try {
    switch (command) {
      case 'init':
        return initCommand(argv, deps, out);
      case 'hooks':
        return await hooks(argv, deps, out);
      case 'mcp':
        return mcp(argv, deps, out);
      case 'sync':
        return await sync(argv, deps, out);
      case 'post-steps':
        return await postSteps(argv, deps, out);
      case 'feedback':
        return await feedback(argv, deps, out);
      case 'reply':
        return await reply(argv, deps, out);
      case 'step':
        return await stepOnWord(argv, deps, out);
      case 'card':
        return await card(argv, deps, out);
      case 'cards':
        return await cards(argv, deps, out);
      case 'epics':
        return await epicsCommand(argv, deps, out);
      case 'gate':
        return await gate(argv, deps, out);
      case 'listing':
        return await listing(argv, deps, out);
      case 'asset':
        return await asset(argv, deps, out);
      case 'posts':
        return await listPosts(argv, deps, out);
      case 'post':
        return await post(argv, deps, out);
      case 'releases':
        return await listReleases(argv, deps, out);
      case 'release':
        return await release(argv, deps, out);
      case 'inbox':
        return await inbox(argv, deps, out);
      case 'money':
        return await moneyCommand(argv, deps, out);
      case 'signal':
        return await signal(argv, deps, out);
      // money:write and spend:commit, on a person's word
      case 'cost':
      case 'plan':
      case 'rate':
      case 'receipt':
      case 'spend':
        return await onWordMoney(command, argv, deps, out);
      case 'link':
        return await link(argv, deps, out);
      case 'sessions':
        return await sessions(argv, deps, out);
      case 'routines':
        return await routines(argv, deps, out);
      case 'routine':
        return await routineRun(argv, deps, out);
      case 'export':
        return await exportEvents(argv, deps, out);
      default:
        throw new CliError(messages.unknownCommand(command), 2);
    }
  } catch (error) {
    if (error instanceof CliError) {
      deps.output.err(error.message);
      if (error.exitCode === 2) deps.output.err(messages.seeHelp);
      return error.exitCode;
    }
    if (error instanceof TemplateError) {
      deps.output.err(error.message);
      return 1;
    }
    throw error;
  }
}

type Out = (lines: string | readonly string[]) => void;

// --- init ---------------------------------------------------------------------------

/**
 * `turnkeel init [--template <name>] [--url <url>] [--workspace <slug>] [--project <key>]`.
 * Writes a starting `.turnkeel/` at the top of the repository and never
 * overwrites a file; sends nothing.
 */
function initCommand(argv: readonly string[], deps: ClientDeps, out: Out): number {
  const flags = parseFlags(argv, { values: ['template', 'url', 'workspace', 'project'] });
  if (flags.positional.length > 0) throw new CliError(messages.client.initUsage, 2);
  const template = one(flags, 'template') ?? null;
  if (template !== null && !(templateNames as readonly string[]).includes(template)) {
    throw new CliError(messages.client.noSuchTemplate(template, templateNames), 2);
  }
  // turnkeel.yml is committed, so the address is written as a plain one: never a user
  // name or password, and never a line that is not its own.
  const rawUrl = one(flags, 'url') ?? initDefaults.url;
  const parsed = plainUrl(rawUrl);
  if (
    parsed === null ||
    !(parsed.protocol === 'https:' || (parsed.protocol === 'http:' && isLoopback(parsed.hostname)))
  ) {
    throw new CliError(messages.client.initBadUrl, 2);
  }
  const url = urlText(parsed);
  const workspace = (one(flags, 'workspace') ?? initDefaults.workspace).toLowerCase();
  if (
    !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(workspace) ||
    workspace.length < 2 ||
    workspace.length > 40
  ) {
    throw new CliError(messages.client.initBadWorkspace(workspace), 2);
  }
  const project = (one(flags, 'project') ?? initDefaults.project).toUpperCase();
  if (!/^[A-Z]{2,6}$/.test(project)) throw new CliError(messages.client.initBadProject(project), 2);
  const result = initRepository({
    cwd: deps.cwd,
    template: template as TemplateName | null,
    url,
    workspace,
    project,
  });
  out(messages.client.initInto(result.root));
  for (const file of result.written) out(messages.client.initWrote(file));
  for (const file of result.skipped) out(messages.client.initSkipped(file));
  for (const file of result.blocked) out(messages.client.initBlocked(file));
  out(messages.client.initNext(template !== null));
  return 0;
}

// --- hooks --------------------------------------------------------------------------

async function hooks(argv: readonly string[], deps: ClientDeps, out: Out): Promise<number> {
  const [sub, ...rest] = argv;
  if (sub !== 'install' && sub !== 'remove') throw new CliError(messages.client.hooksUsage, 2);
  const flags = parseFlags(rest, { values: ['dir', 'url'], switches: ['user', 'yes'] });
  const dir = path.resolve(deps.cwd, one(flags, 'dir') ?? '.');
  const user = flags.switches.has('user');
  const file = settingsFile({ user, dir, home: deps.home });
  assertNoLink(file, { user });
  if (sub === 'remove') {
    // Only the entries written for this server, with its header, are taken out.
    const plan = planRemove(file, serverUrl(dir, deps.env, one(flags, 'url')).url);
    if (plan === null || plan.before === plan.after) {
      out(messages.client.hooksNone(file));
      return 0;
    }
    if (!flags.switches.has('yes') && !(await deps.confirm(messages.client.askRemove(file)))) {
      out(messages.client.nothingWritten);
      return 1;
    }
    writeSettings(file, plan.after);
    out(messages.client.hooksRemoved(file));
    return 0;
  }
  const named = serverUrl(dir, deps.env, one(flags, 'url'));
  const url = checkedUrl(named.url);
  // The hook makes Claude Code send the token there: a server only the repository named
  // must be trusted.
  await ensureTrusted(url, named.from, deps);
  const plan = planInstall(file, url, deps.env);
  const changes = plan.before !== plan.after;
  // The local settings file is kept out of git; never for --user. Nothing is added when
  // git ignores it already, by .git/info/exclude for one.
  const planned = user ? null : planGitignore(dir);
  const ignore = planned === 'ignored' ? null : planned;
  if (planned === 'ignored') out(messages.client.gitignoreAlready);
  if (!changes && ignore === null) {
    out(messages.client.hooksInPlace(file));
    return 0;
  }
  // R53: the plan shows the hooks and never the rest of the file, whose env may hold the
  // token.
  if (changes) {
    out([
      messages.client.hooksPlan(file, `${url}${HOOKS_PATH}`),
      '',
      plan.hooks,
      '',
      messages.client.hooksKeepRest,
    ]);
  }
  if (ignore) out(messages.client.gitignorePlan(ignore.file));
  const inForce = [
    path.join(deps.home, '.claude', 'settings.json'),
    path.join(dir, '.claude', 'settings.json'),
    path.join(dir, '.claude', 'settings.local.json'),
  ];
  for (const warning of blockingSettings(inForce, `${url}${HOOKS_PATH}`)) deps.output.err(warning);
  const files = [...(changes ? [file] : []), ...(ignore ? [ignore.file] : [])];
  if (!flags.switches.has('yes') && !(await deps.confirm(messages.client.askWrite(files)))) {
    out(messages.client.nothingWritten);
    return 1;
  }
  if (changes) {
    writeSettings(file, plan.after);
    out([messages.client.hooksWritten(file), messages.client.hooksToken]);
  }
  if (ignore) {
    appendGitignore(ignore);
    out(messages.client.gitignoreWritten(ignore.file));
  }
  return 0;
}

// --- mcp config ------------------------------------------------------------------------

/**
 * `turnkeel mcp config [--client claude-code|cursor|codex] [--add-json] [--url <url>]`.
 * Prints the client's configuration alone on stdout, and its notes on
 * stderr. For Claude Code the notes give the one line that adds it with
 * `claude mcp add-json … --scope local`, and `--add-json` prints the entry that command
 * takes in place of the whole `.mcp.json` object. Every form names
 * `TURNKEEL_TOKEN` and never holds the token.
 */
function mcp(argv: readonly string[], deps: ClientDeps, out: Out): number {
  const [sub, ...rest] = argv;
  if (sub !== 'config') throw new CliError(messages.client.mcpUsage, 2);
  const flags = parseFlags(rest, { values: ['client', 'url'], switches: ['add-json'] });
  const client = (one(flags, 'client') ?? 'claude-code') as McpClient;
  if (!mcpClients.includes(client)) throw new CliError(messages.client.unknownClient(client), 2);
  const addJson = flags.switches.has('add-json');
  if (addJson && client !== 'claude-code') throw new CliError(messages.client.addJsonClaudeOnly, 2);
  const url = checkedUrl(serverUrl(deps.cwd, deps.env, one(flags, 'url')).url);
  if (addJson) {
    out(JSON.stringify(claudeCodeMcpEntry(url)));
    deps.output.err(messages.client.mcpToken);
    return 0;
  }
  // The configuration alone on stdout, so it can be piped into a file; the notes on stderr.
  out(mcpClientConfig(url, client));
  if (client === 'claude-code') {
    for (const line of messages.client.mcpAddJson(claudeMcpAddJsonCommand(url))) {
      deps.output.err(line);
    }
  }
  deps.output.err(messages.client.mcpToken);
  return 0;
}

// --- sync ---------------------------------------------------------------------------------

interface SyncAnswer {
  dryRun: boolean;
  created: string[];
  updated: string[];
  removed: string[];
  held: { key: string; change: string; pass?: string; check?: string | null }[];
  dropped: string[];
  changedSincePassed: string[];
  unchanged: number;
  /** The parties the gate files name that the workspace did not have. */
  partiesCreated?: string[];
  /** The gate files made or edited in the app that this sync brought. */
  delivered?: string[];
}

interface ListingSyncAnswer {
  dryRun: boolean;
  created: string[];
  updated: string[];
  removed: string[];
  unchanged: number;
  overLimit: {
    listing: string;
    row: string;
    file: string;
    line: number;
    length: number;
    limit: number;
  }[];
  untick: { listing: string; row: string }[];
  files: { path: string; sha256: string | null }[];
}

interface DocSyncAnswer {
  dryRun: boolean;
  created: string[];
  updated: string[];
  removed: string[];
  unchanged: number;
  images: NamedImage[];
}

interface ProjectSyncAnswer {
  dryRun: boolean;
  gates: SyncAnswer | null;
  listings: ListingSyncAnswer | null;
  docs?: DocSyncAnswer | null;
}

/** The `.md` files of a folder under `.turnkeel/`, sorted, or null when there is no folder. */
function turnkeelFiles(root: string, folder: 'gates' | 'listings') {
  const dir = path.join(root, '.turnkeel', folder);
  if (!existsSync(dir)) return null;
  return readdirSync(dir)
    .filter((name) => name.endsWith('.md'))
    .sort()
    .map((name) => ({
      path: `.turnkeel/${folder}/${name}`,
      text: readTurnkeelFile(root, path.join(dir, name)),
    }));
}

/**
 * `turnkeel sync [--dry-run] [--all-removed]`: the text of every gate file,
 * every listing file and every doc that `.turnkeel/docs.yml` lists, for the server to parse
 * and apply, in one call to `POST .../sync` that applies all of it or nothing.
 *
 * - It sends what the repository has: the gates when there are gate files,
 *   the listings when there are listing files, the docs when there is a docs.yml. A part
 *   it does not send is left as it is. With none of the three it refuses and sends nothing.
 * - A folder with no files is sent as the empty list, which marks everything of its kind
 *   removed, only on purpose, with `--all-removed`. A docs.yml that lists no doc is
 *   sent as the empty list only with `--all-removed` or `--all-docs-removed`, which leaves
 *   gates and listings as they are; without either the sync is refused.
 * - Both calls carry the commit HEAD names and the branch checked out, when git has them.
 * - A first call with `dryRun` checks every file on the server and answers with the
 *   SHA-256 the server holds for each file the rows name and each image the docs take. The
 *   CLI then checks each file that the rows name, as it read them itself: it uploads only
 *   those, never a path the server names, and a file that is hidden, not an image, a
 *   video or a PDF, too large, not tracked by git or ignored by it stops the sync before
 *   anything is uploaded, with the listing file and line. An image the server names is
 *   uploaded only when the doc this CLI read names it there (`checkedDocImages`). The new
 *   or changed files are uploaded with the purposes `listing_file` and `doc_image`, and the
 *   second call applies with the maps of path to file.
 * - Before it reads the server's answer to anything, it fetches the gate changes made in the
 *   app that wait for the repository and writes each into `.turnkeel/gates/` in this working
 *   copy, unless the file changed here since Turnkeel last synced it, which it reports as a
 *   conflict and leaves alone. `--dry-run` prints each instead. The
 *   files it wrote are then synced with the rest, and the server marks the change delivered.
 */
async function sync(argv: readonly string[], deps: ClientDeps, out: Out): Promise<number> {
  const flags = parseFlags(argv, { switches: ['dry-run', 'all-removed', 'all-docs-removed'] });
  const config = projectConfig(deps.cwd, deps.env);
  const dryRun = flags.switches.has('dry-run');
  const allRemoved = flags.switches.has('all-removed');
  const allDocsRemoved = allRemoved || flags.switches.has('all-docs-removed');
  // Every file is read and checked before anything is asked of the server.
  let gateFiles = turnkeelFiles(config.root, 'gates');
  const listingFiles = turnkeelFiles(config.root, 'listings');
  const docsYml = readDocsYml(config.root);
  const docs = docsYml === null ? null : docsOfRepository(config.root, docsYml);
  // A docs.yml that lists no doc removes every doc only on purpose: an empty
  // or cut-off file, or a merge that left `groups:` empty, would otherwise empty Docs.
  if (docs !== null && docs.length === 0 && !allDocsRemoved) {
    throw new CliError(messages.client.noDocsListed);
  }
  const { api } = await connect(deps, config);

  // The gates made or edited in the app, written into this working copy first, so this
  // sync brings them. With --dry-run nothing is written, and
  // the dry run is asked with the files as they would be.
  const pending =
    (await api.getIfThere<{ items: PendingGateChange[] }>(`${proj(config)}/gate-file-changes`))
      ?.items ?? [];
  const planned = planGateChanges(config.root, pending);
  const written = new Map<string, string>();
  for (const outcome of planned) {
    // The server is not trusted for what is printed: paths, keys and text lose control and
    // direction characters (from the review).
    const where = oneLine(outcome.path);
    if (outcome.kind === 'write') {
      if (!dryRun) writeGateChange(config.root, outcome);
      written.set(outcome.path, outcome.text);
      out(messages.client.gateChangeWritten(where, outcome.keys.map(oneLine), dryRun));
      if (dryRun) {
        for (const line of plainText(outcome.text).replace(/\n$/, '').split('\n')) {
          out(`    ${line}`);
        }
      }
    } else if (outcome.kind === 'there') {
      out(messages.client.gateChangeThere(where));
    } else if (outcome.kind === 'conflict') {
      out(messages.client.gateChangeConflict(where));
    } else if (outcome.kind === 'invalid') {
      out(messages.client.gateChangeInvalid(where));
    } else {
      out(messages.client.gateChangeRefused(where));
    }
  }
  if (written.size > 0) {
    if (!dryRun) gateFiles = turnkeelFiles(config.root, 'gates');
    else {
      const byPath = new Map((gateFiles ?? []).map((file) => [file.path, file.text]));
      for (const [file, text] of written) byPath.set(file, text);
      gateFiles = [...byPath.entries()]
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([file, text]) => ({ path: file, text }));
    }
  }

  const gates = gateFiles !== null && gateFiles.length > 0 ? gateFiles : allRemoved ? [] : null;
  const listings =
    listingFiles !== null && listingFiles.length > 0 ? listingFiles : allRemoved ? [] : null;
  if (gates === null && listings === null && docs === null) {
    throw new CliError(messages.client.nothingToSync);
  }
  // The commit and branch the files come from: a doc's page says
  // which commit it was synced from, and opens a file that is not synced at that commit.
  const head = gitHeadOf(config.root);
  const from = {
    ...(head.commit === null ? {} : { commit: head.commit }),
    ...(head.branch === null ? {} : { branch: head.branch }),
  };
  // The files the rows name, as this CLI reads them, each with its listing file and line.
  const named = (listings ?? []).flatMap((listing) =>
    filesNamedIn(listing.text).map((one) => ({ ...one, source: listing.path })),
  );
  const route = `${proj(config)}/sync`;
  const docsPart = (images?: Record<string, string>) =>
    docs === null ? {} : { docs: images === undefined ? { docs } : { docs, images } };
  const first = await api.post<ProjectSyncAnswer>(route, {
    gates,
    listings,
    ...docsPart(),
    ...from,
    dryRun: true,
  });
  const local = checkedListingFiles(config.root, named);
  const held = new Map((first.listings?.files ?? []).map((file) => [file.path, file.sha256]));
  const toUpload = local.filter((file) => held.get(file.path) !== file.sha256);
  const images = docs === null ? [] : checkedDocImages(config.root, first.docs?.images ?? [], docs);
  const imagesToUpload = images.filter((image) => image.held !== image.sha256);
  let answer = first;
  if (!dryRun) {
    const uploads: Record<string, string> = {};
    for (const file of toUpload) {
      uploads[file.path] = await api.upload(
        config.project,
        config.workspace,
        file.absolute,
        'listing_file',
      );
    }
    const docImages: Record<string, string> = {};
    for (const image of imagesToUpload) {
      docImages[image.path] = await api.upload(
        config.project,
        config.workspace,
        image.absolute,
        'doc_image',
      );
    }
    answer = await api.post<ProjectSyncAnswer>(route, {
      gates,
      listings,
      ...docsPart(docImages),
      uploads,
      ...from,
    });
  }

  const gateAnswer = answer.gates;
  if (gates === null || gateAnswer === null) {
    out(gateFiles === null ? messages.client.noGatesFolder : messages.client.noGateFiles);
  } else {
    out(messages.client.synced(answer.dryRun, gates.length));
    for (const [label, keys] of [
      ['created', gateAnswer.created],
      ['updated', gateAnswer.updated],
      ['removed', gateAnswer.removed],
      ['changed since passed', gateAnswer.changedSincePassed],
      ['held change dropped', gateAnswer.dropped],
    ] as const) {
      if (keys.length > 0) out(`  ${label}: ${keys.join(', ')}`);
    }
    for (const held of gateAnswer.held) {
      out(messages.client.held(held.key, held.change, held.pass, held.check));
    }
    for (const party of gateAnswer.partiesCreated ?? []) {
      out(messages.client.partyCreated(party, answer.dryRun));
    }
    for (const file of gateAnswer.delivered ?? []) {
      out(messages.client.gateChangeDelivered(oneLine(file)));
    }
    out(`  unchanged: ${gateAnswer.unchanged}`);
  }

  const listingAnswer = answer.listings;
  if (listings === null || listingAnswer === null) {
    out(listingFiles === null ? messages.client.noListingsFolder : messages.client.noListingFiles);
  } else {
    out(messages.client.listingsSynced(listingAnswer.dryRun, listings.length));
    for (const [label, keys] of [
      ['created', listingAnswer.created],
      ['updated', listingAnswer.updated],
      ['removed', listingAnswer.removed],
    ] as const) {
      if (keys.length > 0) out(`  ${label}: ${keys.join(', ')}`);
    }
    for (const file of toUpload) out(messages.client.listingFile(file.path, dryRun));
    for (const over of listingAnswer.overLimit) out(messages.client.overLimit(over));
    for (const row of listingAnswer.untick) out(messages.client.untick(row.listing, row.row));
    out(`  unchanged: ${listingAnswer.unchanged}`);
  }

  const docAnswer = answer.docs ?? null;
  if (docs === null || docAnswer === null) {
    out(messages.client.noDocsYml);
    return 0;
  }
  out(messages.client.docsSynced(docAnswer.dryRun, docs.length));
  for (const [label, keys] of [
    ['created', docAnswer.created],
    ['updated', docAnswer.updated],
    ['removed', docAnswer.removed],
  ] as const) {
    if (keys.length > 0) out(`  ${label}: ${keys.join(', ')}`);
  }
  for (const image of imagesToUpload) out(messages.client.listingFile(image.path, dryRun));
  out(`  unchanged: ${docAnswer.unchanged}`);
  // A doc sent as the folder has it, where that is not the commit's text.
  if (head.commit !== null) {
    for (const path of changedSinceHead(
      config.root,
      docs.map((one) => one.path),
    )) {
      out(messages.client.docNotCommitted(path, head.commit.slice(0, 7)));
    }
  }
  return 0;
}

/**
 * Every file the listing rows name, checked before any is read in full or sent:
 * not hidden, an image, a video or a PDF by its extension, a regular file inside the
 * repository and not a symbolic link, at most `LISTING_FILE_MAX_BYTES`, and tracked and not
 * ignored by git. Each problem names the listing file and the line of its `- file:` field;
 * with any, nothing is uploaded.
 */
function checkedListingFiles(
  root: string,
  named: readonly { path: string; line: number; source: string }[],
): { path: string; absolute: string; sha256: string }[] {
  const problems: string[] = [];
  const firstOf = new Map<string, { line: number; source: string }>();
  for (const one of named) if (!firstOf.has(one.path)) firstOf.set(one.path, one);
  const usable: { path: string; absolute: string }[] = [];
  for (const [relative, where] of firstOf) {
    const problem = (message: string) =>
      problems.push(`${where.source}:${where.line}: ${relative}: ${message}`);
    if (relative.split('/').some((part) => part.startsWith('.'))) {
      problem(messages.client.listingFileHidden);
      continue;
    }
    if (listingFileType(relative) === null) {
      problem(messages.client.listingFileKind(Object.keys(listingFileTypes).join(', ')));
      continue;
    }
    const file = repoFile(root, relative);
    if (typeof file !== 'string') {
      problem(file.problem);
      continue;
    }
    if (lstatSync(file).size > LISTING_FILE_MAX_BYTES) {
      problem(messages.client.listingFileTooLarge(LISTING_FILE_MAX_BYTES));
      continue;
    }
    usable.push({ path: relative, absolute: file });
  }
  const git = gitStateOf(
    root,
    usable.map((one) => one.path),
  );
  for (const one of usable) {
    const where = firstOf.get(one.path)!;
    const problem = (message: string) =>
      problems.push(`${where.source}:${where.line}: ${one.path}: ${message}`);
    if (git === null) problem(messages.client.listingFileNoGit);
    else if (git.ignored.has(one.path)) problem(messages.client.listingFileIgnored);
    else if (!git.tracked.has(one.path)) problem(messages.client.listingFileNotTracked);
  }
  if (problems.length > 0) throw new CliError(messages.client.listingFileProblems(problems));
  return usable.map((one) => ({ ...one, sha256: sha256Of(one.absolute) }));
}

// --- Testing ------------------------------------------------------------------------------

async function postSteps(argv: readonly string[], deps: ClientDeps, out: Out): Promise<number> {
  const flags = parseFlags(argv, {
    values: ['template', 'build', 'title', 'version', 'note', 'platform'],
  });
  const { api, config } = await connect(deps);
  let key: string;
  let body: Record<string, unknown>;
  const template = one(flags, 'template');
  if (template !== undefined) {
    key = one(flags, 'build') ?? '';
    if (!key) throw new CliError(messages.client.needsBuild, 2);
    const file = path.resolve(deps.cwd, template);
    const text = readGiven(config, file);
    const parsed = parseStepTemplate(path.relative(config.root, file), text);
    const platform = one(flags, 'platform') ?? parsed.platform;
    const title = one(flags, 'title') ?? parsed.title;
    if (!title || !platform) throw new CliError(messages.client.templateNeeds, 2);
    body = {
      build: {
        title,
        platform,
        ...(one(flags, 'version') ? { version: one(flags, 'version') } : {}),
        ...(one(flags, 'note') ? { note: one(flags, 'note') } : {}),
      },
      features: parsed.features,
      sourceFile: path.relative(config.root, file).split(path.sep).join('/'),
    };
  } else {
    const [jsonFile] = flags.positional;
    if (!jsonFile) throw new CliError(messages.client.postStepsUsage, 2);
    let parsed: { build?: { key?: string } & Record<string, unknown>; features?: unknown };
    try {
      parsed = JSON.parse(readGiven(config, path.resolve(deps.cwd, jsonFile))) as typeof parsed;
    } catch (error) {
      if (error instanceof CliError) throw error;
      throw new CliError(messages.client.notJson(jsonFile));
    }
    const { key: buildKey, ...build } = parsed.build ?? {};
    key = String(buildKey ?? '');
    body = { build, features: parsed.features };
  }
  const answer = await api.put<{ build: { key: string }; features: { steps: unknown[] }[] }>(
    `${proj(config)}/builds/${seg(key)}`,
    body,
  );
  const steps = answer.features.reduce((sum, feature) => sum + feature.steps.length, 0);
  out(messages.client.posted(answer.build.key, answer.features.length, steps));
  return 0;
}

/** A file a command was given, by its path; one under `.turnkeel` is checked first. */
function given(config: ProjectConfig, cwd: string, name: string): string {
  const file = path.resolve(cwd, name);
  if (underTurnkeel(config.root, file)) checkTurnkeelFile(config.root, file);
  return file;
}

function readGiven(config: ProjectConfig, file: string): string {
  return underTurnkeel(config.root, file) ? readTurnkeelFile(config.root, file) : readFile(file);
}

function readFile(file: string): string {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    throw new CliError(messages.client.noFile(file));
  }
}

interface FeedbackAnswer {
  builds: {
    key: string;
    title: unknown;
    moved: boolean;
    items: {
      kind: string;
      feature: { key: string; title: unknown };
      step: { key: string; n: number; text: unknown } | null;
      text: unknown;
      done: boolean | null;
      at: string;
      new: boolean;
    }[];
  }[];
}

/**
 * `turnkeel feedback [build] [--all] [--mark-read]`: new feedback, read only
 * (the GET); `--mark-read` also moves `agentReadAt`. `--peek`, the old
 * way to read only, is still taken and changes nothing. Every text a person wrote is
 * printed in a marked block, and the output ends with the closing line.
 */
async function feedback(argv: readonly string[], deps: ClientDeps, out: Out): Promise<number> {
  const flags = parseFlags(argv, { switches: ['all', 'mark-read', 'peek'] });
  const { api, config } = await connect(deps);
  const [build] = flags.positional;
  const all = flags.switches.has('all');
  const mark = flags.switches.has('mark-read');
  // The build's own routes, by its key, or the project's: testing:read and nothing more.
  const base =
    build === undefined
      ? `${proj(config)}/feedback`
      : `${proj(config)}/builds/${seg(build)}/feedback`;
  const answer = mark
    ? await api.post<FeedbackAnswer>(`${base}/read`, all ? { all: true } : {})
    : await api.get<FeedbackAnswer>(`${base}${all ? '?all=true' : ''}`);
  const lines: string[] = [];
  for (const entry of answer.builds) {
    if (entry.items.length === 0) continue;
    lines.push(`Build ${entry.key}${entry.moved ? ' (marked read)' : ''}`);
    lines.push(...labelled('Title', entry.title));
    for (const item of entry.items) {
      const where = item.step
        ? `${item.feature.key} / step ${item.step.n} (${item.step.key})`
        : `${item.feature.key} (whole feature)`;
      lines.push(
        '',
        `${item.new ? 'NEW ' : ''}${item.kind === 'note' ? 'Note' : 'Mark'} on ${where}, ${item.at}`,
      );
      if (item.step) lines.push(...labelled('Step', item.step.text));
      if (item.kind === 'note') lines.push(...field(item.text));
      else lines.push(`Done: ${item.done ? 'yes' : 'no'}`);
    }
    lines.push('');
  }
  if (lines.length === 0) lines.push(messages.client.noFeedback);
  out([...lines, ...closing]);
  return 0;
}

async function reply(argv: readonly string[], deps: ClientDeps, out: Out): Promise<number> {
  const flags = parseFlags(argv, {});
  const [build, feature, step, ...words] = flags.positional;
  const text = words.join(' ');
  if (!build || !feature || !step || !text) throw new CliError(messages.client.replyUsage, 2);
  const { api, config } = await connect(deps);
  // By the build's key, with the feature and step keys in the body: testing:reply only.
  await api.post(`${proj(config)}/builds/${seg(build)}/replies`, { feature, step, text });
  out(messages.client.replied(build, feature, step));
  return 0;
}

/**
 * `turnkeel step mark <build> <feature> [<step>] [--undo] --on-word-of @handle [--quote …]`
 * and `turnkeel step note <build> <feature> <step> <text> --on-word-of @handle [--quote …]`:
 * a tester's mark or note on their word, as `mark_step` and `note_step`
 * write them. Needs testing:mark, which only an Owner gives. A mark without a step is on
 * the whole feature; `--undo` sets it not done.
 */
async function stepOnWord(argv: readonly string[], deps: ClientDeps, out: Out): Promise<number> {
  const [sub, ...rest] = argv;
  if (sub !== 'mark' && sub !== 'note') throw new CliError(messages.client.stepUsage, 2);
  const flags = parseFlags(rest, {
    values: ['on-word-of', 'quote'],
    switches: sub === 'mark' ? ['undo'] : [],
  });
  const onWordOf = one(flags, 'on-word-of');
  const quote = one(flags, 'quote');
  if (onWordOf === undefined) throw new CliError(messages.client.stepUsage, 2);
  const word = { onWordOf, ...(quote === undefined ? {} : { quote }) };
  if (sub === 'mark') {
    const [build, feature, step, ...extra] = flags.positional;
    if (!build || !feature || extra.length > 0) throw new CliError(messages.client.stepUsage, 2);
    const done = !flags.switches.has('undo');
    const { api, config } = await connect(deps);
    await api.put(`${proj(config)}/builds/${seg(build)}/marks`, {
      feature,
      ...(step === undefined ? {} : { step }),
      done,
      ...word,
    });
    out(messages.client.stepMarked(build, feature, step ?? null, done, onWordOf));
    return 0;
  }
  const [build, feature, step, ...words] = flags.positional;
  const text = words.join(' ');
  if (!build || !feature || !step || !text) throw new CliError(messages.client.stepUsage, 2);
  const { api, config } = await connect(deps);
  await api.put(`${proj(config)}/builds/${seg(build)}/notes`, { feature, step, text, ...word });
  out(messages.client.stepNoted(build, feature, step, onWordOf));
  return 0;
}

// --- Cards ------------------------------------------------------------------------------

/** `turnkeel card …`: the same as the MCP tools. */
async function card(argv: readonly string[], deps: ClientDeps, out: Out): Promise<number> {
  const [sub, ...rest] = argv;
  if (sub === 'status') {
    const flags = parseFlags(rest, {});
    const [key, ...words] = flags.positional;
    if (!key || words.length === 0) throw new CliError(messages.client.cardUsage, 2);
    const { api, config } = await connect(deps);
    await api.post(`${ws(config)}/cards/${seg(key)}/status`, { text: words.join(' ') });
    out(messages.client.statusAdded(key));
    return 0;
  }
  if (sub === 'create') return cardCreate(rest, deps, out);
  if (sub === 'plan') return cardPlan(rest, deps, out);
  if (sub === 'edit') return cardEdit(rest, deps, out);
  if (sub === 'checklist') return cardChecklist(rest, deps, out);
  if (sub === 'archive') return cardArchive(rest, deps, out);
  if (sub !== 'move') throw new CliError(messages.client.cardUsage, 2);
  const flags = parseFlags(rest, {
    values: [
      'owner',
      'column',
      'party',
      'until',
      'note',
      'blocked-by',
      'unblock',
      'before',
      'after',
    ],
    switches: ['unassign', 'no-wait'],
  });
  const [key] = flags.positional;
  if (!key) throw new CliError(messages.client.cardUsage, 2);
  const { api, config } = await connect(deps);
  const body: Record<string, unknown> = {};
  if (one(flags, 'owner') !== undefined) body.owner = one(flags, 'owner');
  if (flags.switches.has('unassign')) body.owner = null;
  if (one(flags, 'column') !== undefined) body.column = one(flags, 'column');
  if (one(flags, 'party') !== undefined || one(flags, 'until') !== undefined) {
    body.waitingFor = {
      ...(one(flags, 'party') ? { party: one(flags, 'party') } : {}),
      ...(one(flags, 'until') ? { until: one(flags, 'until') } : {}),
      ...(one(flags, 'note') ? { note: one(flags, 'note') } : {}),
    };
  }
  if (flags.switches.has('no-wait')) body.waitingFor = null;
  // Cards are named by their keys, which the server resolves: cards:write only.
  const blockers = flags.values.get('blocked-by') ?? [];
  if (blockers.length > 0) body.addBlockedBy = blockers;
  const unblock = flags.values.get('unblock') ?? [];
  if (unblock.length > 0) body.removeBlockedBy = unblock;
  if (one(flags, 'before') !== undefined) body.before = one(flags, 'before');
  if (one(flags, 'after') !== undefined) body.after = one(flags, 'after');
  const answer = await api.post<{ turn: { reason: string } }>(
    `${ws(config)}/cards/${seg(key)}/move`,
    body,
  );
  out(messages.client.moved(key, answer.turn.reason));
  return 0;
}

/**
 * `turnkeel card create --title … [--owner …] [--column …] [--body …] [--label …]…
 * [--due <date>]`: makes a card in the project of turnkeel.yml as
 * `create_card` does, through `POST /workspaces/:ws/projects/:p/cards`, so the server
 * applies the same rules: an owner the workspace has, a new party only as R11 allows,
 * labels the project has, and a due date. Needs `cards:write`.
 */
async function cardCreate(argv: readonly string[], deps: ClientDeps, out: Out): Promise<number> {
  const flags = parseFlags(argv, {
    values: ['title', 'owner', 'column', 'body', 'label', 'due', 'epic'],
  });
  const title = one(flags, 'title');
  if (flags.positional.length > 0 || title === undefined) {
    throw new CliError(messages.client.cardCreateUsage, 2);
  }
  const body: Record<string, unknown> = { title };
  if (one(flags, 'owner') !== undefined) body.owner = one(flags, 'owner');
  if (one(flags, 'column') !== undefined) body.column = one(flags, 'column');
  if (one(flags, 'body') !== undefined) body.body = one(flags, 'body');
  const labels = flags.values.get('label') ?? [];
  if (labels.length > 0) body.labels = labels;
  if (one(flags, 'due') !== undefined) body.dueOn = one(flags, 'due');
  if (one(flags, 'epic') !== undefined) body.epic = one(flags, 'epic');
  const { api, config } = await connect(deps);
  const answer = await api.post<{ card: { key: string }; turn: { reason: string } }>(
    `${proj(config)}/cards`,
    body,
  );
  out(messages.client.cardCreated(answer.card.key, answer.turn.reason));
  return 0;
}

/**
 * `turnkeel card plan <key> …`: the card's dates, milestone and labels,
 * as `plan_card` sets them (`POST /workspaces/:ws/cards/:key/plan`). `--start` is refused by
 * the server while the Gantt is off. Needs `cards:write`.
 */
async function cardPlan(argv: readonly string[], deps: ClientDeps, out: Out): Promise<number> {
  const flags = parseFlags(argv, {
    values: ['due', 'start', 'milestone', 'label', 'unlabel', 'epic'],
    switches: ['no-due', 'no-start', 'no-milestone', 'no-epic'],
  });
  const [key] = flags.positional;
  if (!key) throw new CliError(messages.client.planUsage, 2);
  const body: Record<string, unknown> = {};
  if (one(flags, 'due') !== undefined) body.dueOn = one(flags, 'due');
  if (flags.switches.has('no-due')) body.dueOn = null;
  if (one(flags, 'start') !== undefined) body.startOn = one(flags, 'start');
  if (flags.switches.has('no-start')) body.startOn = null;
  if (one(flags, 'milestone') !== undefined) body.milestone = one(flags, 'milestone');
  if (flags.switches.has('no-milestone')) body.milestone = null;
  if (one(flags, 'epic') !== undefined) body.epic = one(flags, 'epic');
  if (flags.switches.has('no-epic')) body.epic = null;
  const add = flags.values.get('label') ?? [];
  if (add.length > 0) body.addLabels = add;
  const remove = flags.values.get('unlabel') ?? [];
  if (remove.length > 0) body.removeLabels = remove;
  if (Object.keys(body).length === 0) throw new CliError(messages.client.planUsage, 2);
  const { api, config } = await connect(deps);
  const answer = await api.post<{ turn: { reason: string } }>(
    `${ws(config)}/cards/${seg(key)}/plan`,
    body,
  );
  out(messages.client.planned(key, answer.turn.reason));
  return 0;
}

/**
 * `turnkeel card edit <key> --rev <n> [--title …] [--body …]`: a card's title or body, as
 * `edit_card` changes them (`PATCH /workspaces/:ws/cards/:key`). The rev is the one
 * `turnkeel cards` prints; a card that changed since is not written. Needs `cards:write`.
 */
async function cardEdit(argv: readonly string[], deps: ClientDeps, out: Out): Promise<number> {
  const flags = parseFlags(argv, { values: ['rev', 'title', 'body'] });
  const [key] = flags.positional;
  const rev = Number(one(flags, 'rev'));
  const title = one(flags, 'title');
  const body = one(flags, 'body');
  if (!key || flags.positional.length > 1 || !Number.isInteger(rev) || rev < 1) {
    throw new CliError(messages.client.editUsage, 2);
  }
  if (title === undefined && body === undefined) throw new CliError(messages.client.editUsage, 2);
  const { api, config } = await connect(deps);
  const answer = await api.patch<{ card: { rev: number } }>(`${ws(config)}/cards/${seg(key)}`, {
    rev,
    ...(title === undefined ? {} : { title }),
    ...(body === undefined ? {} : { body }),
  });
  out(messages.client.edited(key, answer.card.rev));
  return 0;
}

/** `--edit <id> <text>` takes two words; the rest of the options one each. */
function editPairs(argv: readonly string[]): {
  rest: string[];
  edits: { item: string; text: string }[];
} {
  const rest: string[] = [];
  const edits: { item: string; text: string }[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === '--edit') {
      const item = argv[index + 1];
      const text = argv[index + 2];
      if (item === undefined || text === undefined) {
        throw new CliError(messages.client.checklistUsage, 2);
      }
      edits.push({ item, text });
      index += 2;
    } else rest.push(argv[index] ?? '');
  }
  return { rest, edits };
}

interface ChecklistAnswer {
  key: string;
  items: { id: string; text: unknown; done: boolean; doneAt: string | null }[];
}

/**
 * `turnkeel card checklist <key> …`. Without options it prints the
 * checklist with each item's id; with them it changes it as `update_checklist` does. The
 * items' text is printed in marked blocks of human text. Needs `cards:read`, and
 * `cards:write` to change it.
 */
async function cardChecklist(argv: readonly string[], deps: ClientDeps, out: Out): Promise<number> {
  const { rest, edits } = editPairs(argv);
  const flags = parseFlags(rest, { values: ['add', 'done', 'undo', 'remove'] });
  const [key] = flags.positional;
  if (!key) throw new CliError(messages.client.checklistUsage, 2);
  const body: Record<string, unknown> = {};
  const list = (name: string) => flags.values.get(name) ?? [];
  if (list('add').length > 0) body.add = list('add');
  if (list('done').length > 0) body.done = list('done');
  if (list('undo').length > 0) body.notDone = list('undo');
  if (list('remove').length > 0) body.remove = list('remove');
  if (edits.length > 0) body.edit = edits;
  const { api, config } = await connect(deps);
  const path = `${ws(config)}/cards/${seg(key)}/checklist`;
  const answer =
    Object.keys(body).length === 0
      ? await api.get<ChecklistAnswer>(path)
      : await api.post<ChecklistAnswer>(path, body);
  if (answer.items.length === 0) {
    out([messages.client.checklistEmpty(answer.key), ...closing]);
    return 0;
  }
  const done = answer.items.filter((item) => item.done).length;
  const lines = [messages.client.checklistHead(answer.key, done, answer.items.length)];
  for (const item of answer.items) {
    lines.push(`[${item.done ? 'x' : ' '}] ${item.id}`, ...field(item.text));
  }
  out([...lines, ...closing]);
  return 0;
}

interface ListedCard {
  card: { key: string; rev: number; title: unknown; column: string; dueOn: string | null };
  turn: { reason: string };
  overdue: boolean;
  labels: { name: unknown }[];
  milestone: { key: string } | null;
  /** Its epic; a server before epics sends none. */
  epic?: { key: string } | null;
  checklist: { done: number; total: number };
}

/**
 * `turnkeel cards [--turn <who>] [--label <name>]… [--milestone <key>] [--due …]`: the
 * project's open cards as `list_cards` lists them, with their due dates,
 * labels and milestones, the titles in marked blocks. Needs `cards:read`.
 */
async function cards(argv: readonly string[], deps: ClientDeps, out: Out): Promise<number> {
  const flags = parseFlags(argv, { values: ['turn', 'label', 'milestone', 'due', 'epic'] });
  if (flags.positional.length > 0) throw new CliError(messages.client.cardsUsage, 2);
  const due = one(flags, 'due');
  if (due !== undefined && !['overdue', 'today', 'week', 'none', 'any'].includes(due)) {
    throw new CliError(messages.client.cardsUsage, 2);
  }
  const { api, config } = await connect(deps);
  const query = new URLSearchParams({ project: config.project });
  if (one(flags, 'turn') !== undefined) query.set('turn', one(flags, 'turn') ?? '');
  for (const name of flags.values.get('label') ?? []) query.append('label', name);
  if (one(flags, 'milestone') !== undefined) query.set('milestone', one(flags, 'milestone') ?? '');
  if (due !== undefined) query.set('due', due);
  if (one(flags, 'epic') !== undefined) query.set('epic', one(flags, 'epic') ?? '');
  const answer = await api.get<{ items: ListedCard[] }>(`${ws(config)}/cards?${query.toString()}`);
  const open = answer.items.filter((item) => item.card.column !== 'done');
  if (open.length === 0) {
    out([messages.client.noCards, ...closing]);
    return 0;
  }
  const lines: string[] = [];
  for (const item of open) {
    const facts = [
      item.card.key,
      item.card.column,
      `rev ${item.card.rev}`,
      `turn: ${item.turn.reason}`,
      item.card.dueOn === null
        ? null
        : `${item.overdue ? 'overdue, due' : 'due'} ${item.card.dueOn}`,
      item.milestone === null ? null : `milestone: ${item.milestone.key}`,
      item.epic === null || item.epic === undefined ? null : `epic: ${item.epic.key}`,
      item.checklist.total === 0 ? null : `${item.checklist.done} of ${item.checklist.total}`,
    ].filter((fact): fact is string => fact !== null);
    lines.push(facts.join('  '), ...field(item.card.title));
    for (const tag of item.labels) lines.push(...labelled('label', tag.name));
    lines.push('');
  }
  out([...lines, ...closing]);
  return 0;
}

// --- Epics ----------------------------------------------------------------

interface ListedEpic {
  key: string;
  name: unknown;
  why: unknown;
  doneWhen: unknown;
  state: string;
  milestone: { key: string } | null;
  progress: { done: number; of: number };
  waitsOn: { holder: { kind: string; id: string } | null; cards: number }[];
}

// --- Posts ---------------------------------------------------------------

interface ListedPost {
  post: {
    id: string;
    status: string;
    rev: number;
    channel: unknown;
    title: unknown;
    text: unknown;
    thread: unknown[] | null;
    poll: unknown[] | null;
    scheduledAt: string | null;
    plannedAt: string | null;
    approvedBy: { kind: string; id: string } | null;
  };
}

const postStatuses = ['draft', 'needs_ok', 'approved', 'sending', 'posted', 'skipped', 'failed'];

/**
 * `turnkeel posts [--status <status>]… [--after <cursor>]`: a page of the project's post
 * queue, human text in marked blocks, and the command for the next page.
 */
async function listPosts(argv: readonly string[], deps: ClientDeps, out: Out): Promise<number> {
  const flags = parseFlags(argv, { values: ['status', 'after'] });
  const statuses = flags.values.get('status') ?? [];
  if (flags.positional.length > 0 || statuses.some((one) => !postStatuses.includes(one))) {
    throw new CliError(messages.client.postsUsage, 2);
  }
  const { api, config } = await connect(deps);
  const query = new URLSearchParams();
  if (statuses.length > 0) query.set('status', statuses.join(','));
  const after = one(flags, 'after');
  if (after !== undefined) query.set('after', after);
  const search = query.size > 0 ? `?${query.toString()}` : '';
  const answer = await api.get<{ items: ListedPost[]; nextAfter?: string | null }>(
    `${proj(config)}/posts${search}`,
  );
  // A page at a time; the next is named by its cursor.
  const more = answer.nextAfter ? [messages.client.morePosts(answer.nextAfter)] : [];
  if (answer.items.length === 0) {
    out([messages.client.noPosts, ...closing]);
    return 0;
  }
  const lines: string[] = [];
  for (const { post: item } of answer.items) {
    const date =
      item.scheduledAt ?? (item.plannedAt === null ? null : `${item.plannedAt} (projected)`);
    lines.push(
      [
        item.id,
        item.status,
        `rev ${item.rev}`,
        date,
        item.approvedBy ? 'approved by a person' : null,
      ]
        .filter((fact): fact is string => fact !== null)
        .join('  '),
      ...labelled('Channel', item.channel),
      ...labelled('Title', item.title),
      ...labelled('Text', item.text),
    );
    for (const part of item.thread ?? []) lines.push(...labelled('Then', part));
    for (const option of item.poll ?? []) lines.push(...labelled('Option', option));
    lines.push('');
  }
  out([...lines, ...more, ...closing]);
  return 0;
}

/**
 * `turnkeel post approve <id> --rev <n>`, `post skip <id>`, `post send <id>` and
 * `post posted <id>`, each `--on-word-of @handle [--quote …]`:
 * Approve, Skip, Send now and Mark posted, on the word of a person who may. Approve needs
 * posts:approve and the rev `turnkeel posts` printed; Skip too; Send now and Mark posted
 * need posts:send.
 */
async function postOnWord(
  sub: 'approve' | 'skip' | 'send' | 'posted',
  argv: readonly string[],
  deps: ClientDeps,
  out: Out,
): Promise<number> {
  const flags = parseFlags(argv, { values: ['rev', 'on-word-of', 'quote'] });
  const [id, ...extra] = flags.positional;
  const rev = one(flags, 'rev');
  const usage = messages.client.postWordUsage;
  if (!id || extra.length > 0) throw new CliError(usage, 2);
  if (sub === 'approve' && (rev === undefined || !/^[1-9]\d*$/.test(rev))) {
    throw new CliError(usage, 2);
  }
  const word = onWordFlags(flags, usage);
  const { api } = await connect(deps);
  const answer = await api.post<{ post: { status: string } }>(`/posts/${seg(id)}/${sub}`, {
    ...(sub === 'approve' ? { rev: Number(rev) } : {}),
    ...word,
  });
  out(messages.client.postOnWord(id, answer.post.status, word.onWordOf));
  return 0;
}

/**
 * `turnkeel post save [<id> --rev <n>] [--channel …] [--text …] [--title …] [--thread …]…
 * [--poll …]… [--scheduled <time>] [--planned <date>] [--planned-note …] [--link …] [--manual]
 * [--no-title|--no-scheduled|--no-planned|--no-planned-note|--no-link] [--submit]`: a new
 * post, as a draft or asking for an OK, or an edit of one. With an id, --submit sends
 * the edit with the Submit in one request, refused whole on a post that is not a draft.
 * Approve, Skip, Send now and Mark posted are `postOnWord`'s, on a person's word
 * only.
 */
async function post(argv: readonly string[], deps: ClientDeps, out: Out): Promise<number> {
  const [sub, ...rest] = argv;
  if (sub === 'approve' || sub === 'skip' || sub === 'send' || sub === 'posted') {
    return postOnWord(sub, rest, deps, out);
  }
  if (sub !== 'save') throw new CliError(messages.client.postUsage, 2);
  const flags = parseFlags(rest, {
    values: [
      'rev',
      'channel',
      'text',
      'title',
      'thread',
      'poll',
      'scheduled',
      'planned',
      'planned-note',
      'link',
    ],
    switches: [
      'manual',
      'submit',
      'no-title',
      'no-scheduled',
      'no-planned',
      'no-planned-note',
      'no-link',
    ],
  });
  const [id, ...extra] = flags.positional;
  const rev = one(flags, 'rev');
  if (extra.length > 0 || (id !== undefined && (rev === undefined || !/^[1-9]\d*$/.test(rev)))) {
    throw new CliError(messages.client.postUsage, 2);
  }
  const fields: Record<string, unknown> = {};
  const set = (name: string, key: string) => {
    const value = one(flags, name);
    if (value !== undefined) fields[key] = value;
  };
  set('channel', 'channel');
  set('text', 'text');
  set('title', 'title');
  set('scheduled', 'scheduledAt');
  set('planned', 'plannedAt');
  set('planned-note', 'plannedNote');
  set('link', 'link');
  if (flags.values.has('thread')) fields.thread = flags.values.get('thread');
  if (flags.values.has('poll')) fields.poll = flags.values.get('poll');
  if (flags.switches.has('manual')) fields.manual = true;
  // Clear what PATCH can clear.
  const clears = [
    ['no-title', 'title'],
    ['no-scheduled', 'scheduledAt'],
    ['no-planned', 'plannedAt'],
    ['no-planned-note', 'plannedNote'],
    ['no-link', 'link'],
  ] as const;
  for (const [flag, key] of clears) {
    if (!flags.switches.has(flag)) continue;
    if (id === undefined || fields[key] !== undefined) {
      throw new CliError(messages.client.postUsage, 2);
    }
    fields[key] = null;
  }
  const submit = flags.switches.has('submit');
  const { api, config } = await connect(deps);
  type Answer = { post: { id: string; status: string; rev: number } };
  let answer: Answer;
  if (id === undefined) {
    if (fields.channel === undefined || fields.text === undefined) {
      throw new CliError(messages.client.postUsage, 2);
    }
    answer = await api.post<Answer>(`${proj(config)}/posts`, {
      ...fields,
      ...(submit ? { status: 'needs_ok' } : {}),
    });
  } else if (submit) {
    // The edit and the Submit in one request, so a post that is not a draft is refused
    // before anything is saved.
    const edit = Object.keys(fields).length > 0 ? { rev: Number(rev), ...fields } : {};
    answer = await api.post<Answer>(`/posts/${seg(id)}/submit`, edit);
  } else {
    answer =
      Object.keys(fields).length > 0
        ? await api.patch<Answer>(`/posts/${seg(id)}`, { rev: Number(rev), ...fields })
        : await api
            .get<{ items: Answer[] }>(`${proj(config)}/posts?post=${seg(id)}`)
            .then((list) => {
              const first = list.items[0];
              if (!first) throw new CliError(messages.client.postUsage, 2);
              return first;
            });
  }
  out(messages.client.postSaved(answer.post.id, answer.post.status, answer.post.rev));
  return 0;
}

// --- Releases and the Inbox -------------------------------------------------------

interface ListedRelease {
  id: string;
  version: string;
  status: string;
  rev: number;
  title: unknown;
  releasedOn: string | null;
  publishedAt: string | null;
  changedSincePublished: boolean;
  components?: { name: string; version: string }[];
  stores?: {
    store: string;
    component: string | null;
    status: string;
    rolloutPercent: number | null;
  }[];
  items: { kind: string; title: unknown }[];
  changelog: unknown;
}

// --- Gates ---------------------------------------------------------------------------------

/** `turnkeel gate check <key> --pass | --fail --evidence <text>`. */
async function gate(argv: readonly string[], deps: ClientDeps, out: Out): Promise<number> {
  const [sub, ...rest] = argv;
  if (sub !== undefined && Object.hasOwn(gateStatesBySub, sub)) {
    return gateState(sub, rest, deps, out);
  }
  if (sub === 'confirm') return gateConfirm(rest, deps, out);
  if (sub !== 'check') throw new CliError(messages.client.gateUsage, 2);
  const flags = parseFlags(rest, {
    values: ['evidence', 'url', 'file'],
    switches: ['pass', 'fail'],
  });
  const [key] = flags.positional;
  const evidence = one(flags, 'evidence');
  if (!key || !evidence || flags.switches.has('pass') === flags.switches.has('fail')) {
    throw new CliError(messages.client.gateUsage, 2);
  }
  const { api, config } = await connect(deps);
  const file = one(flags, 'file');
  const fileId =
    file === undefined
      ? undefined
      : await api.upload(
          config.project,
          config.workspace,
          given(config, deps.cwd, file),
          'gate_evidence',
        );
  const answer = await api.post<{
    stateChanged: boolean;
    needsHuman?: boolean;
    needsCheck?: boolean;
    gate: { state: string };
  }>(`${proj(config)}/gates/${seg(key)}/check`, {
    result: flags.switches.has('pass') ? 'pass' : 'fail',
    evidence: {
      text: evidence,
      ...(one(flags, 'url') ? { url: one(flags, 'url') } : {}),
      ...(fileId ? { fileId } : {}),
    },
  });
  if (answer.needsHuman) out(messages.client.needsHuman(key));
  else if (answer.needsCheck) out(messages.client.needsCheck(key));
  else out(messages.client.checked(key, answer.gate.state));
  return 0;
}

// --- gates:pass, on a person's word ---------------------------------------

/** The state each subcommand of `turnkeel gate` sets. */
const gateStatesBySub: Record<string, 'passed' | 'failed' | 'na' | 'open'> = {
  pass: 'passed',
  fail: 'failed',
  na: 'na',
  reopen: 'open',
};

// --- Assets -------------------------------------------------------------------------------

/** `turnkeel asset propose <key> --title … --variant en=path …`: uploads the files and proposes. */
/**
 * `turnkeel asset approve|changes <key> [--note …]` and `asset note <key> <text>`, each
 * `--on-word-of @handle [--quote …]`: with assets:decide, the decision
 * or the note of a person who may decide assets, on their word. The asset is found by its
 * key in the project of the configuration.
 */
async function assetOnWord(
  sub: 'approve' | 'changes' | 'note',
  argv: readonly string[],
  deps: ClientDeps,
  out: Out,
): Promise<number> {
  const flags = parseFlags(argv, { values: ['note', 'rev', 'on-word-of', 'quote'] });
  const [key, text, ...extra] = flags.positional;
  const usage = messages.client.assetWordUsage;
  if (!key || extra.length > 0 || (sub === 'note') !== (text !== undefined)) {
    throw new CliError(usage, 2);
  }
  const word = onWordFlags(flags, usage);
  const { api, config } = await connect(deps);
  const list = await api.get<{ items: { asset: { id: string; key: string } }[] }>(
    `${proj(config)}/assets?asset=${encodeURIComponent(key)}`,
  );
  const found = list.items.find((item) => item.asset.key.toLowerCase() === key.toLowerCase());
  if (!found) throw new CliError(messages.client.noAsset(key), 1);
  if (sub === 'note') {
    const rev = one(flags, 'rev');
    await api.put(`/assets/${seg(found.asset.id)}/note`, {
      text,
      ...(rev === undefined ? {} : { rev: Number(rev) }),
      ...word,
    });
    out(messages.client.assetNoted(key, word.onWordOf));
    return 0;
  }
  const note = one(flags, 'note');
  if (note !== undefined) {
    await api.put(`/assets/${seg(found.asset.id)}/note`, { text: note, ...word });
  }
  const answer = await api.post<{ status: string }>(`/assets/${seg(found.asset.id)}/decision`, {
    status: sub === 'approve' ? 'approved' : 'changes',
    ...word,
  });
  out(messages.client.assetDecided(key, answer.status, word.onWordOf));
  return 0;
}

async function asset(argv: readonly string[], deps: ClientDeps, out: Out): Promise<number> {
  const [sub, ...rest] = argv;
  if (sub === 'approve' || sub === 'changes' || sub === 'note') {
    return assetOnWord(sub, rest, deps, out);
  }
  if (sub !== 'propose') throw new CliError(messages.client.assetUsage, 2);
  const flags = parseFlags(rest, {
    values: ['title', 'group', 'group-title', 'kind', 'note', 'flag', 'variant', 'text'],
  });
  const [key] = flags.positional;
  const title = one(flags, 'title');
  const variants = flags.values.get('variant') ?? [];
  const texts = flags.values.get('text') ?? [];
  if (!key || !title || variants.length + texts.length === 0)
    throw new CliError(messages.client.assetUsage, 2);
  const { api, config } = await connect(deps);
  const kind = one(flags, 'kind') ?? (texts.length > 0 ? 'text' : 'image');
  const split = (value: string) => {
    const at = value.indexOf('=');
    if (at < 1) throw new CliError(messages.client.variantForm(value), 2);
    return [value.slice(0, at), value.slice(at + 1)] as const;
  };
  const body = {
    title,
    group: one(flags, 'group') ?? 'assets',
    ...(one(flags, 'group-title') ? { groupTitle: one(flags, 'group-title') } : {}),
    kind,
    ...(one(flags, 'note') ? { note: one(flags, 'note') } : {}),
    ...(flags.values.get('flag') ? { flags: flags.values.get('flag') } : {}),
    variants: [
      ...(await Promise.all(
        variants.map(async (value) => {
          const [locale, file] = split(value);
          const fileId = await api.upload(
            config.project,
            config.workspace,
            given(config, deps.cwd, file),
            'asset_variant',
          );
          return { locale, fileId };
        }),
      )),
      ...texts.map((value) => {
        const [locale, text] = split(value);
        return { locale, text };
      }),
    ],
  };
  const answer = await api.put<{ asset: { key: string }; status: string }>(
    `${proj(config)}/assets/${seg(key)}`,
    body,
  );
  out(messages.client.proposed(answer.asset.key, answer.status));
  return 0;
}

// --- Sessions -----------------------------------------------------------------------------

/** The six fields of an entry of `claude agents --json` that reconcile sends. */
const reconcileFields = [
  'sessionId',
  'state',
  'status',
  'waitingFor',
  'name',
  'startedAt',
] as const;

/**
 * `turnkeel sessions reconcile`: runs `claude agents --json`, keeps
 * six fields of each entry and sends them. `cwd` and `pid` are dropped here and never
 * sent; an entry without a `sessionId` is skipped.
 */
// --- routines ---------------------------------------------------------------------

interface ListedRun {
  id: string;
  project: string;
  state: string;
  routineName: unknown;
  /** When the routine runs, in words, with the workspace's time zone. */
  schedule?: string;
  task: { kind: 'routine_task'; by: string; at: string; text: string };
  cause:
    | { kind: 'schedule'; slot: string; time?: string }
    | { kind: 'event'; event: string; subject: { type: string; id: string } };
  dueBy: string | null;
  result: string | null;
}

async function sessions(argv: readonly string[], deps: ClientDeps, out: Out): Promise<number> {
  const [sub, ...rest] = argv;
  if (sub !== 'reconcile') throw new CliError(messages.client.sessionsUsage, 2);
  parseFlags(rest, {});
  const { api, config } = await connect(deps);
  let parsed: unknown;
  try {
    parsed = JSON.parse(await deps.claudeAgents());
  } catch {
    throw new CliError(messages.client.claudeAgentsFailed);
  }
  if (!Array.isArray(parsed)) throw new CliError(messages.client.claudeAgentsFailed);
  const entries = parsed.flatMap((raw: unknown) => {
    if (typeof raw !== 'object' || raw === null) return [];
    const entry = raw as Record<string, unknown>;
    if (typeof entry.sessionId !== 'string' || entry.sessionId === '') return [];
    const kept: Record<string, unknown> = {};
    for (const name of reconcileFields) {
      const value = entry[name];
      if (name === 'startedAt' ? typeof value === 'number' : typeof value === 'string')
        kept[name] = value;
    }
    return [kept];
  });
  const answer = await api.post<{
    created: number;
    changed: number;
    unchanged: number;
    skipped?: number;
  }>(`${ws(config)}/sessions/reconcile`, { entries });
  out(
    messages.client.reconciled(
      entries.length,
      answer.created,
      answer.changed,
      answer.unchanged,
      answer.skipped ?? 0,
    ),
  );
  return 0;
}

// --- export events ---------------------------------------------------------------------

/**
 * `turnkeel export events`: exporting is a person's action, and the CLI holds no
 * person credential. In local mode it opens the browser at the export address, where the
 * local session downloads the log; on a server it says where the export is.
 */
async function exportEvents(argv: readonly string[], deps: ClientDeps, out: Out): Promise<number> {
  const [sub] = argv;
  if (sub !== 'events') throw new CliError(messages.client.exportUsage, 2);
  const config = projectConfig(deps.cwd, deps.env);
  let mode: string;
  try {
    const response = await deps.fetch(`${config.url}/api/v1/server`, {
      headers: { 'user-agent': `turnkeel/${deps.version}` },
    });
    mode = ((await response.json()) as { mode?: string }).mode ?? 'server';
  } catch {
    throw new CliError(messages.client.unreachable(config.url));
  }
  if (mode !== 'local') {
    out(messages.client.exportOnServer);
    return 0;
  }
  const url = `${config.url}/api/v1${ws(config)}/events/export`;
  if (await deps.openBrowser(url)) out(messages.client.exportOpened);
  else out(messages.client.exportOpen(url));
  return 0;
}

export { isHumanText };
