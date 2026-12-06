// The store conformance suite on the Drizzle store, over the in-memory SQLite
// test database. Each case opens a new database.
import { initTestDb } from "@nodetool-ai/models";
import { describeGenerationStoreConformance } from "@nodetool-ai/generation-services/testing";

import { drizzleGenerationRecords } from "../src/generation-store.js";

await describeGenerationStoreConformance("the Drizzle store", async () => {
  initTestDb({ strictProjects: true });
  return { port: drizzleGenerationRecords(), ownerId: "user-1", otherUserId: "user-2" };
});
