import type {
  Change,
  InboxItem,
  Release,
  Post,
  AgentSession,
  Asset,
  AssetDecision,
  AssetGroup,
  AssetNote,
  AssetVariant,
  Build,
  Decision,
  Feature,
  FileInfo,
  Gate,
  Step,
  StepMark,
  StepNote,
  StepReply,
  Agent,
  AgentScope,
  AgentToken,
  Card,
  CardTile,
  Party,
  StatusLine,
  Invitation,
  Member,
  PrincipalRef,
  Project,
  ProjectMember,
  User,
  Workspace,
  ChecklistItem,
  Label,
  LabelTag,
  Milestone,
  MilestoneBrief,
  Epic,
  EpicBrief,
  SavedView,
  TimeEntry,
} from '@turnkeel/protocol';
import type {
  agentSessions,
  assetDecisions,
  assetGroups,
  assetNotes,
  assetVariants,
  assets,
  builds,
  assistantCalls,
  connectorInstalls,
  listingRows,
  listings,
  assistantSettings,
  decisions,
  features,
  files,
  gateEvidence,
  gates,
  stepMarks,
  stepNotes,
  stepReplies,
  steps,
  agentTokens,
  agents,
  cards,
  invitations,
  parties,
  members,
  projectMembers,
  projects,
  statusLines,
  user,
  workspaces,
  checklistItems,
  labels,
  epics,
  milestones,
  recurrenceRules,
  savedViews,
  timeEntries,
  posts,
  reviewSeen,
  postSuggestionsHidden,
  releases,
  changes,
  inboxItems,
  personViews,
} from './schema/index.js';

export type WorkspaceRow = typeof workspaces.$inferSelect;
export type ProjectRow = typeof projects.$inferSelect;
export type MemberRow = typeof members.$inferSelect;
export type ProjectMemberRow = typeof projectMembers.$inferSelect;
export type InvitationRow = typeof invitations.$inferSelect;
export type UserRow = typeof user.$inferSelect;
export type AgentRow = typeof agents.$inferSelect;
export type AgentTokenRow = typeof agentTokens.$inferSelect;
export type PartyRow = typeof parties.$inferSelect;
export type CardRow = typeof cards.$inferSelect;
export type StatusLineRow = typeof statusLines.$inferSelect;
export type AgentSessionRow = typeof agentSessions.$inferSelect;
export type FileRow = typeof files.$inferSelect;
export type BuildRow = typeof builds.$inferSelect;
export type FeatureRow = typeof features.$inferSelect;
export type StepRow = typeof steps.$inferSelect;
export type StepNoteRow = typeof stepNotes.$inferSelect;
export type StepMarkRow = typeof stepMarks.$inferSelect;
export type StepReplyRow = typeof stepReplies.$inferSelect;
export type GateRow = typeof gates.$inferSelect;
export type GateEvidenceRow = typeof gateEvidence.$inferSelect;
export type AssetGroupRow = typeof assetGroups.$inferSelect;
export type AssetRow = typeof assets.$inferSelect;
export type AssetVariantRow = typeof assetVariants.$inferSelect;
export type AssetDecisionRow = typeof assetDecisions.$inferSelect;
export type AssetNoteRow = typeof assetNotes.$inferSelect;
export type PostRow = typeof posts.$inferSelect;
export type ReviewSeenRow = typeof reviewSeen.$inferSelect;
export type DecisionRow = typeof decisions.$inferSelect;
export type AssistantSettingsRow = typeof assistantSettings.$inferSelect;
export type AssistantCallRow = typeof assistantCalls.$inferSelect;
export type ListingRow = typeof listings.$inferSelect;
export type ListingRowRow = typeof listingRows.$inferSelect;
export type ConnectorInstallRow = typeof connectorInstalls.$inferSelect;
export type MilestoneRow = typeof milestones.$inferSelect;
export type LabelRow = typeof labels.$inferSelect;
export type ChecklistItemRow = typeof checklistItems.$inferSelect;
export type SavedViewRow = typeof savedViews.$inferSelect;
export type RecurrenceRuleRow = typeof recurrenceRules.$inferSelect;
export type TimeEntryRow = typeof timeEntries.$inferSelect;

