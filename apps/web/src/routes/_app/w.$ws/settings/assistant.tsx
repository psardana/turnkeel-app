import { createFileRoute } from '@tanstack/react-router';
import { AssistantSettingsPage } from '@/features/assistant/settings-page';

/** The assistant's settings, for an Owner or Admin. */
export const Route = createFileRoute('/_app/w/$ws/settings/assistant')({
  component: AssistantSettingsPage,
});
