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
const hasWasmExport = (name: string, exportName: string): boolean => {
  const path = resolve(WASM_DIR, `${name}.wasm`);
  if (!existsSync(path)) {
    return false;
  }
  const mod = new WebAssembly.Module(readFileSync(path));
  return WebAssembly.Module.exports(mod).some((entry) => entry.name === exportName);
};
const hasAllCompactWasm = (): boolean =>
  hasWasmExport("workflow", "nt_wf_apply_op_compact") &&
  hasWasmExport("workflow", "nt_wf_apply_batch_compact") &&
  hasWasmExport("workflow", "nt_wf_apply_delta_compact") &&
  hasWasmExport("script", "nt_script_apply_op_compact") &&
  hasWasmExport("script", "nt_script_apply_batch_compact") &&
  hasWasmExport("script", "nt_script_apply_delta_compact") &&
  hasWasmExport("storyboard", "nt_sb_apply_op_compact") &&
  hasWasmExport("storyboard", "nt_sb_apply_batch_compact") &&
  hasWasmExport("storyboard", "nt_sb_apply_delta_compact") &&
  hasWasmExport("timeline", "nt_tl_apply_op_compact") &&
  hasWasmExport("timeline", "nt_tl_apply_batch_compact") &&
  hasWasmExport("timeline", "nt_tl_apply_delta_compact") &&
  hasWasmExport("extras", "nt_extra_apply_op_compact") &&
  hasWasmExport("extras", "nt_extra_apply_batch_compact") &&
  hasWasmExport("extras", "nt_extra_apply_delta_compact");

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
  it("shares the default loader between root and kind imports without caching private bytes", async () => {
    const bytes = readFileSync(resolve(WASM_DIR, "script.wasm"));
    const readFile = vi.fn(async () => bytes);
    vi.doMock("node:fs/promises", () => ({ readFile }));
    try {
      const script = await import("../src/script.js");
      const root = await import("../src/index.js");
      expect(script.loadScriptWasmCore).toBe(root.loadScriptWasmCore);
      expect(script.NT_DOC_STATUS).toBe(root.NT_DOC_STATUS);
      expect(readFile).not.toHaveBeenCalled();

      const privateCore = await script.loadScriptWasmCore({ wasmBinary: bytes });
      expect(privateCore.backend).toBe("wasm");
      expect(readFile).not.toHaveBeenCalled();
      await Promise.all([script.loadScriptWasmCore(), root.loadScriptWasmCore()]);
      await script.loadScriptWasmCore();
      expect(readFile).toHaveBeenCalledTimes(1);
    } finally {
      vi.doUnmock("node:fs/promises");
    }
  });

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

describe("document-cores-wasm N-API boundary parity (F4)", () => {
  it.skipIf(!hasWasm("workflow"))(
    "replaces lone UTF-16 surrogates with U+FFFD before UTF-8 encoding",
    async () => {
      const core = await loadWorkflowWasmCore();
      const handle = core.createWorkflowHandle(
        JSON.stringify({ name: "Start", graph: { nodes: [], edges: [] } })
      );
      try {
        for (const [raw, expected] of [
          ["a\uD800b", "a\uFFFDb"],
          ["a\uDFFFb", "a\uFFFDb"],
          ["a\uDC00\uD800b", "a\uFFFD\uFFFDb"],
        ] as const) {
          const res = handle.applyOp(
            `{"op":"setWorkflowMeta","name":"${raw}"}`,
            "0123456789abcdef0123456789abcdef",
            0
          );
          expect(res.status).toBe(NT_DOC_STATUS.OK);
          const parsed = JSON.parse(res.json) as {
            ok: boolean;
            document: { name: string };
          };
          expect(parsed.ok).toBe(true);
          expect(parsed.document.name).toBe(expected);
        }
      } finally {
        handle.dispose();
      }
    }
  );

  it.skipIf(!hasWasm("workflow"))(
    "rejects batchOpIndex above MAX_SAFE_INTEGER and non-numbers",
    async () => {
      const core = await loadWorkflowWasmCore();
      const handle = core.createWorkflowHandle(JSON.stringify({ nodes: [], edges: [] }));
      try {
        expect(() =>
          handle.applyOp('{"op":"noop"}', "seed", Number.MAX_SAFE_INTEGER + 1)
        ).toThrow(RangeError);
        expect(() => handle.applyOp('{"op":"noop"}', "seed", -1)).toThrow(RangeError);
        expect(() => handle.applyOp('{"op":"noop"}', "seed", 1.5)).toThrow(RangeError);
        expect(() =>
          handle.applyOp('{"op":"noop"}', "seed", "0" as unknown as number)
        ).toThrow(TypeError);
        expect(() =>
          core.evaluateWorkflowOp(
            JSON.stringify({ nodes: [], edges: [] }),
            '{"op":"noop"}',
            "seed",
            Number.MAX_SAFE_INTEGER + 1
          )
        ).toThrow(RangeError);
      } finally {
        handle.dispose();
      }
    }
  );

  it.skipIf(!hasWasm("workflow"))(
    "validates getSnapshot(indent) strictly as int32",
    async () => {
      const core = await loadWorkflowWasmCore();
      const handle = core.createWorkflowHandle(JSON.stringify({ nodes: [], edges: [] }));
      try {
        for (const bad of [NaN, Infinity, -Infinity, 1.5, 4294967296, -2147483649]) {
          expect(() => handle.getSnapshot(bad)).toThrow(RangeError);
        }
        expect(() => handle.getSnapshot("2" as unknown as number)).toThrow(TypeError);
        expect(() => handle.getSnapshot(null as unknown as number)).toThrow(TypeError);
        expect(handle.getSnapshot(undefined).status).toBe(NT_DOC_STATUS.OK);
        expect(handle.getSnapshot(2).status).toBe(NT_DOC_STATUS.OK);
      } finally {
        handle.dispose();
      }
    }
  );

  it.skipIf(!hasWasm("smoke"))(
    "validates formatJson(indent) strictly as int32",
    async () => {
      const core = await loadSmokeWasmCore();
      const handle = core.createHandle();
      try {
        for (const bad of [NaN, Infinity, 1.5, 4294967296]) {
          expect(() => handle.formatJson("{}", bad)).toThrow(RangeError);
        }
        expect(() => handle.formatJson("{}", "2" as unknown as number)).toThrow(TypeError);
      } finally {
        handle.dispose();
      }
    }
  );
});

