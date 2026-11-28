/**
 * The models an admin may choose for the Assistant, with Anthropic's list
 * prices per million tokens. A list rather than free text because spend is
 * computed from these prices. Pure, so the admin form may import it too.
 *
 * `claude-haiku-5-5` is priced for prompts up to 100K tokens; Anthropic bills
 * longer ones higher, so its cost is slightly underestimated for those.
 */

export interface AssistantModel {
  id: string;
  label: string;
  inputUsdPerMillion: number;
  outputUsdPerMillion: number;
}

export const ASSISTANT_MODELS = [
  { id: 'claude-haiku-5-5', label: 'Haiku 5.5', inputUsdPerMillion: 0.1, outputUsdPerMillion: 0.5 },
  { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', inputUsdPerMillion: 2, outputUsdPerMillion: 10 },
  { id: 'claude-opus-5-5', label: 'Opus 5.5', inputUsdPerMillion: 4, outputUsdPerMillion: 20 },
] as const satisfies readonly AssistantModel[];

export type AssistantModelId = (typeof ASSISTANT_MODELS)[number]['id'];

export const ASSISTANT_MODEL_IDS = ASSISTANT_MODELS.map((model) => model.id) as [AssistantModelId, ...AssistantModelId[]];

export const DEFAULT_ASSISTANT_MODEL: AssistantModelId = 'claude-haiku-5-5';

export function assistantModel(id: string): AssistantModel | undefined {
  return ASSISTANT_MODELS.find((model) => model.id === id);
}
