import { useEffect } from 'react';
import { markReviewSeenOnLeave } from '@/lib/review';

const pendingLeaves = new Map<string, ReturnType<typeof setTimeout>>();

/**
 * A visit to the Review view: ReviewSeen moves when the person leaves it, never
 * on opening, so New since your last visit keeps working during the visit. Leaving is the
 * view going away (another view, another project, another page) or the tab being closed.
 * A view that is drawn again at once, as React does in development, is no leaving.
 */
export function useReviewVisit(ws: string, project: string) {
  useEffect(() => {
    const id = `${ws}|${project}`;
    const pending = pendingLeaves.get(id);
    if (pending !== undefined) {
      clearTimeout(pending);
      pendingLeaves.delete(id);
    }
    const onHide = () => markReviewSeenOnLeave(ws, project);
    window.addEventListener('pagehide', onHide);
    return () => {
      window.removeEventListener('pagehide', onHide);
      pendingLeaves.set(
        id,
        setTimeout(() => {
          pendingLeaves.delete(id);
          markReviewSeenOnLeave(ws, project);
        }, 0),
      );
    };
  }, [ws, project]);
}
