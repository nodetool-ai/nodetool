/**
 * The port methods one handler needs, checked once. A store that lacks one
 * fails the request with the names of the missing methods.
 */
import type { ProcessingContextModelInterfaces } from "@nodetool-ai/runtime";

export function requireStoreMethods<
  K extends keyof ProcessingContextModelInterfaces
>(
  port: ProcessingContextModelInterfaces,
  methods: readonly K[],
  purpose: string
): Required<Pick<ProcessingContextModelInterfaces, K>> {
  const missing = methods.filter((method) => typeof port[method] !== "function");
  if (missing.length > 0) {
    throw new Error(
      `The store cannot ${purpose}: missing ${missing.join(", ")}`
    );
  }
  return port as Required<Pick<ProcessingContextModelInterfaces, K>>;
}

/** The ledger methods: read a generation row, create one, and update one. */
export const LEDGER_METHODS = [
  "getGeneration",
  "createGenerationRecord",
  "updateGenerationRecord"
] as const;
