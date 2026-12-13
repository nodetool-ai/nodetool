/**
 * The credit spend gate for NodeTool's managed provider.
 *
 * Only spend routed through provider "nodetool" — curated models running on
 * platform-owned keys — is metered; the callers hold that condition. BYOK
 * providers are never gated: their spend rides the user's own keys, and both
 * models coexist on one server.
 *
 * Two things can refuse a call: a model the operator did not whitelist
 * (`NODETOOL_CREDIT_MODELS`), and a balance that cannot cover the estimate.
 * Callers pass the managed model ids the work names so the first refusal
 * arrives before the run starts, with the model in the message.
 *
 * Like the application-budget gate, it fails open: metering must never take
 * the runner down. A store that is local has no credits to meter. Any other
 * store without `checkCredits` refuses, so a missing method never lifts the
 * limit.
 */
import { createLogger } from "@nodetool-ai/config";
import { checkCredits, releaseCreditReservation } from "@nodetool-ai/models";
import type { ProcessingContextModelInterfaces } from "@nodetool-ai/runtime";
import { serverModelInterfaces } from "./session/model-interfaces.js";

/** The store reads of the credit gate. */
export type CreditStore = Pick<
  ProcessingContextModelInterfaces,
  "isLocal" | "checkCredits"
>;

type CreditCheck = Awaited<
  ReturnType<NonNullable<CreditStore["checkCredits"]>>
>;

export type CreditGateResult =
  | { allowed: true }
  | {
      allowed: false;
      refusal: Extract<CreditCheck, { allowed: false }>["refusal"];
      reason: string;
    };

const log = createLogger("nodetool.websocket.credit-gate");

/** The full server checks the balance and writes the hold in one transaction. */
export function admitAndReserveSpend(
  userId: string,
  estimatedUsd: number,
  models: readonly string[],
  key: string
): Promise<CreditGateResult> {
  return admitSpend(userId, estimatedUsd, models, {
    checkCredits: (input) =>
      checkCredits(input.userId, input.estimatedUsd, input.models, key)
  });
}

/** A cleanup failure must not mask the run outcome. Abandoned holds expire. */
export async function releaseSpend(userId: string, key: string): Promise<void> {
  try {
    await releaseCreditReservation(userId, key);
  } catch (error) {
    log.error("Failed to release a credit reservation", { error });
  }
}

/**
 * Decide whether `userId` may spend an estimated `estimatedUsd` through the
 * managed provider on `models`, counting spend already admitted but not yet
 * settled. Estimates are floors (unpriceable work estimates 0), so an empty
 * balance blocks even a 0-estimate call. An infinite estimate is refused
 * before the check, so it cannot reach the fail-open path. `store` is where
 * the balance is read, by default the server's tables.
 */
export async function admitSpend(
  userId: string | null | undefined,
  estimatedUsd: number,
  models: readonly string[] = [],
  store: CreditStore = serverModelInterfaces()
): Promise<CreditGateResult> {
  if (store.isLocal) return { allowed: true };
  const checkCredits = store.checkCredits;
  if (!checkCredits) {
    return {
      allowed: false,
      refusal: "insufficient_credits",
      reason:
        "This store keeps no credit balance, so spend on managed models cannot be checked."
    };
  }
  // An unbounded estimate is more than any balance covers. `checkCredits`
  // throws on it, and the catch below would then admit the call.
  if (estimatedUsd === Number.POSITIVE_INFINITY) {
    return {
      allowed: false,
      refusal: "insufficient_credits",
      reason:
        "The cost of this request has no upper bound, so your credits cannot cover it."
    };
  }
  try {
    const safeEstimate =
      Number.isNaN(estimatedUsd) || estimatedUsd <= 0 ? 0 : estimatedUsd;
    const decision = await checkCredits({
      userId: userId ?? "1",
      estimatedUsd: safeEstimate,
      models
    });
    return decision.allowed
      ? { allowed: true }
      : {
          allowed: false,
          refusal: decision.refusal,
          reason: decision.reason
        };
  } catch (error) {
    log.error("Credit gate check failed (failing open)", { error });
    return { allowed: true };
  }
}
