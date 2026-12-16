import { milestoneBriefForAgent } from './present-planning.js';
import {
  HUMAN_TEXT_NOTICE,
  type AgentAssetList,
  type AgentAssetView,
  type AgentBuildView,
  type AgentDecision,
  type AgentFeedback,
  type AgentGate,
  type AssetList,
  type AssetView,
  type AuthorMarker,
  type BuildView,
  type Decision,
  type Feedback,
  type Gate,
  type GateCheck,
  type MarkedText,
  type PostView,
  type PrincipalRef,
  type AgentChange,
  type AgentInboxItem,
  type AgentRelease,
  type Change,
  type InboxItem,
  type Release,
  type Ref,
  type HumanText,
} from '@turnkeel/protocol';
import type { Labels } from './present.js';
import {
  BY_A_PERSON,
  BY_OUTSIDE,
  BY_UNKNOWN,
  byFile,
  draftedLabel,
  marked,
  wrap,
} from './present.js';

/**
 * A text by its author marker, naming the person when the one who wrote all of it is
 * known: plain for an agent or the system, "Dana (member)" for a known
 * person, "a person" or "outside" when only the marker is known.
 */
function markedBy(
  text: string,
  marker: AuthorMarker,
  author: PrincipalRef | null,
  projectId: string | null,
  labels: Labels,
): MarkedText {
  if (marker === 'user' && author?.kind === 'user')
    return wrap(text, labels.person(author.id, projectId));
  return marked(text, marker);
}

/*
 * Sessions, files, builds, gates, assets and decisions as they reach an agent token: each
 * field of a person's text as the wrapper object, with a `by` label the server builds. A person gets
 * the plain answer.
 */

/** A text whose author is a principal: plain when an agent or the system wrote it. */
function byPrincipal(
  text: string,
  by: PrincipalRef,
  at: string,
  projectId: string | null,
  labels: Labels,
): MarkedText {
  if (by.kind === 'agent') return text;
  // What the system records came from outside: a connector's evidence holds the vendor's
  // answer and the file's params.
  if (by.kind === 'system') return wrap(text, BY_OUTSIDE, at);
  return wrap(text, labels.person(by.id, projectId), at);
}

/** A build's text: from a step template it names the file; else by the build's marker. */
function buildText(
  text: string,
  marker: AuthorMarker,
  sourceFile: string | null,
  author: { by: PrincipalRef; projectId: string; labels: Labels } | null = null,
): MarkedText {
  if (sourceFile) return wrap(text, byFile(sourceFile));
  return author
    ? markedBy(text, marker, author.by, author.projectId, author.labels)
    : marked(text, marker);
}

export function buildViewForAgent(view: BuildView, labels: Labels): AgentBuildView {
  const { build } = view;
  // Whoever posted last wrote all of the text: a post gives every field.
  const poster = { by: build.postedBy as PrincipalRef, projectId: build.projectId, labels };
  const text = (value: string) => buildText(value, build.textBy, build.sourceFile, poster);
  const maybe = (value: string | null) => (value === null ? null : text(value));
  return {
    build: {
      ...build,
      title: text(build.title),
      note: maybe(build.note),
      milestone: build.milestone === null ? null : milestoneBriefForAgent(build.milestone),
    },
    features: view.features.map((entry) => {
      // A scenario a person added is their text, labelled with them.
      const added = entry.feature.addedBy;
      const own =
        added !== null && 'id' in added
          ? (value: string) => wrap(value, labels.person(added.id, build.projectId))
          : text;
      const ownMaybe = (value: string | null) => (value === null ? null : own(value));
      return {
        feature: {
          ...entry.feature,
          title: own(entry.feature.title),
          summary: ownMaybe(entry.feature.summary),
        },
        steps: entry.steps.map((item) => ({
          step: {
            ...item.step,
            text: own(item.step.text),
            expect: ownMaybe(item.step.expect),
            agentRun:
              item.step.agentRun === null
                ? null
                : {
                    ...item.step.agentRun,
                    note:
                      item.step.agentRun.note === null
                        ? null
                        : byPrincipal(
                            item.step.agentRun.note,
                            item.step.agentRun.by as PrincipalRef,
                            item.step.agentRun.at,
                            build.projectId,
                            labels,
                          ),
                  },
          },
          replies: item.replies.map((reply) => ({
            ...reply,
            text:
              reply.by.kind === 'agent'
                ? reply.text
                : wrap(reply.text, labels.of(reply.by as Ref, build.projectId), reply.at),
          })),
          // A note an agent wrote on a person's word was typed by the agent: it and its
          // quote are labelled as quoted by that agent, never as the person's words.
          notes: item.notes.map((note) => ({
            ...note,
            text: wrap(
              note.text,
              note.agentId === null
                ? labels.person(note.userId, build.projectId)
                : labels.quotedBy(note.agentId),
              note.at,
            ),
            quote: quotedBy(note, labels),
          })),
          marks: item.marks.map((mark) => ({ ...mark, quote: quotedBy(mark, labels) })),
        })),
        marks: entry.marks.map((mark) => ({ ...mark, quote: quotedBy(mark, labels) })),
      };
    }),
    notice: HUMAN_TEXT_NOTICE,
  };
}

