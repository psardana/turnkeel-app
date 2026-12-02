import type { AgentScope, ProjectRole, Ref, TurnLine, WorkspaceRole } from '@turnkeel/protocol';
import { describe, expect, it } from 'vitest';
import {
  assetTurn,
  can,
  changedSinceDecision,
  gateTurn,
  heldChangeTurn,
  personPrincipal,
  stepTurn,
  turnCounts,
  turnLines,
  type AgentPrincipal,
  type AssetLineItem,
  type BuildLineItem,
  type EpicLineItem,
  type GateLineItem,
  type Principal,
  type SessionLineItem,
} from './index.js';

const ws = '11111111-1111-4111-8111-111111111111';
const p1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const today = '2026-11-11';
const meId = '33333333-3333-4333-8333-333333333333';
const me: Ref = { kind: 'user', id: meId };
const dana: Ref = { kind: 'user', id: '44444444-4444-4444-8444-444444444444' };
const botId = '55555555-5555-4555-8555-555555555555';
const bot: Ref = { kind: 'agent', id: botId };
const apple: Ref = { kind: 'party', id: '77777777-7777-4777-8777-777777777777' };
const at = (minute: number) => `2026-11-10T10:${String(minute).padStart(2, '0')}:00.000Z`;

let made = 0;
const id = () => {
  made += 1;
  return `00000000-0000-4000-8000-${String(made).padStart(12, '0')}`;
};

describe('whose turn a step is', () => {
  const build = { testers: [meId, dana.id], postedBy: bot, agentReadAt: null, archivedAt: null };
  const step = { id: id(), featureId: id(), removedAt: null };

  it('each tester who has neither marked nor noted it', () => {
    expect(stepTurn(build, step, { notes: [], marks: [] })).toEqual({
      holder: [me, dana],
      reason: 'test',
    });
    const noted = { notes: [{ stepId: step.id, userId: meId, at: at(1) }], marks: [] };
    expect(stepTurn(build, step, noted)).toEqual({ holder: [dana], reason: 'test' });
    // A mark on the whole feature counts for each of its steps.
    const featureMark = {
      notes: noted.notes,
      marks: [{ stepId: null, featureId: step.featureId, userId: dana.id, done: true, at: at(2) }],
    };
    expect(stepTurn(build, step, featureMark)).toEqual({ holder: bot, reason: 'feedback' });
  });

  it('then whoever posted the build, while feedback is newer than agentReadAt; then nobody', () => {
    const feedback = {
      notes: [
        { stepId: step.id, userId: meId, at: at(1) },
        { stepId: step.id, userId: dana.id, at: at(2) },
      ],
      marks: [],
    };
    expect(stepTurn(build, step, feedback).reason).toBe('feedback');
    expect(stepTurn({ ...build, agentReadAt: at(3) }, step, feedback)).toEqual({
      holder: null,
      reason: 'none',
    });
  });

  it("a mark or a note an agent wrote on a tester's word counts for that tester, and for no one else", () => {
    const onWord = {
      notes: [{ stepId: step.id, userId: meId, agentId: botId, at: at(1) }],
      marks: [
        {
          stepId: step.id,
          featureId: null,
          userId: dana.id,
          agentId: botId,
          done: true,
          at: at(2),
        },
      ],
    };
    // Both testers said so, through the agent: the step leaves both turns.
    expect(stepTurn(build, step, onWord)).toEqual({ holder: bot, reason: 'feedback' });
    // The agent's mark on Dana's word is Dana's, never mine.
    const danaOnly = { notes: [], marks: onWord.marks };
    expect(stepTurn(build, step, danaOnly)).toEqual({ holder: [me], reason: 'test' });
    // Not done on her word is not done.
    const undone = { notes: [], marks: [{ ...onWord.marks[0]!, done: false }] };
    expect(stepTurn(build, step, undone)).toEqual({ holder: [me, dana], reason: 'test' });
  });

  it('a scenario a person added for themselves waits on them alone', () => {
    const own = { ...step, askOnly: [dana.id] };
    expect(stepTurn(build, own, { notes: [], marks: [] })).toEqual({
      holder: [dana],
      reason: 'test',
    });
    expect(stepTurn(build, { ...step, askOnly: null }, { notes: [], marks: [] }).holder).toEqual([
      me,
      dana,
    ]);
  });

  it('nobody when the step is removed or the build archived', () => {
    expect(stepTurn(build, { ...step, removedAt: at(1) }, { notes: [], marks: [] }).reason).toBe(
      'none',
    );
    expect(stepTurn({ ...build, archivedAt: at(1) }, step, { notes: [], marks: [] }).reason).toBe(
      'none',
    );
  });
});

