import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { takeViewHeadingFocus, wantViewHeadingFocus } from './return-focus';

function heading(text: string): HTMLHeadingElement {
  const element = document.createElement('h1');
  element.tabIndex = -1;
  element.textContent = text;
  return element;
}

describe('the focus on a new view heading', () => {
  let main: HTMLElement;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'requestAnimationFrame'] });
    main = document.createElement('main');
    document.body.append(main);
  });

  afterEach(() => {
    main.remove();
    // Clear any focus that is still wanted from the test before.
    takeViewHeadingFocus(document.createElement('h1'));
    vi.useRealTimers();
  });

  it('focuses the heading that is there after the move', () => {
    const shown = heading('Projects');
    main.append(shown);
    wantViewHeadingFocus();
    vi.advanceTimersToNextFrame();
    expect(document.activeElement).toBe(shown);
  });

  it('gives the focus to a heading that appears after the view loaded its data', () => {
    wantViewHeadingFocus();
    vi.advanceTimersToNextFrame();
    // Nothing to focus yet: the view is still loading.
    const late = heading('Project Harbor');
    main.append(late);
    expect(takeViewHeadingFocus(late)).toBe(true);
    expect(document.activeElement).toBe(late);
  });

  it('does not focus a loading or not-found heading, which has no tabindex', () => {
    const loading = document.createElement('h1');
    loading.textContent = 'There is nothing at this address';
    main.append(loading);
    wantViewHeadingFocus();
    vi.advanceTimersToNextFrame();
    expect(document.activeElement).not.toBe(loading);
    const late = heading('Project Harbor');
    expect(takeViewHeadingFocus(late)).toBe(true);
  });

  it('takes the focus once: a second heading does not take it again', () => {
    wantViewHeadingFocus();
    vi.advanceTimersToNextFrame();
    expect(takeViewHeadingFocus(heading('First'))).toBe(true);
    expect(takeViewHeadingFocus(heading('Second'))).toBe(false);
  });

  it('lets go once the person presses a key', () => {
    wantViewHeadingFocus();
    vi.advanceTimersToNextFrame();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }));
    expect(takeViewHeadingFocus(heading('Project Harbor'))).toBe(false);
  });

  it('lets go after ten seconds', () => {
    wantViewHeadingFocus();
    vi.advanceTimersToNextFrame();
    vi.setSystemTime(Date.now() + 10_001);
    expect(takeViewHeadingFocus(heading('Project Harbor'))).toBe(false);
  });
});
