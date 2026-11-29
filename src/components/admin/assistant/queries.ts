import { queryOptions } from '@tanstack/react-query';
import { queryKeys } from '@/libs/query-keys';
import { getAssistantSettingsForAdmin } from '@/server/fns/admin/assistant';

export const assistantSettingsQueryOptions = queryOptions({
  queryKey: queryKeys.adminAssistant.settings,
  queryFn: () => getAssistantSettingsForAdmin(),
});