describe('whose turn an asset is (R21)', () => {
  it('anyone who may decide while there is no decision or it changed since', () => {
    expect(
      assetTurn({ archivedAt: null, decision: null, changed: false, proposedBy: bot }),
    ).toEqual({
      holder: { can: 'asset.decide' },
      reason: 'decide',
    });
    expect(
      assetTurn({
        archivedAt: null,
        decision: { status: 'approved' },
        changed: true,
        proposedBy: bot,
      }).reason,
    ).toBe('decide');
  });
  it('its proposer while Needs changes stands, and nobody once approved or archived', () => {
    expect(
      assetTurn({
        archivedAt: null,
        decision: { status: 'changes' },
        changed: false,
        proposedBy: bot,
      }),
    ).toEqual({
      holder: bot,
      reason: 'changes',
    });
    expect(
      assetTurn({
        archivedAt: null,
        decision: { status: 'approved' },
        changed: false,
        proposedBy: bot,
      }).holder,
    ).toBeNull();
    expect(
      assetTurn({ archivedAt: at(1), decision: null, changed: false, proposedBy: bot }).holder,
    ).toBeNull();
  });
  it('another content, or a locale added or removed, is a change; versions are not compared', () => {
    expect(changedSinceDecision({ en: 'a', de: 'b' }, { en: 'a', de: 'b' })).toBe(false);
    expect(changedSinceDecision({ en: 'a' }, { en: 'c' })).toBe(true);
    expect(changedSinceDecision({ en: 'a' }, { en: 'a', de: 'b' })).toBe(true);
    expect(changedSinceDecision({ en: 'a', de: 'b' }, { en: 'a' })).toBe(true);
    // The same number of locales, but another one: fr in place of de.
    expect(changedSinceDecision({ en: 'a', de: 'b' }, { en: 'a', fr: 'b' })).toBe(true);
    // A key that every object has is no locale the decision recorded.
    expect(changedSinceDecision({ en: 'a' }, { constructor: 'a' })).toBe(true);
  });
});

describe('whose turn a gate is', () => {
  it('waitsOn until passed, not applicable or removed; a held change waits on anyone who may confirm', () => {
    const gate = { state: 'open' as const, removedAt: null, waitsOn: apple, heldChange: false };
    expect(gateTurn(gate)).toEqual({ holder: apple, reason: 'waits_on' });
    expect(gateTurn({ ...gate, state: 'failed' }).holder).toEqual(apple);
    expect(gateTurn({ ...gate, state: 'passed' }).holder).toBeNull();
    expect(gateTurn({ ...gate, state: 'na' }).holder).toBeNull();
    expect(gateTurn({ ...gate, removedAt: at(1) }).holder).toBeNull();
    expect(heldChangeTurn({ ...gate, heldChange: true })).toEqual({
      holder: { can: 'gate.confirm_change' },
      reason: 'confirm',
    });
  });
});

// --- Lines -----------------------------------------------------------------------------

function person(role: WorkspaceRole | null, projectRole?: ProjectRole): Principal {
  return personPrincipal({
    userId: meId,
    memberships: [
      { workspaceId: ws, role, projectRoles: projectRole ? { [p1]: projectRole } : {} },
    ],
  });
}

