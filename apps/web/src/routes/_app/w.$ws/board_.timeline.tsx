import { createFileRoute } from '@tanstack/react-router';
import { TimelinePage } from '@/features/board/board-page';
import { guardBoard } from '@/features/board/route-guard';
import { parseBoardSearch } from '@/features/board/search';

/** The Timeline: the project's milestones in date order, with what belongs to each. */
export const Route = createFileRoute('/_app/w/$ws/board_/timeline')({
  validateSearch: parseBoardSearch,
  staticData: { fullBleed: true },
  beforeLoad: ({ context, params, search }) =>
    guardBoard({ context, params, search, view: 'timeline' }),
  component: TimelinePage,
});
