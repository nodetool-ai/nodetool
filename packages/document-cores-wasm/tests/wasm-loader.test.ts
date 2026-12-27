import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  NT_DOC_STATUS,
  loadExtraWasmCore,
  loadScriptWasmCore,
  loadSmokeWasmCore,
  loadStoryboardWasmCore,
  loadTimelineWasmCore,
  loadWorkflowWasmCore,
} from "../src/index.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const WASM_DIR = resolve(__dirname, "../wasm");
const hasWasm = (name: string): boolean => existsSync(resolve(WASM_DIR, `${name}.wasm`));

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
});

describe("document-cores-wasm stateless evaluators (ASTRA-DOC-BE-54)", () => {
  it.skipIf(!hasWasm("smoke"))(
    "returns structured status-1 result on invalid smoke initialJson instead of throwing",
    async () => {
      const core = await loadSmokeWasmCore();
      const result = core.applyOpStateless("[]", '{"op":"noop"}', "seed", 0);
      expect(result.status).toBe(NT_DOC_STATUS.ERR_INVALID_ARGUMENT);
      expect(JSON.parse(result.json)).toMatchObject({ ok: false });
    }
  );

  it.skipIf(!hasWasm("workflow"))(
    "returns structured status-1 result on invalid workflow initialJson instead of throwing",
    async () => {
      const core = await loadWorkflowWasmCore();
      const opResult = core.evaluateWorkflowOp("[]", '{"op":"noop"}', "seed", 0);
      const batchResult = core.evaluateWorkflowBatch("[]", "[]", "seed");
      const deltaResult = core.applyWorkflowDelta("[]", "{}");
      for (const result of [opResult, batchResult, deltaResult]) {
        expect(result.status).toBe(NT_DOC_STATUS.ERR_INVALID_ARGUMENT);
        expect(JSON.parse(result.json)).toMatchObject({ ok: false });
      }
    }
  );

  it.skipIf(!hasWasm("script"))(
    "returns structured status-1 result on invalid script initialJson instead of throwing",
    async () => {
      const core = await loadScriptWasmCore();
      const opResult = core.evaluateScriptOp("[]", '{"op":"noop"}', "seed", 0);
      const batchResult = core.evaluateScriptBatch("[]", "[]", "seed");
      const deltaResult = core.applyScriptDelta("[]", "{}");
      for (const result of [opResult, batchResult, deltaResult]) {
        expect(result.status).toBe(NT_DOC_STATUS.ERR_INVALID_ARGUMENT);
        expect(JSON.parse(result.json)).toMatchObject({ ok: false });
      }
    }
  );

  it.skipIf(!hasWasm("storyboard"))(
    "returns structured status-1 result on invalid storyboard initialJson instead of throwing",
    async () => {
      const core = await loadStoryboardWasmCore();
      const opResult = core.evaluateStoryboardOp("[]", '{"op":"noop"}', "seed", 0);
      const batchResult = core.evaluateStoryboardBatch("[]", "[]", "seed");
      const deltaResult = core.applyStoryboardDelta("[]", "{}");
      for (const result of [opResult, batchResult, deltaResult]) {
        expect(result.status).toBe(NT_DOC_STATUS.ERR_INVALID_ARGUMENT);
        expect(JSON.parse(result.json)).toMatchObject({ ok: false });
      }
    }
  );

  it.skipIf(!hasWasm("timeline"))(
    "returns structured status-1 result on invalid timeline initialJson instead of throwing",
    async () => {
      const core = await loadTimelineWasmCore();
      const opResult = core.evaluateTimelineOp("[]", '{"op":"noop"}', "seed", 0);
      const batchResult = core.evaluateTimelineBatch("[]", "[]", "seed");
      const deltaResult = core.applyTimelineDelta("[]", "{}");
      for (const result of [opResult, batchResult, deltaResult]) {
        expect(result.status).toBe(NT_DOC_STATUS.ERR_INVALID_ARGUMENT);
        expect(JSON.parse(result.json)).toMatchObject({ ok: false });
      }
    }
  );

  it.skipIf(!hasWasm("extras"))(
    "returns structured status-1 result on invalid extras initialJson and unsupported kind",
    async () => {
      const core = await loadExtraWasmCore();
      const badInit = core.evaluateExtraOp("application", "[]", '{"op":"noop"}', "seed", 0);
      expect(badInit.status).toBe(NT_DOC_STATUS.ERR_INVALID_ARGUMENT);
      expect(JSON.parse(badInit.json)).toMatchObject({ ok: false });

      const badKind = core.evaluateExtraOp(
        "nonexistent" as never,
        "{}",
        '{"op":"noop"}',
        "seed",
        0
      );
      expect(badKind.status).toBe(NT_DOC_STATUS.ERR_INVALID_ARGUMENT);
      expect(JSON.parse(badKind.json)).toMatchObject({ ok: false });
    }
  );

  it.skipIf(!hasWasm("workflow"))(
    "disposes handles explicitly and marks subsequent calls ERR_DISPOSED",
    async () => {
      const core = await loadWorkflowWasmCore();
      const handle = core.createWorkflowHandle(JSON.stringify({ nodes: [], edges: [] }));
      expect(handle.isDisposed()).toBe(false);
      handle.dispose();
      expect(handle.isDisposed()).toBe(true);
      const res = handle.applyOp('{"op":"noop"}', "seed", 0);
      expect(res.status).toBe(NT_DOC_STATUS.ERR_DISPOSED);
    }
  );
});

describe("document-cores-wasm transient load failure recovery (ASTRA-DOC-BE-55)", () => {
  it.skipIf(!hasWasm("smoke"))(
    "clears cached loader promise after rejection so the next retry succeeds",
    async () => {
      const realBytes = readFileSync(resolve(WASM_DIR, "smoke.wasm"));
      let calls = 0;
      vi.doMock("node:fs/promises", () => ({
        readFile: vi.fn(async () => {
          calls += 1;
          if (calls === 1) {
            throw new Error("transient ENOENT");
          }
          return realBytes;
        }),
      }));

      const fresh = await import("../src/index.js");
      await expect(fresh.loadSmokeWasmCore()).rejects.toThrow("transient ENOENT");
      expect(calls).toBe(1);

      const core = await fresh.loadSmokeWasmCore();
      expect(core.backend).toBe("wasm");
      expect(calls).toBe(2);

      // Subsequent calls reuse the cached fulfilled instance.
      const coreAgain = await fresh.loadSmokeWasmCore();
      expect(coreAgain.backend).toBe("wasm");
      expect(calls).toBe(2);

      vi.doUnmock("node:fs/promises");
    }
  );
});