function agent(scopes: AgentScope[]): AgentPrincipal {
  return {
    kind: 'agent',
    agentId: botId,
    tokenId: id(),
    workspaceId: ws,
    scopes,
    projectIds: [p1],
    workspaceWide: false,
  };
}

function everyKind() {
  const sessions: SessionLineItem[] = (
    ['needs_you', 'failed', 'stale', 'working', 'dismissed'] as const
  ).map((state, index) => ({
    id: id(),
    projectId: index === 0 ? null : p1,
    agentId: botId,
    ownerUserId: index < 2 ? meId : dana.id,
    state,
    title: `Session ${state}`,
    line: 'x',
    needs: null,
    tool: 'claude-code',
    lastEventAt: at(index),
    startedAt: at(index),
    titleIsDefault: false,
    linked: null,
  }));
  const feature = id();
  const stepIds = [id(), id(), id()];
  const builds: BuildLineItem[] = [
    {
      id: id(),
      projectId: p1,
      key: 'tf-1',
      title: 'Posted by the agent',
      build: { testers: [meId, dana.id], postedBy: bot, agentReadAt: null, archivedAt: null },
      steps: stepIds.map((stepId) => ({
        id: stepId,
        featureId: feature,
        removedAt: null,
        changedAt: at(5),
      })),
      feedback: {
        // Step 1 is done by both testers: feedback for the agent. Steps 2 and 3 wait on testers.
        notes: [
          { stepId: stepIds[0]!, userId: meId, at: at(6) },
          { stepId: stepIds[0]!, userId: dana.id, at: at(7) },
          { stepId: stepIds[1]!, userId: dana.id, at: at(8) },
        ],
        marks: [],
      },
    },
    {
      id: id(),
      projectId: p1,
      key: 'tf-2',
      title: 'Posted by me',
      build: { testers: [dana.id], postedBy: me, agentReadAt: null, archivedAt: null },
      steps: [{ id: id(), featureId: id(), removedAt: null, changedAt: at(9) }],
      feedback: { notes: [], marks: [] },
    },
  ];
  // The second build's step waits on Dana; once she notes it, it waits on me for feedback.
  builds.push({
    ...builds[1]!,
    id: id(),
    key: 'tf-3',
    feedback: {
      notes: [{ stepId: builds[1]!.steps[0]!.id, userId: dana.id, at: at(10) }],
      marks: [],
    },
  });
  const assets: AssetLineItem[] = [
    { decision: null, changed: false },
    { decision: { status: 'changes' as const }, changed: false },
    { decision: { status: 'approved' as const }, changed: true },
    { decision: { status: 'approved' as const }, changed: false },
  ].map((state, index) => ({
    ...state,
    id: id(),
    projectId: p1,
    key: `asset-${index}`,
    title: `Asset ${index}`,
    note: null,
    archivedAt: null,
    proposedBy: bot,
    changedAt: at(11 + index),
    decisionBy: state.decision ? dana : null,
    decisionAt: state.decision ? at(20 + index) : null,
  }));
  const gate = (
    waitsOn: Ref,
    state: 'open' | 'passed',
    held: boolean,
    key: string,
  ): GateLineItem => ({
    id: id(),
    projectId: p1,
    key,
    title: key,
    area: 'Store',
    pass: 'human',
    due: null,
    byHand: false,
    state,
    removedAt: null,
    waitsOn,
    heldChange: held,
    held: held
      ? { pass: 'agent', remove: false, by: { kind: 'agent', id: botId }, at: at(30) }
      : null,
    stateBy: null,
    stateAt: null,
    sourceFile: '.turnkeel/gates/store.md',
    createdAt: at(31),
  });
  const gates = [
    gate(bot, 'open', false, 'for-agent'),
    gate(me, 'open', false, 'for-me'),
    gate(apple, 'open', true, 'held-apple'),
    gate(dana, 'passed', true, 'held-passed'),
    gate(dana, 'passed', false, 'passed'),
  ];
  // A proposed epic, an open one and a removed proposal.
  const epic = (state: EpicLineItem['state'], removed: boolean): EpicLineItem => ({
    id: id(),
    projectId: p1,
    key: `epic-${state}${removed ? '-removed' : ''}`,
    name: `An epic ${state}`,
    why: 'The bigger idea.',
    state,
    removedAt: removed ? at(40) : null,
    proposedBy: { kind: 'agent', id: botId },
    createdAt: at(41),
  });
  const epics = [epic('proposed', false), epic('open', false), epic('proposed', true)];
  return { sessions, builds, assets, gates, epics };
}

