import { createFileRoute } from '@tanstack/react-router';
import { TokensPage } from '@/features/agents/tokens-page';

/** Agents and tokens, for an Owner or Admin. */
export const Route = createFileRoute('/_app/w/$ws/settings/agents')({
  component: TokensPage,
});
