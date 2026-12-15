import { createFileRoute } from '@tanstack/react-router';

/**
 * The old address of a tab. Review is Marketing: its Assets and its Posts are two sections;
 * the address
 * moves there with its search values and its hash.
 */
export const Route = createFileRoute('/_app/w/$ws/review')({
  beforeLoad: ({ params, location }) => movedTabRedirect('review', params.ws, location),
});
