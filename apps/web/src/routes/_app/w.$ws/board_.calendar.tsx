import { createFileRoute } from '@tanstack/react-router';
import { CalendarPage } from '@/features/board/board-page';
import { guardBoard } from '@/features/board/route-guard';
import { parseBoardSearch } from '@/features/board/search';

/** The Calendar: a month of the cards, gates and milestones due on each day. Its URL also
 * takes `month` and `layout=list`. */
export const Route = createFileRoute('/_app/w/$ws/board_/calendar')({
  validateSearch: parseBoardSearch,
  staticData: { fullBleed: true },
  beforeLoad: ({ context, params, search }) =>
    guardBoard({ context, params, search, view: 'calendar' }),
  component: CalendarPage,
});
