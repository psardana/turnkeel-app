import { createFileRoute } from '@tanstack/react-router';
import { LanesPage } from '@/features/board/board-page';
import { guardBoard } from '@/features/board/route-guard';
import { parseBoardSearch } from '@/features/board/search';

/**
 * The Board in its view Lanes. Its project, its filters and the open card are
 * part of the URL.
 */
export const Route = createFileRoute('/_app/w/$ws/board')({
  validateSearch: parseBoardSearch,
  staticData: { fullBleed: true },
  beforeLoad: ({ context, params, search }) =>
    guardBoard({ context, params, search, view: 'lanes' }),
  component: LanesPage,
});