/** Who writes a row, and when. `at` is the server's clock unless given. */
export interface Stamp {
  by: PrincipalRef;
  at?: Date;
  /**
   * A new row's `createdAt` when it is not `at`. Only the importer gives one: it writes the
   * times its source gives, a card's oldest known time and its `updatedAt`.
   */
  createdAt?: Date;
}

/** The four columns a new row gets from a stamp. */
export function created(stamp: Stamp) {
  const at = stamp.at ?? new Date();
  return {
    createdAt: stamp.createdAt ?? at,
    createdByKind: stamp.by.kind,
    createdById: stamp.by.id,
    updatedAt: at,
    updatedByKind: stamp.by.kind,
    updatedById: stamp.by.id,
  };
}

/** The two columns a changed row gets from a stamp. */
export function updated(stamp: Stamp) {
  return {
    updatedAt: stamp.at ?? new Date(),
    updatedByKind: stamp.by.kind,
    updatedById: stamp.by.id,
  };
}

interface AuditColumns {
  createdAt: Date;
  createdByKind: PrincipalRef['kind'];
  createdById: string;
  updatedAt: Date;
  updatedByKind: PrincipalRef['kind'];
  updatedById: string;
}

function audit(row: AuditColumns) {
  return {
    createdAt: row.createdAt.toISOString(),
    createdBy: { kind: row.createdByKind, id: row.createdById },
    updatedAt: row.updatedAt.toISOString(),
    updatedBy: { kind: row.updatedByKind, id: row.updatedById },
  };
}

const iso = (value: Date | null) => (value === null ? null : value.toISOString());

/** Rows as the objects of `@turnkeel/protocol`, which is how they leave the server. */
export function toWorkspace(row: WorkspaceRow): Workspace {
  return {
    id: row.id,
    workspaceId: row.id,
    name: row.name,
    slug: row.slug,
    baseCurrency: row.baseCurrency,
    timeZone: row.timeZone,
    planning: {
      recurring: row.planning.recurring !== false,
      timeTracking: row.planning.timeTracking !== false,
      gantt: row.planning.gantt !== false,
      savedViews: row.planning.savedViews !== false,
    },
    tabsOff: inViewOrder(row.tabsOff),
    tabsKeptAt: iso(row.tabsKeptAt),
    demo: row.demo,
    deletedAt: iso(row.deletedAt),
    ...audit(row),
  };
}

export function toProject(row: ProjectRow): Project {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    name: row.name,
    key: row.key,
    slug: row.slug,
    kind: row.kind,
    launchDate: row.launchDate,
    launchMilestoneId: row.launchMilestoneId,
    locales: row.locales,
    repoUrl: row.repoUrl,
    shipsTo: row.shipsTo,
    changelogPublic: row.changelogPublic,
    archivedAt: iso(row.archivedAt),
    ...audit(row),
  };
}

export function toMember(row: MemberRow): Member {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    userId: row.userId,
    role: row.role,
    handle: row.handle,
    ...audit(row),
  };
}

export function toProjectMember(row: ProjectMemberRow): ProjectMember {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    projectId: row.projectId,
    userId: row.userId,
    role: row.role,
    ...audit(row),
  };
}

/** The invitation without the hash of its token, which never leaves this package. */
export function toInvitation(row: InvitationRow): Invitation {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    email: row.email,
    role: row.role,
    projectId: row.projectId,
    invitedBy: row.invitedBy,
    expiresAt: row.expiresAt.toISOString(),
    acceptedAt: iso(row.acceptedAt),
    revokedAt: iso(row.revokedAt),
    ...audit(row),
  };
}

