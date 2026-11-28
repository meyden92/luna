import { expect } from '@playwright/test';
import type { StackEnv } from '../stack-env';

/**
 * Spec helpers for the stack's fake Anthropic service (`stack/anthropic-fake/`).
 * The fake is shared by every worker: steer and find your own requests by a
 * marker unique to the test (`uniquePrefix`) that the app puts into the
 * request, such as the file name an Analysis is asked about.
 */

export interface AssistantRequestRecord {
  id: string;
  received_at: string;
  /** The steering marker it matched, or null for a default reply. */
  marker: string | null;
  status: number;
  /** What the app sent, with each image's base64 data replaced by `[<bytes> bytes]`. */
  body: Record<string, unknown>;
  images: { media_type: string; bytes: number }[];
}

/** What the fake answers for requests containing `marker`; omitted fields keep the default reply. */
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

/** Every request the fake received, oldest first. */
export async function assistantRequests(stack: StackEnv): Promise<AssistantRequestRecord[]> {
  return (await control<{ requests: AssistantRequestRecord[] }>(stack, 'requests')).requests;
}

/** The requests whose body contains `text` anywhere, as received so far. */
export async function assistantRequestsContaining(stack: StackEnv, text: string): Promise<AssistantRequestRecord[]> {
  return (await assistantRequests(stack)).filter((request) => JSON.stringify(request.body).includes(text));
}

/** Waits for the one request whose body contains `text`. */
export async function assistantRequestContaining(stack: StackEnv, text: string): Promise<AssistantRequestRecord> {
  let found: AssistantRequestRecord[] = [];
  await expect
    .poll(async () => {
      found = await assistantRequestsContaining(stack, text);
      return found.length;
    })
    .toBe(1);
  return found[0]!;
}
