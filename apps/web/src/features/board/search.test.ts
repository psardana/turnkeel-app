import { describe, expect, it } from 'vitest';
import { filtersOf, hasFilter, labelIdsOf, labelParam, parseBoardSearch } from './search';

const A = '0b6a1f5e-8c1d-4c3e-9f2a-1a2b3c4d5e6f';
const B = '1c7b2a6f-9d2e-4d4f-8a3b-2b3c4d5e6f70';

describe('the Board’s URL', () => {
  it('keeps the basic filters as before', () => {
    expect(
      parseBoardSearch({
        project: 'app',
        q: 'export',
        owner: `user:${A}`,
        done: 12,
        card: 'app-41',
      }),
    ).toEqual({ project: 'APP', q: 'export', owner: `user:${A}`, done: 12, card: 'APP-41' });
  });

  it('keeps labels by id, a milestone by key and the due filter', () => {
    expect(
      parseBoardSearch({ label: `${A},${B.toUpperCase()},${A}`, milestone: 'beta-1', due: 'week' }),
    ).toEqual({ label: `${A},${B}`, milestone: 'beta-1', due: 'week' });
  });

  it('leaves out what does not fit, never an error', () => {
    expect(
      parseBoardSearch({
        label: 'bug',
        milestone: 'Beta 1',
        due: 'tomorrow',
        saved: 'not-an-id',
        month: '2026-13',
        layout: 'grid',
        from: '2026-02-30',
        zoom: 'year',
      }),
    ).toEqual({});
  });

  it('keeps what each view holds: the month, the form, the first day and the zoom', () => {
    expect(
      parseBoardSearch({
        saved: A.toUpperCase(),
        month: '2026-11',
        layout: 'list',
        from: '2026-11-02',
        zoom: 'month',
      }),
    ).toEqual({ saved: A, month: '2026-11', layout: 'list', from: '2026-11-02', zoom: 'month' });
    // Week is the zoom without the value.
    expect(parseBoardSearch({ zoom: 'week' })).toEqual({});
  });

  it('the view switch keeps the project and the filters, and leaves the rest behind', () => {
    const search = parseBoardSearch({
      project: 'APP',
      q: 'sync',
      owner: `agent:${A}`,
      label: A,
      milestone: 'beta',
      due: 'overdue',
      card: 'APP-3',
      done: 18,
      saved: B,
      month: '2026-12',
      layout: 'table',
      from: '2026-11-02',
      zoom: 'month',
    });
    expect(filtersOf(search)).toEqual({
      project: 'APP',
      q: 'sync',
      owner: `agent:${A}`,
      label: A,
      milestone: 'beta',
      due: 'overdue',
    });
  });

  it('says whether a filter is set, the project aside', () => {
    expect(hasFilter({ project: 'APP', card: 'APP-1', month: '2026-11' })).toBe(false);
    expect(hasFilter({ due: 'none' })).toBe(true);
    expect(hasFilter({ label: A })).toBe(true);
    expect(hasFilter({ milestone: 'beta' })).toBe(true);
  });

  it('reads and writes the chosen labels', () => {
    expect(labelIdsOf({ label: `${A},${B}` })).toEqual([A, B]);
    expect(labelIdsOf({})).toEqual([]);
    expect(labelParam([])).toBeUndefined();
    expect(labelParam([A, B])).toBe(`${A},${B}`);
  });
});
