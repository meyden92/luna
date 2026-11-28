import { expect } from '@playwright/test';
import type { StackEnv } from '../stack-env';

/**
 * Spec helpers for the stack's fake Anthropic service (`stack/anthropic-fake/`).
 * The fake is shared by every worker: steer and find your own requests by the
 * id of your test's own User, which the app sends as `metadata.user_id`, or by
 * a marker unique to the test (`uniquePrefix`) in text the test controls.
 */

export interface AssistantRequestRecord {
  id: string;
  received_at: string;
  /** The steering marker or user id it matched, or null for a default reply. */
  marker: string | null;
  status: number;
  /** What the app sent, with each image's base64 data replaced by `[<bytes> bytes]`. */
  body: Record<string, unknown>;
  images: { media_type: string; bytes: number }[];
}

/** What the fake answers for the requests a steering key selects; omitted fields keep the default reply. */
export interface AssistantSteering {
  /** The reply's text; an object is sent as its JSON, as structured output arrives. */
  reply?: unknown;
  /** Defaults to `end_turn`. */
  stop_reason?: string;
  /** Answer with this HTTP status and an Anthropic error body. 5xx and 429 are retried by the app's client. */
  status?: number;
  delay_ms?: number;
  usage?: { input_tokens: number; output_tokens: number };
}

async function control<T>(stack: StackEnv, path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${stack.E2E_ASSISTANT_URL}/__control/${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`anthropic-fake /__control/${path} answered ${response.status}: ${await response.text()}`);
  return (await response.json()) as T;
}

/** Registers the answer for every later request whose body contains `marker`. */
export async function steerAssistant(stack: StackEnv, marker: string, steering: AssistantSteering): Promise<void> {
  await control(stack, 'steer', { marker, ...steering });
}

/** Registers the answer for every later request made for the User `userId`. */
export async function steerAssistantUser(stack: StackEnv, userId: string, steering: AssistantSteering): Promise<void> {
  await control(stack, 'steer', { user_id: userId, ...steering });
}

/** Every request the fake received, oldest first. */
export async function assistantRequests(stack: StackEnv): Promise<AssistantRequestRecord[]> {
  return (await control<{ requests: AssistantRequestRecord[] }>(stack, 'requests')).requests;
}

/** The requests whose body contains `text` anywhere, as received so far. */
export async function assistantRequestsContaining(stack: StackEnv, text: string): Promise<AssistantRequestRecord[]> {
  return (await assistantRequests(stack)).filter((request) => JSON.stringify(request.body).includes(text));
}

/** The requests made for the User `userId`, as received so far. */
export async function assistantRequestsOf(stack: StackEnv, userId: string): Promise<AssistantRequestRecord[]> {
  return (await assistantRequests(stack)).filter(
    (request) => (request.body.metadata as { user_id?: string } | undefined)?.user_id === userId,
  );
}

// The Analysis queue has two slots for the whole instance, so a request may wait behind other specs' delayed replies.
const QUEUE_TIMEOUT_MS = 60_000;

async function onlyRequest(find: () => Promise<AssistantRequestRecord[]>): Promise<AssistantRequestRecord> {
  let found: AssistantRequestRecord[] = [];
  await expect
    .poll(
      async () => {
        found = await find();
        return found.length;
      },
      { timeout: QUEUE_TIMEOUT_MS },
    )
    .toBe(1);
  return found[0]!;
}

/** Waits for the one request whose body contains `text`. */
export function assistantRequestContaining(stack: StackEnv, text: string): Promise<AssistantRequestRecord> {
  return onlyRequest(() => assistantRequestsContaining(stack, text));
}

/** Waits for the one request made for the User `userId`. */
export function assistantRequestOf(stack: StackEnv, userId: string): Promise<AssistantRequestRecord> {
  return onlyRequest(() => assistantRequestsOf(stack, userId));
}
