import type { TurnLine } from '@turnkeel/protocol';
import { describe, expect, it } from 'vitest';
import { testId } from '@/testing/events';

const PROJECT = testId(2);
const BUILD = testId(40);
const DANA = testId(11);
const AGENT = testId(30);

/** A Steps line of build tf-46 that waits on `holder`. */
const stepsLine = (holder: TurnLine['turn']['holder'], reason: 'test' | 'feedback'): TurnLine => ({
  kind: 'steps',
  tab: 'testing',
  projectId: PROJECT,
  ref: { id: BUILD, key: 'tf-46' },
  turn: { holder, reason },
  count: 2,
  title: 'Share sheet build',
  from: { kind: 'agent', id: AGENT },
  at: '2026-11-12T08:40:00.000Z',
  context: { toTest: 2, feedback: 0, done: 0, of: 3, newForYou: 0 },
});

describe('the URL value of a Steps line names its build and its holder', () => {
  const forDana = stepsLine({ kind: 'user', id: DANA.toUpperCase() }, 'test');
  const forAgent = stepsLine({ kind: 'agent', id: AGENT }, 'feedback');
  const value = (line: TurnLine) => lineItemValue(line, null);

  it('writes steps:<build key>@<holder id>, with the project first when none is chosen', () => {
    expect(value(forDana)).toBe(`steps:tf-46@${DANA}`);
    expect(lineItemValue(forAgent, 'APP')).toBe(`steps:APP/tf-46@${AGENT}`);
    expect(stepsBuildOf(`APP/tf-46@${AGENT}`)).toBe('APP/tf-46');
    expect(stepsBuildOf('tf-46')).toBe('tf-46');
    // The URL keeps it.
    expect(parseTurnSearch({ item: value(forAgent) }).item).toBe(`steps:tf-46@${AGENT}`);
  });

  it('two lines of one build are two items, and only the one opened is the open line', () => {
    const lines = [forDana, forAgent];
    expect(value(forDana)).not.toBe(value(forAgent));
    expect(indexOfItem(lines, value(forAgent), value)).toBe(1);
    expect(indexOfItem(lines, value(forDana), value)).toBe(0);
    // A link that names the build alone opens its first line, and that one only.
    expect(indexOfItem(lines, 'steps:tf-46', value)).toBe(0);
    expect(indexOfItem(lines, 'steps:tf-47', value)).toBe(-1);
    expect(indexOfItem(lines, null, value)).toBe(-1);
  });
});

describe('a step of Get started in the URL', () => {
  it('a line and a step are never open together: the line wins', () => {
    expect(parseTurnSearch({ item: 'card:APP-1', start: 'agent' })).toEqual({ item: 'card:APP-1' });
    expect(parseTurnSearch({ start: 'agent' })).toEqual({ start: 'agent' });
    expect(parseTurnSearch({ start: 'nope' })).toEqual({});
  });

  it('opening a line closes the step, and opening a step closes the line', () => {
    expect(withItem({ project: 'APP', start: 'plan' }, 'card:APP-1')).toEqual({
      project: 'APP',
      item: 'card:APP-1',
      start: undefined,
    });
    expect(withStart({ kind: 'card', item: 'card:APP-1' }, 'agent')).toEqual({
      kind: 'card',
      item: undefined,
      start: 'agent',
    });
  });

  it('names what is open the way its line in the list is marked, for the focus to come back', () => {
    expect(openKeyOf('card:APP-1', null)).toBe('card:APP-1');
    expect(openKeyOf(null, 'connectors')).toBe('start:connectors');
    expect(openKeyOf(null, null)).toBeNull();
  });
});
