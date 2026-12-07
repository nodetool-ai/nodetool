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

/**
 * In-flight reservations: spend admitted but not yet in the prediction
 * ledger. Without them, N concurrent submissions all pass against the same
 * balance and a small balance authorizes N× its worth of platform spend.
 * A reservation is taken when a run is admitted and released at its terminal
 * state (or cancel-while-queued); the TTL bounds leaks from paths that never
 * reach either (process-local state — a multi-instance deployment needs the
 * reservation moved into the database, as application-budgets does).
 */
interface SpendReservation {
  usd: number;
  at: number;
}

const RESERVATION_TTL_MS = 2 * 60 * 60 * 1000;
const reservations = new Map<string, Map<string, SpendReservation>>();

export function reserveSpend(
  userId: string,
  key: string,
  estimatedUsd: number
): void {
  let byKey = reservations.get(userId);
  if (!byKey) {
    byKey = new Map();
    reservations.set(userId, byKey);
  }
  const safeUsd =
    Number.isFinite(estimatedUsd) && estimatedUsd > 0 ? estimatedUsd : 0;
  byKey.set(key, { usd: safeUsd, at: Date.now() });
}

/** Releasing an unknown key is a no-op, so terminal paths can call it blindly. */
export function releaseSpend(userId: string, key: string): void {
  const byKey = reservations.get(userId);
  if (!byKey) return;
  byKey.delete(key);
  if (byKey.size === 0) reservations.delete(userId);
}

export function reservedSpendUsd(userId: string): number {
  const byKey = reservations.get(userId);
  if (!byKey) return 0;
  const cutoff = Date.now() - RESERVATION_TTL_MS;
  let total = 0;
  for (const [key, reservation] of byKey) {
    if (reservation.at < cutoff) {
      byKey.delete(key);
      continue;
    }
    total += reservation.usd;
  }
  if (byKey.size === 0) reservations.delete(userId);
  return total;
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
      estimatedUsd: safeEstimate + reservedSpendUsd(userId ?? "1"),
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
    console.error("Credit gate check failed (failing open):", error);
    return { allowed: true };
  }
}
