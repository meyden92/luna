import { definePlugin } from 'nitro';
import { getTaskByName } from '@/db/queries/tasks';
import { sweepDownloadTemp } from '@/libs/downloads/runner';
import { createLogger } from '@/libs/logger';
import { startGenerationPoller } from '@/libs/studio/pipeline';
import { initializeTasks, UPDATE_YT_DLP_TASK_NAME } from '@/libs/tasks/init';
import { TaskManager } from '@/libs/tasks/task-manager';
import { ensureVaultLoaded } from '@/libs/vault/vault';

const log = createLogger('startup');

// Nitro startup plugin: runs once when the server boots. Replaces the old Next.js
// `instrumentation.ts` (`register()` + `NEXT_RUNTIME`), which TanStack Start never
// invokes. First deletes the Download temp files a previous run left behind,
// before any Download can start. Then, once the Vault is loaded, kicks off the
// cron TaskManager without blocking server startup, and runs the yt-dlp update
// once so a recreated container leaves its pinned baseline right away (ADR 0007).
// Last, it starts the Studio's Generation poller, which resumes any Generation
// still open.
export default definePlugin(() => {
  try {
    sweepDownloadTemp();
  } catch (error) {
    log.error('Sweeping Download temp files failed', { error });
  }
  const vaultLoaded = ensureVaultLoaded();
  vaultLoaded
    .then(() => initializeTasks())
    .then(async () => {
      const task = await getTaskByName(UPDATE_YT_DLP_TASK_NAME);
      if (!task) return;
      await TaskManager.getInstance()
        .executeTaskNow(task.id)
        .catch((error) => {
          log.error('Boot run of the yt-dlp update failed', { error });
        });
    })
    .catch((error) => {
      log.error('Initializing the scheduled Tasks failed', { error });
    });
  vaultLoaded.then(startGenerationPoller).catch((error) => {
    log.error('Starting the Generation poller failed', { error });
  });
});
