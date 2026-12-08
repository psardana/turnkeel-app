import { createFileRoute } from '@tanstack/react-router';

/**
 * The old address of a tab. Testing is a section of Ship; the address
 * moves there with its search values and its hash.
 */
export const Route = createFileRoute('/_app/w/$ws/testing')({
  beforeLoad: ({ params, location }) => movedTabRedirect('testing', params.ws, location),
});
