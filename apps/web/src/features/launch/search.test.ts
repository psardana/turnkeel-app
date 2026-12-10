import { describe, expect, it } from 'vitest';
import { parseLaunchSearch } from './search';

describe('Launch’s URL', () => {
  it('keeps the project, the view, the gate, the listing and the store', () => {
    expect(
      parseLaunchSearch({
        project: 'app',
        view: 'checklist',
        gate: 'asc-review',
        listing: 'chrome-web-store',
        store: 'chrome',
      }),
    ).toEqual({
      project: 'APP',
      view: 'checklist',
      gate: 'asc-review',
      listing: 'chrome-web-store',
      store: 'chrome',
    });
  });

  it('leaves out what does not fit, and Overview, which is the view unless one is named', () => {
    expect(
      parseLaunchSearch({
        project: 'a',
        view: 'overview',
        gate: '../x',
        listing: 7,
        store: 'shop',
      }),
    ).toEqual({});
    expect(parseLaunchSearch({ view: 'byhand' })).toEqual({ view: 'byhand' });
    expect(parseLaunchSearch({ view: 'nope' })).toEqual({});
  });

  it('keeps Overview’s filter and grouping, leaving out the defaults and what does not fit', () => {
    expect(parseLaunchSearch({ show: 'mine', group: 'due' })).toEqual({
      show: 'mine',
      group: 'due',
    });
    expect(parseLaunchSearch({ show: 'open', group: 'area' })).toEqual({});
    expect(parseLaunchSearch({ show: 'all', group: 'week' })).toEqual({});
  });
});
