import { utcMonthStart } from '@/libs/studio/budget';
import { roundUsd } from '@/libs/studio/cost';
import { formatUsd } from '@/libs/studio/format';
import type { AssistantModel } from './models';

/**
 * Assistant spend arithmetic: what one call cost and whether the Spending cap
 * is reached. Pure, so the admin screen may import it too.
 */

export interface SpendingCapState {
  /** Null means the admin chose "No cap". */
  capUsd: number | null;
  spentUsd: number;
  reached: boolean;
}

/** The UTC calendar month `now` falls in, which the Spending cap covers: `[from, to)`. */
export function spendMonth(now: Date): { from: Date; to: Date } {
  return { from: utcMonthStart(now), to: utcMonthStart(now, 1) };
}

/** The cost of one call from its token counts, rounded to the micro-dollar the database stores. */
export function callCostUsd(model: AssistantModel, inputTokens: number, outputTokens: number): number {
  return roundUsd((inputTokens * model.inputUsdPerMillion + outputTokens * model.outputUsdPerMillion) / 1_000_000);
}

// Amounts are rounded to the micro-dollar before they are compared, as the Studio's Budget does.
export function spendingCapState(capUsd: number | null, spentUsd: number): SpendingCapState {
  return { capUsd, spentUsd, reached: capUsd !== null && roundUsd(spentUsd) >= capUsd };
}

/** Why a call may not start, or null when it may. */
export function spendingCapRefusal(state: SpendingCapState): string | null {
  if (!state.reached || state.capUsd === null) return null;
  return `The Assistant's monthly Spending cap of ${formatUsd(state.capUsd)} is reached.`;
}
