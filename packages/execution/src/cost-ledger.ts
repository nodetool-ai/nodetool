/**
 * The provider-spend ledger lives in `@nodetool-ai/generation-services` on
 * the store port. This module binds it to the Drizzle records and the
 * app-run bookkeeping of a full host, for callers with no port of their own.
 */
import {
  attachRunCostLedger as attachStoreRunCostLedger,
  recordFromMessage as recordStoreMessage,
  recordGenerationSpend as recordStoreGenerationSpend,
  recordNodeProviderCost as recordStoreNodeProviderCost,
  type CostLedgerSource,
  type GenerationLedgerStore,
  type GenerationSpend,
  type GenerationTrackerState,
  type NodeCostSpend,
  type RunCostLedgerHandle,
  type RunCostLedgerOptions as StoreRunCostLedgerOptions
} from "@nodetool-ai/generation-services";
import type { ProcessingMessage } from "@nodetool-ai/protocol";
import type { GenerationRecord } from "@nodetool-ai/runtime";
import { modelsAppRunHooks } from "./app-run-generation.js";
import { drizzleGenerationRecords } from "./generation-store.js";

export {
  isUnitBilledCapability,
  nodeTypeLookup,
  priceGeneration,
  videoMegapixels
} from "@nodetool-ai/generation-services";
export type {
  CostLedgerSource,
  GenerationSpend,
  NodeCostSpend,
  PricedGeneration,
  RunCostLedgerHandle
} from "@nodetool-ai/generation-services";

/** The shared options, with the store and the app-run hooks defaulted. */
export type RunCostLedgerOptions = Omit<StoreRunCostLedgerOptions, "store"> & {
  store?: GenerationLedgerStore;
};

function withHostDefaults(
  options: RunCostLedgerOptions
): StoreRunCostLedgerOptions {
  return {
    appRuns: modelsAppRunHooks,
    ...options,
    store: options.store ?? drizzleGenerationRecords()
  };
}

export function attachRunCostLedger(
  context: CostLedgerSource,
  options: RunCostLedgerOptions
): RunCostLedgerHandle {
  return attachStoreRunCostLedger(context, withHostDefaults(options));
}

export function recordFromMessage(
  msg: ProcessingMessage,
  options: RunCostLedgerOptions,
  state?: GenerationTrackerState
): Promise<void> {
  return recordStoreMessage(msg, withHostDefaults(options), state);
}

export function recordGenerationSpend(
  spend: GenerationSpend
): Promise<GenerationRecord | null> {
  return recordStoreGenerationSpend(drizzleGenerationRecords(), spend);
}

export function recordNodeProviderCost(
  spend: NodeCostSpend
): Promise<GenerationRecord | null> {
  return recordStoreNodeProviderCost(drizzleGenerationRecords(), spend);
}
