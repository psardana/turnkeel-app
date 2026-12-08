import type { BuildView, StepMark } from '@turnkeel/protocol';
import { describe, expect, it } from 'vitest';
import { testId } from '@/testing/events';
import { ApiError } from './api';
import {
  buildHolders,
  firstFeature,
  newForTheAgent,
  newForViewer,
  noteOfConflict,
  progressOf,
  removedWithFeedback,
} from './testing';

const ME = testId(10);
const DANA = testId(11);
const AGENT = testId(30);
const at = (minute: number) => new Date(Date.UTC(2026, 10, 12, 10, minute)).toISOString();
const stamp = { kind: 'agent' as const, id: AGENT };

const step = (
  id: number,
  featureId: string,
  n: number,
  extra: Partial<BuildView['features'][number]['steps'][number]['step']> = {},
) => ({
  id: testId(id),
  featureId,
  key: `s${id}`,
  n,
  text: `Step ${n}`,
  expect: null,
  createdAt: at(1),
  changedAt: null,
  removedAt: null,
  agentRun: null,
  ...extra,
});

const mark = (
  stepId: string | null,
  featureId: string | null,
  userId: string,
  minute: number,
): StepMark => ({
  id: testId(500 + minute),
  stepId,
  featureId,
  userId,
  done: true,
  at: at(minute),
  agentId: null,
  quote: null,
});

/** A build with two features: Share (two steps) and Export (one step, and one removed). */
function view(): BuildView {
  const share = testId(101);
  const exportFeature = testId(102);
  return {
    build: {
      id: testId(100),
      workspaceId: testId(1),
      createdAt: at(0),
      createdBy: stamp,
      updatedAt: at(0),
      updatedBy: stamp,
      projectId: testId(20),
      key: 'tf-1',
      title: 'First build',
      note: null,
      platform: 'ios',
      version: null,
      testers: [ME],
      postedBy: { kind: 'agent', id: AGENT },
      textBy: 'agent',
      sourceFile: null,
      agentReadAt: null,
      milestone: null,
      archivedAt: null,
    },
    features: [
      {
        feature: {
          id: share,
          buildId: testId(100),
          key: 'share',
          title: 'Share',
          summary: null,
          order: 0,
          addedBy: null,
          askTesters: true,
          platform: null,
        },
        steps: [
          { step: step(201, share, 1), replies: [], notes: [], marks: [] },
          { step: step(202, share, 2), replies: [], notes: [], marks: [] },
        ],
        marks: [],
        seenAt: null,
      },
      {
        feature: {
          id: exportFeature,
          buildId: testId(100),
          key: 'export',
          title: 'Export',
          summary: null,
          order: 1,
          addedBy: null,
          askTesters: true,
          platform: null,
        },
        steps: [
          { step: step(203, exportFeature, 3), replies: [], notes: [], marks: [] },
          {
            step: step(204, exportFeature, 4, { removedAt: at(5) }),
            replies: [],
            notes: [
              {
                id: testId(301),
                stepId: testId(204),
                userId: ME,
                text: 'Gone now',
                rev: 1,
                at: at(4),
                agentId: null,
                quote: null,
              },
            ],
            marks: [],
          },
        ],
        marks: [],
        seenAt: null,
      },
    ],
  };
}

