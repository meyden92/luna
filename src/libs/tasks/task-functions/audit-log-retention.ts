import { deleteAuditLogsBefore } from '@/db/queries/admin';
import type { TaskFunction } from '@/types/tasks';

const RETENTION_DAYS = 365;

export const pruneAuditLogExecutor: TaskFunction = async () => {
  const cutoff = new Date(Date.now() - RETENTION_DAYS * 24 * 60 * 60 * 1000);
  return { deleted: await deleteAuditLogsBefore(cutoff) };
};
