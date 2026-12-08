import { describe, expect, it } from 'vitest';
import { newForAgent, newForPerson, personPrincipal, readableReplies } from './index.js';

const ws = '11111111-1111-4111-8111-111111111111';
const p1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const dana = '33333333-3333-4333-8333-333333333333';
const mia = '44444444-4444-4444-8444-444444444444';
const place = { workspaceId: ws, projectId: p1 };
const at = (minute: number) => new Date(Date.UTC(2026, 10, 12, 10, minute)).toISOString();

const f1 = 'f1f1f1f1-0000-4000-8000-000000000001';
const f2 = 'f2f2f2f2-0000-4000-8000-000000000002';
const step = (
  id: string,
  featureId: string,
  createdAt: string,
  changedAt: string | null = null,
  removedAt: string | null = null,
) => ({ id, featureId, createdAt, changedAt, removedAt });

describe('New labels for a person', () => {
  const steps = [
    step('s1', f1, at(1)),
    step('s2', f1, at(1), at(20)),
    step('s3', f1, at(30)),
    step('s4', f2, at(1)),
    step('gone', f1, at(1), null, at(25)),
  ];
  const replies = [
    { id: 'r1', stepId: 's1', at: at(5) },
    { id: 'r2', stepId: 's1', at: at(40) },
    { id: 'r3', stepId: 'gone', at: at(40) },
  ];

  it('a feature never opened has everything in it New', () => {
    const fresh = newForPerson({ steps, replies, seen: {} });
    expect(fresh.byFeature.get(f1)).toBe(5); // three steps and two replies; not the removed step
    expect(fresh.byFeature.get(f2)).toBe(1);
    expect(fresh.total).toBe(6);
    expect(fresh.stepLabel('s1')).toBe('new');
  });

  it('a reply, a changed step or a new step is New while newer than seenAt; Updated for a changed step', () => {
    const seen = newForPerson({ steps, replies, seen: { [f1]: at(10) } });
    expect(seen.stepLabel('s1')).toBeNull();
    expect(seen.stepLabel('s2')).toBe('updated');
    expect(seen.stepLabel('s3')).toBe('new');
    expect(seen.replyIsNew('r1')).toBe(false);
    expect(seen.replyIsNew('r2')).toBe(true);
    // The reply under a removed step is not counted: it is listed apart.
    expect(seen.replyIsNew('r3')).toBe(false);
    expect(seen.byFeature.get(f1)).toBe(3);
    expect(seen.total).toBe(4);
  });

  it('something exactly as new as the seen mark is not New: only newer is', () => {
    const exact = newForPerson({
      steps: [step('s1', f1, at(10)), step('s2', f1, at(1), at(10))],
      replies: [{ id: 'r1', stepId: 's1', at: at(10) }],
      seen: { [f1]: at(10) },
    });
    expect(exact.total).toBe(0);
    expect(exact.stepLabel('s1')).toBeNull();
    expect(exact.stepLabel('s2')).toBeNull();
    expect(exact.replyIsNew('r1')).toBe(false);
  });

  it('opening the feature after everything leaves nothing New, and only that feature', () => {
    const later = newForPerson({ steps, replies, seen: { [f1.toUpperCase()]: at(50) } });
    expect(later.byFeature.get(f1)).toBeUndefined();
    expect(later.byFeature.get(f2)).toBe(1);
  });
});

describe('New labels for the agent', () => {
  it('counts the notes and marks newer than agentReadAt, everything when never read', () => {
    const feedback = {
      notes: [{ at: at(1) }, { at: at(20) }],
      marks: [{ at: at(5) }, { at: at(30) }],
    };
    expect(newForAgent(null, feedback)).toBe(4);
    expect(newForAgent(at(10), feedback)).toBe(2);
    expect(newForAgent(at(40), feedback)).toBe(0);
  });
});

describe('the replies a principal may read', () => {
  const replies = [
    { id: 'r1', stepId: 's1' },
    { id: 'r2', stepId: 's2' },
  ];
  const notes = [{ stepId: 'S1', userId: dana.toUpperCase() }];

  it('a Tester reads the replies under steps they wrote on, and no others', () => {
    const tester = personPrincipal({
      userId: dana,
      memberships: [{ workspaceId: ws, role: null, projectRoles: { [p1]: 'tester' } }],
    });
    expect(readableReplies(tester, place, replies, notes).map((reply) => reply.id)).toEqual(['r1']);
  });

  it('a Member reads every reply', () => {
    const member = personPrincipal({
      userId: mia,
      memberships: [{ workspaceId: ws, role: 'member', projectRoles: {} }],
    });
    expect(readableReplies(member, place, replies, notes)).toHaveLength(2);
  });
});

