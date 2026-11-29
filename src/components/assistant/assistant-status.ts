import { queryOptions } from '@tanstack/react-query';
import { queryKeys } from '@/libs/query-keys';
import { getAssistantStatus } from '@/server/fns/assistant';

/** Whether the Assistant is enabled; changes when an admin saves its settings or its key, which invalidates this. */
export const assistantStatusQueryOptions = queryOptions({
  queryKey: queryKeys.assistant.status,
  queryFn: () => getAssistantStatus(),
  staleTime: Number.POSITIVE_INFINITY,
});