export function toUser(row: UserRow): User {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    emailVerified: row.emailVerified,
    createdAt: row.createdAt.toISOString(),
  };
}

export function toAgent(row: AgentRow): Agent {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    name: row.name,
    kind: row.kind,
    ownerUserId: row.ownerUserId,
    disabledAt: iso(row.disabledAt),
    ...audit(row),
  };
}

/** The token without its hash, which never leaves this package. */
export function toAgentToken(row: AgentTokenRow): AgentToken {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    agentId: row.agentId,
    name: row.name,
    prefix: row.prefix,
    scopes: row.scopes as AgentScope[],
    projectIds: row.projectIds,
    workspaceWide: row.workspaceWide,
    expiresAt: iso(row.expiresAt),
    revokedAt: iso(row.revokedAt),
    lastUsedAt: iso(row.lastUsedAt),
    spendCap:
      row.spendCap === null || row.spendCapCurrency === null
        ? null
        : { amount: row.spendCap, currency: row.spendCapCurrency },
    preset: row.preset === 'reporter' || row.preset === 'builder' ? row.preset : null,
    ...audit(row),
  };
}

export function toParty(row: PartyRow): Party {
  return { id: row.id, workspaceId: row.workspaceId, name: row.name, ...audit(row) };
}

/** A card as a person reads it. `projectKey` is its project's key as it is now: `APP` of `APP-12`. */
export function toCard(row: CardRow, projectKey: string): Card {
  const waiting =
    row.waitingPartyId === null && row.waitingUntil === null
      ? null
      : { partyId: row.waitingPartyId, until: row.waitingUntil, note: row.waitingNote };
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    projectId: row.projectId,
    number: row.number,
    key: `${projectKey}-${row.number}`,
    title: row.title,
    body: row.body,
    owner:
      row.ownerKind === null || row.ownerId === null
        ? null
        : { kind: row.ownerKind, id: row.ownerId },
    column: row.column,
    priority: row.priority,
    rank: row.rank,
    area: row.area,
    waitingFor: waiting,
    blockedBy: row.blockedBy,
    byHand: row.byHand,
    links: row.links.map((link) => ({ label: link.label, url: link.url })),
    source:
      row.sourceKind === null || row.sourceRef === null
        ? null
        : { kind: row.sourceKind, ref: row.sourceRef },
    doneAt: iso(row.doneAt),
    archivedAt: iso(row.archivedAt),
    rev: row.rev,
    titleBy: row.titleBy,
    bodyBy: row.bodyBy,
    titleDraft: row.titleDraft,
    bodyDraft: row.bodyDraft,
    dueOn: row.dueOn,
    startOn: row.startOn,
    milestoneId: row.milestoneId,
    labelIds: row.labelIds,
    recurrenceId: row.recurrenceId,
    epicId: row.epicId,
    ...audit(row),
  };
}

/** A card without its body: what a Board tile shows. */
export function toCardTile(row: CardRow, projectKey: string): CardTile {
  const tile: Partial<Card> = toCard(row, projectKey);
  delete tile.body;
  delete tile.bodyBy;
  delete tile.bodyDraft;
  return tile as CardTile;
}

export function toStatusLine(row: StatusLineRow): StatusLine {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    cardId: row.cardId,
    at: row.at.toISOString(),
    text: row.text,
    by: { kind: row.byKind, id: row.byId },
    source:
      row.sourceKind === null || row.sourceRef === null
        ? null
        : { kind: row.sourceKind, ref: row.sourceRef },
    draft: row.draft,
  };
}

// --- Sessions, files, builds, gates, assets and decisions -----------------------------

