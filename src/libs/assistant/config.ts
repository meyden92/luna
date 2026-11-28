import Anthropic from '@anthropic-ai/sdk';
import { assistantSpendUsd, getAssistantSettings, recordAssistantUsage } from '@/db/queries/assistant';
import type { AssistantUsageKind } from '@/db/schema/assistant';
import { env } from '@/libs/env';
import { UserFacingError } from '@/libs/user-facing-error';
import { getConfig, vaultVersion } from '@/libs/vault/vault';
import { assistantModel } from './models';
import { spendingCapRefusal, spendingCapState } from './spend';

/**
 * Whether this instance runs the Assistant, its Anthropic client and the
 * Spending cap around every call. Server-only.
 *
 * The Assistant is on only when an `ANTHROPIC_API_KEY` resolves and an admin
 * has saved a model and a Spending cap choice, "No cap" included. Until then
 * its server functions refuse with `AssistantDisabledError`.
 */

/** Async because the admin's saved choice lives in the database. */
export async function isAssistantEnabled(): Promise<boolean> {
  if (!getConfig('ANTHROPIC_API_KEY')) return false;
  return Boolean(await getAssistantSettings());
}

export class AssistantDisabledError extends UserFacingError {
  constructor() {
    super('The Assistant is not enabled on this instance.', 'AssistantDisabledError');
    this.status = 404;
  }
}

export async function assertAssistantEnabled(): Promise<void> {
  if (!(await isAssistantEnabled())) throw new AssistantDisabledError();
}

export class AssistantCapReachedError extends UserFacingError {
  constructor(message: string) {
    super(message, 'AssistantCapReachedError');
  }
}

/**
 * Refuses up front when the Assistant is off or this month's Spending cap is
 * reached, so a request for many images fails once instead of once per image.
 */
export async function assertAssistantCanSpend(): Promise<void> {
  const settings = await getAssistantSettings();
  if (!settings || !getConfig('ANTHROPIC_API_KEY')) throw new AssistantDisabledError();
  const refusal = spendingCapRefusal(spendingCapState(settings.spendingCapUsd, await assistantSpendUsd()));
  if (refusal) throw new AssistantCapReachedError(refusal);
}

let cached: { version: number; client: Anthropic } | undefined;

/** The Anthropic client for this instance's current key and host. Throws while the key is missing. */
export function assistantClient(): Anthropic {
  const apiKey = getConfig('ANTHROPIC_API_KEY');
  if (!apiKey) throw new AssistantDisabledError();
  const version = vaultVersion();
  if (cached?.version === version) return cached.client;
  const client = new Anthropic({ apiKey, baseURL: env.ANTHROPIC_BASE_URL });
  cached = { version, client };
  return client;
}

/**
 * Runs one Assistant call under the Spending cap. Refuses before the call when
 * this UTC month's spend has reached the cap, then books the call from the
 * token counts of its reply. No amount is reserved, so concurrent calls may
 * overshoot the cap by what is in flight. Nothing is booked when the call throws.
 *
 * `call` receives the client, the saved model id and the request `metadata`
 * (the opaque internal User id as `user_id`), which every request must carry.
 * It must return the reply whose `usage` it spent.
 */
export async function withAssistantSpend<T extends { usage: { input_tokens: number; output_tokens: number } }>(
  kind: AssistantUsageKind,
  userId: string | null,
  call: (client: Anthropic, model: string, metadata: Anthropic.Metadata) => Promise<T>,
): Promise<T> {
  const settings = await getAssistantSettings();
  if (!settings || !getConfig('ANTHROPIC_API_KEY')) throw new AssistantDisabledError();
  const model = assistantModel(settings.model);
  if (!model) throw new Error(`Unknown Assistant model ${settings.model}`);

  const refusal = spendingCapRefusal(spendingCapState(settings.spendingCapUsd, await assistantSpendUsd()));
  if (refusal) throw new AssistantCapReachedError(refusal);

  const reply = await call(assistantClient(), model.id, { user_id: userId });
  await recordAssistantUsage({
    kind,
    userId,
    model: model.id,
    inputTokens: reply.usage.input_tokens,
    outputTokens: reply.usage.output_tokens,
  });
  return reply;
}
