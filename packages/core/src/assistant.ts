import {
  assistantFeaturesBuilt,
  type AssistantFeature,
  type AssistantSubjectType,
} from '@turnkeel/protocol';
import { can } from './can.js';
import { notBuilt, type Decision } from './decision.js';
import { messages } from './messages.js';
import type { Principal } from './principal.js';

/**
 * What each feature of the assistant needs: the kind of
 * item it is pressed on, whether it is built, and the item's own action. A person
 * needs `assistant.draft` in the item's project and that action on the item (one
 * action for every feature, so a new feature adds a row here and none to the role
 * table). The table is data.
 */
export const assistantFeatureTable = {
  catch_up: { subject: 'card', step: 4, action: 'card.status.add' },
  summarise_feedback: { subject: 'build', step: 5, action: 'step.reply' },
  translate_asset: { subject: 'asset', step: 7, action: 'asset.propose' },
  translate_post: { subject: 'post', step: 7, action: 'post.write' },
  draft_card: { subject: 'inbox_item', step: 8, action: 'inbox.triage' },
  draft_reply: { subject: 'inbox_item', step: 8, action: 'inbox.triage' },
  draft_changelog: { subject: 'release', step: 8, action: 'release.write' },
  // Ask in Posts: its Accept saves the drafts through post.write.
  draft_posts: { subject: 'project', step: 7, action: 'post.write' },
} as const satisfies Record<
  AssistantFeature,
  { subject: AssistantSubjectType; step: number; action: string }
>;

/** Whether a feature is built (until then a request is 422). */
export function isFeatureBuilt(feature: AssistantFeature): boolean {
  return (assistantFeaturesBuilt as readonly AssistantFeature[]).includes(feature);
}

/**
 * Whether a principal may use a feature on an item of a project: `assistant.draft`
 * there, which no agent token can hold, and the feature's own action on the item. Both
 * must hold. A feature that is not built is refused as not built, whoever asks.
 *
 * Only the features built so far can be asked: their item's action and its
 * resource are known here. Catch me up asks `card.status.add` in the card's project, and
 * Summarise feedback `feedback.read`, `step.notes.read` and `step.reply` in the build's.
 */
export function canUseFeature(
  principal: Principal,
  feature: AssistantFeature,
  place: { workspaceId: string; projectId: string },
): Decision {
  const draft = can(principal, 'assistant.draft', place);
  if (!draft.allowed) return draft;
  if (!isFeatureBuilt(feature)) return notBuilt(messages.notBuilt(`the assistant's ${feature}`));
  switch (feature) {
    case 'catch_up':
      return can(principal, 'card.status.add', place);
    case 'summarise_feedback': {
      // Summarise feedback also reads every tester's notes and the new feedback.
      const reads = can(principal, 'feedback.read', place);
      if (!reads.allowed) return reads;
      const notes = can(principal, 'step.notes.read', place);
      if (!notes.allowed) return notes;
      return can(principal, 'step.reply', place);
    }
    case 'translate_asset':
      // Draft in <language> on a text asset: its Accept is the ordinary propose.
      return can(principal, 'asset.propose', place);
    case 'translate_post':
      // Draft in… on a post: its Accept is the ordinary edit of the post's text.
      return can(principal, 'post.write', place);
    case 'draft_card':
    case 'draft_reply':
      // On an inbox item: the action of whoever triages it.
      return can(principal, 'inbox.triage', place);
    case 'draft_changelog':
      // On a release: its Accept is the ordinary edit of the release.
      return can(principal, 'release.write', place);
    case 'draft_posts':
      // Ask in Posts: its Accept saves the posts as drafts.
      return can(principal, 'post.write', place);
  }
}

/** Whether Catch me up may send the card's history, which `events.read` reads. */
export function catchUpReadsHistory(
  principal: Principal,
  place: { workspaceId: string; projectId: string },
): boolean {
  return can(principal, 'events.read', place).allowed;
}
