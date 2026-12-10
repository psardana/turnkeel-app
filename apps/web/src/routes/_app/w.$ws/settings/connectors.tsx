import { createFileRoute } from '@tanstack/react-router';
import { ConnectorsPage } from '@/features/connectors/connectors-page';

/** Connectors, for an Owner or Admin. */
export const Route = createFileRoute('/_app/w/$ws/settings/connectors')({
  component: ConnectorsPage,
});
