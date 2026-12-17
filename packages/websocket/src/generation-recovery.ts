/**
 * The full server's durable fal recovery worker: the shared worker and
 * adapters of `@nodetool-ai/generation-services` over the Drizzle store
 * port, with the stored webhook deliveries this server receives on its
 * public address and its app-run bookkeeping.
 *
 * `overrides` exists for tests, which supply a scripted queue instead of fal.
 */
import {
  createGenerationRecoveryWorker as createPortRecoveryWorker,
  type DurableGenerationRecoveryWorker,
  type GenerationRecoveryWorkerOptions
} from "@nodetool-ai/generation-services";
import { modelsAppRunHooks, modelsWebhookInbox } from "@nodetool-ai/execution";
import { serverModelInterfaces } from "./session/model-interfaces.js";

export function createGenerationRecoveryWorker(
  overrides: GenerationRecoveryWorkerOptions = {}
): DurableGenerationRecoveryWorker {
  return createPortRecoveryWorker(serverModelInterfaces(), {
    inbox: modelsWebhookInbox,
    appRuns: modelsAppRunHooks,
    ...overrides
  });
}