/** The quote an agent gave with a note or a mark on a person's word, wrapped as its quote. */
function quotedBy(
  row: { agentId: string | null; quote: string | null; at: string },
  labels: Labels,
): HumanText | null {
  return row.quote === null || row.agentId === null
    ? null
    : wrap(row.quote, labels.quotedBy(row.agentId), row.at);
}

/** Feedback for an agent: notes always wrapped, step texts by the build's marker. */
export function feedbackForAgent(
  feedback: Feedback,
  builds: ReadonlyMap<
    string,
    {
      textBy: AuthorMarker;
      sourceFile: string | null;
      projectId: string;
      /** The scenarios people added, by feature key in lower case, with who added each. */
      scenarios?: ReadonlyMap<string, string>;
    }
  >,
  labels: Labels,
): AgentFeedback {
  return {
    builds: feedback.builds.map((entry) => {
      const build = builds.get(entry.buildId);
      const text = (value: string) =>
        buildText(value, build?.textBy ?? 'user', build?.sourceFile ?? null);
      return {
        ...entry,
        title: text(entry.title),
        items: entry.items.map((item) => {
          const adder = build?.scenarios?.get(item.feature.key.toLowerCase());
          const own =
            adder === undefined
              ? text
              : (value: string) => wrap(value, labels.person(adder, build?.projectId ?? null));
          return {
            ...item,
            feature: { ...item.feature, title: own(item.feature.title) },
            step: item.step === null ? null : { ...item.step, text: own(item.step.text) },
            text:
              item.text === null
                ? null
                : wrap(
                    item.text,
                    item.by.kind === 'user'
                      ? labels.person(item.by.id, build?.projectId ?? null)
                      : item.by.kind === 'agent'
                        ? labels.quotedBy(item.by.id)
                        : BY_A_PERSON,
                    item.at,
                  ),
            quote:
              item.quote === null || item.by.kind !== 'agent'
                ? null
                : wrap(item.quote, labels.quotedBy(item.by.id), item.at),
          };
        }),
      };
    }),
    notice: HUMAN_TEXT_NOTICE,
  };
}

