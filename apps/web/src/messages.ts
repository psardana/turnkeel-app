import type {
  AppMetricGroup,
  CostGroup,
  ByHandGroup,
  ConnectorScheduleValue,
  GateCheck,
  GatePassValue,
  ListingStore,
  AgentKind,
  AssistantFeature,
  AgentScope,
  OptInScope,
  StandardPreset,
  TokenPreset,
  DecisionStatus,
  decisionSourceKinds,
  GateState,
  InboxSource,
  InboxStatus,
  ReleaseItemKind,
  ReleaseStatus,
  SessionState,
  BoardGroupName,
  CardColumn,
  CardPriority,
  EventArea,
  EventVia,
  PostStatus,
  LaunchTemplate,
  ProjectKind,
  Role,
  StartStepId,
  TabId,
  ViewId,
  ConnectorReason,
  TurnKind,
  RoutineEvent,
  RoutineRunState,
} from '@turnkeel/protocol';

/** `a`, `a and b`, `a, b and c`. */
export function listOf(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} and ${items.at(-1) ?? ''}`;
}

const agentKindNames: Record<AgentKind, string> = {
  'claude-code': 'Claude Code',
  codex: 'Codex',
  cursor: 'Cursor',
  script: 'Script',
  other: 'Other',
};

const sessionStateNames: Record<SessionState, string> = {
  working: 'Working',
  needs_you: 'Needs you',
  idle: 'Idle',
  done: 'Finished',
  failed: 'Failed',
  stale: 'Not heard from',
  dismissed: 'Dismissed',
};

/** What each scope lets a token do, in a few words. */
const scopeNotes: Record<AgentScope, string> = {
  'cards:read': 'Read cards and status lines',
  'cards:write':
    'Create and move cards, add status lines, plan cards and their checklists, put cards into epics and propose epics',
  'planning:write': 'Make and change milestones and labels',
  'epics:write': 'Make and change epics',
  'testing:read': 'Read builds, steps and feedback',
  'testing:post': 'Post builds and their steps',
  'testing:reply': 'Reply under steps',
  'assets:read': 'Read assets and reviews',
  'assets:propose': 'Propose assets',
  'posts:read': 'Read posts',
  'posts:write': 'Write posts',
  'gates:read': 'Read gates and listings',
  'gates:check': "Record the result of a gate's check",
  'gates:sync': 'Send gate files with turnkeel sync',
  'decisions:read': 'Read decisions',
  'decisions:propose': 'Propose decisions',
  'decisions:decide': "Accept, reject or park decisions on a named person's word",
  'releases:read': 'Read releases',
  'releases:write': 'Write releases',
  'inbox:read': 'Read the inbox',
  'inbox:write': 'Add inbox items',
  'signals:write': 'Report measured costs, revenue and usage to Money',
  'money:read': 'Read money',
  'docs:read': 'Read docs',
  'docs:sync': 'Sync docs',
  'links:write': 'Add links',
  'sessions:write': 'Report its sessions, as the Claude Code hooks do',
  'routines:run': 'See, start and finish the runs of its own routines',
  'cards:archive': "Archive cards on a named person's word",
  'inbox:triage': "Make a card of an inbox item, or archive it, on a named person's word",
  'testing:mark': "Mark steps done and write notes on a named tester's word",
  'money:write': "Enter cost lines, receipts, price plans and rates on a named person's word",
  'assets:decide': "Approve assets, ask for changes and write notes on a named person's word",
  'posts:approve': "Approve or skip posts on a named person's word",
  'gates:pass':
    "Pass gates, confirm changes from the repository and tick listing rows on a named person's word",
  'releases:publish': "Publish or unpublish releases on a named person's word",
  'posts:send': "Send a post now, on a named person's word, if a person approved it",
  'spend:commit': "Commit spend up to a monthly cap on a named person's word",
};

/** The plain warning under each opt-in scope's switch. */
const onWordWarnings: Record<OptInScope, string> = {
  'decisions:decide':
    "The agent can accept, reject or park decisions when a person who may decide tells it to. The decision says it was set by the agent on that person's word.",
  'cards:archive':
    'The agent can archive cards when a person who may archive tells it to. An archived card leaves the Board; the card says who archived it and on whose word.',
  'inbox:triage':
    'The agent can make a card of an inbox item, or archive it, when a person who may sort the inbox tells it to.',
  'testing:mark':
    "The agent can mark steps done and write notes for a tester when that tester tells it to. The mark shows as the agent's on the tester's word, never as the tester's own.",
  'money:write':
    'The agent can enter and change cost lines, receipts, price plans and rates when an Owner or Admin tells it to. It changes the figures in Money.',
  'assets:decide':
    'The agent can approve assets or ask for changes when a person who may decide assets tells it to. An approved asset can then be posted.',
  'posts:approve':
    'The agent can approve or skip posts when a person who may approve tells it to. An approved post goes out at its time without anyone pressing anything else.',
  'gates:pass':
    'The agent can pass or fail gates that a person must pass, confirm a change from the repository and tick listing rows when a person who may tells it to. It can move a launch forward.',
  'releases:publish':
    'The agent can publish or unpublish a release when an Owner or Admin tells it to. A published release is on the public page.',
  'posts:send':
    'The agent can send now, through the outbound webhook, a post a person approved themselves, when a person who may send tells it to. Never a post an agent approved. A sent post cannot be taken back.',
  'spend:commit':
    'The agent can commit money when an Owner or Admin tells it to, up to the monthly cap you set. Turnkeel refuses a spend over the cap and shows it to Owners.',
};

const roleNames: Record<Role, string> = {
  owner: 'Owner',
  admin: 'Admin',
  member: 'Member',
  reviewer: 'Reviewer',
  tester: 'Tester',
  viewer: 'Viewer',
};

const roleNotes: Record<Role, string> = {
  owner: 'Everything, and the only role that can delete or hand over the workspace.',
  admin: 'Members, projects and settings. Cannot change an Owner.',
  member: 'Works in every project.',
  reviewer: 'Approves or rejects, and reads everything.',
  tester: 'Sees only Testing, in one project.',
  viewer: 'Reads everything and changes nothing.',
};

/** The names of the six tabs and of every view. */
const tabNameOf = {
  turn: 'Your turn',
  board: 'Board',
  ship: 'Ship',
  marketing: 'Marketing',
  launch: 'Launch',
  testing: 'Testing',
  releases: 'Releases',
  listings: 'Store listings',
  assets: 'Assets',
  posts: 'Posts',
  analytics: 'Analytics',
  money: 'Money',
  inbox: 'Inbox',
  decisions: 'Decisions',
  docs: 'Docs',
  links: 'Links',
} as const satisfies Record<TabId | ViewId, string>;

const kindNames: Record<ProjectKind, string> = {
  app: 'App',
  web: 'Website',
  extension: 'Extension',
  library: 'Library',
  other: 'Other',
};

const viaNames: Record<EventVia, string> = {
  web: 'Web app',
  rest: 'REST',
  mcp: 'MCP',
  cli: 'CLI',
  hook: 'Hook',
  connector: 'Connector',
  job: 'Job',
};

const areaNames: Record<EventArea, string> = {
  workspace: 'Workspace and projects',
  people: 'People',
  agents: 'Agents and tokens',
  board: 'Board',
  launch: 'Launch',
  testing: 'Testing',
  review: 'Marketing',
  decisions: 'Decisions',
  releases: 'Releases',
  inbox: 'Inbox',
  money: 'Money',
  docs: 'Docs and links',
  sessions: 'Agent sessions',
  files: 'Files',
  connectors: 'Connectors',
  assistant: 'The assistant',
  planning: 'Planning',
  routines: 'Routines',
  import: 'Import',
};

/** How a call of the assistant ended, after "asked the assistant to catch up". */
function assistantOutcome(outcome: string | null): string {
  const how: Record<string, string> = {
    stopped: 'and stopped it',
    refused: 'and the provider refused it',
    timed_out: 'and it took too long',
    interrupted: 'and a stopped server cut it short',
  };
  return outcome === null ? '' : (how[outcome] ?? '');
}

/** The fields of the assistant's settings, as Activity names them. */
const assistantFieldNames: Record<string, string> = {
  source: 'provider source',
  provider: 'provider',
  baseUrl: 'base URL',
  model: 'model',
  dailyCap: 'daily cap',
  onForHost: 'on or off',
  apiKey: 'key',
};

/** How the Activity view names a field that changed. A field that is not here shows by its own name. */
const fieldNames: Record<string, string> = {
  name: 'name',
  slug: 'address',
  key: 'key',
  kind: 'kind',
  launchDate: 'launch date',
  locales: 'languages',
  repoUrl: 'repository address',
  shipsTo: 'stores',
  changelogPublic: 'public changelog',
  baseCurrency: 'base currency',
  ownerUserId: 'owner',
  // Gates, asset groups and decisions.
  title: 'title',
  body: 'text',
  pass: 'how it passes',
  check: 'check',
  due: 'due date',
  area: 'area',
  order: 'order',
  waitsOnKind: 'who it waits on',
  waitsOnId: 'who it waits on',
  byHand: 'by hand',
  where: 'where',
  link: 'link',
  sourceFile: 'source file',
  heldChange: 'change from the repository',
  droppedHeldChange: 'change from the repository',
  intro: 'introduction',
  hidden: 'visibility',
  words: 'words',
  context: 'context',
  source: 'source',
  tags: 'tags',
  decidedBy: 'who decided',
  decidedOn: 'date decided',
  // Releases.
  version: 'version',
  changelog: 'changelog',
  notes: 'store notes',
  stores: 'store lanes',
  releasedOn: 'release date',
  rolloutPercent: 'rollout',
  items: 'items',
  // Tabs, the time zone and planning.
  tabsOff: 'tabs',
  timeZone: 'time zone',
  planning: 'planning features',
};

const gateStateNames: Record<GateState, string> = {
  open: 'Open',
  passed: 'Passed',
  failed: 'Failed',
  na: 'Not applicable',
};

/** What an item is called in an Activity line: with its name as the link, or without one. */
const itemNouns = {
  session: { named: 'the session', unnamed: 'a session' },
  gate: { named: 'the gate', unnamed: 'a gate' },
  build: { named: 'the build', unnamed: 'a build' },
  asset: { named: 'the asset', unnamed: 'an asset' },
  asset_group: { named: 'the asset group', unnamed: 'an asset group' },
  post: { named: 'the post', unnamed: 'a post' },
  decision: { named: 'the decision', unnamed: 'a decision' },
  file: { named: 'the file', unnamed: 'a file' },
  listing: { named: 'the listing', unnamed: 'a listing' },
  install: { named: 'the connection', unnamed: 'a connection' },
  release: { named: 'the release', unnamed: 'a release' },
  inbox: { named: 'the inbox item', unnamed: 'an inbox item' },
} as const;

/** How a gate passes, in words. */
const passNames: Record<GatePassValue, string> = {
  human: 'A person passes it',
  agent: "An agent's check passes it",
  check: 'A connector check passes it',
};

/** Who would pass a gate after a change from the repository, as the subject of a sentence. */
const heldPassNames: Record<GatePassValue, string> = {
  human: 'A person',
  agent: "An agent's check",
  check: 'A connector check',
};

/** "A person passes it" becomes "a person passes it", inside a sentence. */
const lowerFirst = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

/** The stores and profiles of a listing. */
const storeNames: Record<ListingStore, string> = {
  appstore: 'App Store',
  play: 'Google Play',
  chrome: 'Chrome Web Store',
  firefox: 'Firefox Add-ons',
  social: 'Social',
  other: 'Other',
};

const byHandGroupNames: Record<ByHandGroup, string> = {
  now: 'Do now',
  date: 'On a date',
  waiting: 'Waiting on someone else',
};

const scheduleNames: Record<ConnectorScheduleValue, string> = {
  hourly: 'Every hour',
  daily: 'Every day',
  none: 'Not on a schedule',
};

/** "4 min ago", "3 h ago", "2 days ago": how long ago something ran. */
function agoWords(minutes: number): string {
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} h ago`;
  const days = Math.floor(minutes / 1440);
  return days === 1 ? '1 day ago' : `${days} days ago`;
}

const columnNames: Record<CardColumn, string> = {
  todo: 'To do',
  doing: 'In progress',
  done: 'Done',
};

const priorityNames: Record<CardPriority, string> = { high: 'High', normal: 'Normal', low: 'Low' };

/** The kind labels of Your turn, in the order Your turn lists them. */
const lineKindNames: Record<TurnKind, string> = {
  card: 'Card',
  session: 'Session',
  steps: 'Steps',
  asset: 'Asset',
  post: 'Post',
  gate: 'Gate',
  listing: 'Listing',
  decision: 'Decision',
  inbox: 'Inbox',
  spend: 'Spend',
  renewal: 'Renewal',
  receipt: 'Receipt',
  routine: 'Routine',
  release: 'Release',
  epic: 'Epic',
};

/** Where Open in takes a line, by the line's `tab`. */
const tabNames: Record<string, string> = {
  board: 'Board',
  agents: 'Agent sessions',
  launch: 'Launch',
  listing: 'Store listings',
  testing: 'Testing',
  review: 'Marketing',
  decisions: 'Decisions',
  releases: 'Releases',
  inbox: 'Inbox',
  money: 'Money',
  routines: 'Routines',
  epics: 'Epics',
};

const groupNames: Record<BoardGroupName, string> = {
  your_turn: 'Your turn',
  team: 'Team',
  agents: 'Agents',
  waiting: 'Waiting on someone else',
  unassigned: 'Unassigned',
};

/** What a capability lets someone do, for "Anyone who may …". */
const capabilityWords: Record<string, string> = {
  'asset.decide': 'decide assets',
  'post.approve': 'approve posts',
  'post.send': 'post by hand or send posts',
  'decision.decide': 'accept or reject decisions',
  'inbox.triage': 'sort the inbox',
  'gate.confirm_change': 'confirm a gate change',
  'listing.mark': 'tick store listing rows',
  'money.write': 'keep renewals and confirm receipts',
  'epic.accept': 'accept or drop epics',
};

const decisionStatusNames: Record<DecisionStatus, string> = {
  proposed: 'Proposed',
  accepted: 'Accepted',
  rejected: 'Rejected',
  parked: 'Parked',
  done: 'Done',
};

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

const fields = (names: readonly string[]) =>
  listOf([...new Set(names.map((name) => fieldNames[name] ?? name))]) || 'settings';

/** What each template of `turnkeel init` writes, for Get started. */
const templateWhat: Record<LaunchTemplate, string> = {
  'app-launch': 'Writes gates, listings and docs for the App Store and Google Play.',
  'saas-launch': 'Writes gates, listings and docs for a web launch.',
  'browser-extension':
    'Writes gates, listings and docs for the Chrome Web Store and Firefox Add-ons.',
};

/**
 * Every string the web app shows. English only; all strings go through here
 * (plain sentences, no numbers that were not measured).
 */
