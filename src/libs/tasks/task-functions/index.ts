import type { TaskFunction, TaskFunctionRegistry } from '@/types/tasks';
import { pruneAuditLogExecutor } from './audit-log-retention';
import { createThumbnailsExecutor } from './create-thumbnails';
import { detect3dModelsExecutor } from './detect-3d-models';
import { moveFilesToPrivateBucketExecutor } from './move-files-to-private-bucket';
import { rescanImageDimensionsExecutor } from './rescan-image-dimensions';
import { pruneFileRenditionsExecutor } from './selected-feature-maintenance';
import { deleteExpiredSessionsExecutor } from './session-cleanup';
import { settleStudioCostsExecutor } from './studio-cost-settlement';
import { expireStudioOutputsExecutor } from './studio-output-expiry';
import { checkStudioSchemasExecutor } from './studio-schema-check';
import { testLoggerTask } from './test-logger';
import { updateYtDlpExecutor } from './update-yt-dlp';

const taskFunctionRegistry: TaskFunctionRegistry = {
  testLogger: testLoggerTask,
  deleteExpiredSessions: deleteExpiredSessionsExecutor,
  pruneFileRenditions: pruneFileRenditionsExecutor,
  pruneAuditLog: pruneAuditLogExecutor,
  rescanImageDimensions: rescanImageDimensionsExecutor,
  createThumbnails: createThumbnailsExecutor,
  detect3dModels: detect3dModelsExecutor,
  moveFilesToPrivateBucket: moveFilesToPrivateBucketExecutor,
  updateYtDlp: updateYtDlpExecutor,
  expireStudioOutputs: expireStudioOutputsExecutor,
  settleStudioCosts: settleStudioCostsExecutor,
  checkStudioSchemas: checkStudioSchemasExecutor,
};

export function getTaskFunction(name: string): TaskFunction | undefined {
  return taskFunctionRegistry[name];
}

export function getAvailableTaskFunctions(): string[] {
  return Object.keys(taskFunctionRegistry);
}

export function validateTaskFunction(name: string): boolean {
  return name in taskFunctionRegistry;
}
