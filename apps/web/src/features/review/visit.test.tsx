import { render } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useReviewVisit } from './visit';

/*
 * ReviewSeen moves when the person leaves the Review view, never on opening it,
 * so "New since your last visit" keeps working during a visit.
 */

function Visit() {
  useReviewVisit('acme', 'APP');
  return null;
}

let calls: { url: string; init: RequestInit | undefined }[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  calls = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    calls.push({ url: input instanceof Request ? input.url : input.toString(), init });
    return Promise.resolve(new Response('{"seenAt":"2026-11-12T10:00:00.000Z"}'));
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('a visit to the Review view', () => {
  it('writes nothing on opening, even when drawn twice as in development', () => {
    render(
      <StrictMode>
        <Visit />
      </StrictMode>,
    );
    vi.runAllTimers();
    expect(calls).toEqual([]);
  });

  it('moves ReviewSeen once when the view goes away, with a request that outlives the page', () => {
    const view = render(<Visit />);
    view.unmount();
    vi.runAllTimers();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('/api/v1/workspaces/acme/projects/APP/review/seen');
    expect(calls[0]?.init).toMatchObject({ method: 'POST', keepalive: true });
  });

  it('moves it when the browser tab is closed or left', () => {
    render(<Visit />);
    window.dispatchEvent(new Event('pagehide'));
    expect(calls).toHaveLength(1);
  });
});
