import { listStaleFileRenditions } from '@/db/queries/tasks';
import { deleteRenditions } from '@/libs/file-storage';
import type { TaskFunction } from '@/types/tasks';

export const pruneFileRenditionsExecutor: TaskFunction = async (...args) => {
  const days = typeof args[0] === 'number' ? args[0] : 30;
  const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const renditions = await listStaleFileRenditions(cutoff, 250);

  return { deleted: await deleteRenditions(renditions) };
};
