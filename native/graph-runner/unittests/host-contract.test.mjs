import "./context-env.mjs";
import "../guest/env/index.mjs";
import { GuestContext } from "../guest/host/context.mjs";
import { HOST_CONTRACT_CASES } from "../../../packages/runtime-core/tests/host-contract/cases.ts";

const root = globalThis.__hostContractRoot;
let caseIndex = 0;

async function createNativeFixture() {
  caseIndex += 1;
  const dbPath = `${root}/case-${caseIndex}.sqlite3`;
  const userId = "native-user";
  let aborted = false;
  const signal = {
    get aborted() {
      return aborted;
    },
    reason: undefined,
    addEventListener() {},
    removeEventListener() {},
    throwIfAborted() {
      if (aborted) throw new Error("Aborted");
    }
  };
  const context = new GuestContext({
    jobId: `job-${caseIndex}`,
    workflowId: "wf-contract",
    userId,
    signal,
    modelOptions: { databasePath: dbPath }
  });
  const repo = context._models.repository;
  return {
    host: context.host,
    expectedBackend: "native",
    async seedSetting(key, value) {
      repo.put("settings", {
        key,
        value,
        description: "seeded setting"
      });
    },
    async createFolder(name) {
      const folder = repo.put("assets", {
        name,
        content_type: "folder",
        parent_id: userId,
        project_id: "default",
        size: 0
      });
      return folder.id;
    },
    cancel() {
      aborted = true;
    },
    async invokeUnserved() {
      context.host.io.files("project");
    },
    async cleanup() {
      context.cleanupHostScratch();
      repo?.close?.();
    }
  };
}

const results = [];
let passed = 0;
let failed = 0;
for (const tc of HOST_CONTRACT_CASES) {
  try {
    await tc.run(createNativeFixture);
    passed += 1;
    results.push({ id: tc.id, name: tc.name, ok: true });
  } catch (err) {
    failed += 1;
    results.push({
      id: tc.id,
      name: tc.name,
      ok: false,
      error: err instanceof Error ? `${err.name}: ${err.message}` : String(err)
    });
  }
}

globalThis.__hostContractResult = JSON.stringify({
  ok: failed === 0 && passed === HOST_CONTRACT_CASES.length,
  passed,
  failed,
  total: HOST_CONTRACT_CASES.length,
  results
});
globalThis.__nodetool = {};