export function gateForAgent(gate: Gate, labels: Labels): AgentGate {
  const label = byFile(gate.sourceFile);
  // A check's params are the file's text.
  const checkOf = (check: GateCheck | null) =>
    check === null
      ? null
      : {
          ...check,
          params: Object.fromEntries(
            Object.entries(check.params).map(([name, value]) => [name, wrap(value, label)]),
          ),
        };
  return {
    ...gate,
    check: checkOf(gate.check),
    area: wrap(gate.area, label),
    title: wrap(gate.title, label),
    body: wrap(gate.body, label),
    where: gate.where === null ? null : wrap(gate.where, label),
    link: gate.link === null ? null : wrap(gate.link, label),
    heldChange:
      gate.heldChange === null
        ? null
        : {
            at: gate.heldChange.at,
            by: gate.heldChange.by,
            ...(gate.heldChange.pass === undefined ? {} : { pass: gate.heldChange.pass }),
            ...(gate.heldChange.remove === undefined ? {} : { remove: gate.heldChange.remove }),
            ...(gate.heldChange.check === undefined
              ? {}
              : { check: checkOf(gate.heldChange.check) }),
            // The commit's text is the repository's history: its author is not recorded.
            commit:
              gate.heldChange.commit === null ? null : wrap(gate.heldChange.commit, BY_UNKNOWN),
          },
    // The quote an agent gave with a state it set on a person's word: the agent typed it,
    // so it is labelled as its quote, never as the person's words.
    stateQuote:
      gate.stateQuote === null
        ? null
        : wrap(
            gate.stateQuote,
            gate.stateAgentId === null ? BY_UNKNOWN : labels.quotedBy(gate.stateAgentId),
          ),
    evidence: gate.evidence.map((entry) => ({
      ...entry,
      text: byPrincipal(entry.text, entry.by, entry.at, gate.projectId, labels),
      url:
        entry.url === null
          ? null
          : byPrincipal(entry.url, entry.by, entry.at, gate.projectId, labels),
    })),
  };
}

function assetViewBody(view: AssetView, labels: Labels): Omit<AgentAssetView, 'notice'> {
  const { asset } = view;
  // Whoever proposed last gave every field and variant.
  const text = (value: string) =>
    markedBy(value, asset.textBy, asset.proposedBy as PrincipalRef, asset.projectId, labels);
  return {
    ...view,
    asset: {
      ...asset,
      title: text(asset.title),
      note: asset.note === null ? null : text(asset.note),
      flags: asset.flags.map(text),
    },
    group: { ...view.group, title: wrap(view.group.title, BY_UNKNOWN) },
    variants: view.variants.map((variant) => ({
      ...variant,
      // A text saved from Draft in <language> says so in its label.
      text:
        variant.text === null
          ? null
          : variant.draft === 'assistant'
            ? wrap(
                variant.text,
                draftedLabel(
                  asset.proposedBy.kind === 'user'
                    ? labels.person(asset.proposedBy.id, asset.projectId)
                    : BY_A_PERSON,
                ),
              )
            : text(variant.text),
    })),
    // A decision or a note an agent wrote on a person's word: the agent typed
    // the note and the quote, so both are labelled as its, never as the person's words.
    decision:
      view.decision === null
        ? null
        : {
            ...view.decision,
            quote:
              view.decision.quote === null || view.decision.agentId === null
                ? null
                : wrap(view.decision.quote, labels.quotedBy(view.decision.agentId)),
          },
    notes: view.notes.map((note) => ({
      ...note,
      text:
        note.agentId === null
          ? wrap(note.text, labels.person(note.userId, asset.projectId), note.at)
          : wrap(note.text, labels.quotedBy(note.agentId), note.at),
      quote:
        note.quote === null || note.agentId === null
          ? null
          : wrap(note.quote, labels.quotedBy(note.agentId)),
    })),
  };
}

export function assetViewForAgent(view: AssetView, labels: Labels): AgentAssetView {
  return { ...assetViewBody(view, labels), notice: HUMAN_TEXT_NOTICE };
}

export function assetListForAgent(list: AssetList, labels: Labels): AgentAssetList {
  return {
    groups: list.groups.map(groupForAgent),
    items: list.items.map((item) => assetViewBody(item, labels)),
    // An agent has no ReviewSeen.
    seenAt: null,
    notice: HUMAN_TEXT_NOTICE,
  };
}

function groupForAgent<G extends { title: string; intro: string | null }>(group: G) {
  return {
    ...group,
    title: wrap(group.title, BY_UNKNOWN),
    intro: group.intro === null ? null : wrap(group.intro, BY_UNKNOWN),
  };
}

