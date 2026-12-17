// The store conformance suite on the memory store of the lifecycle tests
// (durable-memory-store.ts). The asset saving mode does not reach the
// generation methods, so one mode runs.
import type { ProcessingContextModelInterfaces } from "@nodetool-ai/runtime";

import { describeGenerationStoreConformance } from "../src/testing/store-conformance.js";
import { createDurableMemoryStore } from "./durable-memory-store.js";

/**
 * The methods the memory store sets to a stub that throws "is not part of
 * this case". The suite sees them as unset, so their cases skip and name them.
 */
const STUBBED = new Set<string>([
  "trackGenerationAttachment",
  "transitionGenerationAttachment",
  "createGenerationRecord",
  "updateGenerationRecord",
  "listGenerationsByRequestIds",
  "requestGenerationCancellation"
]);

await describeGenerationStoreConformance("the memory store", async () => {
  const { port } = createDurableMemoryStore({ saving: "id" });
  const implemented: ProcessingContextModelInterfaces = Object.fromEntries(
    Object.entries(port).filter(([key]) => !STUBBED.has(key))
  );
  return { port: implemented, ownerId: "user-1", otherUserId: "user-2" };
});
