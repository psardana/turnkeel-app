import { useNavigate } from '@tanstack/react-router';
import { Button } from '@/components/ui/button';
import { messages } from '@/messages';
import type { BoardContext } from './model';

/**
 * Show older: one quiet button under the last row of Done, on the
 * grid and on the phone layout, that says how many done cards are still hidden and
 * shows six more. It changes `done` in the URL.
 */
export function ShowOlder({ context, className }: { context: BoardContext; className?: string }) {
  const navigate = useNavigate();
  const { board } = context;
  const hidden = board.doneTotal - board.doneShown;
  if (hidden <= 0) return null;
  return (
    <Button
      variant="outline"
      className={className}
      onClick={() =>
        void navigate({
          to: '/w/$ws/board',
          params: { ws: context.slug },
          search: { ...context.search, done: board.doneShown + 6 },
          replace: true,
          resetScroll: false,
        })
      }
    >
      {messages.board.showOlder(hidden)}
    </Button>
  );
}
