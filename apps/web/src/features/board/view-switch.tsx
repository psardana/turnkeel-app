import { Link } from '@tanstack/react-router';
import type { BoardView } from '@turnkeel/protocol';
import { takeViewHeadingFocus } from '@/lib/return-focus';
import { messages } from '@/messages';

/** Set when a view of the switch is chosen: the next Board heading to appear takes the focus. */
let headingWanted = false;

/**
 * For the Board's `h1` as it appears: it takes the focus after a view of the switch was
 * chosen, and after a tab was chosen, as every view's heading does.
 */
export function takeBoardHeadingFocus(node: HTMLHeadingElement | null): void {
  if (node === null) return;
  if (headingWanted) {
    headingWanted = false;
    node.focus({ preventScroll: true });
    return;
  }
  takeViewHeadingFocus(node);
}

/**
 * The view switch: Lanes, Calendar, Timeline and Gantt as links drawn like
 * the view links of Launch, 36 px high, 44 px on a phone, where they are a strip that
 * scrolls sideways inside itself. Gantt is not drawn while the workspace's switch is off.
 * Each link keeps the project and the filters, and leaves what belongs to one view
 * (its month, its first day, the open card and the saved view) behind. Epics, the project's
 * epics, comes last: a page of the Board that lists, and is no view of the
 * cards.
 */
export function ViewSwitch({
  view,
  search,
  slug,
  gantt,
}: {
  view: BoardView | 'epics';
  search: BoardSearch;
  slug: string;
  gantt: boolean;
}) {
  const kept = filtersOf(search);
  return (
    <nav
      aria-label={messages.boardViews.switchLabel}
      className="-mx-6 mt-2 overflow-x-auto px-6 max-sm:-mx-4 max-sm:px-4"
    >
      <ul className="flex w-max">
        {boardViews
          .filter((one) => one !== 'gantt' || gantt)
          .map((one) => (
            <li key={one} className="shrink-0">
              <Link
                to={boardViewRoutes[one]}
                params={{ ws: slug }}
                search={kept}
                // The router marks the link of the view that is open, by its path alone.
                activeOptions={{ exact: true, includeSearch: false }}
                aria-current={one === view ? 'page' : undefined}
                data-touch
                onClick={() => {
                  if (one !== view) headingWanted = true;
                }}
                className="ring-inside -mb-px flex h-9 items-center border-b-2 border-transparent px-3 whitespace-nowrap text-foreground-soft transition-colors hover:border-border-strong hover:text-foreground aria-[current=page]:border-primary aria-[current=page]:font-semibold aria-[current=page]:text-primary max-sm:h-11"
              >
                {messages.boardViews.names[one]}
              </Link>
            </li>
          ))}
        <li className="shrink-0">
          <Link
            to={epicsRoute}
            params={{ ws: slug }}
            search={kept}
            activeOptions={{ exact: true, includeSearch: false }}
            aria-current={view === 'epics' ? 'page' : undefined}
            data-touch
            onClick={() => {
              if (view !== 'epics') headingWanted = true;
            }}
            className="ring-inside -mb-px flex h-9 items-center border-b-2 border-transparent px-3 whitespace-nowrap text-foreground-soft transition-colors hover:border-border-strong hover:text-foreground aria-[current=page]:border-primary aria-[current=page]:font-semibold aria-[current=page]:text-primary max-sm:h-11"
          >
            {messages.epics.view}
          </Link>
        </li>
      </ul>
    </nav>
  );
}