describe('the head of Testing', () => {
  it('counts the steps and features done for the viewer: a tick, or Mark feature done', () => {
    const build = view();
    expect(progressOf(build, ME)).toEqual({ steps: 3, stepsDone: 0, features: 2, featuresDone: 0 });
    build.features[0]!.steps[0]!.marks.push(mark(testId(201), null, ME, 6));
    // Another person's tick is theirs (marks are per person).
    build.features[0]!.steps[1]!.marks.push(mark(testId(202), null, DANA, 6));
    expect(progressOf(build, ME)).toMatchObject({ stepsDone: 1, featuresDone: 0 });
    build.features[1]!.marks.push(mark(null, testId(102), ME, 7));
    expect(progressOf(build, ME)).toEqual({ steps: 3, stepsDone: 2, features: 2, featuresDone: 1 });
    // Every step of a feature ticked is the feature done.
    build.features[0]!.steps[1]!.marks.push(mark(testId(202), null, ME, 8));
    expect(progressOf(build, ME).featuresDone).toBe(2);
  });

  it('New for the viewer: everything never seen, and what was New when a feature was opened stays labelled', () => {
    const build = view();
    expect(newForViewer(build).total).toBe(3);
    build.features[0]!.seenAt = at(10);
    expect(newForViewer(build).byFeature.get(testId(101))).toBeUndefined();
    // The page keeps the seenAt the feature had when it was opened.
    expect(newForViewer(build, { [testId(101)]: null }).byFeature.get(testId(101))).toBe(2);
  });

  it('New for the agent: notes and marks newer than agentReadAt, on removed steps too', () => {
    const build = view();
    build.features[0]!.steps[0]!.marks.push(mark(testId(201), null, ME, 6));
    expect(newForTheAgent(build)).toBe(2);
    build.build.agentReadAt = at(5);
    expect(newForTheAgent(build)).toBe(1);
  });

  it('opens on the first feature with a step waiting on the viewer', () => {
    const build = view();
    const me = { kind: 'user' as const, id: ME };
    expect(firstFeature(build, me)).toBe('share');
    build.features[0]!.marks.push(mark(null, testId(101), ME, 6));
    expect(firstFeature(build, me)).toBe('export');
    // Nothing waits on someone who is not asked to test: the first feature.
    expect(firstFeature(build, { kind: 'user', id: DANA })).toBe('share');
  });

  it('says whom the steps wait on now, each once: the testers left, then whoever posted for feedback', () => {
    const build = view();
    build.build.testers = [ME, DANA];
    expect(buildHolders(build)).toEqual([
      { kind: 'user', id: ME },
      { kind: 'user', id: DANA },
    ]);
    // Both marked every feature done: the steps wait on the agent that posted, for feedback.
    for (const userId of [ME, DANA]) {
      build.features[0]!.marks.push(mark(null, testId(101), userId, 6));
      build.features[1]!.marks.push(mark(null, testId(102), userId, 6));
    }
    expect(buildHolders(build)).toEqual([{ kind: 'agent', id: AGENT }]);
    // Read: nobody.
    build.build.agentReadAt = at(30);
    expect(buildHolders(build)).toEqual([]);
  });

  it('lists the removed steps that still carry feedback', () => {
    expect(removedWithFeedback(view()).map((item) => item.step.n)).toEqual([4]);
  });

  it('a feature with no step left is not counted, and a removed step with no feedback is not listed', () => {
    const build = view();
    const gone = testId(103);
    build.features.push({
      feature: {
        id: gone,
        buildId: testId(100),
        key: 'gone',
        title: 'Gone',
        summary: null,
        order: 2,
        addedBy: null,
        askTesters: true,
        platform: null,
      },
      steps: [
        {
          step: step(205, gone, 5, { removedAt: at(5) }),
          replies: [],
          notes: [],
          marks: [],
        },
      ],
      marks: [],
      seenAt: null,
    });
    expect(progressOf(build, ME)).toEqual({ steps: 3, stepsDone: 0, features: 2, featuresDone: 0 });
    expect(removedWithFeedback(build).map((item) => item.step.n)).toEqual([4]);
  });
});

describe('a note after a 409', () => {
  it('reads the note as it is now, and nothing from any other error', () => {
    const current = {
      id: testId(301),
      stepId: testId(201),
      userId: DANA,
      text: 'Theirs',
      rev: 2,
      at: at(3),
      agentId: null,
      quote: null,
    };
    const conflict = new ApiError({
      status: 409,
      code: 'rev_mismatch',
      message: 'Changed.',
      body: { error: { code: 'rev_mismatch', message: 'Changed.' }, current },
    });
    expect(noteOfConflict(conflict)).toEqual({
      text: 'Theirs',
      rev: 2,
      by: { kind: 'user', id: DANA },
      at: at(3),
    });
    expect(
      noteOfConflict(new ApiError({ status: 409, code: 'conflict', message: 'No.' })),
    ).toBeNull();
  });

  it('a note that no longer exists, deleted in another tab, is the empty text at rev 0', () => {
    const conflict = new ApiError({
      status: 409,
      code: 'rev_mismatch',
      message: 'Changed.',
      body: { error: { code: 'rev_mismatch', message: 'Changed.' }, current: null },
    });
    expect(noteOfConflict(conflict, DANA)).toMatchObject({
      text: '',
      rev: 0,
      by: { kind: 'user', id: DANA },
    });
  });
});
