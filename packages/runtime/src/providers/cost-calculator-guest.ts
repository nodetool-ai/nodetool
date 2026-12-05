/**
 * Guest-safe CostCalculator stub selected via the `nodetool-guest` import
 * condition (`#cost-calculator`).
 *
 * The `@pydantic/genai-prices` price tables cost more guest heap than every
 * provider class together. `BaseProvider.trackUsage` catches a throw from
 * `calculate()` and records the call as unpriced, while a cost-capped budget
 * fails closed when `estimateTokenCostUsd()` returns `null`.
 */

import type { ProviderId } from "@nodetool-ai/protocol/guest";
import type { UsageInfo } from "./cost-calculator.js";

export type { UsageInfo };

export class CostCalculator {
  static calculate(
    _modelId: string,
    _usage: UsageInfo,
    _provider: ProviderId
  ): number {
    throw new Error("the provider guest has no price tables");
  }

  static estimateTokenCostUsd(
    _modelId: string,
    _usage: UsageInfo,
    _provider: ProviderId
  ): number | null {
    return null;
  }
}
