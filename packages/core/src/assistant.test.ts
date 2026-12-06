import { standardScopes, assistantFeatures, type WorkspaceRole } from '@turnkeel/protocol';
import { describe, expect, it } from 'vitest';
import {
  assistantFeatureTable,
  canUseFeature,
  catchUpReadsHistory,
  isFeatureBuilt,
  personPrincipal,
  type AgentPrincipal,
} from './index.js';

const ws = '11111111-1111-4111-8111-111111111111';
const p1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const userId = '33333333-3333-4333-8333-333333333333';
const place = { workspaceId: ws, projectId: p1 };

function person(role: WorkspaceRole | null, projectRole?: 'member' | 'tester' | 'viewer') {
  return personPrincipal({
    userId,
    memberships: [
      { workspaceId: ws, role, projectRoles: projectRole ? { [p1]: projectRole } : {} },
    ],
  });
}

const everything: AgentPrincipal = {
  kind: 'agent',
  agentId: '55555555-5555-4555-8555-555555555555',
  tokenId: '66666666-6666-4666-8666-666666666666',
  workspaceId: ws,
  scopes: [...standardScopes],
  projectIds: [p1],
  workspaceWide: true,
};

describe('the features of the assistant', () => {
  it('names a row for every feature', () => {
    expect(Object.keys(assistantFeatureTable).sort()).toEqual([...assistantFeatures].sort());
    expect(assistantFeatures.filter(isFeatureBuilt)).toEqual([
      'catch_up',
      'summarise_feedback',
      'translate_asset',
      'translate_post',
      'draft_card',
      'draft_reply',
      'draft_changelog',
      'draft_posts',
    ]);
    expect(assistantFeatureTable.draft_posts).toEqual({
      subject: 'project',
      step: 7,
      action: 'post.write',
    });
    expect(assistantFeatureTable.summarise_feedback).toEqual({
      subject: 'build',
      step: 5,
      action: 'step.reply',
    });
    expect(assistantFeatureTable.catch_up).toEqual({
      subject: 'card',
      step: 4,
      action: 'card.status.add',
    });
  });

  it('Owner, Admin and Member may use Catch me up on a card of their project', () => {
    for (const role of ['owner', 'admin', 'member'] as const) {
      expect(canUseFeature(person(role), 'catch_up', place)).toEqual({ allowed: true });
    }
    // A project role of Member is enough, without a workspace role.
    expect(canUseFeature(person(null, 'member'), 'catch_up', place).allowed).toBe(true);
  });

  it('a Reviewer, a Viewer and a Tester cannot start a call (R6, R3, R5)', () => {
    expect(canUseFeature(person('reviewer'), 'catch_up', place)).toMatchObject({
      allowed: false,
      rule: 'R6',
    });
    expect(canUseFeature(person('viewer'), 'catch_up', place).allowed).toBe(false);
    expect(canUseFeature(person(null, 'tester'), 'catch_up', place).allowed).toBe(false);
  });

  it('no agent token starts a call, whatever its scopes', () => {
    expect(canUseFeature(everything, 'catch_up', place)).toMatchObject({
      allowed: false,
      rule: 'R61',
    });
  });

  it('Summarise feedback needs feedback.read, step.notes.read and step.reply as well', () => {
    for (const role of ['owner', 'admin', 'member'] as const) {
      expect(canUseFeature(person(role), 'summarise_feedback', place)).toEqual({ allowed: true });
    }
    expect(canUseFeature(person(null, 'member'), 'summarise_feedback', place).allowed).toBe(true);
    // A Tester never has the control, and neither does a Reviewer or a Viewer.
    expect(canUseFeature(person(null, 'tester'), 'summarise_feedback', place).allowed).toBe(false);
    expect(canUseFeature(person('reviewer'), 'summarise_feedback', place).allowed).toBe(false);
    expect(canUseFeature(person('viewer'), 'summarise_feedback', place).allowed).toBe(false);
    expect(canUseFeature(everything, 'summarise_feedback', place)).toMatchObject({
      allowed: false,
      rule: 'R61',
    });
  });

  it('Draft in <language> needs asset.propose on an asset and post.write on a post', () => {
    for (const role of ['owner', 'admin', 'member'] as const) {
      expect(canUseFeature(person(role), 'translate_asset', place)).toEqual({ allowed: true });
      expect(canUseFeature(person(role), 'translate_post', place)).toEqual({ allowed: true });
    }
    // A Reviewer decides assets and approves posts but proposes and writes neither.
    for (const feature of ['translate_asset', 'translate_post'] as const) {
      expect(canUseFeature(person('reviewer'), feature, place).allowed).toBe(false);
      expect(canUseFeature(person('viewer'), feature, place).allowed).toBe(false);
      expect(canUseFeature(person(null, 'tester'), feature, place).allowed).toBe(false);
      expect(canUseFeature(everything, feature, place)).toMatchObject({
        allowed: false,
        rule: 'R61',
      });
    }
  });

  it('Draft a card and Draft a reply need inbox.triage, Draft changelog release.write', () => {
    for (const role of ['owner', 'admin', 'member'] as const) {
      for (const feature of ['draft_card', 'draft_reply', 'draft_changelog'] as const) {
        expect(canUseFeature(person(role), feature, place)).toEqual({ allowed: true });
      }
    }
    for (const feature of ['draft_card', 'draft_reply', 'draft_changelog'] as const) {
      expect(canUseFeature(person(null, 'member'), feature, place).allowed).toBe(true);
      expect(canUseFeature(person('reviewer'), feature, place).allowed).toBe(false);
      expect(canUseFeature(person('viewer'), feature, place).allowed).toBe(false);
      expect(canUseFeature(person(null, 'tester'), feature, place).allowed).toBe(false);
      expect(canUseFeature(everything, feature, place)).toMatchObject({
        allowed: false,
        rule: 'R61',
      });
    }
  });

  it('a feature that is not built is refused as not built, to everyone', () => {
    for (const feature of assistantFeatures.filter((f) => !isFeatureBuilt(f))) {
      expect(canUseFeature(person('owner'), feature, place)).toMatchObject({
        allowed: false,
        kind: 'not_built',
      });
    }
  });

  it('Catch me up sends the history only to whoever reads events', () => {
    expect(catchUpReadsHistory(person('member'), place)).toBe(true);
    expect(catchUpReadsHistory(person(null, 'tester'), place)).toBe(false);
  });
});