/** A session as a person reads it. `linked` is filled by the service, which knows the keys. */
export function toAgentSession(
  row: AgentSessionRow,
  needs: string | null,
  linked: AgentSession['linked'],
): AgentSession {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    agentId: row.agentId,
    projectId: row.projectId,
    tool: row.tool,
    externalId: row.externalId,
    title: row.title,
    titleIsDefault: !row.titleSet,
    state: row.state,
    line: row.line,
    needsKind: row.needsKind,
    needs,
    lastEventAt: row.lastEventAt.toISOString(),
    startedAt: row.startedAt.toISOString(),
    endedAt: iso(row.endedAt),
    openToolCalls: row.openToolCalls,
    pr: row.pr ?? null,
    linked,
    ...audit(row),
  };
}

export function toFile(row: FileRow): FileInfo {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    projectId: row.projectId,
    name: row.name,
    mime: row.mime,
    bytes: row.bytes,
    sha256: row.sha256,
    width: row.width,
    height: row.height,
    purpose: row.purpose,
    uploadedBy: { kind: row.uploadedByKind, id: row.uploadedById },
    readyAt: iso(row.readyAt),
    ...audit(row),
  };
}

export function toBuild(row: BuildRow, milestone: MilestoneBrief | null = null): Build {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    projectId: row.projectId,
    key: row.key,
    title: row.title,
    note: row.note,
    platform: row.platform,
    version: row.version,
    testers: row.testers,
    postedBy: { kind: row.postedByKind, id: row.postedById },
    textBy: row.textBy,
    sourceFile: row.sourceFile,
    agentReadAt: iso(row.agentReadAt),
    archivedAt: iso(row.archivedAt),
    milestone,
    ...audit(row),
  };
}

export function toFeature(row: FeatureRow): Feature {
  return {
    id: row.id,
    buildId: row.buildId,
    key: row.key,
    title: row.title,
    summary: row.summary,
    order: row.order,
    addedBy: row.addedById === null ? null : { kind: 'user', id: row.addedById },
    askTesters: row.askTesters,
    platform: row.platform,
  };
}

export function toStep(row: StepRow): Step {
  return {
    id: row.id,
    featureId: row.featureId,
    key: row.key,
    n: row.n,
    text: row.text,
    expect: row.expect,
    createdAt: row.createdAt.toISOString(),
    changedAt: iso(row.changedAt),
    removedAt: iso(row.removedAt),
    agentRun: row.agentRun ?? null,
  };
}

export function toStepNote(row: StepNoteRow): StepNote {
  return {
    id: row.id,
    stepId: row.stepId,
    userId: row.userId,
    text: row.text,
    rev: row.rev,
    at: row.at.toISOString(),
    agentId: row.agentId,
    quote: row.quote,
  };
}

export function toStepMark(row: StepMarkRow): StepMark {
  return {
    id: row.id,
    stepId: row.stepId,
    featureId: row.featureId,
    userId: row.userId,
    done: row.done,
    at: row.at.toISOString(),
    agentId: row.agentId,
    quote: row.quote,
  };
}

export function toStepReply(row: StepReplyRow): StepReply {
  return {
    id: row.id,
    stepId: row.stepId,
    by: { kind: row.byKind, id: row.byId },
    text: row.text,
    at: row.at.toISOString(),
  };
}

export function toGate(
  row: GateRow,
  evidence: readonly GateEvidenceRow[],
  checkInstall: Gate['checkInstall'] = null,
): Gate {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    projectId: row.projectId,
    key: row.key,
    set: row.set,
    area: row.area,
    title: row.title,
    body: row.body,
    order: row.order,
    waitsOn: { kind: row.waitsOnKind, id: row.waitsOnId },
    pass: row.pass,
    check: row.check ?? null,
    due: row.due,
    milestoneId: row.milestoneId,
    byHand: row.byHand,
    where: row.where,
    link: row.link,
    state: row.state,
    stateAt: iso(row.stateAt),
    stateBy:
      row.stateByKind === null || row.stateById === null
        ? null
        : { kind: row.stateByKind, id: row.stateById },
    stateAgentId: row.stateAgentId,
    stateQuote: row.stateQuote,
    evidence: evidence.map((entry) => ({
      id: entry.id,
      at: entry.at.toISOString(),
      by: { kind: entry.byKind, id: entry.byId },
      text: entry.text,
      url: entry.url,
      fileId: entry.fileId,
      result: entry.result,
    })),
    heldChange: row.heldChange ?? null,
    changedSincePassedAt: iso(row.changedSincePassedAt),
    sourceFile: row.sourceFile,
    removedAt: iso(row.removedAt),
    checkInstall: row.pass === 'check' ? checkInstall : null,
    ...audit(row),
  };
}

