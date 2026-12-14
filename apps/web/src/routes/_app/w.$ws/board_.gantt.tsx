import { createFileRoute } from '@tanstack/react-router';
import { GanttPage } from '@/features/board/board-page';
import { guardBoard } from '@/features/board/route-guard';
import { parseBoardSearch } from '@/features/board/search';

/** The Gantt, while the workspace's switch is on. Its URL also takes `from`, `zoom` and
 * `layout=table`. */
export const Route = createFileRoute('/_app/w/$ws/board_/gantt')({
  validateSearch: parseBoardSearch,
  staticData: { fullBleed: true },
  beforeLoad: ({ context, params, search }) =>
    guardBoard({ context, params, search, view: 'gantt' }),
  component: GanttPage,
});
