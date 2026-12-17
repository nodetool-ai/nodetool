/**
 * Cancel one generation the caller owns. Shared by the `cancel_generation`
 * capability and the WebSocket `cancel_generation` command, so an agent and
 * the editor stop a render the same way.
 *
 * The abort is what stops a local provider call; the row is what the seam
 * closes when that call unwinds. Durable work belongs to another worker, so
 * only its cancellation intent is recorded.
 */

import {
  generationRegistry,
  getDefaultModelInterfaces,
  type ProcessingContextModelInterfaces
} from "@nodetool-ai/runtime";

type GenerationRow = NonNullable<
  Awaited<
    ReturnType<NonNullable<ProcessingContextModelInterfaces["getGeneration"]>>
  >
>;

export type GenerationCancelOutcome =
  /** The row is missing, settled, or belongs to someone else. */
  | { status: "not_running"; durable: boolean }
  /** Durable work: the intent is recorded and its worker closes the row. */
  | { status: "cancellation_requested"; row: GenerationRow }
  /** The provider call ran in this process and was aborted. */
  | { status: "aborted" }
  /** The call runs in another process. Its row was closed as cancelled. */
  | { status: "closed" };

async function resolveDefaultCancelStore(): Promise<ProcessingContextModelInterfaces> {
  const defaults = getDefaultModelInterfaces();
  if (defaults?.getGeneration) {
    return defaults;
  }
  const { drizzleFallbackStore } = await import(
    "./capabilities/drizzle-fallback-store.js"
  );
  return drizzleFallbackStore();
}

export async function cancelGenerationForUser(
  generationId: string,
  userId: string,
  store?: ProcessingContextModelInterfaces
): Promise<GenerationCancelOutcome> {
  const explicitStore = store !== undefined;
  const activeStore = store ?? (await resolveDefaultCancelStore());
  if (!activeStore.getGeneration) {
    throw new Error(
      "Store does not implement 'getGeneration' for generation cancellation."
    );
  }
  const existing = await activeStore.getGeneration({ userId, id: generationId });
  if (explicitStore && !existing) {
    return { status: "not_running", durable: false };
  }
  if (existing?.lifecycle_owner === "durable") {
    const requested = activeStore.requestGenerationCancellation
      ? (
          await activeStore.requestGenerationCancellation({
            userId,
            id: generationId,
            now: new Date().toISOString()
          })
        ).ok
      : false;
    return requested
      ? { status: "cancellation_requested", row: existing }
      : { status: "not_running", durable: true };
  }
  if (generationRegistry.cancel(generationId, userId)) {
    return { status: "aborted" };
  }
  if (activeStore.updateGenerationRecord) {
    const closed = await activeStore.updateGenerationRecord({
      userId,
      id: generationId,
      expect: { status: "running" },
      set: {
        status: "cancelled",
        completed_at: new Date().toISOString()
      }
    });
    if (closed.ok) {
      return { status: "closed" };
    }
  }
  return { status: "not_running", durable: false };
}