export const messages = {
  appName: 'Turnkeel',

  common: {
    save: 'Save',
    cancel: 'Cancel',
    close: 'Close',
    retry: 'Retry',
    loading: 'Loading',
    edit: 'Edit',
    remove: 'Remove',
    back: 'Back',
    saved: 'Saved.',
    optional: 'optional',
    none: 'None',
    you: 'you',
    skipToContent: 'Skip to the content',
    messagesRegion: 'Messages',
  },

  /** The names of holder marks. */
  holder: {
    you: 'You',
    system: 'System',
    unassigned: 'Unassigned',
    blocked: 'Blocked',
    blockedBy: 'Blocked by',
    until: (date: string) => `Until ${date}`,
    done: (date: string) => `Done ${date}`,
    anyone: (action: string) => `Anyone who may ${capabilityWords[action] ?? action}`,
    someone: 'Someone',
    aParty: 'A party',
    anAgent: 'An agent',
  },

  roles: {
    name: (role: Role) => roleNames[role],
    note: (role: Role) => roleNotes[role],
    projectOnly: 'Project roles only',
  },

  errors: {
    network: 'The server did not answer. Check that it is running and that you are connected.',
    unexpected: 'Something went wrong in the app.',
    badResponse: 'The server sent an answer this version of the app cannot read. Reload the page.',
    status: (status: number) =>
      `The server could not do this (error ${status}). Try again, or look at the server's log.`,
    notFoundTitle: 'There is nothing at this address',
    notFoundBody: 'The page does not exist, or it is not yours to open.',
    goHome: 'Go to the start page',
    forbiddenTitle: 'Your role cannot open this',
    loadFailed: (what: string) => `${what} could not be loaded.`,
    /** Followed by the request id, in mono. */
    requestId: 'Request',
    rolledBack: (reason: string) => `The change was not saved and has been undone. ${reason}`,
    pageCrashed: 'This page stopped working.',
    thisPage: 'This page',
    reload: 'Reload',
  },

  validation: {
    required: 'This is needed.',
    nameLength: 'Use 1 to 80 characters.',
    slug: 'Use 2 to 40 lower-case letters, digits and single hyphens.',
    handle: 'Use 2 to 32 lower-case letters, digits and single hyphens.',
    key: 'Use 2 to 6 letters.',
    email: 'This is not an email address.',
    locales: 'Use language tags such as en or pt-BR, with commas between them.',
    date: 'This is not a date.',
  },

  dates: {
    today: 'Today',
    yesterday: 'Yesterday',
  },

  theme: {
    label: 'Theme',
    light: 'Light',
    dark: 'Dark',
    system: 'System',
  },

  nav: {
    /** The bottom bar on a phone. */
    label: 'Main',
    /** The tab bar at the top. */
    tabBarLabel: 'Project',
    more: 'More',
    /** A tab's name with its count in words. */
    withCount: (label: string, count: number) =>
      count > 0 ? `${label}, ${count} waiting on you` : label,
    demoData: 'Demo data',
    activity: 'Activity',
    yourTurn: 'Your turn',
    board: 'Board',
    ship: 'Ship',
    marketing: 'Marketing',
    testing: 'Testing',
    launch: 'Launch',
    storeListings: 'Store listings',
    assets: 'Assets',
    posts: 'Posts',
    analytics: 'Analytics',
    reference: 'Reference',
    decisions: 'Decisions',
    releases: 'Releases',
    inbox: 'Inbox',
    money: 'Money',
    docs: 'Docs',
    links: 'Links',
    connectors: 'Connectors',
    agentsAndTokens: 'Agents and tokens',
    sessions: 'Agent sessions',
    /** The bar of sections of Ship, Marketing or Reference. */
    sectionsLabel: (tab: string) => `${tab} sections`,
    assistant: 'Assistant',
    settings: 'Settings',
    projects: 'Projects',
    members: 'Members',
    general: 'General',
    settingsLabel: 'Settings sections',
    workspaceMenu: (name: string) => `Workspace ${name}`,
    workspaces: 'Workspaces',
    newWorkspace: 'New workspace',
    /** The home page across every workspace. */
    home: 'Home',
    removeDemo: 'Remove demo data',
    removeDemoTitle: 'Remove the demo data?',
    removeDemoBody:
      'The demo workspace disappears and cannot be opened again. Its data stays in the local database but is never shown; for none at all, start with an empty data folder. Then Turnkeel asks what you are shipping.',
    removeDemoConfirm: 'Remove demo data',
    accountMenu: 'Account',
    accountSettings: 'Account settings',
    signOut: 'Sign out',
    localOwner: 'Local mode. No accounts.',
  },

  /** The home page across every workspace and product. */
  home: {
    title: 'Home',
    intro: 'What waits on you, and how each product does this month, in every workspace.',
    what: 'the home page',
    noWorkspacesTitle: 'You are in no workspace yet',
    noWorkspacesBody: 'Make one, or ask for an invitation to a workspace.',
    makeWorkspace: 'Make a workspace',
    /** The count of a workspace or a project, the number beside Your turn there. */
    waiting: (count: number) =>
      count === 0
        ? 'Nothing waits on you'
        : count === 1
          ? '1 thing waits on you'
          : `${count} things wait on you`,
    /** A project's count takes in the lines of the whole workspace, as Your turn does. */
    ofWorkspace: (count: number) =>
      count === 1
        ? '1 of them is for the whole workspace'
        : `${count} of them are for the whole workspace`,
    allProjects: 'Across all projects',
    workspaceLines: 'For the whole workspace',
    more: (count: number) => (count === 1 ? '1 more in Your turn' : `${count} more in Your turn`),
    noProjectsTitle: 'No projects yet',
    noProjectsBody: 'This workspace has no project you can open. Open the workspace to make one.',
    noProjectsReadBody: 'This workspace has no project you can open yet.',
    /** Money of a project this month, as Money's front page says it. */
    money: (month: string) => `Money in ${month}, projected`,
    openMoney: 'Open Money',
    openMoneyOf: (project: string) => `Open Money of ${project}`,
    moneyOff: 'Money is turned off in this workspace.',
    /** How long a line has waited: "just now", "4 min", "2 days". */
    waited: (minutes: number) => agoWords(minutes),
  },

  projectSwitcher: {
    label: 'Project',
    button: (name: string) => `Switch project, now ${name}`,
    all: 'All projects',
    none: 'No projects yet',
    newProject: 'New project',
    manage: 'Manage projects',
  },

  signIn: {
    title: 'Sign in to Turnkeel',
    emailLabel: 'Email address',
    sendLink: 'Send a sign-in link',
    linkSentTitle: 'Check your mail',
    linkSent: (email: string) =>
      `If ${email} can sign in, a link is on its way. It works once, for 10 minutes.`,
    mailNotConfigured: 'Mail is not configured. The link is in the server log.',
    useOtherAddress: 'Use another address',
    or: 'or',
    github: 'Continue with GitHub',
    google: 'Continue with Google',
    githubName: 'GitHub',
    googleName: 'Google',
    passkey: 'Sign in with a passkey',
    passkeyFailed: 'The passkey sign-in did not finish.',
    invitationOnly: 'This server takes new accounts by invitation only.',
    linkInvalid: 'This sign-in link was already used or has expired. Ask for a new one.',
    failed: 'The sign-in did not finish. Try again.',
    tooMany: 'Too many sign-in requests came from this network. Wait a minute, then try again.',
    openSignup: 'Anyone who can reach this server can create an account.',
    localTitle: 'This install runs in local mode',
    localBody:
      'Local mode has no accounts or passwords: a browser gets in with a one-time address. Press Enter in the terminal where turnkeel runs to get one, and open it here. An address works once. If turnkeel was started without a terminal, start it again.',
    localRetry: 'I opened it. Try again',
  },

  welcome: {
    /** The first run's one question. */
    title: 'What are you shipping?',
    intro:
      'Name your first product and say what it is. Turnkeel makes your workspace and a project for this product. Add your other products as projects later.',
    firstIntro:
      'You are the first person on this server, so you become the Owner of its first workspace.',
    productLabel: 'Name',
    productHint: 'The name of the product, such as Field Notes.',
    nameLabel: 'Workspace name',
    nameHint: 'Your company, or your own name. It holds all your products.',
    slugLabel: 'Address',
    slugHint: 'Part of every link to this workspace.',
    keyLabel: 'Card key',
    keyHint: '2 to 6 letters. Card numbers start with it, such as FN-12.',
    handleLabel: 'Your handle',
    handleHint: 'How people and agents name you here, written @handle.',
    yourNameLabel: 'Your name',
    kindLabel: 'What it is',
    /** Which tabs start off for the kind chosen. */
    kindHint: (off: readonly ViewId[]) =>
      off.length === 0
        ? 'Every tab starts on. Settings, Tabs turns off the ones you do not use.'
        : `${listOf(viewNames(off))} start off. Settings, Tabs turns them on.`,
    more: 'More',
    create: 'Create workspace',
    /** "Look at the demo first": local mode, while the install has no workspace. */
    demoTitle: 'Not ready to name it?',
    demoBody:
      'The demo is an invented app with invented people, with something in every tab. Remove demo data, in the workspace menu, brings you back here.',
    demo: 'Look at the demo first',
    demoFailed: (reason: string) => `The demo could not be loaded: ${reason}`,
    noneTitle: 'You are not in a workspace on this server',
    noneBody:
      'Accounts here join through an invitation. Ask an Owner or Admin of a workspace to invite the address you signed in with.',
    signedInAs: (email: string) => `You are signed in as ${email}.`,
    newTitle: 'New workspace',
  },

  invitation: {
    title: 'Invitation',
    toWorkspace: (input: { inviter: string; workspace: string; role: Role }) =>
      `${input.inviter} invited you to the workspace ${input.workspace} as ${roleNames[input.role]}.`,
    toProject: (input: { inviter: string; workspace: string; project: string; role: Role }) =>
      `${input.inviter} invited you to the project ${input.project} in the workspace ${input.workspace} as ${roleNames[input.role]}.`,
    sentTo: (email: string) => `The invitation was sent to ${email}. Sign in with that address.`,
    expires: (when: string) => `It works once, until ${when}.`,
    accept: 'Accept the invitation',
    wrongAccount: (input: { signedIn: string; invited: string }) =>
      `You are signed in as ${input.signedIn}, and the invitation is for ${input.invited}. Sign out, then sign in with the invited address.`,
    invalidTitle: 'This invitation cannot be used',
    invalidBody:
      'It was already used, was revoked or has expired, or the link is incomplete. Ask whoever invited you for a new one.',
    missingToken: 'The link has no invitation in it.',
    localMode: 'This install runs in local mode, which has no sign-in and no invitations.',
    joined: (workspace: string) => `You joined ${workspace}.`,
  },

  workspace: {
    settingsTitle: 'Workspace settings',
    settingsIntro: 'The name and the address of this workspace.',
    nameLabel: 'Name',
    slugLabel: 'Address',
    slugHint: 'Part of every link to this workspace. Changing it breaks links people saved.',
    readOnly: 'Only an Owner or Admin can change these.',
    signInTitle: 'Sign-in',
    providersUnverified: (providers: string[]) => {
      const names = providers.join(' and ');
      return `Sign-in with ${names} is turned on for this server. It is built and has not been run against ${names} yet, so it is unverified. Sign-in by link is the tested way in.`;
    },
    nothingHereTitle: 'Nothing to show yet',
    testerBody:
      'Your role here is Tester, and a Tester sees only Testing, in the projects they are asked to test.',
    noAccessBody: 'Your role has no tab to show here. Ask an Owner or Admin for another role.',
  },

  projects: {
    title: 'Projects',
    intro:
      'A project is one product: an app, a website, an extension or a library. Make one for each product you run.',
    new: 'New project',
    newTitle: 'New project',
    editTitle: (name: string) => `Project ${name}`,
    emptyTitle: 'No projects yet',
    emptyBody: 'Create the first project to give its work a place.',
    emptyBodyReadOnly: 'An Owner or Admin creates projects. None exists yet.',
    showArchived: 'Show archived projects',
    archivedBadge: 'Archived',
    columns: {
      name: 'Name',
      key: 'Key',
      kind: 'Kind',
      locales: 'Languages',
      launchDate: 'Launch date',
    },
    noLaunchDate: 'Not set',
    nameLabel: 'Name',
    keyLabel: 'Key',
    keyHint: '2 to 6 letters. Card numbers start with it, such as APP-12.',
    slugLabel: 'Address',
    slugHint: 'Part of every link to this project.',
    kindLabel: 'Kind',
    kind: (kind: ProjectKind) => kindNames[kind],
    /** Where an app ships. */
    shipsLabel: 'Where it ships',
    shipsHint: 'Get started suggests the store connectors and the launch files that fit.',
    ships: {
      unsaid: 'Not decided yet',
      appstore: 'App Store',
      play: 'Google Play',
      both: 'App Store and Google Play',
      web: 'The web',
    },
    localesLabel: 'Languages',
    localesHint: 'Language tags with commas between them, such as en, de, pt-BR.',
    launchDateLabel: 'Launch date',
    launchFollows: (milestone: string | null) =>
      `${milestone === null ? 'Follows the launch milestone' : `Follows the milestone ${milestone}`}. A new date moves the milestone; clearing the date unlinks it, and the milestone stays.`,
    create: 'Create project',
    created: (name: string) => `Created the project ${name}.`,
    archive: 'Archive project',
    archiveTitle: (name: string) => `Archive ${name}?`,
    archiveBody:
      'An archived project is read-only and leaves the project switcher. Its data and events are kept. A project cannot be deleted, and archiving cannot be undone here.',
    archived: (name: string) => `Archived the project ${name}.`,
    archivedNotice: (when: string) => `This project was archived on ${when} and is read-only.`,
    readOnly: 'Only an Owner or Admin can change a project.',
    changelogPublicLabel: 'Public changelog',
    changelogPublicHint: (path: string) =>
      `When it is on, the releases an Owner or Admin publishes are shown at ${path}, with an Atom feed, to anyone and without sign-in. Only the published text, version and date are shown. It is off until someone turns it on.`,
    changelogPublicOn: 'On',
    changelogPublicOff: 'Off',
    backToList: 'All projects',
    what: 'The projects',
  },

  members: {
    title: 'Members',
    intro: 'Everyone who holds a role in this workspace or in one of its projects.',
    what: 'The members',
    columns: { person: 'Person', handle: 'Handle', role: 'Role', projects: 'Project roles' },
    roleLabel: (name: string) => `Role of ${name}`,
    noHandle: 'No handle',
    projectRole: (input: { project: string; role: Role }) =>
      `${roleNames[input.role]} in ${input.project}`,
    remove: 'Remove',
    removeLabel: (name: string) => `Remove ${name}`,
    removeTitle: (name: string) => `Remove ${name}?`,
    removeBody:
      'This takes away their role in the workspace and in every project of it. Their account stays, and what they did stays in the event log.',
    removed: (name: string) => `Removed ${name}.`,
    roleChanged: (input: { name: string; role: Role }) =>
      `${input.name} is now ${roleNames[input.role]}.`,
    invite: 'Invite',
    inviteTitle: 'Invite someone',
    inviteIntro: 'They get a link by mail. It works once, for 7 days, for that address only.',
    emailLabel: 'Email address',
    roleFieldLabel: 'Role',
    scopeLabel: 'Access to',
    wholeWorkspace: 'The whole workspace',
    scopeProject: (name: string) => `Only the project ${name}`,
    send: 'Send invitation',
    mailSent: (email: string) => `Invitation sent to ${email}.`,
    mailLogged: (email: string) =>
      `Invitation for ${email} created. Mail is not configured. The link is in the server log.`,
    mailFailed: (email: string) =>
      `The invitation for ${email} exists, but the mail could not be sent. Check the mail settings of the server, then invite again to send a new link.`,
    mailNotConfigured: 'Mail is not configured. The link is in the server log.',
    localMode:
      'Local mode has no sign-in, so nobody can be invited. To work with others, run a server with sign-in. To take this local install there, stop Turnkeel and run turnkeel owner claim --email <your address> first.',
    pendingTitle: 'Pending invitations',
    pendingWhat: 'The invitations',
    pendingEmpty: 'No invitation is waiting to be accepted.',
    pendingColumns: { email: 'Sent to', role: 'Role', expires: 'Works until' },
    pendingScope: (project: string | null) => (project === null ? 'Workspace' : project),
    revoke: 'Revoke',
    revokeLabel: (email: string) => `Revoke the invitation for ${email}`,
    revokeTitle: (email: string) => `Revoke the invitation for ${email}?`,
    revokeBody: 'The link in their mail stops working.',
    revoked: (email: string) => `Revoked the invitation for ${email}.`,
    onlyYou: 'You are the only person here.',
    projectRoles: 'Project roles',
    projectRolesLabel: (name: string) => `Project roles of ${name}`,
    projectRolesTitle: (name: string) => `Project roles of ${name}`,
    projectRolesIntro:
      'A role in a project replaces the workspace role in that project. An Owner stays Owner everywhere.',
    projectField: 'Project',
    projectRoleField: 'Role in this project',
    noProjectRole: 'No role of its own',
    noProjectRoleNote: 'The workspace role holds here, if they have one.',
    projectRoleSaved: (input: { name: string; project: string; role: Role }) =>
      `${input.name} is now ${roleNames[input.role]} in ${input.project}.`,
    projectRoleRemoved: (input: { name: string; project: string }) =>
      `${input.name} no longer has a role of their own in ${input.project}.`,
  },

  account: {
    title: 'Account',
    intro: 'Your account on this server.',
    nameLabel: 'Display name',
    nameHint: 'Shown next to what you do.',
    emailLabel: 'Email address',
    localNote:
      'This install runs in local mode, which has no sign-in. The name and passkeys belong to sign-in, so only your handle can be changed here.',
    handlesTitle: 'Handles',
    handlesIntro: 'How people and agents name you in each workspace, written @handle.',
    handleLabel: (workspace: string) => `Handle in ${workspace}`,
    noHandles: 'You hold only project roles, so you have no handle.',
    passkeysTitle: 'Passkeys',
    passkeysIntro:
      'A passkey signs you in with your device instead of a link by mail. Add one here after you have signed in another way.',
    passkeysWhat: 'Your passkeys',
    noPasskeys: 'You have no passkey yet.',
    passkeyNameLabel: 'Name for the new passkey',
    passkeyNameHint: 'Such as the device it is on.',
    addPasskey: 'Add a passkey',
    adding: 'Waiting for your device',
    passkeyAdded: 'Passkey added.',
    passkeyFailed: 'The passkey was not added.',
    passkeyUnnamed: 'Passkey',
    passkeyAddedOn: (when: string) => `Added ${when}`,
    removePasskeyLabel: (name: string) => `Remove the passkey ${name}`,
    removePasskeyTitle: (name: string) => `Remove the passkey ${name}?`,
    removePasskeyBody: 'You can no longer sign in with it. You can add it again later.',
    passkeyRemoved: 'Passkey removed.',
    passkeysUnsupported: 'This browser does not support passkeys.',
  },

  activity: {
    // Routines: "made the routine Weekly post", "finished a run of …".
    routines: {
      changed: (change: string | null) =>
        change === 'created'
          ? 'made the routine'
          : change === 'removed'
            ? 'removed the routine'
            : change === 'paused'
              ? 'paused the routine'
              : change === 'resumed'
                ? 'resumed the routine'
                : change === 'blocked'
                  ? 'cancelled the waiting runs of the routine'
                  : change === 'ended'
                    ? 'ended the one-time routine'
                    : 'changed the routine',
      run: (type: string, failed: boolean) =>
        type === 'routine_run.created'
          ? 'made a run of the routine'
          : type === 'routine_run.started'
            ? 'started a run of the routine'
            : type === 'routine_run.finished'
              ? failed
                ? 'said a run failed, of the routine'
                : 'finished a run of the routine'
              : type === 'routine_run.missed'
                ? 'marked missed a run of the routine'
                : 'marked seen a run of the routine',
      aRoutine: 'a routine',
    },
    /** The tabs of before the six tabs that events written then still name. */
    oldTabNames: { review: 'Review', agents: 'Agents' } as Record<string, string>,
    title: 'Activity',
    intro: 'What happened in this workspace, newest first.',
    what: 'The activity',
    export: 'Export',
    exportHint: 'Download the whole event log as NDJSON',
    filtersLabel: 'Filters',
    filtersToggle: (active: number) => (active === 0 ? 'Filters' : `Filters (${active})`),
    filtersToggleLabel: (active: number) =>
      active === 0 ? 'Filters' : active === 1 ? 'Filters, 1 set' : `Filters, ${active} set`,
    newLines: (count: number) => (count === 1 ? '1 new line' : `${count} new lines`),
    channel: 'Channel',
    areaLabel: 'Area',
    allAreas: 'All areas',
    area: (area: EventArea) => areaNames[area],
    actorLabel: 'Who',
    anyone: 'Anyone',
    fromLabel: 'From',
    toLabel: 'To',
    clear: 'Clear filters',
    /** An `import.item`: which kind of row the importer wrote, by `data.object`. */
    imported: {
      verb: 'imported',
      after: 'from the project hub',
      noun: (object: string | null): string =>
        ({
          card: 'the card',
          status_line: 'a status line of',
          party: 'the party',
          agent: 'the agent',
          build: 'the build',
          feature: 'a feature of a build',
          step: 'a step of a build',
          step_note: 'a note on the step',
          step_mark: 'a done mark on the step',
          step_reply: 'a reply under the step',
          asset_group: 'the asset group',
          asset: 'the asset',
          asset_variant: 'a variant of an asset',
          asset_decision: 'a decision on an asset',
          asset_note: 'a note on an asset',
          post: 'the post',
          link_group: 'the link group',
          link: 'the link',
          cost_line: 'the cost line',
          file: 'the file',
        })[object ?? ''] ?? 'a row',
      featureMark: 'a done mark on the feature',
      /** A later run with `--repo` that changed a row an earlier run wrote. */
      changed: {
        files: { before: 'added the files of the post', after: 'from the checkout' },
        versions: {
          before: 'recorded again the versions of the imported decision on',
          after: 'with the files from the checkout',
        },
      },
    },
    emptyTitle: 'Nothing has happened yet',
    emptyBody:
      'A line appears here when someone creates or changes a project, invites a person or changes a setting.',
    emptyFilteredTitle: 'Nothing matches these filters',
    emptyFilteredBody: 'Widen the dates or clear a filter to see more.',
    older: 'Show older',
    end: 'This is where the log begins.',
    via: (via: EventVia) => viaNames[via],
    viaLabel: (via: EventVia) => `Through: ${viaNames[via]}`,
    agent: 'Agent',
    system: 'System',
    times: (count: number) => `${count} saves, shown as one line`,
    live: 'Live',
    liveHint: 'New lines appear by themselves.',
    paused: 'Not live',
    pausedHint: 'The live connection is down. The app is trying again.',
    needsProjectTitle: 'Pick a project',
    needsProjectBody: 'You hold roles in single projects, so Activity shows one project at a time.',
    someone: 'someone',
    aPerson: 'a person',
    /** An agent's action on a person's word: "on Sam's word". */
    onWordOf: (person: string) => `on ${possessive(person)} word`,
    theProject: 'the project',
    aProject: 'a project',
    anAgent: 'an agent',
    /** One function per event type: the words before the linked item, and the words after it. */
    event: {
      'workspace.created': () => ({ before: 'created the workspace', after: '' }),
      'workspace.updated': (changed: readonly string[]) => ({
        before: `changed the ${fields(changed)} of the workspace`,
        after: '',
      }),
      'workspace.transferred': (to: string) => ({
        before: 'handed the workspace',
        after: `over to ${to}`,
      }),
      'workspace.deleted': () => ({ before: 'deleted the workspace', after: '' }),
      'workspace.tabs_kept': (off: readonly string[]) => ({
        before: 'kept the tabs of the workspace',
        after: off.length === 0 ? 'with every tab on' : `with ${listOf([...off])} off`,
      }),
      'project.created': () => ({ before: 'created the project', after: '' }),
      'project.updated': (changed: readonly string[]) => ({
        before: `changed the ${fields(changed)} of the project`,
        after: '',
      }),
      'project.archived': () => ({ before: 'archived the project', after: '' }),
      'member.invited': (input: { role: Role | null; project: string | null }) => ({
        before: 'invited',
        after: [
          input.role === null ? '' : `as ${roleNames[input.role]}`,
          input.project === null ? '' : `to the project ${input.project}`,
        ]
          .filter(Boolean)
          .join(' '),
      }),
      'member.invite_revoked': (replaced: boolean) => ({
        before: replaced ? 'replaced the invitation for' : 'revoked the invitation for',
        after: '',
      }),
      'member.joined': (input: { self: boolean; role: Role | null; project: string | null }) => {
        const where = input.project === null ? 'the workspace' : `the project ${input.project}`;
        const as = input.role === null ? '' : ` as ${roleNames[input.role]}`;
        return input.self
          ? { before: `joined ${where}${as}`, after: '' }
          : { before: 'added', after: `to ${where}${as}` };
      },
      'member.role_changed': (input: {
        from: Role | null;
        to: Role | null;
        project: string | null;
      }) => ({
        before: 'changed the role of',
        after: [
          input.from === null || input.to === null
            ? ''
            : `from ${roleNames[input.from]} to ${roleNames[input.to]}`,
          input.project === null ? '' : `in the project ${input.project}`,
        ]
          .filter(Boolean)
          .join(' '),
      }),
      'member.handle_changed': (input: { from: string | null; to: string | null }) => ({
        before:
          input.from === null || input.to === null
            ? 'changed their handle'
            : `changed their handle from @${input.from} to @${input.to}`,
        after: '',
      }),
      'member.claimed': () => ({ before: 'gave a sign-in address to', after: '' }),
      'member.removed': (project: string | null) => ({
        before: 'removed',
        after: project === null ? 'from the workspace' : `from the project ${project}`,
      }),
      'agent.created': () => ({ before: 'added the agent', after: '' }),
      'agent.updated': (changed: readonly string[]) => ({
        before: `changed the ${fields(changed)} of the agent`,
        after: '',
      }),
      'agent.disabled': () => ({ before: 'disabled the agent', after: '' }),
      'token.created': (prefix: string | null) => ({
        before: 'made a token',
        after: prefix === null ? 'for the agent' : `(${prefix}…) for the agent`,
      }),
      'token.updated': (input: {
        prefix: string | null;
        on: readonly string[];
        off: readonly string[];
        /** The monthly cap of spend:commit after the change, formatted, when it changed. */
        spendCap?: string | null;
        /** The preset the token follows after the change, when it changed; null for Custom. */
        preset?: 'reporter' | 'builder' | null;
        /** The preset whose new scopes the system gave the token at a start. */
        follows?: 'reporter' | 'builder' | null;
      }) => {
        const presetName = (preset: 'reporter' | 'builder') =>
          preset === 'reporter' ? 'Reporter' : 'Builder';
        const on = input.on.length > 0 ? `turned on ${input.on.join(', ')}` : '';
        return {
          before:
            [
              on,
              input.off.length > 0 ? `turned off ${input.off.join(', ')}` : '',
              input.spendCap ? `set the monthly spending cap to ${input.spendCap}` : '',
              input.preset === undefined
                ? ''
                : input.preset === null
                  ? 'made the scopes custom'
                  : `chose the preset ${presetName(input.preset)}`,
            ]
              .filter(Boolean)
              .join(' and ') || 'changed the scopes that act on your word',
          after: [
            input.prefix === null ? 'on a token of the agent' : `on the token ${input.prefix}…`,
            input.follows ? `, which follows ${presetName(input.follows)}` : '',
          ].join(''),
        };
      },
      'token.revoked': (input: { prefix: string | null; reason: string | null }) => ({
        before: 'revoked a token',
        after: [
          input.prefix === null ? 'of the agent' : `(${input.prefix}…) of the agent`,
          input.reason === 'member_removed'
            ? 'because the person who made it left the workspace'
            : input.reason === 'role_changed'
              ? 'because the person who made it no longer manages agents'
              : input.reason === 'demo_removed'
                ? 'because the demo data was removed'
                : '',
        ]
          .filter(Boolean)
          .join(', '),
      }),
      'access.denied': (input: {
        action: string | null;
        rule: string | null;
        repeats: number;
      }) => ({
        // The rule stays in the event's data and the export, not in the line (COPY-PASS I2).
        before: `was refused: ${input.action ?? 'an action'}`,
        after:
          input.repeats <= 0
            ? ''
            : `and ${input.repeats} more ${input.repeats === 1 ? 'time' : 'times'} since the line before`,
      }),
    },
    card: {
      created: 'created the card',
      updated: 'changed the card',
      moved: 'moved the card',
      statusAdded: 'added a status line to the card',
      statusAddedDrafted: 'added a status line, drafted by the assistant, to the card',
      archived: 'archived the card',
      aCard: 'a card',
      partyRenamed: (from: string | null, to: string | null) =>
        from === null || to === null ? 'renamed a party' : `renamed the party ${from} to ${to}`,
    },
    /** The assistant's events. Never the prompt, the answer or the key. */
    assistant: {
      /** Followed by the card's key as a link, then `calledAfter`. */
      called: 'asked the assistant to catch up on',
      calledAfter: (outcome: string | null) => assistantOutcome(outcome),
      calledNoCard: (outcome: string | null) => {
        const how = assistantOutcome(outcome);
        return `asked the assistant to catch up on a card${how === '' ? '' : ` ${how}`}`;
      },
      /** Summarise feedback: followed by the build's key, then `calledAfter`. */
      summarised: 'asked the assistant to summarise the feedback on the build',
      summarisedNoBuild: (outcome: string | null) => {
        const how = assistantOutcome(outcome);
        return `asked the assistant to summarise the feedback on a build${how === '' ? '' : ` ${how}`}`;
      },
      /** The features that name an item, followed by the item's key, version or noun. */
      featureCalled: {
        translate_asset: 'asked the assistant for a translation of',
        translate_post: 'asked the assistant for a translation of a post',
        draft_card: 'asked the assistant to draft a card from',
        draft_reply: 'asked the assistant to draft a reply to',
        draft_changelog: 'asked the assistant to draft the changelog of',
        draft_posts: 'asked the assistant to draft posts',
      } as Record<string, string>,
      settingsChanged: (changed: readonly string[]) =>
        `changed the assistant’s ${listOf(changed.map((name) => assistantFieldNames[name] ?? name)) || 'settings'}`,
    },
    /** The nouns of the items; `named` goes before the item's link. */
    noun: itemNouns,
    /**
     * The events of the items: the verb, which the item's noun follows, and the words after
     * the item. What people or agents wrote (notes, replies, evidence, a decision's
     * words) is never part of the line; only an item's own name is, as its link.
     */
    verb: {
      'session.started': (tool: AgentKind | null) => ({
        verb: 'started',
        after: tool === null ? '' : `in ${agentKindNames[tool]}`,
      }),
      'session.updated': (input: { state: SessionState | null; renamed: boolean }) =>
        input.state !== null
          ? { verb: 'set', after: `to ${sessionStateNames[input.state]}` }
          : { verb: input.renamed ? 'renamed' : 'changed', after: '' },
      'session.needs_you': () => ({ verb: 'marked', after: 'as needing you' }),
      'session.linked': (to: 'card' | 'gate' | 'build' | null) => ({
        verb: 'linked',
        after: to === null ? '' : `to a ${to}`,
      }),
      'session.ended': () => ({ verb: 'ended', after: '' }),
      'session.dismissed': () => ({ verb: 'dismissed', after: '' }),
      'gate.synced': (
        how: 'added' | 'removed' | 'restored' | 'changed',
        changed: readonly string[],
      ) => ({
        verb:
          how === 'added'
            ? 'added'
            : how === 'removed'
              ? 'removed'
              : how === 'restored'
                ? 'brought back'
                : changed.length === 0
                  ? 'synced'
                  : `changed the ${fields(changed)} of`,
        after: '',
      }),
      'gate.checked': (result: 'pass' | 'fail' | null) => ({
        verb: 'checked',
        after: result === 'pass' ? 'and it passed' : result === 'fail' ? 'and it failed' : '',
      }),
      'gate.state_changed': (state: GateState | null) =>
        state === null
          ? { verb: 'changed the state of', after: '' }
          : { verb: 'marked', after: `as ${gateStateNames[state]}` },
      'gate.change_held': (remove: boolean) => ({
        verb: remove ? 'held the removal of' : 'held a change to how it passes for',
        after: 'until a person confirms it',
      }),
      'gate.change_confirmed': (removed: boolean) => ({
        verb: removed ? 'confirmed the removal of' : 'confirmed the change from the repository to',
        after: '',
      }),
      'gate.file_change_made': (made: boolean) => ({
        verb: made ? 'made in the app' : 'edited in the app',
        after: 'for the repository',
      }),
      'gate.file_change_withdrawn': () => ({
        verb: 'withdrew the change made in the app to',
        after: '',
      }),
      'gate.file_change_delivered': () => ({
        verb: 'synced the change made in the app to',
        after: '',
      }),
      'listing.synced': (how: 'added' | 'removed' | 'restored' | 'changed', untick: number) => ({
        verb:
          how === 'added'
            ? 'added'
            : how === 'removed'
              ? 'removed'
              : how === 'restored'
                ? 'brought back'
                : 'synced',
        after:
          untick > 0
            ? `and cleared ${untick === 1 ? 'a tick' : `${untick} ticks`}, because the text changed`
            : '',
      }),
      'listing.row_marked': (row: string | null, done: boolean) => ({
        verb: done ? 'ticked a row of' : 'unticked a row of',
        after: row === null ? '' : `(${row})`,
      }),
      'connector.installed': (connector: string | null) => ({
        verb: 'set up',
        after: connector === null ? '' : `of ${connector}`,
      }),
      'connector.updated': (input: { disabled: boolean | null; changed: readonly string[] }) => ({
        verb:
          input.disabled === true
            ? 'disabled'
            : input.disabled === false
              ? 'enabled'
              : input.changed.some((name) => name.startsWith('secrets.'))
                ? 'changed the secrets or settings of'
                : 'changed',
        after: '',
      }),
      'connector.removed': () => ({ verb: 'removed', after: '' }),
      'connector.failed': () => ({ verb: 'marked', after: 'as failing' }),
      'connector.recovered': () => ({ verb: 'marked', after: 'as working again' }),
      'build.posted': (again: boolean) => ({ verb: 'posted', after: again ? 'again' : '' }),
      /** A person's scenario in Testing. */
      scenario: (change: 'added' | 'changed' | 'removed') =>
        ({
          added: { verb: 'added a scenario to', after: '' },
          changed: { verb: 'changed a scenario of', after: '' },
          removed: { verb: 'removed a scenario from', after: '' },
        })[change],
      'build.archived': () => ({ verb: 'archived', after: '' }),
      'build.testers_changed': () => ({ verb: 'changed the testers of', after: '' }),
      'feedback.read': () => ({ verb: 'read the new feedback on', after: '' }),
      'asset_group.changed': (input: { created: boolean; fields: readonly string[] }) => ({
        verb: input.created ? 'added' : `changed the ${fields(input.fields)} of`,
        after: '',
      }),
      'asset.proposed': () => ({ verb: 'proposed', after: '' }),
      'asset.changed': () => ({ verb: 'changed', after: '' }),
      'asset.decided': (status: 'waiting' | 'approved' | 'changes' | null) => ({
        verb:
          status === 'approved'
            ? 'approved'
            : status === 'changes'
              ? 'asked for changes to'
              : status === 'waiting'
                ? 'reopened'
                : 'decided on',
        after: '',
      }),
      'asset.decision_cleared': () => ({ verb: 'cleared the decision on', after: '' }),
      'asset.noted': () => ({ verb: 'wrote a note on', after: '' }),
      'asset.archived': () => ({ verb: 'archived', after: '' }),
      // Posts. The text of a post is not shown here, only its title or channel.
      'post.created': () => ({ verb: 'added', after: '' }),
      'post.updated': (draft: boolean) => ({
        verb: 'edited',
        after: draft ? 'with a text drafted by the assistant' : '',
      }),
      'post.submitted': () => ({ verb: 'submitted', after: 'for approval' }),
      'post.approved': () => ({ verb: 'approved', after: '' }),
      'post.unapproved': () => ({ verb: 'undid the approval of', after: '' }),
      'post.skipped': () => ({ verb: 'skipped', after: '' }),
      'post.restored': () => ({ verb: 'brought back', after: '' }),
      'post.sending': () => ({ verb: 'started sending', after: 'to the outbound webhook' }),
      'post.posted': (byJob: boolean) =>
        byJob
          ? { verb: 'sent', after: 'through the outbound webhook' }
          : { verb: 'marked', after: 'as posted' },
      'post.unposted': () => ({ verb: 'unmarked', after: 'as posted' }),
      'post.failed': () => ({ verb: 'could not send', after: 'to the outbound webhook' }),
      'decision.proposed': () => ({ verb: 'recorded', after: '' }),
      'decision.decided': (input: {
        status: DecisionStatus | null;
        replaces: boolean;
        /** The person an agent acted for: "on Sam's word". */
        onWordOf?: string | null;
      }) => {
        const replaces = [
          input.onWordOf ? `on ${possessive(input.onWordOf)} word` : '',
          input.replaces ? 'in place of an earlier one' : '',
        ]
          .filter(Boolean)
          .join(', ');
        switch (input.status) {
          case 'accepted':
          case 'rejected':
          case 'parked':
            return { verb: input.status, after: replaces };
          case 'done':
            return { verb: 'marked', after: ['done', replaces].filter(Boolean).join(', ') };
          case 'proposed':
            return { verb: 'reopened', after: replaces };
          default:
            return { verb: 'changed the status of', after: replaces };
        }
      },
      'decision.updated': (changed: readonly string[]) => ({
        verb: `changed the ${fields(changed)} of`,
        after: '',
      }),
      'file.uploaded': () => ({ verb: 'uploaded', after: '' }),
      // Releases. A changelog's text is not shown here.
      'release.created': () => ({ verb: 'created', after: '' }),
      'release.updated': (input: { fields: readonly string[]; drafted: boolean }) => ({
        verb: input.fields.length === 0 ? 'changed' : `changed the ${fields(input.fields)} of`,
        after: input.drafted ? 'with a changelog drafted by the assistant' : '',
      }),
      'release.published': (again: boolean) => ({
        verb: 'published',
        after: again ? 'to the public changelog again' : 'to the public changelog',
      }),
      'release.unpublished': () => ({ verb: 'took', after: 'off the public changelog' }),
      // The Inbox. What a sender wrote is not shown here.
      'inbox.received': (source: InboxSource | null, byHand: boolean) => ({
        verb: byHand ? 'added' : 'received',
        after: byHand
          ? 'by hand'
          : source === null
            ? ''
            : {
                email: 'by mail',
                appstore_review: 'from the App Store',
                play_review: 'from Google Play',
                manual: 'by hand',
              }[source],
      }),
      'inbox.carded': () => ({ verb: 'made a card from', after: '' }),
      'inbox.archived': () => ({ verb: 'archived', after: '' }),
    },
    /** Docs and Links. */
    docs: {
      synced: 'synced',
      theDocs: 'the docs',
      // "synced the docs (7 new, 1 removed)": the counts in brackets after the link.
      counts: (created: number, updated: number, removed: number) => {
        const counts = [
          created > 0 ? `${created} new` : null,
          updated > 0 ? `${updated} changed` : null,
          removed > 0 ? `${removed} removed` : null,
        ].filter(Boolean);
        return counts.length === 0 ? '' : `(${counts.join(', ')})`;
      },
      linkChange: (change: string | null) => {
        const words: Record<string, [string, string]> = {
          group_added: ['made the link group', 'made a link group'],
          group_changed: ['changed the link group', 'changed a link group'],
          group_moved: ['moved the link group', 'moved a link group'],
          group_removed: ['removed the link group', 'removed a link group'],
          link_added: ['added the link', 'added a link'],
          link_changed: ['changed the link', 'changed a link'],
          link_moved: ['moved the link', 'moved a link'],
          link_removed: ['removed the link', 'removed a link'],
        };
        const [named, unnamed] = words[change ?? ''] ?? ['changed the links', 'changed the links'];
        return { named, unnamed };
      },
    },
    /** Money: what changed, never an amount. */
    money: {
      signals: (count: number | null, byConnector: boolean, csv: boolean) => {
        const what = count === null ? 'figures' : plural(count, 'figure', 'figures');
        return byConnector
          ? `brought in ${what} for Money`
          : csv
            ? `uploaded ${what} as CSV`
            : `reported ${what} to Money`;
      },
      changed: (type: string, change: string | null, name: string | null) => {
        const noun =
          type === 'plan.changed'
            ? 'the price plan'
            : type === 'cost_line.changed'
              ? 'the cost line'
              : 'the scenario';
        // A suggested receipt and its answers.
        if (type === 'cost_line.changed') {
          const said =
            change === 'suggested'
              ? 'suggested the receipt'
              : change === 'confirmed'
                ? 'confirmed the receipt'
                : change === 'dismissed'
                  ? 'dismissed the suggested receipt'
                  : change === 'attached'
                    ? 'attached the suggested receipt to the line it duplicates:'
                    : null;
          if (said !== null) return `${said}${name ? ` ${name}` : ''}`;
        }
        const verb = change === 'created' ? 'added' : change === 'removed' ? 'removed' : 'changed';
        return `${verb} ${noun}${name ? ` ${name}` : ''}`;
      },
      rates: 'changed the currency rates',
      removed: 'removed a figure from Money',
      modelRate: (model: string | null) =>
        model === null ? 'changed the rate of a model' : `changed the rate of the model ${model}`,
      /** spend:commit: the amount is formatted, `what` is the agent's line. */
      spendCommitted: (amount: string | null, what: string | null) =>
        `committed ${amount ?? 'a spend'}${what ? ` for ${what}` : ''}`,
      spendDismissed: (amount: string | null) =>
        `cleared the refused spend${amount ? ` of ${amount}` : ''} from Your turn`,
    },
    /** Pull requests a connector brought in: their titles are not shown here. */
    changesReceived: (count: number | null) =>
      count === null
        ? 'brought in pull requests'
        : `brought in ${plural(count, 'pull request', 'pull requests')}`,
    /** The card Make a card made, by its key, after the inbox item. */
    cardMade: 'as the card',
    /** Steps and features have no name in their events, so these lines link to nothing. */
    step: {
      noted: 'wrote a note on a step',
      marked: (done: boolean | null) =>
        done === false ? 'marked a step not done' : 'marked a step done',
      featureMarked: (done: boolean | null) =>
        done === false ? 'marked a feature not done' : 'marked a feature done',
      replied: 'replied under a step',
    },
    unknownEvent: (type: string) => ({
      before: `did something this version cannot describe (${type})`,
      after: '',
    }),
  },

  // --- A spend its token's monthly cap refused, in Your turn ---
  spend: {
    kicker: 'Refused: over the monthly cap',
    asked: (agent: string, person: string, amount: string) =>
      `${agent} asked to commit ${amount} on ${possessive(person)} word.`,
    amount: 'Amount',
    cap: 'Monthly cap',
    spent: (month: string) => `Already committed in ${month}`,
    left: 'Left this month',
    notCommitted:
      'Nothing was committed. The agent was told not to spend it. Raise the cap if it should go ahead, then ask the agent again.',
    dismiss: 'Dismiss',
    dismissed: 'Cleared from Your turn.',
    changeCap: 'Change the cap in Agents and tokens',
    context: (amount: string, spent: string, cap: string, attempts = 1) =>
      [
        `Asked for ${amount}`,
        attempts > 1 ? `${attempts} tries this month` : null,
        `${spent} of ${cap} committed this month`,
      ]
        .filter(Boolean)
        .join(' · '),
    attempts: (count: number) =>
      `The agent asked ${count} times this month over the cap. This is the latest.`,
  },
  turn: {
    demoTokenTitle: "Copy the demo agent's token now",
    demoToken: (agent: string, project: string) =>
      `This is the token of the agent ${agent}, for the project ${project}, with every scope an agent can hold except those that act on your word. It is shown this once and kept nowhere: Turnkeel stores only its hash. Put it in TURNKEEL_TOKEN where an agent or the turnkeel command runs.`,
    demoTokenField: (agent: string) => `Token of ${agent}`,
    demoTokenAgain: 'To make another token, open Agents and tokens in the workspace menu.',
    title: 'Your turn',
    what: 'Your turn',
    count: (count: number) => (count === 1 ? '1 line waits on you' : `${count} lines wait on you`),
    countFiltered: (shown: number, all: number) => `${shown} of ${all} lines`,
    kind: (kind: TurnKind) => lineKindNames[kind],
    /** In the filter of kinds, where "Steps" alone could be anything (COPY-PASS A10). */
    kindInFilter: (kind: TurnKind) => (kind === 'steps' ? 'Test steps' : lineKindNames[kind]),
    allKinds: 'All kinds',
    kindsChosen: (kinds: readonly TurnKind[]) =>
      listOf(kinds.map((kind) => (kind === 'steps' ? 'Test steps' : lineKindNames[kind]))),
    filterLabel: (now: string) => `Filter by kind, now ${now}`,
    from: 'From',
    fromHidden: 'from',
    /** Before the agent that added an inbox item. */
    addedBy: 'Added by',
    showMore: 'Show more',
    others: 'Waiting on others',
    othersWhat: 'Waiting on others',
    othersSummary: (rows: number, holders: number) =>
      `${plural(rows, 'line', 'lines')}, waiting on ${holders}`,
    groupCount: (count: number) => String(count),
    groupLabel: (holder: string, count: number) => `${holder}, ${plural(count, 'line', 'lines')}`,
    behindYou: 'Blocked until you act',
    noStatusLine: 'No status line yet',
    emptyTitle: 'Nothing needs you right now.',
    emptyBody:
      'A line shows here when a card, a step to test, an asset, a gate or another item becomes yours to act on.',
    startBody:
      'Nothing here yet. Add a card on the Board, or give an agent a token in Settings, Agents and tokens.',
    openBoard: 'Open the Board',
    chooseLine: 'Choose a line to open it here.',
    nothingAtAddress: 'There is nothing at this address.',
    place: (index: number, total: number) => `${index} of ${total} in your turn`,
    waitingOn: 'Waiting on',
    openIn: (tab: string) => `Open in ${tabNames[tab] ?? tab}`,
    previous: 'Previous line',
    next: 'Next line',
    close: 'Close',
    back: 'Your turn',
    nowWith: 'Now with',
    nobodyNow: "Nobody's turn now.",
    openItem: 'Open item',
    moved: (kind: string, title: string, place: string) => `${kind}, ${title}. ${place}`,
    column: (column: CardColumn) => columnNames[column],
    // --- Steps lines ---
    stepsToTest: (count: number, title: string) =>
      `${count} ${count === 1 ? 'step' : 'steps'} to test in build ${title}`,
    feedbackToRead: (count: number, title: string) =>
      `Feedback to read on ${count} ${count === 1 ? 'step' : 'steps'} in build ${title}`,
    stepsContext: (done: number, of: number, fresh: number) =>
      [`${done} of ${of} done`, fresh > 0 ? `${fresh} new for you` : null]
        .filter(Boolean)
        .join(' · '),
    // --- Gate and Listing lines ---
    listingLeft: (title: string, left: number) => `${title}: ${left} left`,
  },

  board: {
    title: 'Board',
    what: 'The Board',
    group: (group: BoardGroupName) => groupNames[group],
    groupCount: (group: BoardGroupName, count: number) => `${groupNames[group]} ${count}`,
    whoseTurn: 'Whose turn',
    column: (column: CardColumn) => columnNames[column],
    columnCount: (column: CardColumn, count: number) => `${columnNames[column]}, ${count}`,
    cards: (count: number) => plural(count, 'card', 'cards'),
    nothingForYou: 'Nothing needs you right now.',
    everyone: 'Everyone',
    person: 'Person',
    agent: 'Agent',
    personNow: (name: string) => `Person: ${name}`,
    agentNow: (name: string) => `Agent: ${name}`,
    noPeople: 'Nobody else is in this project.',
    noAgents: 'No agent has a token for this project.',
    search: 'Search',
    newCard: 'New card',
    showOlder: (count: number) => `Show older, ${count} more`,
    /** The count in the head of Done: every done card, and how many are shown when fewer. */
    doneCount: (total: number, shown: number) =>
      shown < total ? `${total}, ${shown} shown` : `${total}`,
    pickProjectTitle: 'Pick a project',
    pickProjectBody: 'The Board shows one project at a time.',
    noProjectsTitle: 'No projects yet',
    noProjectsBody: 'The Board shows the cards of a project. Create a project first.',
    newProject: 'New project',
    emptyTitle: 'No cards yet',
    emptyBody: 'A card is one piece of work. Add the first one with New card.',
    emptyFilteredTitle: 'No card matches these filters',
    emptyFilteredBody: 'Clear the search or choose Everyone to see every card.',
    clearFilters: 'Clear filters',
    refused: (key: string, blocker: string) =>
      `${key} is blocked by ${blocker}, which is still open. Finish ${blocker}, or remove it under Blocked by.`,
    refusedUnknown: (key: string) => `${key} is blocked by a card that is still open.`,
    cardsLabel: (place: string) => place,
    cell: (group: string, holder: string, column: CardColumn) =>
      `${group}, ${holder}, ${columnNames[column]}`,
    dnd: {
      instructions:
        'To pick up a card, press Space. Use the arrow keys to move it between rows, columns and places. Press Space to drop it, or Escape to put it back.',
      pickedUp: (key: string) => `Picked up ${key}.`,
      over: (key: string, place: string) => `${key} is over ${place}.`,
      dropped: (key: string, place: string) => `Dropped ${key} on ${place}.`,
      cancelled: (key: string) => `Put ${key} back where it was.`,
    },
  },

  moveTo: {
    button: 'Move to…',
    label: (key: string) => `Move ${key} to…`,
    columns: 'Column',
    turn: 'Whose turn',
    order: 'Order',
    yourTurn: 'Your turn',
    waiting: 'Waiting on someone else…',
    unassigned: 'Unassigned',
    up: 'Move up',
    down: 'Move down',
    blockedBy: (key: string) => `Blocked by ${key}`,
    blocked: 'Blocked',
  },

  waiting: {
    title: 'Waiting on whom, or until when?',
    intro: 'Name who it waits on, such as Apple, a date, or both. The card keeps its owner.',
    party: 'Party',
    partyHint: 'Someone outside Turnkeel, such as a store or a vendor. A new name adds them.',
    until: 'Until',
    note: 'Note',
    needOne: 'Name a party or a date.',
    save: 'Set waiting',
  },

  newCard: {
    title: 'New card',
    titleLabel: 'Title',
    bodyLabel: 'Description',
    owner: 'Owner',
    column: 'Column',
    priority: 'Priority',
    area: 'Area',
    create: 'Create card',
    created: (key: string) => `Created ${key}.`,
    unassigned: 'Unassigned',
    you: 'You',
  },

  card: {
    kind: 'Card',
    what: 'The card',
    turn: 'Turn:',
    more: (key: string) => `More for ${key}`,
    copyText: 'Copy text',
    copied: 'Copied the text of the card.',
    copyFailed: 'The text could not be copied. Select it on the page instead.',
    archive: 'Archive',
    archiveTitle: (key: string) => `Archive ${key}?`,
    archiveBody:
      'An archived card is read-only and leaves the Board and Your turn. Its history stays. Archiving cannot be undone here.',
    archived: (key: string) => `Archived ${key}.`,
    archivedTag: 'Archived',
    doneTag: 'Done',
    titleLabel: 'Title',
    whereItStands: 'Where it stands',
    noStatus: 'No status line yet.',
    body: 'Description',
    noBody: 'No description yet.',
    editBody: 'Edit',
    doneEditing: 'Done editing',
    waitsFor: 'Blocked by',
    unblocks: 'Blocks',
    noCards: 'None',
    addStatus: 'Add a status line',
    addLine: 'Add line',
    history: 'History',
    historyStatus: 'Status line',
    historyMove: 'Move',
    historyAssistant: 'Assistant',
    historyEdit: 'Edit',
    noHistory: 'Nothing has happened to this card yet.',
    historyHidden: 'Your role does not read the event log, so moves and edits are not listed.',
    fields: 'Fields',
    owner: 'Owner',
    column: 'Column',
    priority: 'Priority',
    priorityName: (priority: CardPriority) => priorityNames[priority],
    area: 'Area',
    noArea: 'None',
    waitingFor: 'Waiting for',
    notWaiting: 'Not waiting',
    stopWaiting: 'Stop waiting',
    changeWaiting: 'Change…',
    blockedBy: 'Blocked by',
    addBlocker: 'Add a card',
    removeBlocker: (key: string) => `Remove ${key}`,
    noBlockers: 'Nothing',
    noOtherCards: 'No other open card in this project.',
    byHand: 'By hand',
    byHandHint: 'Only a person can do it, outside Turnkeel.',
    links: 'Links',
    noLinks: 'None',
    addLink: 'Add link',
    linkLabel: 'Label',
    linkUrl: 'Address',
    removeLink: (label: string) => `Remove the link ${label}`,
    linkInvalid: 'Use an address that starts with http:// or https://.',
    unassigned: 'Unassigned',
    saving: 'Saving…',
    saved: (time: string) => `Saved ${time}`,
    notSaved: 'Not saved yet. It stays on this device and keeps trying.',
    signInToSave: 'Sign in again to save. Your text stays on this device.',
    refusedSave: (message: string) => `Not saved. ${message} It will not try again.`,
    conflictHead: (who: string, when: string) => `Changed by ${who}, ${when}`,
    conflictIntro:
      'Someone else changed this text while you were writing. Both texts are here, and nothing was overwritten.',
    keepMine: 'Keep mine',
    useTheirs: 'Use theirs',
    theirs: 'Their text',
    readOnlyArchived: 'This card is archived and read-only.',
    pendingLine:
      'This status line may not have been saved when the page closed. Add line sends it again, once; Discard drops it.',
    discardLine: 'Discard',
    readOnlyNow:
      'You can no longer change this card, so this text may not be saved. Copy it to keep it.',
    copyMine: 'Copy my text',
    copiedMine: 'Copied your text.',
    /** The link from a card that Make a card made to its inbox item. */
    fromInbox: 'From the Inbox',
    nothingHere: 'There is nothing at this address.',
    history_: {
      created: 'Created the card',
      /** The `import.item` that wrote the card. */
      imported: 'Imported from the project hub',
      archived: 'Archived the card',
      /** An agent archived it on a person's word; the quote is the agent's. */
      archivedOnWord: (person: string, quote: string | null) =>
        `Archived the card on ${possessive(person)} word${quote === null ? '' : `, as quoted: “${quote}”`}`,
      column: (from: CardColumn, to: CardColumn) =>
        `Moved from ${columnNames[from]} to ${columnNames[to]}`,
      owner: (to: string | null) => (to === null ? 'Left it unassigned' : `Gave it to ${to}`),
      waiting: (what: string | null) =>
        what === null ? 'No longer waiting' : `Set it waiting on ${what}`,
      until: (date: string) => `until ${date}`,
      blockedBy: 'Changed the cards it waits for',
      /** A call of the assistant on the card, with how it ended. */
      assistantCalled: (outcome: string | null) => {
        const how = assistantOutcome(outcome);
        return `Asked the assistant to catch up${how === '' ? '' : `, ${how}`}`;
      },
      rank: 'Changed its place in the order',
      edited: (names: readonly string[]) => `Changed the ${listOf(names)}`,
      field: {
        title: 'title',
        body: 'description',
        priority: 'priority',
        area: 'area',
        byHand: 'by hand mark',
        links: 'links',
        blockedBy: 'cards it waits for',
      } as Record<string, string>,
    },
  },

  agents: {
    title: 'Agent sessions',
    intro: 'What each of your agents is doing, and which ones need you.',
    needsYou: 'Needs you',
    working: 'Working',
    idle: 'Idle and finished',
    what: 'The agent sessions',
    emptyTitle: 'No agent has reported a session yet.',
    emptyBody:
      'A session shows here once an agent reports one: for Claude Code, run turnkeel hooks install in the product’s repository; another agent reports its sessions through MCP.',
    groupEmpty: 'Nothing here.',
    tool: (kind: AgentKind) => agentKindNames[kind],
    kindName: (kind: AgentKind) => agentKindNames[kind],
    state: (state: SessionState) => sessionStateNames[state],
    lastReported: (minutes: number) =>
      minutes < 1
        ? 'Reported just now'
        : minutes < 60
          ? `Reported ${minutes} min ago`
          : minutes < 48 * 60
            ? `Reported ${Math.floor(minutes / 60)} h ago`
            : `Reported ${Math.floor(minutes / 1440)} days ago`,
    linked: (kind: 'card' | 'gate' | 'build', key: string) =>
      `${kind === 'card' ? 'Card' : kind === 'gate' ? 'Gate' : 'Build'} ${key}`,
    pr: 'Pull request',
    ci: (state: 'passing' | 'failing' | 'running') =>
      ({ passing: 'CI passing', failing: 'CI failing', running: 'CI running' })[state],
    dismiss: 'Dismiss',
    /** The name of Dismiss, which tells two sessions of one agent apart. */
    dismissLabel: (agent: string, session: { linkedKey: string } | { startedAt: string }) =>
      'linkedKey' in session
        ? `Dismiss ${agent}'s session on ${session.linkedKey}`
        : `Dismiss ${agent}'s session started ${session.startedAt}`,
    defaultTitle: (agent: string, startedAt: string) => `${agent}, started ${startedAt}`,
    /** A tool as a Session line names it: a kind of agent, or what the server sent. */
    toolName: (tool: string) =>
      (agentKindNames as Record<string, string | undefined>)[tool] ?? tool,
    showMore: 'Show more',
    dismissed: 'Moved to Idle and finished.',
    lastEvent: (at: string) => `Last event ${at}`,
    noEvent: 'No event yet',
    silent:
      'No event has arrived for 10 minutes while a session is marked working. Check that the hooks still reach this server.',
    refused: (count: number) =>
      `${plural(count, 'hook event was', 'hook events were')} refused in the last hour. Check the token in TURNKEEL_TOKEN: it needs sessions:write.`,
    manage: 'Agents and tokens',
  },

  /** Testing. */
  testing: {
    title: 'Testing',
    what: 'The build',
    whatList: 'The builds',
    whatPeople: 'The people who may test',
    kind: 'Build',
    // --- Fixed phrases ---
    progress: (stepsDone: number, steps: number, featuresDone: number, features: number) =>
      `${stepsDone} of ${steps} ${steps === 1 ? 'step' : 'steps'} done, ${featuresDone} of ${features} ${features === 1 ? 'feature' : 'features'} done`,
    newForAgent: (count: number) => `${count} the agent has not read`,
    newForYou: (count: number) => `${count} new for you`,
    shouldHappen: (text: string) => `Should happen: ${text}`,
    updated: 'Updated',
    newTag: 'New',
    countNew: (count: number) => `${count} new`,
    notePlaceholder: 'What did you see? Saved as you type.',
    // A person's note is theirs alone: the other text came from another tab or device of theirs.
    noteConflict: 'This note was changed in another tab or on another device.',
    noteConflictLabel: 'Your note as saved elsewhere',
    keepThisOne: 'Keep this one',
    useTheOther: 'Use the other',
    markFeatureDone: 'Mark feature done',
    markFeedbackRead: 'Mark feedback read',
    removedTitle: 'Feedback on steps that have since been removed',
    // --- What the drawing needs ---
    build: 'Build',
    buildSwitcher: (key: string) => `Build ${key}, choose another`,
    buildsMenu: 'Builds',
    postedBy: 'Posted by',
    testers: 'Testers',
    noTesters: 'Nobody is asked to test this build.',
    andOthers: (names: readonly string[]) => `and ${listOf([...names])}`,
    moreFor: (key: string) => `More for build ${key}`,
    changeTesters: 'Testers…',
    archive: 'Archive',
    archiveTitle: (key: string) => `Archive build ${key}?`,
    archiveBody:
      'An archived build leaves Testing and Your turn, and nobody can tick or note its steps. Its notes stay in the event log. Archiving cannot be undone here.',
    archived: (key: string) => `Archived build ${key}.`,
    archivedTag: 'Archived',
    feedbackMarked: 'The feedback is marked read.',
    features: 'Features',
    featureSteps: (count: number) => (count === 1 ? '1 step' : `${count} steps`),
    // --- A person's scenario ---
    addScenario: '+ Add a scenario',
    addScenarioTitle: 'Add a scenario',
    editScenarioTitle: 'Change the scenario',
    scenarioHint: 'Testers of this build see it as soon as you post it.',
    scenarioStartFrom: 'Start from',
    scenarioFromNothing: 'Nothing',
    scenarioFromTemplates: 'A step template in the repository',
    scenarioFromBuilds: 'A scenario of an earlier build',
    scenarioFromTemplate: (file: string, title: string) => `${file}: ${title}`,
    scenarioFromBuild: (build: string, title: string) => `${build}: ${title}`,
    scenarioStartHint: 'A template shows as it was last posted from the repository.',
    scenarioName: 'Name',
    scenarioPlatform: 'Platform',
    scenarioSameAsBuild: 'Same as the build',
    platform: (platform: 'ios' | 'android' | 'web' | 'extension' | 'other') =>
      ({ ios: 'iOS', android: 'Android', web: 'Web', extension: 'Extension', other: 'Other' })[
        platform
      ],
    scenarioSteps: 'Steps',
    scenarioDo: 'Do this',
    scenarioExpect: 'Expect this',
    scenarioDoLabel: (n: number) => `Step ${n}, do this`,
    scenarioExpectLabel: (n: number) => `Step ${n}, expect this`,
    scenarioDoPlaceholder: 'Next step',
    scenarioExpectPlaceholder: 'What should happen',
    scenarioAddStep: 'Add a step',
    scenarioStepUp: (n: number) => `Move step ${n} up`,
    scenarioStepDown: (n: number) => `Move step ${n} down`,
    scenarioStepRemove: (n: number) => `Remove step ${n}`,
    scenarioAskTesters: 'Ask the testers of this build',
    scenarioAskYou: 'Only you are asked to test it.',
    scenarioPost: 'Post the scenario',
    scenarioSave: 'Save the scenario',
    scenarioPosted: 'Posted. The testers of this build see it now.',
    scenarioPostedForYou: 'Posted. It waits on you to test it.',
    scenarioSaved: 'Saved.',
    scenarioNeedsName: 'Give the scenario a name.',
    scenarioNeedsStep: 'Write at least one step to do.',
    scenarioAskAgent: 'Ask an agent to write the steps',
    scenarioAgent: 'Agent',
    scenarioNoAgents: 'There is no agent in this workspace yet.',
    scenarioMakeCard: 'Make the card',
    scenarioCardTitle: (name: string) => `Write the test steps for ${name}`,
    scenarioCardBody: (input: {
      build: string;
      buildTitle: string;
      name: string;
      platform: string | null;
      steps: { text: string; expect: string }[];
    }) =>
      [
        `Build ${input.build} (${input.buildTitle}) needs the steps of the scenario "${input.name}"${input.platform ? `, on ${input.platform}` : ''}.`,
        `Post them with post_test_steps as a feature of build ${input.build}, and keep its other features as they are. Its testers see them at once.`,
        ...(input.steps.length > 0
          ? [
              '',
              'Written so far:',
              ...input.steps.map(
                (step, index) =>
                  `${index + 1}. ${step.text}${step.expect ? ` Expect: ${step.expect}` : ''}`,
              ),
            ]
          : []),
      ].join('\n'),
    scenarioCardMade: (agent: string) => `Card made for ${agent}.`,
    cancel: 'Cancel',
    scenarioBy: 'Added by',
    scenarioAskedOf: (who: string) => `Asked of ${who} only`,
    scenarioEdit: 'Change',
    scenarioEditLabel: (title: string) => `Change ${title}`,
    scenarioRemove: 'Remove',
    scenarioRemoveLabel: (title: string) => `Remove ${title}`,
    scenarioRemoveTitle: (title: string) => `Remove ${title}?`,
    scenarioRemoveBody:
      'Its steps leave the build. Notes written on them stay under the removed steps.',
    scenarioRemoved: 'Removed.',
    scenarioLocked: 'A tester has ticked a step, so it stays as it is.',
    scenariosFrom:
      'Scenarios come from agents, from step templates in the repository, or from you here.',
    featureDone: 'Done',
    featureLabel: (title: string, fresh: number, done: boolean) =>
      [title, done ? 'done' : null, fresh > 0 ? `${fresh} new` : null].filter(Boolean).join(', '),
    stepTick: (n: number) => `Step ${n}`,
    yourNote: 'Your note',
    noteOn: (n: number) => `Your note, step ${n}`,
    otherNotes: 'Notes from others',
    replyFrom: 'Reply from',
    agentRun: 'The agent’s own test run',
    runPassed: 'Passed',
    runFailed: 'Failed',
    screenshot: (index: number, n: number) => `Screenshot ${index} of step ${n}`,
    tickedBy: (names: string) => `Ticked by ${names}`,
    // --- testing:mark, on a tester's word: always the agent's ---
    onWordTicked: (agent: string, person: string) =>
      `${agent} ticked this done on ${possessive(person)} word`,
    onWordFeature: (agent: string, person: string) =>
      `${agent} marked the whole feature done on ${possessive(person)} word`,
    onWordNote: (agent: string, person: string) => `${agent} on ${possessive(person)} word`,
    onWordOwnNote: (agent: string) => `${agent} wrote this note on your word`,
    quotedBy: (agent: string) => `As quoted by ${agent}`,
    someone: 'Person',
    anAgent: 'Agent',
    markedRefused: 'The tick was not saved.',
    noBuildsTitle: 'No builds yet',
    noBuildsBody:
      'A build appears here when an agent or a teammate posts it with its test steps, through MCP or with turnkeel post-steps.',
    noStepsTitle: 'No steps in this build',
    noStepsBody: 'Its steps appear here when the build is posted again with features and steps.',
    pickProjectTitle: 'Pick a project',
    pickProjectBody: 'Testing shows the builds of one project at a time.',
    noProjectsTitle: 'No project to test',
    noProjectsBody: 'Testing shows the builds of a project. You are asked to test none yet.',
    testersTitle: 'Who is asked to test',
    testersIntro:
      'A step waits on each person listed until they tick it or write a note on it. Only people who may write notes in this project can be listed.',
    testersNone: 'Nobody in this project may write notes yet. Invite a Tester from Members.',
    testersSaved: 'Saved who is asked to test.',
  },

  /** Launch. */
  launch: {
    title: 'Launch',
    what: 'Launch',
    viewsLabel: 'Launch views',
    view: (view: 'overview' | 'checklist' | 'byhand' | 'listings') =>
      ({
        overview: 'Overview',
        checklist: 'Checklist',
        byhand: 'By hand',
        listings: 'Store listings',
      })[view],
    noProjectsTitle: 'No project to launch here',
    noProjectsBody: 'Launch shows the gates and listings of a project you may read.',
    // --- Overview ---
    countdownLabel: 'Launch date',
    days: (days: number) => (days === 1 ? '1 day' : `${days} days`),
    today: 'Today',
    noLaunchDate: 'No launch date',
    setLaunchDate: 'Set it in the project’s settings',
    noLaunchDateBody: 'A person who may change the project sets it.',
    checkLabel: 'Launch check',
    ready: 'Ready to launch',
    noGatesYet: 'No gates yet',
    /** The connector and what it checks; the install only when the connector has several. */
    run: (connector: string, check: string, install: string | null) =>
      install === null ? `${connector} ${check}` : `${connector} ${check}, on ${install}`,
    lastRan: (minutes: number) => `last ran ${agoWords(minutes)}`,
    neverRan: 'has not run yet',
    runFailing: 'its last run failed',
    disabled: 'its connector is turned off',
    noInstall: (connector: string) => `${connector} is not connected yet`,
    notConnected: 'not connected yet',
    nothingOpenTitle: 'Nothing is open.',
    nothingOpenBody: 'Every gate is passed or not applicable.',
    // --- Overview's summary, filters and cards ---
    gatesPassed: (passed: number, total: number) =>
      `${passed} of ${total} ${total === 1 ? 'gate' : 'gates'} passed`,
    byArea: 'by area',
    byAreaLabel: 'Gates passed by area',
    areaCount: (passed: number, total: number) => `${passed} of ${total}`,
    areaBar: (area: string, passed: number, total: number) =>
      `${area}: ${passed} of ${total} passed`,
    needsNowLabel: 'Needs you now',
    needsNothing: 'Nothing needs you now.',
    needsHeld: (count: number) =>
      count === 1 ? '1 held change to confirm' : `${count} held changes to confirm`,
    needsOverdue: (count: number) => (count === 1 ? '1 gate overdue' : `${count} gates overdue`),
    needsListing: (title: string, left: number) =>
      `${title}: ${left} ${left === 1 ? 'row' : 'rows'} left`,
    showOnlyThese: 'Show only these',
    showingNow: 'Showing only what needs you now.',
    showAllOpen: 'Show all open gates',
    filtersLabel: 'Show',
    filter: (show: 'open' | 'mine' | 'others' | 'passed') =>
      ({
        open: 'Open',
        mine: 'Waiting on me',
        others: 'Waiting on others',
        passed: 'Passed',
      })[show],
    emptyFilter: (show: 'open' | 'mine' | 'others' | 'passed' | 'now') =>
      ({
        open: 'Nothing is open.',
        mine: 'Nothing waits on you.',
        others: 'Nothing waits on others.',
        passed: 'No gate is passed yet.',
        now: 'Nothing needs you now.',
      })[show],
    groupBy: 'Group by',
    groupOption: (group: 'area' | 'holder' | 'due') =>
      ({ area: 'Area', holder: 'Who it waits on', due: 'Due date' })[group],
    dueBucket: (bucket: 'overdue' | 'week' | 'later' | 'none') =>
      ({
        overdue: 'Overdue',
        week: 'Due in the next 7 days',
        later: 'Due later',
        none: 'No due date',
      })[bucket],
    cardsLabel: 'Gates',
    cardCounts: (open: number, overdue: number) =>
      overdue > 0 ? `${open} open · ${overdue} overdue` : `${open} open`,
    passedFold: (count: number, shown: boolean) => `${count} passed · ${shown ? 'hide' : 'show'}`,
    overdueDue: (date: string) => `Overdue, due ${date}`,
    confirmLabel: (title: string) => `Confirm the change to ${title}`,
    // --- A gate ---
    gateWhat: 'The gate',
    pass: (pass: GatePassValue) => passNames[pass],
    passShort: (pass: GatePassValue) => passByNames[pass],
    due: (date: string) => `Due ${date}`,
    byHand: 'By hand',
    waitsOn: 'Waits on',
    waitingConfirm: 'A change from the repository waits to be confirmed',
    heldLabel: 'Change waiting to be confirmed',
    heldPass: (pass: GatePassValue) => `After this change, ${lowerFirst(passNames[pass])}.`,
    heldRemove: 'The gate is no longer in its file, so confirming removes it.',
    heldCheck: (check: GateCheck | null) => {
      if (check === null) return 'It would have no check.';
      const params = Object.entries(check.params).map(([name, value]) => `${name} ${value}`);
      return `Its check would become: ${[
        `${check.connector}.${check.name}`,
        ...(check.install === null ? [] : [`on the install ${check.install}`]),
        ...params,
      ].join(', ')}.`;
    },
    heldShort: (pass: GatePassValue | undefined, remove: boolean) =>
      remove
        ? 'it would remove this gate'
        : pass
          ? `${lowerFirst(heldPassNames[pass])} would pass it`
          : 'its check would change',
    confirm: 'Confirm',
    confirmed: 'Confirmed. The change from the repository is applied.',
    changedSincePassed: 'Changed since it was passed',
    state: (state: GateState) => gateStateNames[state],
    stateLabel: 'State',
    stateSet: (state: GateState) => `Set to ${gateStateNames[state]}.`,
    // --- gates:pass: an agent on a person's word ---
    /** "Passed by builder on Dana's word": both are named, never the person alone. */
    stateOnWord: (state: GateState, agent: string, person: string) =>
      `${gateStateNames[state]} by ${agent} on ${possessive(person)} word`,
    rowOnWord: (agent: string, person: string) =>
      `Ticked by ${agent} on ${possessive(person)} word`,
    /** The agent typed the quote, so it is the agent's quote, not the person's words. */
    quotedBy: (agent: string) => `As quoted by ${agent}`,
    quoted: (words: string) => `“${words}”`,
    anAgent: 'an agent',
    checkOnly:
      'Only its connector check sets the state of this gate. Add evidence, or edit the file.',
    where: 'Where',
    link: 'Open where to do it',
    evidence: 'Evidence',
    noEvidence: 'No evidence yet.',
    evidenceField: 'New evidence',
    addEvidence: 'Add evidence',
    evidenceAdded: 'Evidence added.',
    evidenceResult: (result: 'pass' | 'fail') => (result === 'pass' ? 'Passed' : 'Failed'),
    evidenceFile: 'File',
    sourceFile: 'Source file',
    sourceFileLink: (path: string) => `${path}, in the repository`,
    editTheFile: 'To change this gate, edit its file and run turnkeel sync.',
    demoFiles:
      'These gates come from files bundled with Turnkeel for the demo. A gate made or edited here waits for a repository, which the demo does not have. To try the whole workflow, run turnkeel init --template app-launch in a repository of your own and sync it into a new project.',
    editTheFileOrApp:
      'To change this gate, edit it here or in its file. The change follows once turnkeel sync runs.',
    // --- A gate made in the app ---
    newGate: 'New gate',
    edit: 'Edit',
    editLabel: (title: string) => `Edit ${title}`,
    formNew: 'New gate',
    formEdit: 'Edit gate',
    formHint:
      'Turnkeel writes this into the gate file in the repository the next time turnkeel sync runs there. Until then the gate stays as it is.',
    formWhat: 'The gate as its file says it',
    fieldTitle: 'Title',
    fieldArea: 'Area',
    fieldAreaHint: 'Gates of one area share a file.',
    fieldAreaFixed: 'A gate stays in its area’s file. To move it, edit the files.',
    fieldWaitsOn: 'Waits on',
    fieldWaitsOnHint: '@handle, @owner, agent:name, or a party such as Apple.',
    fieldPass: 'Who passes it',
    passOption: (pass: GatePassValue) =>
      ({ human: 'A person', agent: 'An agent’s report', check: 'A connector’s check' })[pass],
    fieldCheck: 'Check',
    fieldCheckHint: 'connector.check-name, such as app-store-connect.review-status.',
    fieldDue: 'Due',
    fieldByHand: 'Done by hand',
    fieldBody: 'What done means',
    save: 'Save',
    saved: 'Saved. It waits for the repository.',
    waitingLabel: 'Waiting for the repository',
    waitingIntro:
      'Run turnkeel sync in the repository to write these files there. The gates change once a sync brings them.',
    waitingMade: 'new',
    waitingEdited: 'edited',
    waitingBy: (who: string) => `By ${who}`,
    waitingStale:
      'The file changed in the repository since this was made, so turnkeel sync will not overwrite it. Withdraw this and make the change again.',
    waitingHeld: (title: string) =>
      `When it arrives, the change to how ${title} passes waits for a person to confirm it.`,
    fileText: (path: string) => `The text of ${path}`,
    copyFile: 'Copy the file',
    withdraw: 'Withdraw',
    withdrawn: 'Withdrawn. turnkeel sync will not write it.',
    waitingOnGate: 'A change made in the app waits for the repository.',
    history: 'History',
    noHistory: 'Nothing has happened to it yet.',
    historyWhat: 'The history',
    gateNotFound: 'There is no gate by that key here.',
    // --- Checklist ---
    emptyGatesTitle: 'No gates yet',
    emptyGatesBody:
      'A gate shows here once a file in .turnkeel/gates/ of the project’s repository is synced with turnkeel sync.',
    area: (area: string, count: number) => `${area}, ${count} ${count === 1 ? 'gate' : 'gates'}`,
    place: (index: number, total: number) => `${index} of ${total}`,
    // --- By hand ---
    group: (group: ByHandGroup) => byHandGroupNames[group],
    done: 'Done',
    doneLabel: (title: string) => `Done: ${title}`,
    doneToast: (title: string) => `Done: ${title}.`,
    undo: 'Undo',
    undone: 'Put back as it was.',
    listingLeft: (title: string, left: number) => `${title}: ${left} left`,
    byHandEmptyTitle: 'Nothing to do by hand right now.',
    byHandEmptyBody:
      'Work only a person can do outside Turnkeel shows here: cards and gates marked By hand, store listings with rows left, and approved posts to post by hand.',
    waitingOnBlocker: (key: string) => `Blocked by ${key}`,
    byHandGroupEmpty: 'Nothing here.',
    // --- Listings ---
    nothingUploads:
      'Turnkeel uploads and submits nothing to the stores. Copy each text into the store.',
    store: (store: ListingStore) => storeNames[store],
    allStores: 'All',
    storeSwitch: 'Store',
    copy: 'Copy',
    copyLabel: (label: string) => `Copy ${label}`,
    copied: 'Copied',
    copyFailed: 'The text could not be put on the clipboard. Select it and copy it by hand.',
    count: (count: number, limit: number) => `${count} / ${limit}`,
    countOnly: (count: number) => `${count} ${count === 1 ? 'character' : 'characters'}`,
    over: (count: number) => `${count} over`,
    countLabel: (count: number, limit: number) =>
      count > limit
        ? `${count} characters, ${count - limit} over the limit of ${limit}`
        : `${count} of ${limit} characters`,
    rowDo: 'Do',
    rowWhen: 'When',
    rowLink: 'Open',
    download: 'Download',
    notUploaded: (path: string) => `${path} was not uploaded. turnkeel sync uploads it.`,
    tickLabel: (label: string) => `${label} done`,
    rowsLeft: (left: number, total: number) =>
      left === 0 ? `All ${total} done` : `${left} of ${total} left`,
    noValue: 'Nothing to paste.',
    emptyListingsTitle: 'No listings yet',
    emptyListingsBody:
      'A listing shows here once a file in .turnkeel/listings/ of the project’s repository is synced with turnkeel sync.',
    listingNotFound: 'There is no listing by that key here.',
    listingsWhat: 'The listings',
    tickFailed: 'The tick was not saved.',
  },

  /** The Connectors screen. */
  connectors: {
    title: 'Connectors',
    intro:
      'Connectors bring in facts from other services, such as a store’s review status, costs, revenue and mail. They read; none acts in Turnkeel.',
    what: 'The connectors',
    readOnly: 'Only an Owner or Admin sees the connectors of a workspace.',
    add: 'Add',
    noSecretsKey:
      'This server has no TURNKEEL_SECRETS_KEY, so no connector with secrets can be installed here. Whoever runs the server sets it; secrets are encrypted with it before they are stored.',
    workspace: 'Workspace',
    schedule: (schedule: ConnectorScheduleValue) => scheduleNames[schedule],
    scheduleLabel: 'Schedule',
    lastRan: 'Last ran',
    lastOk: 'Last ran without an error',
    never: 'Never',
    lastError: 'Last error',
    disabledTag: 'Disabled',
    builtInTag: (workspace: boolean) =>
      workspace ? 'Made with the workspace' : 'Made with the project',
    fixturesOnly: 'Tested only against recorded answers; not yet run against a live account.',
    live: 'Run against a live account.',
    readme: 'README',
    webhookUrl: 'The address to give the vendor',
    webhookNote:
      'This address alone is not a secret: the connector checks every request that arrives at it.',
    copyUrl: 'Copy address',
    urlCopied: 'Address copied.',
    edit: 'Edit',
    disable: 'Disable',
    enable: 'Enable',
    runNow: 'Run now',
    testConnection: 'Test connection',
    testPassed: 'Works',
    testFailed: 'Does not work',
    remove: 'Remove',
    ran: (checks: number, set: number) =>
      `Ran ${checks} ${checks === 1 ? 'check' : 'checks'}; ${set} ${set === 1 ? 'gate' : 'gates'} changed state.`,
    ranWithError: 'Ran, with an error. It is shown under the install.',
    removeTitle: (name: string) => `Remove the install ${name}?`,
    removeBody:
      'Its secrets and settings go. Gates that use it show it as not connected, until a gate file names another.',
    removed: (name: string) => `Removed ${name}.`,
    disabled: (name: string) => `Disabled ${name}.`,
    enabled: (name: string) => `Enabled ${name}.`,
    emptyTitle: 'No installs yet',
    actionsLabel: (name: string) => `Actions for ${name}`,
    // --- The dialogs ---
    addTitle: 'Add a connector',
    addIntro: 'Pick a connector this server has, and fill in what it needs.',
    editTitle: (name: string) => `Edit ${name}`,
    connectorLabel: 'Connector',
    nameLabel: 'Name',
    nameHint: 'Lower case letters, digits and hyphens. A gate file names it as install.',
    projectLabel: 'Project',
    settingsHeading: 'Settings',
    secretsHeading: 'Secrets',
    secretsNote: 'Secrets are encrypted before they are stored and are never shown again.',
    secretSaved: 'A value is saved.',
    replace: 'Replace',
    keepSecret: 'Keep the saved value',
    install: 'Install',
    save: 'Save',
    installed: (name: string) => `Installed ${name}.`,
    saved: (name: string) => `Saved ${name}.`,
    noneToAdd: 'This server has no connector to add.',
  },

  tokens: {
    title: 'Agents and tokens',
    intro:
      'Each agent has a name, a person it turns to when it needs someone, and one or more tokens. A token says what the agent may do. A script or a scheduled job is an agent too, of kind Script.',
    what: 'The agents',
    empty: 'No agent yet.',
    emptyBody:
      'Make an agent, then a token for it, and give the agent its token in TURNKEEL_TOKEN.',
    newAgent: 'New agent',
    newAgentTitle: 'New agent',
    newAgentIntro: 'A name the agent is known by, as agent:name, and what kind of program it is.',
    nameLabel: 'Name',
    nameHint: 'Lower-case letters, digits and single hyphens.',
    kindLabel: 'Kind',
    ownerLabel: 'Owner',
    ownerHint: 'The person it turns to when a session needs someone.',
    create: 'Create',
    created: (name: string) => `Made the agent ${name}.`,
    ownerChanged: (name: string) => `Changed the owner of ${name}.`,
    owner: (name: string) => `Owner: ${name}`,
    disabled: 'Disabled',
    newToken: 'New token',
    newTokenLabel: (agent: string) => `New token for ${agent}`,
    newTokenTitle: (agent: string) => `New token for ${agent}`,
    newTokenIntro:
      'A token can do only what its scopes allow, in the projects it names. Start from one of three sets; Advanced lists every scope.',
    // --- Presets ---
    presetLegend: 'What it may do',
    presets: {
      reporter: {
        name: 'Reporter',
        line: 'Reads every tab, and reports its sessions and the costs and usage it measures.',
      },
      builder: {
        name: 'Builder',
        line: 'What Reporter does, and writes cards and epics, posts builds and replies in Testing, and writes releases.',
      },
      operator: {
        name: 'Operator',
        line: 'What Builder does, and every scope that acts on your word, with a monthly cap on spending.',
      },
    } satisfies Record<TokenPreset, { name: string; line: string }>,
    operatorOwnerOnly: 'Only an Owner can give Operator, because it acts on people’s word.',
    presetScopes: (scopes: readonly string[]) => `Scopes: ${scopes.join(', ')}`,
    ownChoice: 'Your own choice of scopes, under Advanced.',
    // --- The preset a token follows ---
    tokenPreset: (preset: StandardPreset | null, extras: readonly string[] = []) =>
      preset === null
        ? 'Custom'
        : `${preset === 'reporter' ? 'Reporter' : 'Builder'}${extras.length > 0 ? ` + ${extras.join(', ')}` : ''}`,
    presetExtras: (preset: StandardPreset, extras: readonly string[]) => {
      const name = preset === 'reporter' ? 'Reporter' : 'Builder';
      const more = extras.join(', ');
      return `This token follows ${name} and holds ${extras.length === 1 ? 'one scope' : `${extras.length} scopes`} more: ${more}. Picking ${name} gives it exactly ${name}'s scopes and takes ${more} away; a change under Advanced makes it Custom.`;
    },
    presetFollows:
      'A token made with Reporter or Builder follows it: when a release adds a scope to it, the token gains that scope too. A list picked under Advanced, and Operator, stay as they are set.',
    advancedShow: 'Advanced: every scope',
    advancedHide: 'Hide every scope',
    tokenName: 'Name',
    tokenNameHint: 'Where it is used, such as CI or Dana’s laptop.',
    scopes: 'Scopes',
    scopeNote: (scope: AgentScope) => scopeNotes[scope],
    // --- Opt-in scopes: "Acts on your word" ---
    onWordTitle: 'Acts on your word',
    onWordIntro:
      'Off unless you turn them on. Each lets the agent do one thing a person does, only when a person who may do it tells the agent to. Turnkeel records the agent and that person.',
    onWordOwnerOnly: 'Only an Owner can give these.',
    operatorNote:
      'The scopes from Archive cards on act on your word: the agent does one thing a person does, only when a person who may do it tells the agent to. Turnkeel records the agent and that person.',
    onWordOfToken: (token: string) => `Acts on your word: ${token}`,
    onWordTurnedOn: (scope: string, token: string) =>
      `${scopeNotes[scope as AgentScope] ?? scope} is now on for ${token}.`,
    onWordTurnedOff: (scope: string, token: string) =>
      `${scopeNotes[scope as AgentScope] ?? scope} is now off for ${token}.`,
    onWordWarning: (scope: OptInScope) => onWordWarnings[scope],
    // --- The monthly cap of spend:commit ---
    spendCapLabel: (currency: string) => `Monthly cap (${currency})`,
    spendCapHint:
      "The most the agent may commit in a calendar month, in the workspace's time zone. A spend over it is refused and shown to Owners.",
    spendCapNeeded: 'Enter a monthly cap above zero to let the agent commit spend.',
    spendCapIs: (amount: string) => `Monthly cap: ${amount}.`,
    spendCapChange: 'Change cap',
    spendCapSave: 'Save cap',
    spendCapTurnOn: 'Turn on with this cap',
    spendCapCancel: 'Cancel',
    spendCapSaved: (amount: string) => `The monthly cap is now ${amount}.`,
    // --- The standard scopes of a working token ---
    changeScopes: 'Change scopes',
    changeScopesLabel: (token: string) => `Change the scopes of ${token}`,
    changeScopesTitle: (token: string) => `Scopes of ${token}`,
    changeScopesIntro:
      'The agent keeps this token and uses the new scopes from its next call. Its projects and the scopes that act on your word stay as they are.',
    changeScopesSave: 'Save scopes',
    scopesSaved: (token: string) =>
      `Saved the scopes of ${token}. The agent uses them from its next call.`,
    projects: 'Projects',
    workspaceWide:
      'Workspace-wide: may also read and write what belongs to no project, such as workspace costs, links and decisions',
    expiresLabel: 'Expires',
    expiresHint: 'Leave empty for a token that does not expire.',
    pickScope: 'Pick at least one scope.',
    pickProject: 'Pick at least one project.',
    shownOnceTitle: 'Copy the token now',
    shownOnce:
      'It is shown this once and kept nowhere: Turnkeel stores only its hash. Put it in TURNKEEL_TOKEN where the agent runs.',
    copy: 'Copy',
    copied: 'Copied.',
    done: 'Done',
    tokenLine: (prefix: string) => `${prefix}…`,
    tokensOf: (agent: string) => `Tokens of ${agent}`,
    scopesOf: (scopes: readonly string[]) => scopes.join(', '),
    projectsOf: (names: readonly string[]) => listOf([...names]),
    expires: (at: string) => `Expires ${at}`,
    noExpiry: 'Does not expire',
    lastUsed: (at: string) => `Last used ${at}`,
    neverUsed: 'Never used',
    revoked: (at: string) => `Revoked ${at}`,
    expired: 'Expired',
    revoke: 'Revoke',
    revokeLabel: (name: string) => `Revoke the token ${name}`,
    revokeTitle: (name: string) => `Revoke ${name}?`,
    revokeBody:
      'The agent can no longer use this token. This cannot be undone; make a new token instead.',
    revokedToast: (name: string) => `Revoked ${name}.`,
    copyConfig: 'Copy MCP config',
    configCopied: 'Copied the MCP configuration. It names TURNKEEL_TOKEN and holds no token.',
    noTokens: 'No token yet.',
    readOnly: 'Only an Owner or Admin sees agents and their tokens.',
  },

  assistant: {
    // --- Fixed phrases ---
    catchUp: 'Catch me up',
    summariseFeedback: 'Summarise feedback',
    addAsStatusLine: 'Add as status line',
    suggestion: 'Suggestion',
    draftedMark: 'Drafted by the assistant',
    checkIt: 'Check it before you use it.',
    testConnection: 'Test connection',
    keySaved: 'A key is saved',
    sentTo: (host: string) =>
      `When someone asks for a draft, the text of that one item is sent to ${host}. Nothing is sent until someone asks.`,
    sentToBefore: 'When someone asks for a draft, the text of that one item is sent to ',
    sentToAfter: '. Nothing is sent until someone asks.',
    thisMachine:
      'The model server runs on the same machine as Turnkeel. Nothing leaves that machine.',
    privateNetworkBefore: 'When someone asks for a draft, the text of that one item is sent to ',
    privateNetworkAfter: ', an address on a private network. Nothing is sent until someone asks.',
    failure: {
      notSetUp: 'The assistant is not set up for this workspace.',
      refused: 'The provider could not be reached, or it refused the request.',
      timedOut: 'The provider took too long to answer.',
      overCap: 'This workspace has used its assistant calls for today.',
      busy: 'Another draft is still being written. Try again when it is done.',
      tooManyTests: 'Too many tests. Try again in a minute.',
      interrupted: 'Turnkeel stopped before the answer was complete. Ask again when it is back.',
    },
    webAddress: 'This suggestion holds a web address. Check where it leads.',

    // --- The suggestion box ---
    fromTheAssistant: 'from the assistant',
    sentToHost: 'Sent to ',
    madeHere: 'Made on this machine.',
    inputCut: 'The oldest part was left out because of its length.',
    legend: (as: string, name: string) => `${as} is ${name}.`,
    someone: 'someone you cannot see',
    asking: 'Asking the assistant…',
    stopped: 'Stopped. This is not the whole answer.',
    cut: 'Cut off at the length limit.',
    cutToFit: 'Cut to fit a status line, which holds 2,000 characters.',
    /** Said by the status line of the box when the answer is complete. */
    ready: 'Suggestion ready',
    /** A 400 from Accept: the request did not fit, and the server's words are not shown. */
    acceptNotSaved: 'This text could not be saved as it is. Edit it, then try again.',
    timedOutPartial: 'The provider took too long to answer. This is not the whole answer.',
    stop: 'Stop',
    edit: 'Edit',
    doneEditing: 'Done editing',
    copy: 'Copy',
    askAgain: 'Ask again',
    tryAgain: 'Try again',
    discard: 'Discard',
    copied: 'Copied',
    copyFailed: 'Could not copy. Select the text and copy it by hand.',
    settingsLink: 'Open the assistant’s settings',

    // --- The settings page ---
    title: 'Assistant',
    intro: 'Drafts and summaries when someone asks. It has no tools and changes nothing.',
    on: 'On',
    off: 'Off',
    what: 'The assistant’s settings',
    provider: 'Provider',
    adapter: 'API',
    adapters: {
      anthropic: 'Anthropic',
      'openai-compatible': 'OpenAI-compatible',
    },
    adapterHint: 'A preset sets it. Change it for a server that speaks the other API.',
    sourceInstall: 'This server’s default',
    sourceOwn: 'A provider for this workspace',
    preset: 'Preset',
    presets: {
      anthropic: 'Anthropic',
      openai: 'OpenAI',
      openrouter: 'OpenRouter',
      ollama: 'Ollama on this machine',
      other: 'Other',
    },
    presetServerNote:
      'A model server on this server’s own machine or network is set by whoever runs the server, with ',
    baseUrl: 'Base URL',
    model: 'Model',
    modelHint: 'The model’s name as the provider knows it. Test connection lists them.',
    key: 'Key',
    keyLabel: 'API key',
    replace: 'Replace',
    remove: 'Remove',
    cancel: 'Cancel',
    keyGoesOnSave: 'The key will be removed when you save.',
    keyMissing: 'Add the key for this provider before turning it on.',
    keyForOtherAddress: 'The saved key was for another address. Type the key again.',
    noSecretsKeyBefore: 'This server cannot store a key, because ',
    noSecretsKeyAfter:
      ' is not set. A provider that needs no key, and the server’s default, still work.',
    testing: 'Testing…',
    listsModel: 'The provider answered. It lists this model.',
    doesNotListModel: 'The provider answered. It does not list this model.',
    listsModels: (count: number) =>
      count === 0
        ? 'The provider answered. It lists no models.'
        : `The provider answered. It lists ${count} ${count === 1 ? 'model' : 'models'}: pick one below.`,
    passed: 'Passed',
    needsChanges: 'Needs changes',
    failed: 'Failed',
    status: (code: number) => `Status ${code}`,
    pickModel: 'Pick a model',
    pickModelNone: 'Pick one of the listed models',
    whereTextGoes: 'Where the text goes',
    nothingYet: 'Choose a provider and a base URL to see where the text goes.',
    dailyCap: 'Daily cap',
    used: (used: number, cap: number) => `${used} of ${cap} used today`,
    serverAllows: (limit: number) => `This server allows at most ${limit} a day.`,
    sharedCap:
      'The server’s limit is shared by every workspace that uses its default. A higher number here does not count.',
    whatItDoes: 'What it does',
    /** What each feature of the assistant does and where it is, for every one that is built. */
    features: {
      catch_up: 'Catch me up, on an open card',
      summarise_feedback: 'Summarise feedback, in the Testing header of a build',
      translate_asset: 'Draft in <language>, on a language of a text asset in Marketing',
      translate_post: 'Draft in…, on a post in Marketing',
      draft_card: 'Draft a card, on a new item in the Inbox',
      draft_reply: 'Draft a reply, on an item in the Inbox. Turnkeel sends nothing.',
      draft_changelog: 'Draft changelog, on a release that has items',
      draft_posts: 'Ask, in Posts: drafts posts into the queue as Draft',
    } as Partial<Record<AssistantFeature, string>>,
    cannot: 'It cannot approve, decide, pass a gate, send or publish. No agent can start it.',
    turnOn: 'Turn on',
    turnOff: 'Turn off',
    save: 'Save',
    saveWithoutTurningOn: 'Save without turning on',
    saveAndTurnOn: (host: string) => `Save and turn on for ${host}`,
    hostChanged: (host: string) =>
      `The host is now ${host}. The assistant is off until you turn it on again.`,
    demo: 'The demo workspace has no assistant. Remove the demo data and set it up in a workspace of your own.',
    saved: 'Saved',
  },

  /** Planning on the card, in Your turn, Launch and Testing, and in the settings. */
  planning: {
    // Dates
    dueDate: 'Due date',
    startDate: 'Start date',
    noDueDate: 'No due date',
    noStartDate: 'No start date',
    notSet: 'Not set',
    // Milestone and labels
    milestone: 'Milestone',
    noMilestone: 'No milestone',
    milestoneValue: (name: string) => `Milestone: ${name}`,
    labels: 'Labels',
    noLabels: 'None',
    chooseLabels: 'Labels…',
    newLabelMenu: 'New label…',
    newLabel: 'New label',
    editLabel: 'Edit label',
    labelName: 'Name',
    labelColour: 'Colour',
    addLabel: 'Add label',
    colourNames: {
      blue: 'Blue',
      violet: 'Violet',
      pink: 'Pink',
      green: 'Green',
      plum: 'Plum',
      slate: 'Slate',
    },
    labelAdded: (name: string) => `Added the label ${name}.`,
    // The checklist
    checklist: 'Checklist',
    count: (done: number, of: number) => `${done} of ${of}`,
    addItem: 'Add an item',
    addChecklist: 'Add checklist',
    itemOptions: (n: number) => `Options for item ${n}`,
    itemText: (n: number) => `Item ${n}`,
    checklistFull: 'A card holds at most 50 items.',
    moveUp: 'Move up',
    moveDown: 'Move down',
    tickNotSaved: 'The tick was not saved.',
    itemDone: 'done',
    itemNotDone: 'not done',
    // More
    more: 'More',
    // Repeat
    repeat: 'Repeat…',
    repeatTitle: 'Repeat this card',
    repeatIntro:
      'A rule makes a card like this one on each of its dates, once the card it made last is done. This card stays as it is.',
    every: 'Every',
    unit: 'Unit',
    unitNames: { day: 'days', week: 'weeks', month: 'months' },
    weekdays: 'On',
    weekdayShort: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
    weekdayLong: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'],
    monthDay: 'Day of the month',
    monthDayHint: 'In a month without that day, the card comes on its last day.',
    firstCardOn: 'First card on',
    dueAfter: 'Due',
    daysAfter: 'days after it appears',
    nextCards: (dates: readonly string[]) => `Next cards: ${dates.join(', ')}`,
    makeRule: 'Make rule',
    saveRule: 'Save rule',
    ruleMade: 'Made a rule from this card.',
    ruleSaved: 'Saved the rule.',
    fromRule: 'From a rule',
    repeatField: 'Repeat',
    ruleRemoved: 'Its rule was removed.',
    pickWeekday: 'Name one or more weekdays.',
    everyRange: (max: number) => `Use a whole number from 1 to ${max}.`,
    monthDayRange: 'Use a day from 1 to 31.',
    dueAfterRange: 'Use a whole number of days from 0 to 365.',
    dateNeeded: 'Enter a date.',
    // Time
    time: 'Time',
    addTime: 'Add time',
    editTime: 'Edit time',
    date: 'Date',
    hours: 'Hours',
    minutes: 'Minutes',
    note: 'Note',
    timeRange: 'Enter at least 1 minute and at most 24 hours.',
    timeAdded: 'Added the time.',
    timeSaved: 'Saved the time.',
    timeRemoved: 'Removed the time.',
    entryOptions: (date: string) => `Options for the time of ${date}`,
    removeTimeTitle: 'Remove this time?',
    removeTimeBody: (time: string, date: string) =>
      `${time} on ${date} is taken off the card. This cannot be undone.`,
    // The workspace's settings
    planningTitle: 'Planning',
    timeZone: 'Time zone',
    timeZoneHint: 'Overdue cards and the dates of recurring cards go by the days of this zone.',
    timeZoneSaved: (zone: string) => `The time zone is now ${zone}.`,
    switches: {
      recurring: { name: 'Recurring cards', sentence: 'Cards made again on a schedule.' },
      timeTracking: {
        name: 'Time tracking',
        sentence: 'People record the time they spent on a card.',
      },
      gantt: {
        name: 'Gantt view',
        sentence: 'Cards drawn as bars between a start and a due date.',
      },
      savedViews: {
        name: 'Saved views',
        sentence: 'A Board view with its filters, kept under a name.',
      },
    },
    switchesNote:
      'Turning one off hides it everywhere. Its data is kept and comes back when it is turned on.',
    switchOn: (name: string) => `${name} is on.`,
    switchOff: (name: string) => `${name} is off.`,
    readOnlySwitches: 'Only an Owner or Admin can change the time zone and turn these on or off.',
    // A project's settings
    milestones: 'Milestones',
    newMilestone: 'New milestone',
    addMilestone: 'Add milestone',
    editMilestone: 'Edit milestone',
    launchTag: 'Launch',
    makeLaunch: 'Make it the launch milestone',
    launchMade: (name: string) => `${name} is now the launch milestone.`,
    milestoneKey: 'Key',
    milestoneKeyHint:
      'Lower-case letters, digits and hyphens. A gate file names the milestone by it.',
    milestoneName: 'Name',
    milestoneOn: 'Date',
    milestoneDescription: 'Description',
    milestoneSaved: (name: string) => `Saved the milestone ${name}.`,
    noMilestonesTitle: 'No milestones yet',
    noMilestonesBody: 'A milestone is a named date of the project, such as a beta or the launch.',
    namedByGates: (files: readonly string[]) =>
      `Named by ${listOf(files)}. It can be removed once no gate file names it.`,
    optionsFor: (name: string) => `Options for ${name}`,
    removeMilestoneTitle: (name: string) => `Remove the milestone ${name}?`,
    removeLabelTitle: (name: string) => `Remove the label ${name}?`,
    takenOff: (count: number | null) =>
      count === null
        ? 'It is taken off every card that has it.'
        : count === 1
          ? 'It is taken off 1 card.'
          : `It is taken off ${count} cards.`,
    removeNote: 'Removing cannot be undone here.',
    removed: (name: string) => `Removed ${name}.`,
    labelsTitle: 'Labels',
    noLabelsTitle: 'No labels yet',
    noLabelsBody: 'A label is a tag that the project’s cards carry, such as Bug or Store.',
    labelSaved: (name: string) => `Saved the label ${name}.`,
    rulesTitle: 'Recurring cards',
    noRulesTitle: 'No recurring cards yet',
    noRulesBody: 'Open a card and choose Repeat… in its More menu to make one.',
    active: 'Active',
    paused: 'Paused',
    pause: 'Pause',
    resume: 'Resume',
    editRule: 'Edit rule',
    ruleOptions: (title: string) => `Options for the rule ${title}`,
    removeRuleTitle: (title: string) => `Remove the rule ${title}?`,
    removeRuleBody: 'No card is made from it after this. The cards it made stay.',
    ownerGone: 'Its owner can no longer hold a card, so its cards are made unassigned.',
    rulePaused: 'Paused the rule.',
    ruleWaits: (key: string) => `Waits for ${key} to be done`,
    ruleNextOn: (date: string) => `Next card on ${date}`,
    ruleResumed: 'Resumed the rule.',
    // Launch and Testing
    launchMilestone: (name: string) => `Follows the milestone ${name}`,
    buildMilestone: 'Milestone',
    buildMilestoneSaved: (name: string | null) =>
      name === null ? 'The build is in no milestone now.' : `The build is in ${name} now.`,
  },

  /** The Board's view switch, its planning filters, its other views and saved views. */
  // Epics: the Epics page, Group by epic, the field.
  epics: {
    view: 'Epics',
    what: 'The epics',
    intro:
      'An epic is a bigger idea of the project. Its cards serve it; it says why it matters and when it is done.',
    newEpic: 'New epic',
    emptyTitle: 'No epics yet',
    emptyBody: 'An epic is a bigger idea the cards of the project serve.',
    emptyBodyWriter:
      'An epic is a bigger idea the cards of the project serve. Make one with New epic, then put cards into it from a card.',
    states: {
      proposed: 'Proposed',
      open: 'Open',
      done: 'Done',
      dropped: 'Dropped',
    } as Record<'proposed' | 'open' | 'done' | 'dropped', string>,
    proposedBy: 'Proposed by',
    proposedLine: 'An agent proposed this epic. Accept it to make it open, or drop it.',
    accept: 'Accept',
    drop: 'Drop',
    accepted: (name: string) => `Accepted the epic ${name}.`,
    droppedNow: (name: string) => `Dropped the epic ${name}.`,
    why: 'Why',
    doneWhen: 'Done when',
    aimsAt: (name: string, date: string) => `Aims at ${name}, ${date}`,
    progress: (done: number, of: number) =>
      of === 0 ? 'No cards yet' : `${done} of ${plural(of, 'card', 'cards')} done`,
    waitsOn: 'Waiting on',
    nobodyWaits: 'No open card',
    cardCount: (count: number) => plural(count, 'card', 'cards'),
    showCards: 'Show its cards',
    showCardsOf: (name: string) => `Show the cards of ${name} on the Board`,
    options: (name: string) => `Options for ${name}`,
    edit: 'Edit…',
    markDone: 'Mark done',
    reopen: 'Reopen',
    dropOpen: 'Drop',
    remove: 'Remove…',
    closed: (count: number) => `Done and dropped, ${count}`,
    stateNow: (name: string, state: string) => `${name} is ${state.toLowerCase()} now.`,
    dialog: {
      newTitle: 'New epic',
      editTitle: 'Edit epic',
      name: 'Name',
      key: 'Key',
      keyHint: 'Lower-case letters, digits and hyphens. Agents and the CLI name the epic by it.',
      why: 'Why',
      whyHint: 'The bigger idea, in your words.',
      doneWhen: 'Done when',
      milestone: 'Target milestone',
      noMilestone: 'No milestone',
      create: 'Make epic',
      save: 'Save',
      needKey: 'Use 2 to 40 lower-case letters, digits and single hyphens, and not none.',
    },
    made: (name: string) => `Made the epic ${name}.`,
    saved: (name: string) => `Saved the epic ${name}.`,
    removeTitle: (name: string) => `Remove the epic ${name}?`,
    removeBody: (cards: number) =>
      cards === 0
        ? 'No card is in it. The epic goes from the Epics page.'
        : `It is taken off ${plural(cards, 'card', 'cards')}. The cards stay.`,
    removeConfirm: 'Remove epic',
    removed: (name: string) => `Removed the epic ${name}.`,
    // The Board
    group: 'Group by epic',
    filter: 'Epic',
    filterNow: (name: string) => `Epic: ${name}`,
    allEpics: 'All epics',
    noEpic: 'No epic',
    section: (name: string) => name,
    sectionCount: (count: number) => `${count} open`,
    columns: { todo: 'To do', doing: 'In progress', done: 'Done' },
    nothingOpen: 'Nothing open.',
    // The open card
    field: 'Epic',
    fieldValue: (name: string) => `Epic: ${name}`,
  },

  boardViews: {
    switchLabel: 'Board views',
    names: {
      lanes: 'Lanes',
      calendar: 'Calendar',
      timeline: 'Timeline',
      gantt: 'Gantt',
    } as Record<'lanes' | 'calendar' | 'timeline' | 'gantt', string>,
    // The filters of the head
    label: 'Label',
    labelNow: (first: string, more: number) =>
      more === 0 ? `Label: ${first}` : `Label: ${first} +${more}`,
    milestone: 'Milestone',
    milestoneNow: (name: string) => `Milestone: ${name}`,
    allMilestones: 'All milestones',
    due: 'Due',
    dueNow: (name: string) => `Due: ${name}`,
    allDue: 'All due dates',
    // A tile and a phone row
    moreLabels: (count: number) => `+${count}`,
    labelsTitle: (names: readonly string[]) => listOf(names),
    // The other views share these
    kinds: { card: 'Card', gate: 'Gate', build: 'Build', milestone: 'Milestone', post: 'Post' },
    today: 'Today',
    launch: 'Launch',
    overdue: 'Overdue',
    done: 'Done',
    gateStates: {
      open: 'Open',
      passed: 'Passed',
      failed: 'Failed',
      na: 'Not applicable',
    } as Record<'open' | 'passed' | 'failed' | 'na', string>,
    live: (key: string, start: string, due: string) => `${key} now runs from ${start} to ${due}.`,
    calendar: {
      what: 'The Calendar',
      previousMonth: 'Previous month',
      nextMonth: 'Next month',
      today: 'Today',
      form: 'Calendar form',
      month: 'Month',
      list: 'List',
      weekdays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
      weekdayNames: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'],
      more: (count: number) => `${count} more`,
      moreLabel: (count: number, day: string) => `${count} more on ${day}`,
      emptyTitle: (month: string) => `Nothing is due in ${month}.`,
      emptyBody: 'A card shows here once it has a due date.',
      dayLabel: (day: string, count: number) => `${day}, ${plural(count, 'entry', 'entries')}`,
    },
    timeline: {
      what: 'The Timeline',
      strip: 'Milestones',
      progress: (done: number, of: number) => `${done} of ${of} done`,
      pastItsDate: 'Past its date',
      cards: 'Cards',
      gates: 'Gates',
      builds: 'Builds',
      none: 'In no milestone',
      noneCount: (count: number) => `In no milestone, ${count}`,
      nothingInIt: 'Nothing belongs to it yet.',
      newMilestone: 'New milestone',
      options: (name: string) => `Options for ${name}`,
      edit: 'Edit…',
      remove: 'Remove…',
      emptyTitle: 'No milestones yet',
      emptyBody: 'A milestone is a named date of the project, with what belongs to it.',
      emptyBodyWriter:
        'A milestone is a named date of the project, with what belongs to it. Make one with New milestone.',
      dialog: {
        newTitle: 'New milestone',
        editTitle: 'Edit milestone',
        name: 'Name',
        key: 'Key',
        keyHint: 'Lower-case letters, digits and hyphens. A gate file names the milestone by it.',
        date: 'Date',
        description: 'Description',
        create: 'Make milestone',
        save: 'Save',
        needDate: 'Enter a date.',
        needKey: 'Use 2 to 40 lower-case letters, digits and single hyphens.',
      },
      made: (name: string) => `Made the milestone ${name}.`,
      saved: (name: string) => `Saved the milestone ${name}.`,
      removeTitle: (name: string) => `Remove the milestone ${name}?`,
      removeBody: (cards: number) =>
        cards === 0
          ? 'No card names it. The milestone goes from the Timeline and the Calendar.'
          : `It is taken off ${plural(cards, 'card', 'cards')}. The cards stay.`,
      removeConfirm: 'Remove milestone',
      removed: (name: string) => `Removed the milestone ${name}.`,
      namedBy: (files: readonly string[]) => `Named by ${listOf(files)}`,
    },
    gantt: {
      what: 'The Gantt',
      zoom: 'Zoom',
      week: 'Week',
      month: 'Month',
      previous: 'Previous',
      next: 'Next',
      today: 'Today',
      form: 'Gantt form',
      chart: 'Chart',
      table: 'Table',
      rows: 'Cards on the chart',
      bar: (key: string, start: string, due: string, holder: string) =>
        `${key}, ${start} to ${due}, ${holder}`,
      startsBefore: (key: string) => `Starts before ${key} is due`,
      dates: 'Dates…',
      datesOf: (key: string) => `Dates of ${key}…`,
      notOnChart: 'Not on the chart',
      startsAndDue: (start: string, due: string) => `Starts ${start}, due ${due}`,
      startsOn: (start: string) => `Starts ${start}`,
      dueOn: (due: string) => `Due ${due}`,
      dueNoStart: (due: string) => `Due ${due}, no start date`,
      startsNoDue: (start: string) => `Starts ${start}, no due date`,
      noDates: 'No start date, no due date',
      columns: {
        card: 'Card',
        holder: 'Waiting on',
        start: 'Start',
        due: 'Due',
        blockedBy: 'Blocked by',
        dates: 'Dates',
      },
      nothing: 'None',
      emptyTitle: 'No card is on the chart in these weeks',
      emptyBody:
        'A card shows on the chart once it has a start date and a due date. Set them with Dates….',
      pickedUp: (key: string) =>
        `Picked up ${key}. Left and Right move it a day, with Shift a week. Space drops it, Escape puts it back.`,
      putBack: (key: string) => `Put ${key} back.`,
      notSaved: (message: string) => `The dates were not saved. ${message}`,
      dialog: {
        title: (key: string) => `Dates of ${key}`,
        start: 'Start date',
        due: 'Due date',
        noStart: 'No start date',
        noDue: 'No due date',
        save: 'Save dates',
      },
    },
    views: {
      button: 'Views',
      save: 'Save this view…',
      yours: 'Yours',
      shared: 'Shared',
      dialogTitle: 'Save this view',
      name: 'Name',
      share: 'Share with the project',
      saveButton: 'Save view',
      saved: (name: string) => `Saved the view ${name}.`,
      open: (name: string) => `View: ${name}`,
      options: (name: string) => `Options for the view ${name}`,
      rename: 'Rename…',
      renameTitle: 'Rename the view',
      renameButton: 'Rename',
      shareItem: 'Share with the project',
      unshare: 'Stop sharing',
      sharedNow: (name: string) => `${name} is shared with the project.`,
      unsharedNow: (name: string) => `${name} is yours alone now.`,
      remove: 'Remove…',
      removeTitle: (name: string) => `Remove the view ${name}?`,
      removeBody: 'The view goes from the Views menu. The cards stay as they are.',
      removeConfirm: 'Remove view',
      removed: (name: string) => `Removed the view ${name}.`,
    },
  },

  /** Review: its two views, the asset's view and the post's block. */
  review: {
    view: (view: 'assets' | 'posts') => ({ assets: 'Assets', posts: 'Posts' })[view],
    noProjectsTitle: 'No project to show',
    noProjectsBody: 'Marketing shows the assets and posts of a project you may read.',
    nothingPosted: 'Nothing here is posted or uploaded.',
    /** After the count, which is drawn at 600: "2 open", "1 approved", "1 needs changes". */
    countWord: { open: 'open', approved: 'approved', changes: 'needs changes' },
    filterLabel: 'Show',
    filter: (filter: 'needs_ok' | 'new' | 'changes' | 'approved' | 'all') =>
      ({
        needs_ok: 'Needs your approval',
        new: 'New since your last visit',
        changes: 'Needs changes',
        approved: 'Approved',
        all: 'All',
      })[filter],
    localesLabel: 'Languages',
    localesNow: (names: string) => `Languages, now ${names}`,
    allLocales: 'All languages',
    markAllSeen: 'Mark all seen',
    markedSeen: 'Everything here is seen. New since your last visit starts from now.',
    what: 'The assets',
    assetWhat: 'The asset',
    emptyTitle: 'No assets yet',
    emptyBody:
      'An asset shows here once an agent proposes it, or someone runs turnkeel asset propose.',
    emptyFilteredTitle: 'No asset matches this filter',
    emptyFilteredBody: 'Choose All to see every asset of the project.',
    place: (index: number, total: number) => `${index} of ${total}`,
    proposedBy: 'Proposed by',
    proposed: 'Proposed',
    by: 'by',
    turn: 'Turn:',
    // --- Where an asset stands ---
    needsYourOk: 'Needs your approval',
    open: 'Open',
    approved: 'Approved',
    needsChanges: 'Needs changes',
    approvedBy: (name: string, date: string) => `Approved by ${name}, ${date}`,
    changesBy: (name: string, date: string) =>
      `${name === 'you' ? 'You' : name} asked for changes, ${date}`,
    changedSinceYou: 'Changed since you approved',
    changedSince: (name: string) => `Changed since ${name} approved`,
    // --- On a person's word: the agent and the person, both ---
    /** "builder on Rita's word", "builder on your word": who decided or approved. */
    onWord: (agent: string, person: string) => `${agent} on ${possessive(person)} word`,
    /** The agent typed the quote, so it is the agent's quote, never the person's words. */
    quotedBy: (agent: string) => `As quoted by ${agent}`,
    approvedOnWord: (who: string) => `Approved by ${who}`,
    redoneSinceYou: 'Redone since your note',
    redoneSince: (name: string) => `Redone since ${name}'s note`,
    // --- The asset's view ---
    approve: 'Approve',
    decisionLabel: 'Decision',
    moreFor: (title: string) => `More for ${title}`,
    archive: 'Archive…',
    archiveTitle: (title: string) => `Archive ${title}?`,
    archiveBody:
      'The asset leaves Assets and Your turn. Its decision and notes stay in the event log. Archiving cannot be undone here.',
    archiveConfirm: 'Archive',
    archived: (title: string) => `Archived ${title}.`,
    archivedNote: 'This asset is archived. It is read-only.',
    figures: 'Languages',
    missing: (language: string) => `No ${language} version yet.`,
    missingLabel: (language: string) => `${language}, missing`,
    pictureOf: (title: string, language: string) => `${title}, ${language}`,
    proposerNote: 'Note from',
    noNote: 'No note.',
    yourNote: 'Your note',
    notePlaceholder: 'What should change? Saved as you type.',
    noteOn: (title: string) => `Your note on ${title}`,
    notesFromOthers: 'Notes from others',
    // --- The compare ---
    compare: 'Compare languages',
    compareTitle: (title: string) => `Compare the languages of ${title}`,
    compareIntro: 'Every language at the same scale.',
    showDifferences: 'Show differences',
    differencesNote: (who: string) =>
      `A dashed outline marks a language whose content is not the one ${who} decided on. Turnkeel keeps a fingerprint of what was decided, not a copy, so it outlines the whole picture.`,
    diffSame: (who: string, approved: boolean) =>
      approved
        ? `Same as ${who} approved`
        : `Unchanged since ${who === 'you' ? 'your' : `${who}'s`} note`,
    diffChanged: (date: string, who: string, approved: boolean) =>
      approved
        ? `Changed ${date}, after ${who} approved`
        : `Changed ${date}, after ${who === 'you' ? 'your' : `${who}'s`} note`,
    diffAdded: (who: string, approved: boolean) =>
      approved
        ? `Added after ${who} approved`
        : `Added after ${who === 'you' ? 'your' : `${who}'s`} note`,
    diffRemoved: (who: string, approved: boolean) =>
      approved
        ? `Removed after ${who} approved`
        : `Removed after ${who === 'you' ? 'your' : `${who}'s`} note`,
    // --- Draft in <language> ---
    draftIn: (language: string) => `Draft in ${language}`,
    draftInMenu: 'Draft in…',
    draftInLabel: (title: string) => `Draft in… for ${title}`,
    saveAs: (language: string) => `Save as ${language} text`,
    drafted: 'Drafted by the assistant',
    // --- Posts ---
    postsWhat: 'The posts',
    postsIntroWebhook:
      'When an approved post is due, Turnkeel hands it to your scheduler through the outbound webhook. Nothing is sent without a person’s approval.',
    postsIntroByHand:
      'This project has no outbound webhook. An approved post waits for someone to post it by hand, then mark it posted.',
    newPost: 'New post',
    noPostsTitle: 'No posts yet',
    noPostsBody: 'A post shows here once someone writes it with New post, or an agent adds one.',
    noDate: 'No date yet',
    projected: 'Projected',
    postState: (status: PostStatus, canApprove: boolean) =>
      ({
        draft: 'Draft',
        needs_ok: canApprove ? 'Needs your approval' : 'Waits for approval',
        approved: 'Approved',
        sending: 'Sending',
        posted: 'Posted',
        failed: 'Failed',
        skipped: 'Skipped',
      })[status],
    part: (index: number, total: number) => `Part ${index} of ${total}`,
    pollOptions: 'Poll options',
    media: 'Media',
    goesWith: 'Goes with',
    linkInPost: 'Link in the post:',
    // --- How a post did ---
    postedOn: 'Posted',
    trackedLink: 'Tracked link',
    postedLink: 'Link on the network',
    postedLinkNone: 'No link yet.',
    postedLinkAdd: 'Add link',
    postedLinkEdit: 'Edit link',
    postedLinkSave: 'Save link',
    postedLinkCancel: 'Cancel',
    postedLinkHint:
      'Paste the post’s own link on Instagram, Threads, X, YouTube or TikTok, so a connection to that network can count its views, likes and replies for this post.',
    postedLinkMatched:
      'A connection to this network matches its figures to this post from its next run.',
    trackedHint: (key: string) =>
      `Put this link in the post. Your analytics then count its visits under ${key}.`,
    trackedNoLink:
      'The post has no link. Add these values to the address it points to, so its visits can be counted.',
    trackedNotWeb:
      'The link in the post is not a web address. Add these values to the address it points to, so its visits can be counted.',
    copyLink: 'Copy link',
    copyValues: 'Copy values',
    copyTracked: (title: string) => `Copy the tracked link of ${title}`,
    trackedLinkCopied: 'Copied the tracked link.',
    trackedValuesCopied: 'Copied the values.',
    trackedCopyFailed: 'It could not be copied. Select it and copy it by hand.',
    howItDid: 'How it did',
    howItDidSince: (date: string) => `How it did since it was sent on ${date}`,
    noFiguresYet:
      'No figures yet. They show once an agent or a person reports clicks, sign-ups, views, likes, comments or shares for this post.',
    noFigure: 'No figure yet',
    clicks: 'Clicks',
    signups: 'Sign-ups',
    views: 'Views',
    likes: 'Likes',
    comments: 'Comments',
    shares: 'Shares',
    onTheNetwork: 'On the network, the newest count measured',
    signupsPer100: 'Sign-ups per 100 clicks',
    actual: 'Actual',
    aConnector: 'a connector',
    anAgentSource: 'an agent',
    aPersonSource: 'a person',
    reportedBy: (names: readonly string[], time: string) =>
      `From ${names.join(', ')}, last reported ${time}`,
    showPosts: (which: 'all' | 'results') =>
      ({ all: 'All posts', results: 'Sent, with figures' })[which],
    noResultsTitle: 'No sent post has figures yet',
    noResultsBody:
      'A sent post shows its clicks and sign-ups once an agent or a person reports them for its key.',
    how: 'How to post it',
    openResult: 'Open the post',
    sentByWebhook: 'Sent by the outbound webhook',
    /** A post the importer wrote: it was never sent from Turnkeel. */
    importedFromHub: 'Imported from the project hub',
    willSendSoon: 'Once approved, it waits for a date or for Send now.',
    // An approved post for the webhook with no date waits.
    noDateWaits: 'Approved, no date: set a date or Send now',
    sentNow: 'Sent to the outbound webhook.',
    // What the receiver said, as text.
    receiverSaid: (said: string) => `The webhook said: “${said}”`,
    willSendAt: (time: string) => `Once approved, the outbound webhook gets it at ${time}.`,
    sendsSoon: 'The outbound webhook gets it within a minute.',
    sendsAt: (time: string) => `The outbound webhook gets it at ${time}.`,
    postByHand: 'Post it by hand, then mark it posted.',
    // --- Filters and grouping ---
    campaign: 'Campaign',
    campaignHint: 'A name for posts that belong together, such as Launch week. It is not sent.',
    searchPosts: 'Search posts',
    search: 'Search',
    channelFilter: (names: readonly string[]) =>
      names.length === 0 ? 'Channel: all' : `Channel: ${names.join(', ')}`,
    statusFilter: 'Status',
    statusChoice: (
      which: 'all' | 'waiting' | 'draft' | 'approved' | 'posted' | 'failed' | 'skipped',
    ) =>
      ({
        all: 'All',
        waiting: 'Needs approval',
        draft: 'Draft',
        approved: 'Approved',
        posted: 'Posted',
        failed: 'Failed',
        skipped: 'Skipped',
      })[which],
    dateFrom: 'From',
    dateTo: 'To',
    campaignFilter: 'Campaign',
    anyCampaign: 'All',
    noCampaign: 'No campaign',
    groupBy: 'Group by',
    group: (which: 'day' | 'week' | 'channel' | 'status' | 'campaign') =>
      ({ day: 'Day', week: 'Week', channel: 'Channel', status: 'Status', campaign: 'Campaign' })[
        which
      ],
    weekOf: (first: string, last: string) => `Week of ${first} to ${last}`,
    postCount: (count: number) => (count === 1 ? '1 post' : `${count} posts`),
    waitingCount: (count: number) => `${count} need${count === 1 ? 's' : ''} approval`,
    clearFilters: 'Clear filters',
    noMatchTitle: 'No post matches',
    noMatchBody: 'Change or clear the filters to see more posts.',
    shownOf: (shown: number, total: number) => `${shown} of ${total} posts`,
    // --- Suggestions ---
    suggestions: 'Suggestions',
    suggestionsHint: 'From what happened lately. Draft it adds a draft; nothing is posted.',
    noSuggestions: 'Nothing to suggest right now.',
    hiddenSuggestions: (count: number) =>
      count === 1 ? '1 put away with Not now.' : `${count} put away with Not now.`,
    suggestionRelease: (version: string) => `Release ${version} went out`,
    suggestionReleaseLine: (day: string) => `On ${day}, from Releases. No post names it yet.`,
    suggestionBuild: (key: string) => `Build ${key} was posted`,
    suggestionBuildLine: (title: string) => `${title}. No post names it yet.`,
    suggestionQuiet: (channel: string) => `Nothing queued for ${channel}`,
    suggestionQuietLine: (last: string, days: number) =>
      `Last post went out ${last}. Nothing in the queue for the next ${days} days.`,
    suggestionLate: (title: string) => `${title} is approved but not sent`,
    suggestionLateLine: (channel: string, due: string) =>
      `${channel}, due ${due}. Post it, or change its date.`,
    draftIt: 'Draft it',
    notNow: 'Not now',
    openPost: 'Open post',
    draftAdded: 'Draft added to the queue.',
    notNowDone: 'Hidden from you for 7 days.',
    // --- Ask ---
    askTitle: 'Ask',
    askPlaceholder: 'Three posts for the launch on 21 Nov: X, LinkedIn, Mastodon.',
    whoDrafts: 'Who drafts it',
    theAssistant: 'The assistant, now',
    agentAsCard: (name: string) => `${name} (agent), as a card`,
    askHint: 'Drafts land in the queue as Draft. A person approves each one.',
    askNoWay: 'Turn the assistant on in Settings, or add an agent, to ask for drafts.',
    addDrafts: (count: number) =>
      count === 1 ? 'Add 1 draft to the queue' : `Add ${count} drafts to the queue`,
    draftsAdded: (count: number) =>
      count === 1 ? '1 draft added to the queue.' : `${count} drafts added to the queue.`,
    noDraftsInAnswer: 'No post could be read from this answer. Ask again, or copy it.',
    askCardTitle: (request: string) => `Draft posts: ${request}`,
    askCardBody: (request: string) =>
      `Draft these posts into Posts as Draft. A person approves each one; send nothing.\n\n${request}`,
    cardMade: (key: string) => `Card ${key} made for the agent.`,
    action: (
      action:
        | 'submit'
        | 'approve'
        | 'retry'
        | 'unapprove'
        | 'posted'
        | 'send_now'
        | 'restore'
        | 'edit'
        | 'copy'
        | 'skip',
    ) =>
      ({
        send_now: 'Send now',
        submit: 'Submit for approval',
        approve: 'Approve',
        retry: 'Try again',
        unapprove: 'Undo approval',
        posted: 'Mark posted',
        restore: 'Bring back',
        edit: 'Edit',
        copy: 'Copy text',
        skip: 'Skip',
      })[action],
    actionLabel: (action: string, title: string) => `${action}: ${title}`,
    moved: (move: 'submit' | 'approve' | 'unapprove' | 'skip' | 'restore' | 'posted' | 'unpost') =>
      ({
        submit: 'Submitted for approval.',
        approve: 'Approved. Nothing is sent yet.',
        unapprove: 'The approval is undone.',
        skip: 'Skipped.',
        restore: 'Back in the queue. It needs approval again.',
        posted: 'Marked posted.',
        unpost: 'No longer marked posted. It is approved again.',
      })[move],
    copied: 'Copied the text.',
    copyFailed: 'The text could not be copied. Select it and copy it by hand.',
    replaceText: "Replace the post's text",
    replaceClears: 'Replacing the text clears the approval.',
    // --- New post and Edit ---
    newTitle: 'New post',
    editTitle: (title: string) => `Edit ${title}`,
    fieldTitle: 'Title',
    fieldTitleHint: 'The heading of the post here and in By hand. It is sent too.',
    channel: 'Channel',
    channelHint: 'Such as X, LinkedIn or Mastodon.',
    shape: 'Kind',
    shapeOne: 'One post',
    shapeThread: 'A thread',
    shapePoll: 'A poll',
    text: 'Text',
    question: 'Question',
    partLabel: (index: number) => `Part ${index}`,
    addPart: 'Add a part',
    removePart: (index: number) => `Remove part ${index}`,
    optionLabel: (index: number) => `Option ${index}`,
    addOption: 'Add an option',
    removeOption: (index: number) => `Remove option ${index}`,
    scheduledAt: 'Time',
    scheduledHint: 'When it goes out, in your time zone. Leave it empty for no fixed time.',
    plannedAt: 'Planned date',
    plannedHint: 'A projected date, for a post with no fixed time yet.',
    plannedNote: 'Note after the date',
    plannedNoteHint: 'Such as “on launch day”.',
    manual: 'Posted by hand',
    manualHint: 'Turnkeel never sends it. Someone posts it by hand, then marks it posted.',
    howHint: 'What to do when posting it by hand.',
    link: 'Link in the post',
    linkHint: 'Sent with the post.',
    asset: 'Goes with the asset',
    noAsset: 'No asset',
    addFile: 'Upload a file',
    uploading: 'Uploading…',
    removeFile: (name: string) => `Remove ${name}`,
    useAssetFile: (locale: string) => `Use the ${locale} file of the asset`,
    uploadFailed: 'The upload did not reach the server.',
    uploadRefused: (status: number) => `The upload was refused (${status}).`,
    submitNow: 'Submit for approval now',
    submitNowHint: 'Leave it off to keep it a draft until you submit it for approval.',
    create: 'Add post',
    save: 'Save',
    created: 'Added the post.',
    saved: 'Saved the post.',
    editClears:
      'This post is approved. Saving a change to what is sent clears the approval, and it needs approval again.',
    conflict: 'Someone else changed this post while you edited it. Nothing was overwritten.',
    theirs: (who: string, when: string) => `Theirs, from ${who}, ${when}`,
    keepMine: 'Keep mine',
    useTheirs: 'Use theirs',
    keptDraft: 'What you typed before is kept on this device and shown here. It is not saved yet.',
    discardDraft: 'Discard my changes',
    textConflict: 'Someone else changed the text of this post. Nothing was overwritten.',
    yourText: 'Your text',
    theirText: 'Their text',
    // --- Your turn ---
    ask: (ask: 'approve' | 'mark_posted' | 'try_again' | 'set_date') =>
      ({
        approve: 'Waits for approval',
        mark_posted: 'Post it by hand, then mark it posted',
        try_again: 'Sending failed. Try again',
        set_date: 'Approved, no date: set a date or Send now',
      })[ask],
    openInReview: 'Open in Marketing',
  },

  /** The Decisions log. */
  /** Analytics, a section of Marketing. */
  analytics: {
    title: 'Analytics',
    what: 'The figures',
    intro:
      'Clicks and sign-ups that agents and people report for each post, per channel and per post, and each channel’s followers. Only what was measured; nothing is estimated.',
    dates: 'Dates',
    lastDays: (days: number) => `Last ${days} days`,
    chooseDates: 'Choose dates',
    from: 'From',
    to: 'To',
    channel: 'Channel',
    allChannels: 'All channels',
    postsSent: 'Posts sent',
    postsSentNote: 'From the queue, posted in these days',
    clicks: 'Clicks',
    signups: 'Sign-ups',
    followers: 'Followers',
    followersOn: (channel: string, line: string) => `Followers on ${channel}: ${line}`,
    per100: 'Sign-ups per 100 clicks',
    per100Note: 'Only over posts where both were measured',
    noFiguresYet: 'No figures yet',
    actualFrom: (names: readonly string[], time: string) =>
      `Actual · from ${names.join(', ')}, last reported ${time}`,
    clicksByDay: 'Clicks by day',
    clicksByDayNote: 'A bar per day. A dot marks a day a post went out.',
    dayLine: (day: string, clicks: number | null, sent: number) =>
      `${day}: ${clicks === null ? 'no figure' : `${clicks.toLocaleString()} clicks`}${
        sent > 0 ? `, ${sent === 1 ? '1 post' : `${sent} posts`} sent` : ''
      }`,
    noClicksYet: 'No clicks reported for these days.',
    byChannel: 'By channel',
    sentColumn: 'Sent',
    best: 'Posts that did best',
    bestHint: 'Most sign-ups first, then most clicks.',
    noBest: 'No post has figures for these days.',
    whereFrom: 'Where figures come from',
    whereFromText:
      'An agent reports clicks or sign-ups for a post’s key with report_signals or turnkeel signal add, or a person adds them. An agent can also report a post’s views, likes, comments and shares, shown on the post in Posts, and a channel’s followers, shown here as the newest count up to the last day. A connection to Instagram, Threads, X, YouTube or TikTok reports its followers too, under that channel; where both report, the count measured last is shown. No analytics connector reports clicks or sign-ups yet.',
    noProjectsBody: 'Analytics shows the posts of a project you may read.',
    /** The App section. */
    app: {
      title: 'App',
      what: 'The app’s figures',
      intro:
        'What the app reports about its own use, one reading a day, over the dates above. The channel does not apply. Day counts add up over the days; totals, rolling counts and rates do not.',
      none: 'The app reported nothing for these days.',
      groups: {
        activation: 'Activation',
        accounts: 'Accounts',
        saves: 'Saves',
        processing: 'Processing',
        use: 'Use',
        sharing: 'Sharing',
        decide: 'Decide',
        pro: 'Pro trials',
        other: 'Other',
      } satisfies Record<AppMetricGroup, string>,
      /** The name of each key of the table; a key not here is shown as it is. */
      names: {
        'app.activation.first-save-24h': 'First save within 24 hours',
        'app.activation.three-saves-7d': 'Three saves within 7 days',
        'app.accounts.total': 'Accounts',
        'app.accounts.new': 'New accounts',
        'app.accounts.deleted': 'Accounts deleted',
        'app.active.day': 'Active accounts a day',
        'app.active.week': 'Active in the last 7 days',
        'app.saves.total': 'Saves',
        'app.saves.instagram': 'From Instagram',
        'app.saves.tiktok': 'From TikTok',
        'app.saves.youtube': 'From YouTube',
        'app.saves.x': 'From X',
        'app.saves.reddit': 'From Reddit',
        'app.saves.facebook': 'From Facebook',
        'app.saves.web': 'From the web',
        'app.processing.ready': 'Ready',
        'app.processing.needs-review': 'Needs review',
        'app.processing.failed': 'Failed',
        'app.processing.median-seconds': 'Median time to ready',
        'app.used': 'Used',
        'app.places.found': 'Places found',
        'app.places.saves': 'Places saved',
        'app.shared.collections': 'Collections shared',
        'app.shared.joined': 'Shared collections joined',
        'app.decide.rounds': 'Decide rounds',
        'app.pro.trials': 'Pro trials',
      } as Readonly<Record<string, string>>,
      summed: (days: number) => `${plural(days, 'day', 'days')} added up`,
      newest: (day: string) => `On ${day}, the newest day; not added up`,
      activeDay: (day: string, average: string, days: number) =>
        `On ${day}; ${average} a day on average over ${plural(days, 'day', 'days')}`,
      rate: (days: number, weighted: boolean) =>
        `Percent of that day’s new accounts; the average of ${plural(days, 'day', 'days')}${
          weighted ? ', weighted by new accounts' : ''
        }`,
      other: (day: string) =>
        `Newest value, on ${day}. Not a figure Turnkeel knows, so it is not added up.`,
      trend: (days: number, withFigure: number) =>
        `Each day of ${plural(days, 'day', 'days')}; ${withFigure} with a figure`,
      whereFrom:
        'The app reports these with report_signals or turnkeel signal add: usage readings whose key starts with app., one a key and day. Money does not count them. Agents read them with read_app_metrics.',
    },
  },

  pwa: {
    name: 'Turnkeel',
    shortName: 'Turnkeel',
    description: 'One founder, several products, and AI agents handing work to each other.',
  },
} as const;