export function toAssetGroup(row: AssetGroupRow): AssetGroup {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    projectId: row.projectId,
    key: row.key,
    title: row.title,
    intro: row.intro,
    order: row.order,
    hidden: row.hidden,
    ...audit(row),
  };
}

export function toAsset(row: AssetRow): Asset {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    projectId: row.projectId,
    key: row.key,
    groupId: row.groupId,
    title: row.title,
    kind: row.kind,
    note: row.note,
    flags: row.flags,
    order: row.order,
    proposedBy: { kind: row.proposedByKind, id: row.proposedById },
    textBy: row.textBy,
    archivedAt: iso(row.archivedAt),
    ...audit(row),
  };
}

export function toAssetVariant(row: AssetVariantRow): AssetVariant {
  return {
    id: row.id,
    assetId: row.assetId,
    locale: row.locale,
    fileId: row.fileId,
    text: row.text,
    posterFileId: row.posterFileId,
    width: row.width,
    height: row.height,
    bytes: row.bytes,
    sha256: row.sha256,
    version: row.version,
    changedAt: row.changedAt.toISOString(),
    draft: row.draft,
  };
}

export function toAssetDecision(row: AssetDecisionRow): AssetDecision {
  return {
    status: row.status,
    by: { kind: row.byKind, id: row.byId },
    at: row.at.toISOString(),
    versions: row.versions,
    hashes: row.hashes,
    agentId: row.agentId,
    quote: row.quote,
  };
}

export function toAssetNote(row: AssetNoteRow): AssetNote {
  return {
    id: row.id,
    assetId: row.assetId,
    userId: row.userId,
    text: row.text,
    rev: row.rev,
    at: row.at.toISOString(),
    agentId: row.agentId,
    quote: row.quote,
  };
}

export function toDecision(row: DecisionRow): Decision {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    projectId: row.projectId,
    title: row.title,
    words: row.words,
    decidedBy:
      row.decidedByKind === null || row.decidedById === null
        ? null
        : { kind: row.decidedByKind, id: row.decidedById },
    decidedOn: row.decidedOn,
    status: row.status,
    statusBy:
      row.statusByKind === null || row.statusById === null
        ? null
        : { kind: row.statusByKind, id: row.statusById },
    statusAt: iso(row.statusAt),
    statusOnWordOf:
      row.statusOnWordOfId === null ? null : { kind: 'user', id: row.statusOnWordOfId },
    statusQuote: row.statusQuote,
    context: row.context,
    source:
      row.source === null
        ? null
        : {
            kind: row.source.kind as 'session' | 'message' | 'doc' | 'other',
            ref: row.source.ref,
            note: row.source.note,
          },
    supersedesId: row.supersedesId,
    replacedById: row.replacedById,
    tags: row.tags,
    recordedBy: { kind: row.recordedByKind, id: row.recordedById },
    textBy: row.textBy,
    rev: row.rev,
    ...audit(row),
  };
}

// --- Planning -------------------------------------------------------------------------

export function toMilestone(row: MilestoneRow, launch: boolean): Milestone {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    projectId: row.projectId,
    key: row.key,
    name: row.name,
    on: row.on,
    description: row.description,
    removedAt: iso(row.removedAt),
    launch,
    ...audit(row),
  };
}

export function toMilestoneBrief(row: MilestoneRow): MilestoneBrief {
  return { id: row.id, key: row.key, name: row.name, on: row.on };
}

