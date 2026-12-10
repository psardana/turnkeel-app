import { createFileRoute } from '@tanstack/react-router';

/**
 * The old address of a tab. Launch is the section Launch of Ship, and its view Listings the
 * section Store listings; the address
 * moves there with its search values and its hash.
 */
export const Route = createFileRoute('/_app/w/$ws/launch')({
  beforeLoad: ({ params, location }) => movedTabRedirect('launch', params.ws, location),
});
