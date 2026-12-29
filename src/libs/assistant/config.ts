import Anthropic from '@anthropic-ai/sdk';
import { type AssistantSettings, assistantSpendUsd, getAssistantSettings, recordAssistantUsage } from '@/db/queries/assistant';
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

/** The admin's saved choice while the Assistant is on, undefined while it is off. */
async function enabledSettings(): Promise<AssistantSettings | undefined> {
  if (!getConfig('ANTHROPIC_API_KEY')) return undefined;
  return getAssistantSettings();
}

/** Async because the admin's saved choice lives in the database. */
export async function isAssistantEnabled(): Promise<boolean> {
  return Boolean(await enabledSettings());
}

export class AssistantDisabledError extends UserFacingError {
  constructor() {
    super('The Assistant is not enabled on this instance.', 'AssistantDisabledError');
    this.status = 404;
  }
}

export class AssistantCapReachedError extends UserFacingError {
  constructor(message: string) {
    super(message, 'AssistantCapReachedError');
  }
}

/**
 * Refuses when the Assistant is off or this month's Spending cap is reached,
 * and returns the saved choice otherwise. Called up front, it makes a request
 * for many images fail once instead of once per image.
 */
export async function assertAssistantCanSpend(): Promise<AssistantSettings> {
  const settings = await enabledSettings();
  if (!settings) throw new AssistantDisabledError();
  const refusal = spendingCapRefusal(spendingCapState(settings.spendingCapUsd, await assistantSpendUsd()));
  if (refusal) throw new AssistantCapReachedError(refusal);
  return settings;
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
 * Sends one request to the Assistant under the Spending cap, with the opaque
 * internal User id as the `metadata` every request must carry. Refuses before
 * the call when this UTC month's spend has reached the cap, then books the call
 * from the token counts of its reply. No amount is reserved, so concurrent
 * calls may overshoot the cap by what is in flight. Nothing is booked when the
 * call throws, nor for an attempt the SDK retried: Anthropic may still bill one
 * whose connection dropped mid-response. `maxRetries: 0` in `options` rules that out.
 */
export async function withAssistantSpend(
  kind: AssistantUsageKind,
  userId: string | null,
  request: (model: string) => Anthropic.MessageCreateParamsNonStreaming,
  options?: Anthropic.RequestOptions,
): Promise<Anthropic.Message> {
  const settings = await assertAssistantCanSpend();
  const model = assistantModel(settings.model);
  if (!model) throw new Error(`Unknown Assistant model ${settings.model}`);

  const reply = await assistantClient().messages.create({ ...request(model.id), metadata: { user_id: userId } }, options);
  await recordAssistantUsage({
    kind,
    userId,
    model: model.id,
    inputTokens: reply.usage.input_tokens,
    outputTokens: reply.usage.output_tokens,
  });
  return reply;
}
