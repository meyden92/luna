import { createUserEventChannel } from './user-event-channel';

/** Per-User fan-out of file events to the open `/api/files/events` streams. */

export type FileEvent = {
  type: 'file.updated';
  id: string;
  title: string;
  tags: string | null;
  originalName: string | null;
  /** The file's Analysis, or null when it has none. */
  analysis: { description: string; text: string } | null;
};

const channel = createUserEventChannel<FileEvent>('files');

export const subscribeFileEvents = channel.subscribe;
export const publishFileEvent = channel.publish;
