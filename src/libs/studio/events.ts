import { createUserEventChannel } from '../user-event-channel';
import type { GenerationView } from './views';

/** Per-User fan-out of Studio events to the open `/api/studio/events` streams. */

export type StudioEvent = { type: 'generation.updated'; generation: GenerationView } | { type: 'generation.deleted'; id: string };

const channel = createUserEventChannel<StudioEvent>('studio');

export const subscribeStudioEvents = channel.subscribe;
export const hasStudioListeners = channel.hasListeners;
export const publishStudioEvent = channel.publish;
