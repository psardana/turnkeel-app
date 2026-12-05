/** "GBP", "GBP and JPY", "CHF, GBP and JPY". */
const andList = (items: readonly string[]) =>
  items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;

/** Every line the command prints. English only; all strings go through here. */
/** Where stored readings show: Money, Posts and Analytics, or Analytics' App section. */
export type SignalsPlace = 'money' | 'posts' | 'analytics';

export const messages = {
  version: (version: string) => `turnkeel ${version}`,
  help: [
    'Usage: turnkeel [options]',
    '       turnkeel <command> [arguments]',
    '',
    'Without a command it starts Turnkeel on this machine for one person. There is no',
    'sign-in, the data is kept in a folder on this machine, and only this machine can',
    'reach it.',
    '',
    'Options:',
    '  --port <number>  The port to listen on. 4400 unless given.',
    '  --no-open        Do not open the browser. The address to open is printed.',
    '  --demo           On the first run, load the demo workspace: an invented app with',
    '                   invented people. Without it the first run starts empty and asks',
    '                   what you are shipping; the first page can still open the demo.',
    '  -h, --help       Show this help.',
    '  -V, --version    Show the version.',
    '',
    'The data folder is ~/.turnkeel, or the folder that TURNKEEL_DATA_DIR names.',
    '',
    'Commands, for agents and scripts. They read TURNKEEL_URL and TURNKEEL_TOKEN (an agent',
    'token) and .turnkeel/turnkeel.yml:',
    '  hooks install [--user] [--dir <path>] [--url <url>] [--yes]',
    '                                                  Add Claude Code http hooks',
    '  hooks remove [--user] [--dir <path>] [--url <url>] [--yes]',
    '                                                  Take them out again',
    '  init [--template <name>] [--url <url>] [--workspace <slug>] [--project <key>]',
    '                                                  Write a starting .turnkeel folder here',
    '                                                  (app-launch, saas-launch, browser-extension)',
    '  mcp config [--client claude-code|cursor|codex] [--add-json]',
    '                                                  Print the MCP client configuration;',
    '                                                  --add-json: the entry for claude mcp add-json',
    '  sync [--dry-run] [--all-removed] [--all-docs-removed]',
    '                                                  Send the gate files, listing files and docs',
    '  post-steps <file.json>                          Post a build and its steps',
    '  post-steps --template <file> --build <key>      Post a step template as a build',
    '  feedback [build] [--all] [--mark-read]          Print new feedback; --mark-read marks it read',
    '  reply <build> <feature> <step> <text>           Reply under a step',
    '  step mark <build> <feature> [<step>] [--undo] --on-word-of @handle [--quote …]',
    "                                                  Mark a step done on a tester's word",
    '  step note <build> <feature> <step> <text> --on-word-of @handle [--quote …]',
    "                                                  Write a tester's note on their word",
    '  card create --title … [--owner …] [--column …] [--body …] [--label …] [--due …] [--epic …]',
    '                                                  Create a card',
    '  card move <key> [--owner …] [--column …]        Move a card',
    '  card status <key> <text>                        Add a status line',
    '  card plan <key> [--due …] [--milestone …] [--label …] [--epic …]',
    "                                                  Set a card's dates, milestone, labels, epic",
    "  card edit <key> --rev <n> [--title …] [--body …] Change a card's title or body",
    "  card checklist <key> [--add …] [--done <id>]    Print or change a card's checklist",
    "  card archive <key> --on-word-of @handle [--quote …]  Archive a card on a person's word",
    "  cards [--turn …] [--label …] [--due …] [--epic …] List the project's open cards",
    "  epics                                           List the project's epics and their progress",
    '  gate check <key> --pass|--fail --evidence <text>',
    '                                                  Record a check',
    '  gate pass|fail|na|reopen <key> --on-word-of @handle [--quote …]',
    "                                                  Set a gate's state on a person's word",
    '  gate confirm <key> --on-word-of @handle [--quote …]',
    "                                                  Confirm a held gate change on a person's word",
    '  listing done|undo <listing> <row> --on-word-of @handle [--quote …]',
    "                                                  Tick a listing row on a person's word",
    '  asset propose <key> --title … --variant en=path Upload files and propose an asset',
    '  asset approve|changes <key> --on-word-of @handle [--quote …] [--note …]',
    "                                                  Decide an asset on a person's word",
    "  asset note <key> <text> --on-word-of @handle    Write a person's note on their word",
    '  posts [--status <status>] [--after <cursor>]    List the post queue, 100 at a time',
    '  post save [<id> --rev <n>] --channel … --text … [--submit]',
    '                                                  Put a post in the queue, or edit one',
    '  post approve <id> --rev <n> | skip <id> | send <id> | posted <id> --on-word-of @handle',
    "                                                  Approve, skip, send now or mark posted on a person's word",
    '  releases [--after <cursor>]                     List the releases, 50 at a time',
    '  release save [<id> --rev <n>] --version … [--item …] [--component …] [--lane …] [--changelog …]',
    '                                                  Draft a release, or edit one',
    '  release publish|unpublish <version> --on-word-of @handle [--quote …]',
    "                                                  Publish a release, or take it off, on a person's word",
    '  inbox [--status <status>] [--after <cursor>]    List the inbox, 100 at a time',
    '  inbox add --text … [--from …] [--subject …]     Add an item to the inbox by hand',
    '  inbox triage <id> --card|--archive --on-word-of @handle [--quote …]',
    "                                                  Make a card of an item, or archive it, on a person's word",
    "  money                                           Print the project's money statement",
    '  signal add --kind cost --value … --currency … --from <date>',
    '                                                  Report a measured cost, revenue or usage',
    '  signal add --post <key> --kind clicks|signups --value … --from <date>',
    "                                                  Report a post's clicks or sign-ups of a day",
    '  signal post <file.json>                         Report measured figures from a file',
    '  cost add|edit …, plan save …, rate set …, receipt add <file> …, spend commit <amount> …',
    "                                                  Money entries, on a person's word (--on-word-of @handle)",
    '  receipt suggest --from-inbox <id> …             Suggest the receipt in a mail, for a person to confirm',
    '  link add --group <id> --label … --url …         Add a link to a group of Links',
    '  link groups                                     List the groups of Links, by id and title',
    '  sessions reconcile                              Fill in sessions the hooks missed, from claude agents --json',
    '  routines [--recent]                             List the runs of your routines that wait for you',
    '  routine run start <id>                          Start a run of a routine',
    '  routine run finish <id> --result … [--failed] [--item card:APP-12]',
    '                                                  Finish a run with what came of it',
    '  export events                                   Local mode: download the event log',
    '',
    "Operator commands, run where the server's configuration is (DATABASE_URL, or the",
    'data folder of local mode, and the storage settings). They use no token:',
    '  import hub <dir> --as <user> [--repo <checkout>] [--dry-run]',
    "                                                  Import a copy of the project hub's data",
    '                                                  into the project of .turnkeel/turnkeel.yml',
    '  owner claim --email <address> [--name "<name>"]',
    '                                                  Give the local owner an address to sign in',
    '                                                  with, to move local data to a server',
    '',
    'An agent token is made by an Owner or Admin in the app: workspace menu, Agents and tokens.',
    'Configuration this command writes or prints names TURNKEEL_TOKEN and never holds a token.',
  ].join('\n'),
  seeHelp: 'Run "turnkeel --help" to see what it takes.',
  unknownCommand: (command: string) => `turnkeel does not have the command "${command}".`,
  unknownOption: (option: string) => `turnkeel does not have the option "${option}".`,
  portMissing: '--port needs a number, as in "--port 4400".',
  portInvalid: (value: string) => `--port takes a number from 1 to 65535, not "${value}".`,
  serverMissing:
    'The Turnkeel server (the package @turnkeel/server) was not found next to this command. Install turnkeel again.',
  serverNotStarted: (reason: string) => `The Turnkeel server could not be started: ${reason}`,
  opened: (url: string) => `Turnkeel is open in your browser, at ${url}`,
  notOpened: 'The browser could not be opened from here.',
  openOnce: (url: string) => `Open this address once to use Turnkeel in your browser: ${url}`,
  anotherOnce: (url: string) => `Another address, which also works once: ${url}`,
  productName: 'Turnkeel',
  handoverLink: 'Open Turnkeel',
  howToStop: 'Press Ctrl-C to stop Turnkeel.',
  howToGetAnother: 'Press Enter for another one-time address, for a second browser.',
  howToGetToken:
    'Agents and the other turnkeel commands need an agent token: open the workspace menu, Agents and tokens, and make one. Put it in TURNKEEL_TOKEN.',
  client: {
    noConfig:
      'There is no .turnkeel/turnkeel.yml here or in a folder above. It names the url, the workspace and the project.',
    noUrl: 'The server is not named: set TURNKEEL_URL, or url in .turnkeel/turnkeel.yml.',
    configMissing: '.turnkeel/turnkeel.yml needs workspace and project.',
    noToken:
      'TURNKEEL_TOKEN is not set. It holds an agent token, which an Owner or Admin makes in the app under Agents and tokens.',
    unreachable: (url: string) => `The Turnkeel server at ${url} could not be reached.`,
    refused: (status: number, message: string, rule?: string) =>
      `The server refused this (${status}${rule ? `, ${rule}` : ''}): ${message}`,
    noFile: (file: string) => `The file ${file} could not be read.`,
    notInTurnkeel: (file: string) =>
      `${file} is a symbolic link, is not a regular file, or leads outside the .turnkeel folder. turnkeel reads only regular files inside .turnkeel; nothing was sent.`,
    notHttps: (url: string) =>
      `The server's address "${url}" is not https. turnkeel sends its token only over https, or over http to this machine (localhost, 127.0.0.1, ::1). Nothing was sent.`,
    notPlainUrl:
      "The server's address must be a plain address such as https://turnkeel.example.com: no user name or password, no query or fragment, and no line break. Nothing was sent.",
    namedByRepository: (origin: string) =>
      `The server ${origin} is named by .turnkeel/turnkeel.yml of this repository, not by you.`,
    askTrust: (origin: string) => `Send your Turnkeel token to ${origin}?`,
    untrusted: (origin: string, file: string) =>
      `.turnkeel/turnkeel.yml names the server ${origin}, which you have not trusted, so your token was not sent. To trust it, set TURNKEEL_URL=${origin}, run the command once at a terminal and answer yes, or add the line ${origin} to ${file}.`,
    notTrusted: (origin: string, file: string) =>
      `Your token was not sent to ${origin}. Nothing was sent. To trust it later, answer yes, set TURNKEEL_URL, or add it to ${file}.`,
    trusted: (origin: string, file: string) => `Trusted ${origin}: added it to ${file}.`,
    notJson: (file: string) => `The file ${file} is not JSON.`,
    uploadFailed: (name: string, status: number) => `The upload of ${name} failed (${status}).`,
    needsValue: (name: string) => `--${name} needs a value.`,
    settingsLink: (file: string) =>
      `${file} is a symbolic link. turnkeel writes Claude Code settings only into a regular file; nothing was written.`,
    settingsNotJson: (file: string) =>
      `${file} is not a JSON object. Fix it or move it away first; nothing was written.`,
    tokenInSettings:
      'This would write a token into a settings file, which turnkeel never does. Nothing was written.',
    urlNotAllowed: (file: string, url: string) =>
      `${file} sets allowedHttpHookUrls without this server, so the hooks would not run. Add "${url}" to it.`,
    envNotAllowed: (file: string) =>
      `${file} sets httpHookAllowedEnvVars without TURNKEEL_TOKEN, so the hooks would run without their token. Add "TURNKEEL_TOKEN" to it.`,
    hooksUsage: 'Use "turnkeel hooks install" or "turnkeel hooks remove".',
    initUsage:
      'Use "turnkeel init", or "turnkeel init --template <name>", with --url, --workspace and --project to fill in turnkeel.yml.',
    noSuchTemplate: (name: string, names: readonly string[]) =>
      `There is no template "${name}". The templates are ${names.join(', ')}.`,
    templatesMissing: 'The templates were not found next to this command. Install turnkeel again.',
    initNotFolder:
      '.turnkeel here is not a folder (it is a file or a symbolic link). Nothing was written.',
    initBadWorkspace: (value: string) =>
      `--workspace takes the workspace's slug: 2 to 40 lower-case letters, digits and single hyphens, not "${value}".`,
    initBadProject: (value: string) =>
      `--project takes the project's key: 2 to 6 letters, not "${value}".`,
    initBadUrl:
      '--url takes the address of the Turnkeel server: https, or http to this machine (localhost, 127.0.0.1, ::1), with no user name or password, no query or fragment, and no line break.',
    initInto: (root: string) => `In ${root}:`,
    initWrote: (file: string) => `  wrote: ${file}`,
    initSkipped: (file: string) => `  skipped, it exists: ${file}`,
    initBlocked: (file: string) => `  skipped, a folder on its way is a link or a file: ${file}`,
    initNext: (template: boolean) =>
      [
        '',
        'Nothing was sent. Next:',
        '  1. Check url, workspace and project in .turnkeel/turnkeel.yml.',
        template
          ? '  2. Read the files and change what does not fit your product. Gates wait on @owner until you name someone else.'
          : '  2. Write your gates in .turnkeel/gates/ and list your docs in .turnkeel/docs.yml.',
        '  3. Commit them, then run "turnkeel sync" with TURNKEEL_TOKEN set.',
        ...(template
          ? [
              '  A gate that waits on a store or a provider makes that party on the first sync; "turnkeel sync --dry-run" lists the parties it would create.',
              '  Step templates are not synced: post one for a build with "turnkeel post-steps --template .turnkeel/steps/<file>.md --build <key>".',
            ]
          : []),
      ].join('\n'),
    hooksPlan: (file: string, url: string) =>
      `This adds http hooks that post to ${url} to ${file}:`,
    askWrite: (files: readonly string[]) => `Write ${files.join(' and ')}?`,
    gitignorePlan: (file: string) =>
      `It also adds .claude/settings.local.json to ${file}, so the settings file is not committed.`,
    gitignoreWritten: (file: string) => `Added .claude/settings.local.json to ${file}.`,
    gitignoreAlready:
      'git ignores .claude/settings.local.json already, so .gitignore is left as it is.',
    hooksKeepRest:
      'Every other setting in the file stays as it is, env among them; it is not shown here.',
    askRemove: (file: string) => `Take Turnkeel's hooks out of ${file}?`,
    nothingWritten: 'Nothing was written.',
    hooksWritten: (file: string) => `Wrote ${file}.`,
    hooksToken:
      'Claude Code fills in the token from TURNKEEL_TOKEN, which must hold a token with sessions:write where Claude Code runs.',
    hooksInPlace: (file: string) => `${file} has Turnkeel's hooks already. Nothing to change.`,
    hooksNone: (file: string) => `${file} has no Turnkeel hooks. Nothing to change.`,
    hooksRemoved: (file: string) => `Took Turnkeel's hooks out of ${file}.`,
    mcpUsage:
      'Use "turnkeel mcp config [--client claude-code|cursor|codex] [--add-json] [--url <url>]".',
    addJsonClaudeOnly:
      '--add-json prints the entry that "claude mcp add-json" takes, so it goes with --client claude-code only.',
    mcpAddJson: (command: string) => [
      'This is the whole .mcp.json object. To add the server to Claude Code for this repository and for you only, run:',
      `  ${command}`,
      '"turnkeel mcp config --add-json" prints the entry alone.',
    ],
    unknownClient: (client: string) =>
      `turnkeel mcp config knows claude-code, cursor and codex, not "${client}".`,
    mcpToken:
      'The configuration names the variable TURNKEEL_TOKEN; set it to an agent token where the client runs. The token is not printed.',
    synced: (dryRun: boolean, files: number) =>
      dryRun
        ? `Dry run of ${files} gate ${files === 1 ? 'file' : 'files'}. Nothing was changed:`
        : `Synced ${files} gate ${files === 1 ? 'file' : 'files'}:`,
    // A held change is confirmed by a person in the app: Ship, Launch, Checklist.
    held: (key: string, change: string, pass: string | undefined, check?: string | null) =>
      `  held: ${key} ${
        change === 'remove'
          ? 'would be removed'
          : change === 'check'
            ? `would change its check to ${check ?? 'none'}`
            : `would pass by ${pass}${check === undefined ? '' : `, with the check ${check ?? 'none'}`}`
      }. A person who may pass gates confirms it in Turnkeel, under Ship, Launch, Checklist.`,
    // A gate made or edited in the app arrives as a file this command writes.
    gateChangeWritten: (file: string, keys: readonly string[], dryRun: boolean) =>
      `${dryRun ? 'Would write' : 'Wrote'} ${file}, a gate made or edited in the app (${keys.join(', ')}).${
        dryRun ? '' : ' Commit it as you would any change.'
      }`,
    gateChangeThere: (file: string) => `${file} already has the change made in the app.`,
    gateChangeConflict: (file: string) =>
      `Not written: ${file} changed here since Turnkeel last synced it, so the change made in the app would overwrite it. Commit or put away your change, run turnkeel sync, then make the change in the app again.`,
    gateChangeInvalid: (file: string) =>
      `Not written: the text the server gave for ${file} does not read as gate files, or would change gates other than the ones made or edited in the app. Make the change in the app again.`,
    gateChangeRefused: (file: string) =>
      `Not written: the server named ${file}, which is not a gate file in .turnkeel/gates, or is a symbolic link. turnkeel writes only there.`,
    gateChangeDelivered: (file: string) => `  arrived from the app: ${file}`,
    // A party a gate file names in waitsOn is made by the sync that names it.
    partyCreated: (name: string, dryRun: boolean) =>
      dryRun ? `  would create party ${name}` : `  created party ${name}`,
    listingsSynced: (dryRun: boolean, files: number) =>
      dryRun
        ? `Dry run of ${files} listing ${files === 1 ? 'file' : 'files'}. Nothing was changed:`
        : `Synced ${files} listing ${files === 1 ? 'file' : 'files'}:`,
    // The --all-removed hints only where the folder is there and empty, and
    // they say what it does to the other kinds.
    noListingsFolder: 'No .turnkeel/listings folder; listings were not synced.',
    noListingFiles:
      'The .turnkeel/listings folder has no listing files; listings were not synced. If every listing was removed on purpose, run "turnkeel sync --all-removed". It marks every listing removed, and every gate too when .turnkeel/gates has no gate files.',
    // Every file a row names is checked here before anything is uploaded or applied.
    listingFileProblems: (problems: readonly string[]) =>
      `The files the listing rows name have problems; nothing was uploaded or changed:\n${problems.join('\n')}`,
    listingFileHidden:
      'it is hidden or in a hidden folder (a name that starts with a dot); turnkeel never uploads one.',
    listingFileKind: (kinds: string) =>
      `it is not an image, a video or a PDF; a listing row names ${kinds}.`,
    listingFileTooLarge: (max: number) =>
      `it is larger than ${Math.round(max / (1024 * 1024))} MB, the most turnkeel uploads for a listing row.`,
    listingFileNotTracked:
      'git does not track it. turnkeel uploads only files that git tracks; add and commit it first.',
    listingFileIgnored: 'git ignores it (.gitignore), so turnkeel does not upload it.',
    listingFileNoGit:
      'this folder is not in a git repository. turnkeel uploads only files that git tracks.',
    listingFile: (file: string, dryRun: boolean) =>
      dryRun ? `  would upload: ${file}` : `  uploaded: ${file}`,
    overLimit: (over: {
      listing: string;
      row: string;
      file: string;
      line: number;
      length: number;
      limit: number;
    }) =>
      `  over its limit: ${over.listing} ${over.row} has ${over.length} characters, ${over.length - over.limit} over ${over.limit} (${over.file}:${over.line})`,
    untick: (listing: string, row: string) =>
      `  tick cleared: ${listing} ${row}, because its text changed`,
    notARegularFile:
      'it is a symbolic link, is not a regular file, or leads outside this repository.',
    noSuchFile: 'it could not be read: there is no such file.',
    // Sync sends what the repository has, and refuses only with none of it.
    nothingToSync:
      'Nothing to sync; nothing was sent. There are no gate files in .turnkeel/gates, no listing files in .turnkeel/listings and no .turnkeel/docs.yml. If every gate and listing was removed on purpose, run "turnkeel sync --all-removed", which marks each of them removed (the removal of a human or check gate waits for a person to confirm).',
    noGatesFolder: 'No .turnkeel/gates folder; gates were not synced.',
    noGateFiles:
      'The .turnkeel/gates folder has no gate files; gates were not synced. If every gate was removed on purpose, run "turnkeel sync --all-removed". It marks every gate removed, and every listing too when .turnkeel/listings has no listing files (the removal of a human or check gate waits for a person to confirm).',
    noDocsYml: 'No .turnkeel/docs.yml; docs were not synced.',
    noDocsListed:
      'docs.yml lists no doc; nothing was sent. If every doc was removed on purpose, run "turnkeel sync --all-docs-removed", which marks every doc removed and leaves gates and listings as they are.',
    docsSynced: (dryRun: boolean, docs: number) => {
      const count = `${docs} ${docs === 1 ? 'doc' : 'docs'}`;
      return dryRun ? `Dry run of ${count}. Nothing was changed:` : `Synced ${count}:`;
    },
    docNotCommitted: (path: string, commit: string) =>
      `  note: ${path} differs from the commit ${commit}; it was sent as it is in this folder.`,
    docsProblems: (problems: readonly string[]) =>
      `The docs that docs.yml lists have problems; nothing was sent:\n${problems.join('\n')}`,
    docPatternDeep: 'a pattern takes * and ? within one folder, not **.',
    docPatternTitle: 'a pattern names several docs, so it takes no title or summary.',
    docPatternEmpty: 'no file matches it.',
    docPath: 'a doc is a relative path of letters, digits and . _ - / inside the repository.',
    docKind: 'it is not a Markdown file (.md or .markdown).',
    docTooLong: (max: number) => `it has more than ${max} characters, the most a doc may have.`,
    docImageNotNamed:
      'the server named this image, but the doc as this CLI read it does not take it there; nothing was uploaded.',
    docImageKind: 'a doc shows PNG, JPEG, GIF and WebP images only.',
    docImageProblems: (problems: readonly string[]) =>
      `The images the docs take have problems; nothing was uploaded or changed:\n${problems.join('\n')}`,
    postStepsUsage:
      'Use "turnkeel post-steps <file.json>" or "turnkeel post-steps --template <file> --build <key>".',
    needsBuild: 'A template is posted as a build: add --build <key>.',
    templateNeeds:
      'The build needs a title and a platform: from the template, or --title and --platform.',
    posted: (key: string, features: number, steps: number) =>
      `Posted build ${key}: ${features} features, ${steps} steps.`,
    noFeedback: 'No feedback.',
    replyUsage: 'Use "turnkeel reply <build> <feature> <step> <text>".',
    stepUsage:
      'Use "turnkeel step mark <build> <feature> [<step>] [--undo] --on-word-of @handle [--quote <words>]" or "turnkeel step note <build> <feature> <step> <text> --on-word-of @handle [--quote <words>]". It needs the scope testing:mark.',
    stepMarked: (
      build: string,
      feature: string,
      step: string | null,
      done: boolean,
      person: string,
    ) =>
      `Marked ${build} / ${feature}${step === null ? '' : ` / ${step}`} ${done ? 'done' : 'not done'} on ${person}'s word.`,
    stepNoted: (build: string, feature: string, step: string, person: string) =>
      `Wrote ${person}'s note on ${build} / ${feature} / ${step}, on their word.`,
    replied: (build: string, feature: string, step: string) =>
      `Replied under ${build} / ${feature} / ${step}.`,
    cardUsage:
      'Use "turnkeel card create --title <text> …", "turnkeel card move <key> [--owner @handle|agent:name|party] [--unassign] [--column todo|doing|done] [--party …] [--until …] [--note …] [--no-wait] [--blocked-by <key>] [--unblock <key>] [--before <key>|--after <key>]", "turnkeel card status <key> <text>", "turnkeel card plan <key> …", "turnkeel card edit <key> --rev <n> [--title …] [--body …]", "turnkeel card checklist <key> …" or "turnkeel card archive <key> --on-word-of @handle [--quote …]".',
    // On a person's word: cards:archive, inbox:triage, releases:publish.
    archiveUsage:
      'Use "turnkeel card archive <key> --on-word-of @handle [--quote <their words>]": only when that person told you to, and the token holds cards:archive.',
    archived: (key: string, person: string) => `Archived ${key} on ${person}'s word.`,
    triageUsage:
      'Use "turnkeel inbox triage <id> --card|--archive --on-word-of @handle [--quote <their words>]": only when that person told you to, and the token holds inbox:triage.',
    triagedCard: (key: string, person: string) =>
      `Made the card ${key} of the item on ${person}'s word.`,
    triagedArchive: (id: string, person: string) =>
      `Archived the inbox item ${id} on ${person}'s word.`,
    publishUsage:
      'Use "turnkeel release publish|unpublish <version> --on-word-of @handle [--quote <their words>]": only when that person told you to, and the token holds releases:publish.',
    published: (version: string, person: string) =>
      `Published the release ${version} on ${person}'s word. It is on the public changelog.`,
    unpublished: (version: string, person: string) =>
      `Took the release ${version} off the public changelog on ${person}'s word.`,
    statusAdded: (key: string) => `Added a status line to ${key}.`,
    editUsage:
      'Use "turnkeel card edit <key> --rev <n> [--title <text>] [--body <text>]", with the rev that "turnkeel cards" prints.',
    edited: (key: string, rev: number) => `Edited ${key}. Its rev is now ${rev}.`,
    cardCreateUsage:
      'Use "turnkeel card create --title <text> [--owner @handle|agent:name|party] [--column todo|doing|done] [--body <text>] [--label <name>]… [--due <YYYY-MM-DD>] [--epic <key>]".',
    cardCreated: (key: string, reason: string) => `Created ${key}. Its turn: ${reason}.`,
    planUsage:
      'Use "turnkeel card plan <key> [--due <date>|--no-due] [--start <date>|--no-start] [--milestone <key>|--no-milestone] [--label <name>]… [--unlabel <name>]… [--epic <key>|--no-epic]".',
    planned: (key: string, reason: string) => `Planned ${key}. Its turn is unchanged: ${reason}.`,
    checklistUsage:
      'Use "turnkeel card checklist <key> [--add <text>]… [--done <id>]… [--undo <id>]… [--edit <id> <text>] [--remove <id>]…".',
    checklistEmpty: (key: string) => `${key} has no checklist items.`,
    checklistHead: (key: string, done: number, total: number) => `${key}: ${done} of ${total} done`,
    cardsUsage:
      'Use "turnkeel cards [--turn <who>] [--label <name>]… [--milestone <key>] [--due overdue|today|week|none|any] [--epic <key>|none]".',
    noCards: 'No open cards match.',
    // Epics.
    epicsUsage: 'Use "turnkeel epics". It needs cards:read.',
    noEpics: 'This project has no epics yet.',
    moved: (key: string, reason: string) => `Moved ${key}. Its turn: ${reason}.`,
    gateUsage:
      'Use "turnkeel gate check <key> --pass|--fail --evidence <text> [--url …] [--file …]", or "turnkeel gate pass|fail|na|reopen|confirm <key> --on-word-of @handle".',
    needsHuman: (key: string) =>
      `Recorded the evidence on ${key}. Only a person passes this gate; it waits for them (pass: human).`,
    needsCheck: (key: string) =>
      `Recorded the evidence on ${key}. Only its connector check sets this gate's state (pass: check).`,
    checked: (key: string, state: string) => `Checked ${key}: ${state}.`,
    assetWordUsage:
      'Use "turnkeel asset approve|changes <key> --on-word-of @handle [--quote <their words>] [--note <text>]" or "turnkeel asset note <key> <text> --on-word-of @handle [--quote …] [--rev <n>]". The token needs assets:decide.',
    noAsset: (key: string) => `The project has no asset ${key}.`,
    assetDecided: (key: string, status: string, person: string) =>
      status === 'approved'
        ? `Approved ${key} on ${person}'s word.`
        : status === 'changes'
          ? `Asked for changes to ${key} on ${person}'s word.`
          : `${key} is ${status.replace('_', ' ')}, on ${person}'s word.`,
    assetNoted: (key: string, person: string) => `Saved the note of ${person} on ${key}.`,
    postWordUsage:
      'Use "turnkeel post approve <id> --rev <n>", "post skip <id>", "post send <id>" or "post posted <id>", each with --on-word-of @handle [--quote <their words>]. Approve and skip need posts:approve; send and posted need posts:send.',
    postOnWord: (id: string, status: string, person: string) =>
      (
        ({
          approved: `Approved post ${id} on ${person}'s word.`,
          skipped: `Skipped post ${id} on ${person}'s word.`,
          sending: `Sending post ${id} now, on ${person}'s word.`,
          posted: `Post ${id} is posted, on ${person}'s word.`,
        }) as Record<string, string>
      )[status] ?? `Post ${id} is ${status.replace('_', ' ')}, on ${person}'s word.`,
    // gates:pass, on a person's word
    gateStateUsage:
      'Use "turnkeel gate pass|fail|na|reopen <key> --on-word-of @handle [--quote <their words>]". It needs the scope gates:pass.',
    gateConfirmUsage:
      'Use "turnkeel gate confirm <key> --on-word-of @handle [--quote <their words>]". It needs the scope gates:pass.',
    listingUsage:
      'Use "turnkeel listing done|undo <listing> <row> --on-word-of @handle [--quote <their words>]". It needs the scope gates:pass.',
    gateStateSet: (key: string, state: string, person: string) =>
      `${key} is ${state === 'na' ? 'not applicable' : state}, on ${person}'s word.`,
    gateConfirmed: (key: string, person: string) =>
      `Confirmed the change from the repository to ${key}, on ${person}'s word.`,
    listingMarked: (listing: string, row: string, done: boolean, person: string) =>
      `${done ? 'Ticked' : 'Unticked'} ${row} in ${listing}, on ${person}'s word.`,
    assetUsage:
      'Use "turnkeel asset propose <key> --title … [--group …] [--kind image|video|text] --variant en=path … | --text en=words …".',
    variantForm: (value: string) =>
      `A variant is written locale=path, as en=shots/home.png, not "${value}".`,
    proposed: (key: string, status: string) =>
      `Proposed ${key}. It ${status === 'approved' ? 'is approved' : 'waits for a person to decide'}.`,
    postsUsage:
      'Use "turnkeel posts [--status draft|needs_ok|approved|sending|posted|skipped|failed]… [--after <cursor>]".',
    morePosts: (after: string) => `More posts: turnkeel posts --after ${after}`,
    noPosts: 'The project has no posts.',
    postUsage:
      'Use "turnkeel post save [<id> --rev <n>] [--channel …] [--text …] [--title …] [--thread …]… [--poll …]… [--scheduled <time>] [--planned <date>] [--planned-note …] [--link …] [--manual] [--no-title] [--no-scheduled] [--no-planned] [--no-planned-note] [--no-link] [--submit]". A new post needs --channel and --text. With an id, --submit works only on a draft, and saves nothing otherwise.',
    releasesUsage: 'Use "turnkeel releases [--after <cursor>]".',
    moreReleases: (after: string) => `More releases: turnkeel releases --after ${after}`,
    noReleases: 'The project has no releases.',
    releaseUsage:
      'Use "turnkeel release save [<id> --rev <n>] [--version …] [--title …] [--status planned|in_review|approved|rolling_out|released] [--released-on <date>] [--item <text>]… [--card <key>]… [--pr <change id>]… [--component <name>=<version>]… [--lane [<component>/]<store>=<status>[:<percent>]]… [--changelog …]" or "turnkeel release publish|unpublish <version> --on-word-of @handle [--quote …]". A new release needs --version. With an id, the items are added to those it has, and --component and --lane replace the whole list of each. A store is appstore, play, chrome or firefox; approved means the store approved it and it waits for you to release it.',
    releaseSaved: (version: string, status: string, rev: number) =>
      `Saved the release ${version}: ${status.replace('_', ' ')}, rev ${rev}. An Owner or Admin publishes it, or you on their word with releases:publish.`,
    moneyUsage: 'Use "turnkeel money". It takes no options.',
    moneyHead: (currency: string, last: string, current: string, today: string) =>
      `Money of the project in ${currency}, by the server's date ${today}: ${last} (the last full month, Actual), ${current} so far (Actual) and ${current} projected to its end.`,
    moneyApart:
      'Listed apart, not in any total: amounts in a currency that has no rate to the workspace currency.',
    moneyBreakEven: (count: number, demo: string) =>
      `Break-even: ${count} subscribers, Projected${demo}. From the first scenario, or from no scenario.`,
    moneyNeedsRate: (currencies: readonly string[]) =>
      `No figure. Enter a rate for ${andList(currencies)} to see break-even.`,
    moneyNoPlan: 'Break-even: no figure. It needs a plan.',
    moneyNever:
      'Break-even: no figure. At these numbers a subscriber leaves nothing toward the costs.',
    // Where break-even comes from.
    moneyFromDefaults: 'Break-even comes from the defaults.',
    moneyFromScenario: 'Break-even comes from the scenario',
    moneyFollowsDefaults: 'Its fixed costs and ad budget follow the defaults.',
    moneyRateMissing: (from: string, to: string) =>
      `No rate from ${from} to ${to} yet, so the default cannot be compared: the scenario's amounts are as saved, in ${from}. An Owner or Admin enters the rate in Money's Currency and rates; then a typed amount can follow the default.`,
    moneyTyped: (
      input: 'fixedCosts' | 'adBudget',
      typed: string,
      fallback: string | null,
      rateMissing = false,
    ) =>
      `${input === 'fixedCosts' ? 'Fixed costs' : 'Ad budget'} typed in it: ${typed}; ${fallback === null ? 'the default has no figure while a cost has no rate' : `the default is now ${fallback}`}.${rateMissing ? '' : " An Owner or Admin can clear it in Money's Break-even to follow the default."}`,
    moneyFixed: 'Fixed costs a month, when none is typed',
    moneyAds: 'Ad budget a month, when none is typed',
    moneyRecurring: "Costs that recur, at last month's amount",
    moneyOneOffs: 'Paid once in the last 12 months, a twelfth each',
    moneyWorkspaceShare: "This project's share of the workspace's costs",
    moneyWorkspaceAds: "This project's share of the workspace's ads",
    moneySplit: (projects: number) =>
      `(split equally over ${projects} active project${projects === 1 ? '' : 's'})`,
    signalUsage:
      'Use "turnkeel signal add --kind cost|revenue|usage|subscribers --value <n> --from <date> [--to <date>] [--currency EUR] [--unit …] [--key …] [--name …] [--service …] [--id …] [--ads] [--projected]", "turnkeel signal add --post <key> --kind clicks|signups|views|likes|comments|shares --value <n> --from <date>", "turnkeel signal add --kind followers --channel <name> --value <n> --from <time>" or "turnkeel signal post <file.json>". A cost or a revenue needs --currency, and a usage --unit. --ads puts an ad cost in the Ads group of Money. Clicks and sign-ups are whole numbers measured on one day, and name their post with --post: its key, the utm_campaign of its link, such as tk-1a2b3c4d5e6f. Views, likes, comments and shares are the post\'s total when measured, and followers a channel\'s, each once a day.',
    moneyWriteUsage:
      'Use "turnkeel cost add --name … --amount … --currency … --period month|year|once [--from <date>] [--to <date>] [--vendor …] [--ads] [--projected] [--building|--running] [--renews-on <date>|--no-renewal] [--workspace-wide]", "turnkeel cost edit <id> …", "turnkeel plan save [<id>] --name … --price … --currency … --period month|year|once [--store-fee <percent>] [--tax <percent>] [--variable-cost <n>]", "turnkeel rate set <FROM> <TO> <rate>", "turnkeel receipt add <file> --name … --amount … --currency … --on <date> [--vendor …]", "turnkeel receipt add <file> --line <cost line id> [--amount …] [--on <date>]" to settle a pending line such as a committed spend, or "turnkeel spend commit <amount> --what …", each with --on-word-of @handle of the Owner or Admin who told you to, and --quote "their words".',
    receiptSuggestUsage:
      'Use "turnkeel receipt suggest --from-inbox <inbox item id> --name … --amount … --currency … --paid-on <date> [--vendor …] [--period once|month|year]", with what the mail itself says. It needs money:write and inbox:read, and no one\'s word: an Owner or Admin confirms it in Turnkeel.',
    receiptSuggested: (
      state: string,
      costLineId: string | null,
      created: boolean,
      withFile: boolean,
    ) =>
      state === 'dismissed'
        ? 'A person dismissed the receipt of this mail; nothing was suggested.'
        : state === 'receipt'
          ? `This mail is the receipt ${costLineId} already; nothing was suggested.`
          : created
            ? `Suggested the receipt ${costLineId}${withFile ? ", with the mail's file" : ''}. An Owner or Admin confirms it in Your turn; until then Money does not count it.`
            : `This mail is suggested already, as ${costLineId}; nothing changed.`,
    moneySaved: (saved: string, id: string | null, change: string) => {
      const what = `${saved.replace('_', ' ')}${id === null ? '' : ` ${id}`}`;
      if (change === 'unchanged') return 'Nothing changed.';
      if (change === 'created') return `Saved the new ${what}.`;
      if (change === 'removed') return `Removed the ${what}.`;
      return `Saved the ${what}.`;
    },
    spendCommitted: (amount: number, currency: string, month: string, costLineId: string | null) =>
      `Committed ${amount.toFixed(2)} ${currency} within the token's cap for ${month}.${
        costLineId === null
          ? ''
          : ` It is the pending cost line ${costLineId} in Money; settle it with "turnkeel receipt add <file> --line ${costLineId}" when the receipt arrives.`
      }`,
    /**
     * Where the stored readings show: Money's four kinds in Money, a post's
     * or a channel's figures in Posts and Analytics, an app's own readings under `app.` in
     * Analytics, each named when a file held several.
     */
    signalsStored: (stored: number, unchanged: number, where: readonly SignalsPlace[]) => {
      const onlyMoney = where.length === 1 && where[0] === 'money';
      const names = [
        ...(where.includes('money') ? ['Money'] : []),
        ...(where.includes('posts') ? ['Posts'] : []),
        ...(where.includes('posts') || where.includes('analytics') ? ['Analytics'] : []),
      ];
      const listed =
        names.length === 1
          ? names[0]
          : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
      return `Stored ${stored} ${stored === 1 ? 'figure' : 'figures'} ${
        onlyMoney ? 'in Money' : `for ${listed}`
      }${unchanged > 0 ? `; ${unchanged} were there already` : ''}. ${
        onlyMoney ? 'Money shows' : 'They show'
      } you as their source.`;
    },
    linkUsage:
      'Use "turnkeel link add --group <id> --label … --url https://… [--note …]" or "turnkeel link groups". The groups list their ids.',
    linkGroupWorkspace: 'whole workspace',
    linkCount: (count: number) => `${count} link${count === 1 ? '' : 's'}`,
    noLinkGroups: 'There is no group of Links here that you can add to.',
    linkAdded: (id: string) =>
      `Added the link ${id}. It says that you added it; only a person changes or removes it.`,
    inboxUsage:
      'Use "turnkeel inbox [--status new|carded|archived]… [--after <cursor>]", "turnkeel inbox add --text … [--from …] [--subject …] [--rating 1-5]" or "turnkeel inbox triage <id> --card|--archive --on-word-of @handle [--quote …]".',
    moreInbox: (after: string) => `More items: turnkeel inbox --after ${after}`,
    noInbox: 'The inbox of the project is empty.',
    inboxAdded: (id: string) =>
      `Added the inbox item ${id}, by hand. A person decides what becomes of it.`,
    postSaved: (id: string, status: string, rev: number) =>
      `Saved the post ${id} (rev ${rev}). ${
        (
          {
            draft: 'It is a draft',
            needs_ok: 'It waits for approval',
            approved: 'It is approved',
          } as Record<string, string>
        )[status] ?? `It is ${status.replace('_', ' ')}`
      }; only a person approves it.`,
    sessionsUsage: 'Use "turnkeel sessions reconcile".',
    routinesUsage:
      'Use "turnkeel routines [--recent]", "turnkeel routine run start <id>" or "turnkeel routine run finish <id> --result … [--failed] [--item <type>:<id>]…". An item is card:APP-12, or post, asset, decision, build, release or inbox_item with an id. It needs routines:run.',
    noRuns: 'No run of a routine waits for you.',
    runTask: 'The task, as the person who set it wrote it:',
    runStarted: (id: string) =>
      `Started the run ${id}. Finish it within 24 hours with "turnkeel routine run finish ${id} --result …".`,
    runFinished: (id: string, state: string) =>
      `Finished the run ${id}: ${state}. The result shows in Your turn for whoever set the routine.`,
    claudeAgentsFailed: 'claude agents --json did not give a list of sessions.',
    reconciled: (
      sent: number,
      created: number,
      changed: number,
      unchanged: number,
      skipped: number,
    ) =>
      `Sent ${sent} sessions: ${created} new, ${changed} changed, ${unchanged} as they were.${
        skipped > 0
          ? ` ${skipped} ${skipped === 1 ? 'was' : 'were'} skipped, because the agent already has the most open sessions it may have.`
          : ''
      }`,
    exportUsage: 'Use "turnkeel export events".',
    exportOnServer:
      'Only a person can export the event log. On a server, download it in the web app under Activity, Export.',
    exportOpened: 'The export is opening in the browser, where the local session downloads it.',
    exportOpen: (url: string) =>
      `Open this address in the browser that holds the local session: ${url}`,
  },
} as const;
