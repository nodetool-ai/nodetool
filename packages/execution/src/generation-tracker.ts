/**
 * The generation tracker lives in `@nodetool-ai/generation-services` on the
 * store port. This module binds it to the Drizzle records and the app-run
 * bookkeeping of a full host, for callers with no port of their own.
 */
import {
  drainReconcileQueue as drainStoreReconcileQueue,
  linkGenerationAssets as linkStoreGenerationAssets,
  reconcileGeneration as reconcileStoreGeneration,
  reconcileRow as reconcileStoreRow,
  releaseUnlinkedGenerations,
  startGenerationReconcileWorker as startStoreReconcileWorker,
  sweepInterruptedGenerations as sweepStoreInterruptedGenerations,
  trackPredictionMessage as trackStorePredictionMessage,
  type GenerationTrackerOptions,
  type GenerationTrackerState,
  type ReconcileOutcome,
  type ReconcileSecretResolver
} from "@nodetool-ai/generation-services";
import { Prediction } from "@nodetool-ai/models";
import type { Prediction as PredictionMessage } from "@nodetool-ai/protocol";
import type { GenerationRecord } from "@nodetool-ai/runtime";
import { modelsAppRunHooks } from "./app-run-generation.js";
import { drizzleGenerationRecords } from "./generation-store.js";

export {
  createTrackerState,
  generationsForNode,
  resetGenerationTrackerState
} from "@nodetool-ai/generation-services";
export type {
  GenerationTrackerState,
  ReconcileOutcome,
  ReconcileSecretResolver
} from "@nodetool-ai/generation-services";

export function trackPredictionMessage(
  msg: PredictionMessage,
  options: Omit<GenerationTrackerOptions, "store"> & {
    store?: GenerationTrackerOptions["store"];
  },
  state: GenerationTrackerState
): Promise<void> {
  return trackStorePredictionMessage(
    msg,
    {
      appRuns: modelsAppRunHooks,
      ...options,
      store: options.store ?? drizzleGenerationRecords()
    },
    state
  );
}

/**
 * Record which assets the generations produced. The callers name the
 * generations their own run opened, so each is linked as its owner.
 */
export async function linkGenerationAssets(
  generationIds: readonly string[],
  assetIds: readonly string[]
): Promise<void> {
  if (generationIds.length === 0 || assetIds.length === 0) return;
  releaseUnlinkedGenerations(generationIds);
  const byOwner = new Map<string, string[]>();
  for (const id of generationIds) {
    const owner = (await Prediction.findForRecovery(id).catch(() => null))
      ?.user_id;
    if (!owner) continue;
    byOwner.set(owner, [...(byOwner.get(owner) ?? []), id]);
  }
  const store = drizzleGenerationRecords();
  for (const [userId, ids] of byOwner) {
    await linkStoreGenerationAssets(
      store,
      userId,
      ids,
      assetIds,
      modelsAppRunHooks
    );
  }
}

export function reconcileRow(
  row: GenerationRecord,
  resolveSecret?:
    | ((key: string) => Promise<string | null | undefined>)
    | ReconcileSecretResolver
): Promise<ReconcileOutcome> {
  return reconcileStoreRow(
    drizzleGenerationRecords(),
    row,
    resolveSecret,
    modelsAppRunHooks
  );
}

export function reconcileGeneration(
  id: string,
  userId: string,
  resolveSecret: (key: string) => Promise<string | null | undefined>
): Promise<ReconcileOutcome & { found: boolean }> {
  return reconcileStoreGeneration(
    drizzleGenerationRecords(),
    id,
    userId,
    resolveSecret,
    modelsAppRunHooks
  );
}

export function drainReconcileQueue(
  resolveSecret: ReconcileSecretResolver,
  limit = 50
): Promise<number> {
  return drainStoreReconcileQueue(
    drizzleGenerationRecords(),
    resolveSecret,
    limit,
    modelsAppRunHooks
  );
}

export function startGenerationReconcileWorker(opts: {
  resolveSecret: ReconcileSecretResolver;
  intervalMs?: number;
  firstDelayMs?: number;
}): () => void {
  return startStoreReconcileWorker({
    ...opts,
    store: drizzleGenerationRecords(),
    appRuns: modelsAppRunHooks
  });
}

export function sweepInterruptedGenerations(
  processStartIso: string
): Promise<number> {
  return sweepStoreInterruptedGenerations(
    drizzleGenerationRecords(),
    processStartIso
  );
}