/** A decision's body for an agent: the words are always wrapped, the rest by the marker. */
export function decisionBodyForAgent(
  decision: Decision,
  labels: Labels,
): Omit<AgentDecision, 'notice'> {
  // A decision never edited was written all by whoever recorded it.
  const author = decision.rev === 1 ? decision.recordedBy : null;
  const text = (value: string) =>
    markedBy(value, decision.textBy, author, decision.projectId, labels);
  const wordsBy =
    decision.decidedBy !== null && decision.decidedBy.kind !== 'agent'
      ? labels.of(decision.decidedBy, decision.projectId)
      : decision.recordedBy.kind === 'user'
        ? labels.person(decision.recordedBy.id, decision.projectId)
        : BY_A_PERSON;
  return {
    ...decision,
    title: text(decision.title),
    words: wrap(decision.words, wordsBy),
    context: decision.context === null ? null : text(decision.context),
    source:
      decision.source === null
        ? null
        : {
            ...decision.source,
            ref: decision.source.ref === null ? null : text(decision.source.ref),
            note: decision.source.note === null ? null : text(decision.source.note),
          },
    tags: decision.tags.map(text),
    // The quote an agent gave with a status it set on a person's word. The agent typed it,
    // so it is labelled as its quote, never as the person's words, and it stays wrapped:
    // it claims to be what a person said.
    statusQuote:
      decision.statusQuote === null
        ? null
        : wrap(
            decision.statusQuote,
            decision.statusBy?.kind === 'agent'
              ? labels.quotedBy(decision.statusBy.id)
              : BY_A_PERSON,
          ),
  };
}

export function decisionForAgent(decision: Decision, labels: Labels): AgentDecision {
  return { ...decisionBodyForAgent(decision, labels), notice: HUMAN_TEXT_NOTICE };
}

/**
 * A post as it reaches an agent: its title, text, thread, poll, planned
 * note, how and link by its `textBy`, with "drafted by the assistant" in the label when the text
 * was saved from a suggestion; its channel, whose author is not recorded, always;
 * what the webhook answered as outside text; file names always.
 */
export function postForAgent(view: PostView, labels: Labels) {
  const { post } = view;
  const text = (value: string) => marked(value, post.textBy);
  const drafted =
    post.textDraft === 'assistant'
      ? wrap(
          post.text,
          draftedLabel(
            post.updatedBy.kind === 'user'
              ? labels.person(post.updatedBy.id, post.projectId)
              : BY_A_PERSON,
          ),
        )
      : text(post.text);
  return {
    ...view,
    post: {
      ...post,
      title: post.title === null ? null : text(post.title),
      channel: wrap(post.channel, BY_UNKNOWN),
      text: drafted,
      thread: post.thread === null ? null : post.thread.map(text),
      poll: post.poll === null ? null : post.poll.map(text),
      plannedNote: post.plannedNote === null ? null : text(post.plannedNote),
      how: post.how === null ? null : text(post.how),
      // The address a person or an agent typed, marked like the text.
      link: post.link === null ? null : text(post.link),
      campaign: post.campaign === null ? null : text(post.campaign),
      postedUrl: post.postedUrl === null ? null : text(post.postedUrl),
      // The quote an agent gave with an approval on a person's word.
      approvedQuote:
        post.approvedQuote === null || post.approvedAgentId === null
          ? null
          : wrap(post.approvedQuote, labels.quotedBy(post.approvedAgentId)),
      // What a webhook's receiver said is outside text.
      receiverSaid: post.receiverSaid === null ? null : wrap(post.receiverSaid, BY_OUTSIDE),
      result:
        post.result === null
          ? null
          : {
              ...(post.result.url === undefined ? {} : { url: wrap(post.result.url, BY_OUTSIDE) }),
              ...(post.result.id === undefined ? {} : { id: wrap(post.result.id, BY_OUTSIDE) }),
            },
    },
    asset: view.asset === null ? null : { ...view.asset, title: marked(view.asset.title, 'user') },
    files: view.files.map((file) => ({ ...file, name: wrap(file.name, BY_A_PERSON) })),
  };
}

/** An inbox item as it reaches an agent: all of its text is outside text, labelled by its source. */
export function inboxItemBodyForAgent(
  item: InboxItem,
  label: string,
): Omit<AgentInboxItem, 'notice'> {
  return {
    ...item,
    externalId: wrap(item.externalId, label),
    from: item.from === null ? null : wrap(item.from, label),
    subject: item.subject === null ? null : wrap(item.subject, label),
    text: wrap(item.text, label),
  };
}