describe('a Steps line says what is New for the viewer', () => {
  it('counts the new steps and the replies the viewer reads since their seen mark', async () => {
    const { turnLines } = await import('./index.js');
    const tester = personPrincipal({
      userId: dana,
      memberships: [{ workspaceId: ws, role: null, projectRoles: { [p1]: 'tester' } }],
    });
    const build = (seen: Record<string, string>) =>
      turnLines({
        viewer: tester,
        workspaceId: ws,
        today: '2026-11-12',
        items: [],
        builds: [
          {
            id: 'b1',
            projectId: p1,
            key: 'tf-1',
            title: 'First build',
            build: {
              testers: [dana],
              postedBy: { kind: 'user', id: mia },
              agentReadAt: null,
              archivedAt: null,
            },
            steps: [
              { id: 's1', featureId: f1, removedAt: null, changedAt: at(1), createdAt: at(1) },
              { id: 's2', featureId: f1, removedAt: null, changedAt: at(30), createdAt: at(30) },
            ],
            feedback: { notes: [{ stepId: 's1', userId: dana, at: at(2) }], marks: [] },
            replies: [
              { id: 'r1', stepId: 's1', at: at(20) },
              { id: 'r2', stepId: 's2', at: at(20) },
            ],
            seen,
          },
        ],
      }).mine;
    // Never opened: both steps and the one reply under the step Dana noted.
    expect(build({})[0]!.context).toMatchObject({ toTest: 1, newForYou: 3 });
    // Opened at minute 10: the reply and the step added after.
    expect(build({ [f1]: at(10) })[0]!.context).toMatchObject({ newForYou: 2 });
    // Who posted the build is named to the Tester by kind alone.
    expect(build({})[0]!.from).toEqual({ kind: 'user' });
  });
});

describe('a Steps line tells a Tester nothing of feedback they may not read (R4)', () => {
  it('a Tester who posted the build gets feedback 0 in their line, a Member who reads notes the count', async () => {
    const { turnLines } = await import('./index.js');
    const lineFor = (viewer: ReturnType<typeof personPrincipal>, id: string) =>
      turnLines({
        viewer,
        workspaceId: ws,
        today: '2026-11-12',
        items: [],
        builds: [
          {
            id: 'b1',
            projectId: p1,
            key: 'tf-1',
            title: 'First build',
            build: {
              testers: [id],
              postedBy: { kind: 'user', id },
              agentReadAt: null,
              archivedAt: null,
            },
            steps: [
              { id: 's1', featureId: f1, removedAt: null, changedAt: at(1), createdAt: at(1) },
              { id: 's2', featureId: f1, removedAt: null, changedAt: at(1), createdAt: at(1) },
            ],
            // Their own note on s1: s1 waits on them, who posted, for feedback; s2 to test.
            feedback: { notes: [{ stepId: 's1', userId: id, at: at(2) }], marks: [] },
          },
        ],
      }).mine;
    const tester = personPrincipal({
      userId: dana,
      memberships: [{ workspaceId: ws, role: null, projectRoles: { [p1]: 'tester' } }],
    });
    const asTester = lineFor(tester, dana);
    expect(asTester).toHaveLength(1);
    expect(asTester[0]!.context).toMatchObject({ toTest: 1, feedback: 0 });
    // They posted it: their own ref is theirs to read.
    expect(asTester[0]!.from).toEqual({ kind: 'user', id: dana });
    const member = personPrincipal({
      userId: mia,
      memberships: [{ workspaceId: ws, role: 'member', projectRoles: {} }],
    });
    expect(lineFor(member, mia)[0]!.context).toMatchObject({ toTest: 1, feedback: 1 });
  });
});

describe('a Steps line counts what is done of the steps that are left', () => {
  it('a tick counts as done, and a removed step is in neither done nor of', async () => {
    const { turnLines } = await import('./index.js');
    const tester = personPrincipal({
      userId: dana,
      memberships: [{ workspaceId: ws, role: null, projectRoles: { [p1]: 'tester' } }],
    });
    const [line] = turnLines({
      viewer: tester,
      workspaceId: ws,
      today: '2026-11-12',
      items: [],
      builds: [
        {
          id: 'b1',
          projectId: p1,
          key: 'tf-1',
          title: 'First build',
          build: {
            testers: [dana],
            postedBy: { kind: 'user', id: mia },
            agentReadAt: null,
            archivedAt: null,
          },
          steps: [
            { id: 's1', featureId: f1, removedAt: null, changedAt: at(1), createdAt: at(1) },
            { id: 's2', featureId: f1, removedAt: null, changedAt: at(1), createdAt: at(1) },
            { id: 's3', featureId: f2, removedAt: null, changedAt: at(1), createdAt: at(1) },
            // Removed, and ticked before it was: counted nowhere.
            { id: 'gone', featureId: f1, removedAt: at(5), changedAt: at(1), createdAt: at(1) },
          ],
          feedback: {
            notes: [],
            marks: [
              { stepId: 's1', featureId: null, userId: dana, done: true, at: at(2) },
              { stepId: 'gone', featureId: null, userId: dana, done: true, at: at(2) },
            ],
          },
        },
      ],
    }).mine;
    expect(line!.context).toMatchObject({ toTest: 2, done: 1, of: 3 });
  });
});