/** An epic. */
export function toEpic(row: EpicRow): Epic {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    projectId: row.projectId,
    key: row.key,
    name: row.name,
    why: row.why,
    doneWhen: row.doneWhen,
    milestoneId: row.milestoneId,
    state: row.state,
    proposedBy:
      row.proposedByKind === null || row.proposedById === null
        ? null
        : { kind: row.proposedByKind, id: row.proposedById },
    textBy: row.textBy,
    removedAt: iso(row.removedAt),
    ...audit(row),
  };
}

export function toLabel(row: LabelRow): Label {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    projectId: row.projectId,
    name: row.name,
    colour: row.colour,
    removedAt: iso(row.removedAt),
    ...audit(row),
  };
}

export function toLabelTag(row: LabelRow): LabelTag {
  return { id: row.id, name: row.name, colour: row.colour };
}

export function toChecklistItem(row: ChecklistItemRow): ChecklistItem {
  return {
    id: row.id,
    cardId: row.cardId,
    text: row.text,
    rank: row.rank,
    done: row.done,
    doneBy:
      row.doneByKind === null || row.doneById === null
        ? null
        : { kind: row.doneByKind, id: row.doneById },
    doneAt: iso(row.doneAt),
    textBy: row.textBy,
  };
}

export function toSavedView(row: SavedViewRow): SavedView {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    projectId: row.projectId,
    ownerUserId: row.ownerUserId,
    name: row.name,
    shared: row.shared,
    view: row.view,
    query: row.query,
    ...audit(row),
  };
}

export function toTimeEntry(row: TimeEntryRow): TimeEntry {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    projectId: row.projectId,
    cardId: row.cardId,
    userId: row.userId,
    on: row.on,
    minutes: row.minutes,
    note: row.note,
    ...audit(row),
  };
}

/** A post as `@turnkeel/protocol` has it. */
export function toPost(row: PostRow): Post {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    projectId: row.projectId,
    assetId: row.assetId,
    title: row.title,
    channel: row.channel,
    text: row.text,
    thread: row.thread,
    poll: row.poll,
    fileIds: row.fileIds,
    scheduledAt: iso(row.scheduledAt),
    plannedAt: row.plannedAt,
    plannedNote: row.plannedNote,
    manual: row.manual,
    how: row.how,
    link: row.link,
    status: row.status,
    postedAt: iso(row.postedAt),
    postedUrl: row.postedUrl,
    approvedBy:
      row.approvedByKind === null || row.approvedById === null
        ? null
        : { kind: row.approvedByKind, id: row.approvedById },
    approvedAt: iso(row.approvedAt),
    approvedAgentId: row.approvedAgentId,
    approvedQuote: row.approvedQuote,
    result: row.result,
    error: row.error,
    receiverSaid: row.receiverSaid,
    source: row.source,
    textBy: row.textBy,
    textDraft: row.textDraft,
    campaign: row.campaign,
    rev: row.rev,
    ...audit(row),
  };
}

/**
 * An inbox item as the API answers it. `line` is the cost line that came from it, when one
 * did: a suggested receipt, or a receipt once a person confirmed it.
 */
export function toInboxItem(
  row: InboxItemRow,
  cardKey: string | null,
  line: { id: string | null; suggested: boolean } | null = null,
): InboxItem {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    projectId: row.projectId,
    source: row.source,
    externalId: row.externalId,
    from: row.from,
    subject: row.subject,
    text: row.text,
    rating: row.rating,
    locale: row.locale,
    receivedAt: row.receivedAt.toISOString(),
    status: row.status,
    cardId: row.cardId,
    cardKey,
    receipt:
      line !== null
        ? { state: line.suggested ? 'suggested' : 'receipt', costLineId: line.id }
        : row.receiptDismissedAt !== null
          ? { state: 'dismissed', costLineId: null }
          : null,
    ...audit(row),
  };
}
