import type { BuildView, Ref } from '@turnkeel/protocol';
import type { FrameEntry, FrameInput, Letters } from './frame.js';

/*
 * What Summarise feedback sends: the build's
 * title and note, each feature's title, each step's text and what should happen, and the
 * testers' notes and marks, the agent's run notes and the replies, with their dates. No
 * picture of a run, no file and no name: whoever wrote something is written by kind and a
 * letter. The view is the build as the person who pressed reads it, so a note they
 * may not read is not in it.
 */

const day = (at: string) => at.slice(0, 10);

/** How a step is named in an entry: its feature, its number and its text. */
function stepName(feature: string, n: number, text: string, removed: boolean): string {
  return `Feature "${feature}", step ${n}${removed ? ' (since removed)' : ''}: ${text}`;
}

/**
 * The text of Summarise feedback for one build: the head (the build, then each feature
 * with its steps and what should happen) and the dated entries, oldest first.
 */
export function summariseFeedbackInput(view: BuildView, letters: Letters): FrameInput {
  const { build } = view;
  const outside = build.textBy === 'outside' ? ' (from outside)' : '';
  const head: string[] = [
    `[build ${build.key}]`,
    `Title${outside}: ${build.title}`,
    `Platform: ${build.platform}.${build.version === null ? '' : ` Version: ${build.version}.`}`,
    build.note === null || build.note.trim() === '' ? 'Note: (none)' : `Note:\n${build.note}`,
  ];
  for (const { feature, steps } of view.features) {
    head.push('', `Feature "${feature.title}"`);
    for (const { step } of steps) {
      const removed = step.removedAt === null ? '' : ' (since removed)';
      head.push(`${step.n}. ${step.text}${removed}`);
      if (step.expect !== null) head.push(`   Should happen: ${step.expect}`);
    }
  }

  // Letters are given in the order things happened, oldest first.
  const pending: { at: string; make: () => FrameEntry }[] = [];
  const person = (id: string): Ref => ({ kind: 'user', id });
  for (const { feature, steps, marks } of view.features) {
    for (const { step, notes, marks: stepMarks, replies } of steps) {
      const name = stepName(feature.title, step.n, step.text, step.removedAt !== null);
      for (const note of notes) {
        pending.push({
          at: note.at,
          make: () => ({
            day: day(note.at),
            label: `note, ${letters.of(person(note.userId))}`,
            text: `${name}\n${note.text}`,
          }),
        });
      }
      for (const mark of stepMarks) {
        pending.push({
          at: mark.at,
          make: () => ({
            day: day(mark.at),
            label: `mark, ${letters.of(person(mark.userId))}`,
            text: `${name}\n${mark.done ? 'Marked done.' : 'Marked not done.'}`,
          }),
        });
      }
      const run = step.agentRun;
      if (run !== null) {
        pending.push({
          at: run.at,
          make: () => ({
            day: day(run.at),
            label: `agent's run, ${letters.of(run.by as Ref)}`,
            text: `${name}\n${run.result === 'pass' ? 'Passed.' : 'Failed.'}${
              run.note === null ? '' : `\n${run.note}`
            }`,
          }),
        });
      }
      for (const reply of replies) {
        pending.push({
          at: reply.at,
          make: () => ({
            day: day(reply.at),
            label: `reply, ${letters.of(reply.by as Ref)}`,
            text: `${name}\n${reply.text}`,
          }),
        });
      }
    }
    for (const mark of marks) {
      pending.push({
        at: mark.at,
        make: () => ({
          day: day(mark.at),
          label: `mark, ${letters.of(person(mark.userId))}`,
          text: `Feature "${feature.title}"\n${
            mark.done ? 'Marked the whole feature done.' : 'Marked the whole feature not done.'
          }`,
        }),
      });
    }
  }
  pending.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  return { head: head.join('\n'), entries: pending.map((entry) => entry.make()) };
}