describe("document-cores-wasm compact handle methods (F5)", () => {
  it.skipIf(!hasAllCompactWasm())(
    "exposes applyOpCompact, applyBatchCompact, and applyDeltaCompact on all 5 handles",
    async () => {
      const wfCore = await loadWorkflowWasmCore();
      const wf = wfCore.createWorkflowHandle(
        JSON.stringify({ name: "Start", graph: { nodes: [], edges: [] } })
      );
      try {
        const opRes = wf.applyOpCompact(
          '{"op":"setWorkflowMeta","name":"c"}',
          "0123456789abcdef0123456789abcdef",
          0
        );
        expect(opRes.status).toBe(NT_DOC_STATUS.OK);
        const opParsed = JSON.parse(opRes.json) as {
          ok: boolean;
          document?: unknown;
          inverseDelta?: unknown;
        };
        expect(opParsed.ok).toBe(true);
        expect("document" in opParsed).toBe(false);
        const batchRes = wf.applyBatchCompact(
          JSON.stringify([{ op: "setWorkflowMeta", name: "b" }]),
          "0123456789abcdef0123456789abcdef"
        );
        expect(batchRes.status).toBe(NT_DOC_STATUS.OK);
        expect("document" in JSON.parse(batchRes.json)).toBe(false);
        const deltaRes = wf.applyDeltaCompact(JSON.stringify(opParsed.inverseDelta));
        expect(deltaRes.status).toBe(NT_DOC_STATUS.OK);
        expect("document" in JSON.parse(deltaRes.json)).toBe(false);
        expect(() =>
          wf.applyOpCompact('{"op":"noop"}', "seed", Number.MAX_SAFE_INTEGER + 1)
        ).toThrow(RangeError);
      } finally {
        wf.dispose();
      }

      const [scriptCore, sbCore, tlCore, extraCore] = await Promise.all([
        loadScriptWasmCore(),
        loadStoryboardWasmCore(),
        loadTimelineWasmCore(),
        loadExtraWasmCore(),
      ]);

      for (const handle of [
        scriptCore.createScriptHandle(),
        sbCore.createStoryboardHandle(),
        tlCore.createTimelineHandle(),
        extraCore.createExtraHandle("application"),
      ]) {
        try {
          expect(typeof handle.applyOpCompact).toBe("function");
          expect(typeof handle.applyBatchCompact).toBe("function");
          expect(typeof handle.applyDeltaCompact).toBe("function");
          expect(() =>
            handle.applyOpCompact('{"op":"noop"}', "seed", Number.MAX_SAFE_INTEGER + 1)
          ).toThrow(RangeError);
          handle.dispose();
          expect(handle.applyOpCompact('{"op":"noop"}', "seed", 0).status).toBe(
            NT_DOC_STATUS.ERR_DISPOSED
          );
          expect(handle.applyBatchCompact("[]", "seed").status).toBe(
            NT_DOC_STATUS.ERR_DISPOSED
          );
          expect(handle.applyDeltaCompact("{}").status).toBe(NT_DOC_STATUS.ERR_DISPOSED);
        } finally {
          handle.dispose();
        }
      }
    }
  );
});