const viewers: [string, Principal][] = [
  ['an Owner', person('owner')],
  ['an Admin', person('admin')],
  ['a Member', person('member')],
  ['a Reviewer', person('reviewer')],
  ['a Viewer', person('viewer')],
  ['a Tester', person(null, 'tester')],
  ['a project Member', person(null, 'member')],
  ['an agent with testing:read', agent(['testing:read'])],
  ['an agent with assets:read and gates:read', agent(['assets:read', 'gates:read'])],
  [
    'an agent with every read scope',
    agent(['cards:read', 'testing:read', 'assets:read', 'gates:read']),
  ],
];

describe('turnLines for sessions, steps, assets and gates: lines and counts agree', () => {
  it.each(viewers)('lines and counts agree, for %s', (_name, viewer) => {
    const kinds = everyKind();
    const lines = turnLines({ viewer, workspaceId: ws, today, items: [], ...kinds });
    const readable = (action: Parameters<typeof can>[1], projectId: string | null) =>
      can(viewer, action as 'card.read', { workspaceId: ws, projectId }).allowed;

    // R27: nothing the viewer may not read, in either list.
    for (const line of [...lines.mine, ...lines.others]) {
      const action =
        line.kind === 'session'
          ? 'session.read'
          : line.kind === 'steps'
            ? 'build.read'
            : line.kind === 'asset'
              ? 'asset.read'
              : line.kind === 'epic'
                ? 'card.read'
                : 'gate.read';
      expect(readable(action, line.projectId), `${line.kind} ${line.title}`).toBe(true);
    }
    // An agent never gets an Epic line: a proposed epic waits on people.
    if (viewer.kind === 'agent') {
      expect([...lines.mine, ...lines.others].some((line) => line.kind === 'epic')).toBe(false);
    } else if (readable('card.read', p1)) {
      // Whoever reads the project's cards has the proposed epic once, in one list.
      expect([...lines.mine, ...lines.others].filter((line) => line.kind === 'epic')).toHaveLength(
        readable('people.read', p1) || readable('epic.accept', p1) ? 1 : 0,
      );
    }
    // No agent token ever gets a Session line: no scope reads sessions.
    if (viewer.kind === 'agent') {
      expect([...lines.mine, ...lines.others].some((line) => line.kind === 'session')).toBe(false);
    }
    // No item in both lists.
    const key = (line: TurnLine) => `${line.kind} ${line.ref.id}`;
    const mine = new Set(lines.mine.map(key));
    for (const line of lines.others) {
      if (line.kind !== 'steps') expect(mine.has(key(line)), key(line)).toBe(false);
    }
    // The counts are what the lines add up to; Testing counts steps.
    const counts = turnCounts(lines.mine);
    expect(counts.yourTurn).toBe(lines.mine.length);
    const byTab = {
      board: 0,
      agents: 0,
      launch: 0,
      testing: 0,
      review: 0,
      decisions: 0,
      inbox: 0,
      money: 0,
      releases: 0,
    };
    for (const line of lines.mine) byTab[line.tab] += line.tab === 'testing' ? line.count : 1;
    expect(counts.tabs).toEqual(byTab);
    // Every line that waits on the viewer is held by them, or by a capability they have.
    const self: Ref = viewer.kind === 'agent' ? bot : me;
    for (const line of lines.mine) {
      const { holder } = line.turn;
      if (holder !== null && !Array.isArray(holder) && 'can' in holder) {
        expect(readable(holder.can as 'card.read', line.projectId)).toBe(true);
      } else {
        expect(holder).toEqual(self);
      }
    }
  });

  it("an agent's lines: feedback to read, assets that need changes and gates that wait on it", () => {
    const viewer = agent(['testing:read', 'assets:read', 'gates:read']);
    const lines = turnLines({ viewer, workspaceId: ws, today, items: [], ...everyKind() });
    const summary = lines.mine.map(
      (line) => `${line.kind}:${line.ref.key}:${line.turn.reason}:${line.count}`,
    );
    expect(summary.sort()).toEqual([
      'asset:asset-1:changes:1',
      'gate:for-agent:waits_on:1',
      'steps:tf-1:feedback:1',
    ]);
    // An asset to decide is never the agent's: asset.decide is human-only.
    expect(lines.mine.some((line) => line.turn.reason === 'decide')).toBe(false);
  });

  it("an Owner's lines: sessions of the agents they own, steps to test, assets to decide, gates, held changes and the proposed epic", () => {
    const lines = turnLines({
      viewer: person('owner'),
      workspaceId: ws,
      today,
      items: [],
      ...everyKind(),
    });
    const summary = lines.mine.map(
      (line) => `${line.kind}:${line.ref.key ?? line.title}:${line.turn.reason}:${line.count}`,
    );
    expect(summary.sort()).toEqual(
      [
        'asset:asset-0:decide:1',
        'asset:asset-2:decide:1',
        'epic:epic-proposed:triage:1',
        'gate:for-me:waits_on:1',
        'gate:held-apple:confirm:1',
        'gate:held-passed:confirm:1',
        'session:Session failed:failed:1',
        'session:Session needs_you:needs_you:1',
        'steps:tf-1:test:2',
        'steps:tf-3:feedback:1',
      ].sort(),
    );
  });

  it('a Tester gets only their own Steps lines to test', () => {
    const lines = turnLines({
      viewer: person(null, 'tester'),
      workspaceId: ws,
      today,
      items: [],
      ...everyKind(),
    });
    expect(lines.mine.map((line) => `${line.kind}:${line.turn.reason}`)).toEqual(['steps:test']);
    expect(lines.others).toEqual([]);
  });

  it('a person with only project roles gets no session that has no project', () => {
    const lines = turnLines({
      viewer: person(null, 'member'),
      workspaceId: ws,
      today,
      items: [],
      ...everyKind(),
    });
    expect(lines.mine.some((line) => line.kind === 'session' && line.projectId === null)).toBe(
      false,
    );
  });

  it('a Member sees an asset to decide and a held change they may confirm, but not one they may not', () => {
    const member = turnLines({
      viewer: person('member'),
      workspaceId: ws,
      today,
      items: [],
      ...everyKind(),
    });
    expect(member.mine.some((line) => line.turn.reason === 'decide')).toBe(false);
    expect(member.others.find((line) => line.ref.key === 'asset-0')?.group).toEqual({
      kind: 'anyone',
      action: 'asset.decide',
    });
    expect(member.mine.some((line) => line.turn.reason === 'confirm')).toBe(true);
    const reviewer = turnLines({
      viewer: person('reviewer'),
      workspaceId: ws,
      today,
      items: [],
      ...everyKind(),
    });
    expect(reviewer.mine.some((line) => line.turn.reason === 'confirm')).toBe(false);
    expect(reviewer.others.find((line) => line.ref.key === 'held-apple')?.group).toEqual({
      kind: 'party',
      holder: apple,
    });
  });
});
