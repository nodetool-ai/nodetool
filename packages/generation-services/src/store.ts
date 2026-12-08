/**
 * The store a generation runs on: the methods of the store port
 * (`ProcessingContextModelInterfaces` in `@nodetool-ai/runtime-core`) that
 * the lifecycle, the recovery worker and the ledger call. The full server
 * passes its Drizzle port, the sidecar its daemon port. Every method's
 * contract and its daemon mapping are on the port.
 */
import type { ProcessingContextModelInterfaces } from "@nodetool-ai/runtime";

/** The port methods every generation surface needs. */
export const GENERATION_STORE_METHODS = [
  "acceptGeneration",
  "getGeneration",
  "claimGenerationLease",
  "renewGenerationLease",
  "bindGenerationRequest",
  "transitionGeneration",
  "settleGenerationAttachments",
  "getGenerationAttempt",
  "claimAttemptLease",
  "renewAttemptLease",
  "bindAttemptRequest",
  "transitionAttempt",
  "listDueGenerationAttempts",
  "recordGenerationOutput",
  "listGenerationOutputs",
  "saveGenerationOutput",
  "confirmGenerationOutput",
  "trackGenerationAttachment",
  "transitionGenerationAttachment",
  "createGenerationRecord",
  "updateGenerationRecord",
  "listGenerationsByRequestIds",
  "requestGenerationCancellation"
] as const satisfies ReadonlyArray<keyof ProcessingContextModelInterfaces>;

export type GenerationStoreMethod = (typeof GENERATION_STORE_METHODS)[number];

export type GenerationStore = Required<
  Pick<ProcessingContextModelInterfaces, GenerationStoreMethod>
>;

/**
 * The port's generation methods, or an error that names the ones it lacks.
 * The methods stay bound to the port object.
 */
export function generationStoreOf(
  port: ProcessingContextModelInterfaces
): GenerationStore {
  const missing = GENERATION_STORE_METHODS.filter(
    (method) => typeof port[method] !== "function"
  );
  if (missing.length > 0) {
    throw new Error(
      `The store has no generation support: missing ${missing.join(", ")}`
    );
  }
  return port as GenerationStore;
}

/** The port methods one optional feature needs, or null when one is missing. */
export function optionalStoreMethods<K extends keyof ProcessingContextModelInterfaces>(
  port: ProcessingContextModelInterfaces,
  methods: readonly K[]
): Required<Pick<ProcessingContextModelInterfaces, K>> | null {
  return methods.every((method) => typeof port[method] === "function")
    ? (port as Required<Pick<ProcessingContextModelInterfaces, K>>)
    : null;
}
