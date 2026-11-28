import { saveFileAnalysis } from '@/db/queries/assistant';
import { getUserAssistantChoice } from '@/db/queries/auth';
import { getOwnedFile } from '@/db/queries/files';
import { publishFileEvent } from '@/libs/file-events';
import { dispatchFlowTrigger } from '@/libs/flows/run-flow';
import type { Locale } from '@/libs/locales';
import { analysisFromReply, analysisRequest } from './analyse';
import { analysisImage } from './analysis-image';
import { isAssistantEnabled, withAssistantSpend } from './config';
import { assistantMaySend, isAssistantImage } from './may-send';

/**
 * Analysis of uploaded images, run in the background of this process. Nothing
 * is durable: an Analysis lost to a restart or a failure leaves the image
 * without one, which is a normal state, so failures are only logged.
 */

const CONCURRENCY = 2;
const waiting: (() => Promise<void>)[] = [];
let running = 0;

function drain(): void {
  while (running < CONCURRENCY && waiting.length > 0) {
    const job = waiting.shift();
    if (!job) return;
    running++;
    void job().finally(() => {
      running--;
      drain();
    });
  }
}

async function analyseFile(fileId: string, ownerId: string, language: Locale): Promise<void> {
  try {
    const file = await getOwnedFile(fileId, ownerId);
    if (!file || file.isDeleted) return;
    const jpeg = await analysisImage(file);
    const message = await withAssistantSpend('analysis', ownerId, (client, model, metadata) =>
      client.messages.create({ ...analysisRequest(model, { jpeg, language }), metadata }),
    );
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
    void dispatchFlowTrigger('analysed', ownerId, [
      { fileId, title: current.title, contentType: current.contentType, tags: current.tags, assistantAllowed: true },
    ]);
  } catch (error) {
    console.error(`[Assistant] Analysis of file ${fileId} failed:`, error);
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
    console.error(`[Assistant] Could not read the Assistant choice of User ${upload.ownerId}:`, error);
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
    waiting.push(() => analyseFile(upload.fileId, upload.ownerId, choice.language));
    drain();
  } catch (error) {
    console.error(`[Assistant] Could not queue the Analysis of file ${upload.fileId}:`, error);
  }
}
