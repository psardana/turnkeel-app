import type { ByHandItem } from '@turnkeel/protocol';
import { describe, expect, it } from 'vitest';
import { testId } from '@/testing/events';
import { doneAndUndo, UNDO_MS } from './by-hand';

const may = { moveCards: true, passGates: true, sendPosts: true };

const card = (column: 'todo' | 'doing'): ByHandItem => ({
  kind: 'card',
  id: testId(1),
  key: 'APP-1',
  title: 'Fill in the privacy form',
  column,
  date: null,
  waitingOn: null,
  blockedBy: null,
});

const gate = (pass: 'human' | 'agent' | 'check', state: 'open' | 'failed'): ByHandItem => ({
  kind: 'gate',
  id: testId(2),
  key: 'screens',
  title: 'Screenshots uploaded',
  state,
  pass,
  date: null,
});

describe('By hand: Done and Undo (the table)', () => {
  it('a card: Done moves it to Done, Undo moves it back to the column it was in', () => {
    for (const column of ['todo', 'doing'] as const) {
      expect(doneAndUndo(card(column), may)).toEqual({
        done: { kind: 'card', id: testId(1), column: 'done' },
        undo: { kind: 'card', id: testId(1), column },
      });
    }
  });

  it('a gate: Done sets Passed, Undo sets back the state it had', () => {
    for (const state of ['open', 'failed'] as const) {
      expect(doneAndUndo(gate('human', state), may)).toEqual({
        done: { kind: 'gate', id: testId(2), state: 'passed' },
        undo: { kind: 'gate', id: testId(2), state },
      });
    }
    expect(doneAndUndo(gate('agent', 'open'), may)?.done).toEqual({
      kind: 'gate',
      id: testId(2),
      state: 'passed',
    });
  });

  it('a gate that only its check sets has no Done', () => {
    expect(doneAndUndo(gate('check', 'open'), may)).toBeNull();
  });

  it('a listing has no Done: its rows are ticked in Listings', () => {
    expect(
      doneAndUndo(
        {
          kind: 'listing',
          id: testId(3),
          key: 'chrome',
          title: 'Chrome',
          store: 'chrome',
          left: 2,
        },
        may,
      ),
    ).toBeNull();
  });

  it('no Done for a viewer who may not do the write', () => {
    expect(doneAndUndo(card('todo'), { ...may, moveCards: false })).toBeNull();
    expect(doneAndUndo(gate('human', 'open'), { ...may, passGates: false })).toBeNull();
  });

  it('a post: Done is Mark posted, Undo is its unpost, back to approved', () => {
    const post: ByHandItem = {
      kind: 'post',
      id: testId(4),
      title: 'Export any note as a PDF',
      channel: 'X',
      rev: 3,
      scheduledAt: null,
      plannedAt: '2026-12-02',
      date: '2026-12-02',
      manual: true,
    };
    expect(doneAndUndo(post, may)).toEqual({
      done: { kind: 'post', id: testId(4), move: 'posted' },
      undo: { kind: 'post', id: testId(4), move: 'unpost' },
    });
    // No Done for a viewer who may not mark posts posted (`post.send`): a Reviewer.
    expect(doneAndUndo(post, { ...may, sendPosts: false })).toBeNull();
  });

  it('offers Undo for ten seconds', () => {
    expect(UNDO_MS).toBe(10_000);
  });
});
