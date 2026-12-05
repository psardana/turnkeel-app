import { createFileRoute } from '@tanstack/react-router';

/**
 * The old address of a tab. The sessions of the Agents tab are a section of Settings; the address
 * moves there with its search values and its hash.
 */
export const Route = createFileRoute('/_app/w/$ws/agents')({
  beforeLoad: ({ params, location }) => movedTabRedirect('agents', params.ws, location),
});
