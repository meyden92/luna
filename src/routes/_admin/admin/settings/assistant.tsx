import { createFileRoute } from '@tanstack/react-router';
import { AssistantSettingsForm } from '@/components/admin/assistant/AssistantSettingsForm';
import { assistantSettingsQueryOptions } from '@/components/admin/assistant/queries';

export const Route = createFileRoute('/_admin/admin/settings/assistant')({
  loader: ({ context }) => context.queryClient.ensureQueryData(assistantSettingsQueryOptions),
  head: () => ({ meta: [{ title: 'Assistant settings | LunaShare' }] }),
  component: AssistantSettingsForm,
});
