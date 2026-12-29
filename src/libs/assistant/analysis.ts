import { saveFileAnalysis } from '@/db/queries/assistant';
import { getUserAssistantChoice } from '@/db/queries/auth';
import { getOwnedFile, listOwnedActiveFiles } from '@/db/queries/files';
import { isHeldByModeration } from '@/db/queries/moderation';
import { publishFileEvent } from '@/libs/file-events';
import { dispatchFlowTrigger } from '@/libs/flows/run-flow';
import type { Locale } from '@/libs/locales';
import { createLogger, keepLogContext } from '@/libs/logger';
import { trackWork } from '@/libs/shutdown';
import { analysisFromReply, analysisRequest } from './analyse';
import { analysisImage } from './analysis-image';
import { assertAssistantCanSpend, isAssistantEnabled, withAssistantSpend } from './config';
import { assistantMaySend, isAssistantImage } from './may-send';

/**
 * Analysis of uploaded images, run in the background of this process. Nothing
 * is durable: a shutdown waits for the queue only briefly, and an Analysis lost
 * to a restart or a failure leaves the image without one, which is a normal
 * state, so failures are only logged.
 */

const log = createLogger('assistant');

const CONCURRENCY = 2;
const waiting: (() => Promise<void>)[] = [];
let running = 0;

function drain(): void {
  while (running < CONCURRENCY && waiting.length > 0) {
    const job = waiting.shift();
    if (!job) return;
    running++;
    void trackWork(
      job().finally(() => {
        running--;
        drain();
      }),
    );
  }
}

async function analyseFile(fileId: string, ownerId: string, language: Locale): Promise<void> {
  try {
    const file = await getOwnedFile(fileId, ownerId);
    if (!file || file.isDeleted) return;
    const jpeg = await analysisImage(file);
    // A replaced title is the Assistant's own guess; the name the file came with is the hint.
    const uploadedName = file.originalName ?? file.title;
    const message = await withAssistantSpend('analysis', ownerId, (model) => analysisRequest(model, { jpeg, language, uploadedName }));
    const reply = analysisFromReply(message);
    const analysis = await saveFileAnalysis({ fileId, ownerId, reply, language, model: message.model });
    if (!analysis) return;
    // Read back, since the User may have edited the file between the save and now.
    const current = await getOwnedFile(fileId, ownerId);
    if (!current) return;
    publishFileEvent(ownerId, {
      type: 'file.updated',
      id: fileId,
      title: current.title,
      tags: current.tags,
      originalName: current.originalName,
      analysis: { description: analysis.description, text: analysis.text },
    });
    // Only an image that was allowed is ever analysed, so its Questions may be asked.
    void trackWork(
      dispatchFlowTrigger('analysed', ownerId, [
        { fileId, title: current.title, contentType: current.contentType, tags: current.tags, assistantAllowed: true },
      ]),
    );
  } catch (error) {
    log.error('An Analysis failed', { fileId, error });
  }
}

/**
 * Whether a new upload may be sent to the Assistant, for its Analysis and for
 * the Questions of the Automations it starts. False when the User's choice
 * cannot be read. Never throws.
 */
export async function uploadAssistantAllowed(upload: {
  ownerId: string;
  /** True for uploads that came without a Token. */
  tokenAllows: boolean;
  privateAtUpload: boolean;
}): Promise<boolean> {
  try {
    const choice = await getUserAssistantChoice(upload.ownerId);
    if (!choice) return false;
    return assistantMaySend({
      userSwitch: choice.enabled,
      tokenAllows: upload.tokenAllows,
      privateAtUpload: upload.privateAtUpload,
      explicit: false,
    });
  } catch (error) {
    log.error('Reading the Assistant choice of a User failed', { userId: upload.ownerId, error });
    return false;
  }
}

/**
 * Queues the Analysis of a file that has just been stored and passed
 * moderation, when it is an image and `uploadAssistantAllowed` allowed it.
 * Never throws.
 */
export async function queueUploadAnalysis(upload: {
  fileId: string;
  ownerId: string;
  contentType: string;
  assistantAllowed: boolean;
}): Promise<void> {
  try {
    if (!upload.assistantAllowed || !isAssistantImage(upload.contentType)) return;
    if (!(await isAssistantEnabled())) return;
    const choice = await getUserAssistantChoice(upload.ownerId);
    if (!choice) return;
    waiting.push(keepLogContext(() => analyseFile(upload.fileId, upload.ownerId, choice.language)));
    drain();
  } catch (error) {
    log.error('Queueing an Analysis failed', { fileId: upload.fileId, error });
  }
}

/**
 * Queues the Analysis of the User's own files on their request. Refuses up
 * front when the Assistant is off or the Spending cap is reached. Files that
 * are not images are counted as skipped, files moderation holds as held.
 */
export async function queueExplicitAnalyses(
  ownerId: string,
  fileIds: string[],
): Promise<{ queued: number; skipped: number; held: number }> {
  await assertAssistantCanSpend();
  const choice = await getUserAssistantChoice(ownerId);
  if (!choice) throw new Error('Unknown user');
  const files = await listOwnedActiveFiles(fileIds, ownerId);
  const images = files.filter((file) => isAssistantImage(file.contentType));
  let queued = 0;
  for (const image of images) {
    if (await isHeldByModeration(image.id)) continue;
    // How the file was uploaded is not stored, and the User's request overrides it anyway.
    if (!assistantMaySend({ userSwitch: choice.enabled, tokenAllows: false, privateAtUpload: true, explicit: true })) continue;
    waiting.push(keepLogContext(() => analyseFile(image.id, ownerId, choice.language)));
    queued++;
  }
  drain();
  return { queued, skipped: files.length - images.length, held: images.length - queued };
}
