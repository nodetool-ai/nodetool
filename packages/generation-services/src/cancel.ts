/**
 * Cancel one generation the caller owns, and the status a person sees for
 * one. Shared by the `cancel_generation` capability and the WebSocket
 * `cancel_generation` and `lookup_generations` commands, so an agent and the
 * editor stop and read a render the same way.
 *
 * The abort is what stops a local provider call; the row is what the seam
 * closes when that call unwinds. Durable work belongs to another worker, so
 * only its cancellation intent is recorded.
 */
import { deriveGenerationStatus } from "@nodetool-ai/protocol";
import { generationRegistry, type GenerationRecord } from "@nodetool-ai/runtime/generation";
import type { GenerationStore } from "./store.js";

export type GenerationCancelOutcome =
  /** The row is missing, settled, or belongs to someone else. */
  | { status: "not_running"; durable: boolean }
  /** Durable work: the intent is recorded and its worker closes the row. */
  | { status: "cancellation_requested"; row: GenerationRecord }
  /** The provider call ran in this process and was aborted. */
  | { status: "aborted" }
  /** The call runs in another process. Its row was closed as cancelled. */
  | { status: "closed" };

export async function cancelGeneration(
  store: Pick<
    GenerationStore,
    "getGeneration" | "requestGenerationCancellation" | "updateGenerationRecord"
  >,
  userId: string,
  generationId: string
): Promise<GenerationCancelOutcome> {
  const existing = await store.getGeneration({ userId, id: generationId });
  if (existing?.lifecycle_owner === "durable") {
    const requested = await store.requestGenerationCancellation({
      userId,
      id: generationId,
      now: new Date().toISOString()
    });
    if (!requested.ok) {
      return { status: "not_running", durable: true };
    }
    generationRegistry.cancel(generationId, userId);
    return { status: "cancellation_requested", row: existing };
  }
  if (generationRegistry.cancel(generationId, userId)) {
    return { status: "aborted" };
  }
  if (existing) {
    const closed = await store.updateGenerationRecord({
      userId,
      id: generationId,
      set: { status: "cancelled", completed_at: new Date().toISOString() },
      expect: { status: "running" }
    });
    if (closed.ok) return { status: "closed" };
  }
  return { status: "not_running", durable: false };
}

const PUBLIC_GENERATION_STATUSES = new Set([
  "pending",
  "running",
  "recovering",
  "completed",
  "failed",
  "cancelled",
  "needs_attention",
  "interrupted"
]);

/** The status a person sees for a generation row. */
export function publicGenerationStatus(row: GenerationRecord): string {
  if (row.status === "interrupted") return "interrupted";
  if (row.lifecycle_owner !== "durable") {
    return PUBLIC_GENERATION_STATUSES.has(row.status) ? row.status : "pending";
  }
  return deriveGenerationStatus(row);
}
