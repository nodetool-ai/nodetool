/**
 * The durable fal recovery worker lives in `@nodetool-ai/generation-services`
 * on the store port. This module binds it to the Drizzle records, the stored
 * webhook deliveries and the app-run bookkeeping of a full host.
 */
import {
  DurableGenerationRecoveryWorker as StoreRecoveryWorker,
  type DurableGenerationRecoveryOptions as StoreRecoveryOptions,
  type GenerationStore
} from "@nodetool-ai/generation-services";
import { modelsAppRunHooks } from "./app-run-generation.js";
import { modelsWebhookInbox } from "./generation-webhook-inbox.js";
import { drizzleGenerationRecords } from "./generation-store.js";

export {
  UNRESOLVED_ATTEMPT_DEADLINE_MS,
  UNRESOLVED_ATTEMPT_MAX_BACKOFF_MS
} from "@nodetool-ai/generation-services";
export type {
  DurableRecoveryProvider,
  DurableRecoveryRunResult,
  DurableRecoverySubmission,
  RecoveryAttempt,
  RecoveryOutputInput
} from "@nodetool-ai/generation-services";

/**
 * The shared options. Unset, the store is the Drizzle records, the inbox the
 * stored webhook deliveries, and the app-run hooks the host's bookkeeping.
 */
export type DurableGenerationRecoveryOptions = Omit<
  StoreRecoveryOptions,
  "store"
> & {
  readonly store?: GenerationStore;
};

export class DurableGenerationRecoveryWorker extends StoreRecoveryWorker {
  constructor(options: DurableGenerationRecoveryOptions) {
    super({
      inbox: modelsWebhookInbox,
      appRuns: modelsAppRunHooks,
      ...options,
      store: options.store ?? drizzleGenerationRecords()
    });
  }
}
