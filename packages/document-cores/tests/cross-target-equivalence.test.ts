import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  NT_DOC_STATUS,
  loadDocumentCore,
  loadWasmDocumentCore,
  resolvePlatformPackageName,
  tryLoadNapiDocumentCore,
  type DocumentCoreModule,
  type SmokeCallResult,
} from "../src/index.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../../..");
const NAPI_ADDON_PATH = resolve(
  REPO_ROOT,
  "native/document-cores/build/nodetool_document_cores_napi.node"
);
const SMOKE_CLI_PATH = resolve(
  REPO_ROOT,
  "native/document-cores/build/document_cores_smoke_cli"
);
const REQUIRE_NATIVE_CORES = process.env.NODETOOL_REQUIRE_NATIVE_CORES === "1";
const HAS_NAPI_ADDON = existsSync(NAPI_ADDON_PATH);
const HAS_NATIVE_TARGETS = existsSync(SMOKE_CLI_PATH) && HAS_NAPI_ADDON;
const RUN_NATIVE_TARGETS = HAS_NATIVE_TARGETS || REQUIRE_NATIVE_CORES;
const RUN_NAPI_CHECKS = HAS_NAPI_ADDON || REQUIRE_NATIVE_CORES;

type CliCommand =
  | { action: "init"; initialJson: string }
  | { action: "applyOp"; opJson: string; idSeed: string; batchOpIndex: number }
  | { action: "getSnapshot"; indent: number }
  | { action: "mintId"; idSeed: string; batchOpIndex: number; mintOrdinal: number }
  | { action: "formatJson"; jsonText: string; indent: number }
  | { action: "jsNumber"; value?: number; special?: "NaN" | "Infinity" | "-Infinity" | "-0" }
  | { action: "dispose" }
  | { action: "setLocale"; locale: string };

interface CliResult {
  status: number;
  json?: string;
  disposed?: boolean;
  applied?: string;
}

function runStaticCppCli(commands: readonly CliCommand[]): CliResult[] {
  // jsNumber takes a double. JSON.stringify writes 1e20 as a 21-digit integer,
  // which the strict document parser correctly rejects as larger than uint64.
  const { rawJSON } = JSON as JSON & { rawJSON(text: string): unknown };
  const input = commands.map((command) =>
    command.action === "jsNumber" && command.value !== undefined
      ? { ...command, value: rawJSON(command.value.toExponential()) }
      : command
  );
  const stdout = execFileSync(SMOKE_CLI_PATH, [], {
    input: JSON.stringify(input),
    encoding: "utf8",
  });
  return JSON.parse(stdout) as CliResult[];
}

function runCommandsOnModule(
  core: DocumentCoreModule,
  commands: readonly CliCommand[]
): CliResult[] {
  const handle = core.createHandle();
  const results: CliResult[] = [];
  try {
    for (const cmd of commands) {
      if (cmd.action === "setLocale") {
        results.push({ status: NT_DOC_STATUS.OK, applied: "js" });
        continue;
      }
      if (cmd.action === "dispose") {
        handle.dispose();
        results.push({
          status: NT_DOC_STATUS.OK,
          json: '{"ok":true}',
          disposed: handle.isDisposed(),
        });
        continue;
      }
      let res: SmokeCallResult;
      switch (cmd.action) {
        case "init": {
          // Only smoke_cli uses explicit init; handles in test start from default.
          res = handle.getSnapshot(0);
          break;
        }
        case "applyOp":
          res = handle.applyOp(cmd.opJson, cmd.idSeed, cmd.batchOpIndex);
          break;
        case "getSnapshot":
          res = handle.getSnapshot(cmd.indent);
          break;
        case "mintId":
          res = handle.mintId(cmd.idSeed, cmd.batchOpIndex, cmd.mintOrdinal);
          break;
        case "formatJson":
          res = handle.formatJson(cmd.jsonText, cmd.indent);
          break;
        case "jsNumber": {
          let val: number;
          if (cmd.special === "NaN") val = Number.NaN;
          else if (cmd.special === "Infinity") val = Number.POSITIVE_INFINITY;
          else if (cmd.special === "-Infinity") val = Number.NEGATIVE_INFINITY;
          else if (cmd.special === "-0") val = -0;
          else val = cmd.value ?? 0;
          res = handle.jsNumber(val);
          break;
        }
      }
      results.push({ status: res.status, json: res.json });
    }
  } finally {
    handle.dispose();
  }
  return results;
}

function sha256MintOracle(idSeed: string, batchOpIndex: number, mintOrdinal: number): string {
  return createHash("sha256")
    .update(`${idSeed}:${batchOpIndex}:${mintOrdinal}`)
    .digest("hex")
    .slice(0, 32);
}

describe("Three-target C++20 / N-API / WASM equivalence", () => {
  it("resolves platform package names and falls back cleanly to WASM when N-API is absent", async () => {
    expect(resolvePlatformPackageName("darwin", "arm64")).toBe(
      "@nodetool-ai/document-cores-darwin-arm64"
    );
    expect(resolvePlatformPackageName("linux", "x64")).toBe(
      "@nodetool-ai/document-cores-linux-x64"
    );
    expect(resolvePlatformPackageName("freebsd", "riscv64")).toBeNull();

    // Without explicit napiPath (and without installed optional platform pkg),
    // loadDocumentCore falls back automatically to WASM.
    const prevEnv = process.env.NODETOOL_DOCUMENT_CORES_NAPI_PATH;
    delete process.env.NODETOOL_DOCUMENT_CORES_NAPI_PATH;
    try {
      expect(tryLoadNapiDocumentCore()).toBeNull();
      const fallbackCore = await loadDocumentCore();
      expect(fallbackCore.backend).toBe("wasm");
      const formatted = fallbackCore.formatJson('{"z":1,"0":"a","2":"b"}', 0);
      expect(formatted.status).toBe(NT_DOC_STATUS.OK);
      expect(JSON.parse(formatted.json)).toEqual({
        ok: true,
        formatted: '{"0":"a","2":"b","z":1}',
      });
    } finally {
      if (prevEnv !== undefined) {
        process.env.NODETOOL_DOCUMENT_CORES_NAPI_PATH = prevEnv;
      }
    }
  });

  it("produces byte-identical savejson::stringify, jsNumber, SHA-256 idSeed, op reducer, and C ABI exception envelopes across static C++20, N-API, and WASM", async () => {
    const wasmCore = await loadWasmDocumentCore();
    expect(wasmCore.backend).toBe("wasm");

    const idSeed = "0123456789abcdef0123456789abcdef";
    const expectedMinted0 = sha256MintOracle(idSeed, 0, 0);
    const expectedMinted1 = sha256MintOracle(idSeed, 1, 0);

    const numberCases: Array<{ value?: number; special?: "NaN" | "Infinity" | "-Infinity" | "-0"; expected: string }> = [
      { value: 0, expected: "0" },
      { special: "-0", expected: "0" },
      { special: "NaN", expected: "null" },
      { special: "Infinity", expected: "null" },
      { special: "-Infinity", expected: "null" },
      { value: 5e-324, expected: "5e-324" },
      { value: 2.2250738585072009e-308, expected: "2.225073858507201e-308" },
      { value: 2.2250738585072014e-308, expected: "2.2250738585072014e-308" },
      { value: 1.7976931348623157e+308, expected: "1.7976931348623157e+308" },
      { value: 1.5, expected: "1.5" },
      { value: 2.5, expected: "2.5" },
      { value: 0.1 + 0.2, expected: "0.30000000000000004" },
      { value: 1e-6, expected: "0.000001" },
      { value: 9.999999999999997e-7, expected: "9.999999999999997e-7" },
      { value: 1e-7, expected: "1e-7" },
      { value: 1e20, expected: "100000000000000000000" },
      { value: 1e21, expected: "1e+21" },
      { value: 1e23, expected: "1e+23" },
      { value: 1.25e23, expected: "1.25e+23" },
      { value: 9007199254740991, expected: "9007199254740991" },
      { value: 9007199254740992, expected: "9007199254740992" },
    ];

    const commands: CliCommand[] = [
      // Switch static C++20 CLI to de_DE.UTF-8 before formatting numbers/JSON.
      { action: "setLocale", locale: "de_DE.UTF-8" },
      ...numberCases.map((c) => ({
        action: "jsNumber" as const,
        ...(c.special ? { special: c.special } : { value: c.value }),
      })),
      // savejson::stringify JS property ordering (array index keys first, then insertion order)
      {
        action: "formatJson",
        jsonText: '{"b":1.5,"10":"ten","2":"two","0":"zero","a":1e-6,"c":1e21,"safe":9007199254740991}',
        indent: 0,
      },
      {
        action: "formatJson",
        jsonText: '{"b":1.5,"2":"two","0":"zero","nested":{"z":1e-7,"1":true}}',
        indent: 2,
      },
      // SHA-256 deterministic idSeed vectors
      { action: "mintId", idSeed, batchOpIndex: 0, mintOrdinal: 0 },
      { action: "mintId", idSeed, batchOpIndex: 0, mintOrdinal: 1 },
      { action: "mintId", idSeed, batchOpIndex: 42, mintOrdinal: 7 },
      // Smoke reducer ops
      {
        action: "applyOp",
        opJson: JSON.stringify({ type: "setMeta", key: "title", value: "Phase 0 Smoke" }),
        idSeed,
        batchOpIndex: 0,
      },
      {
        action: "applyOp",
        opJson: JSON.stringify({ type: "setNumber", key: "threshold", value: 1e-6 }),
        idSeed,
        batchOpIndex: 0,
      },
      {
        action: "applyOp",
        opJson: JSON.stringify({ type: "addItem", label: "First", weight: 1.5 }),
        idSeed,
        batchOpIndex: 0,
      },
      {
        action: "applyOp",
        opJson: JSON.stringify({ type: "addItem", label: "Second", weight: 1e21 }),
        idSeed,
        batchOpIndex: 1,
      },
      { action: "getSnapshot", indent: 0 },
      { action: "getSnapshot", indent: 2 },
      // C ABI exception trapping (must never abort WASM with RuntimeError: unreachable)
      {
        action: "applyOp",
        opJson: JSON.stringify({ type: "triggerError", mode: "bad_alloc" }),
        idSeed,
        batchOpIndex: 2,
      },
      {
        action: "applyOp",
        opJson: JSON.stringify({ type: "triggerError", mode: "runtime_error" }),
        idSeed,
        batchOpIndex: 3,
      },
      {
        action: "applyOp",
        opJson: JSON.stringify({ type: "triggerError", mode: "unknown" }),
        idSeed,
        batchOpIndex: 4,
      },
      // Handle remains valid after trapped exceptions
      {
        action: "applyOp",
        opJson: JSON.stringify({ type: "removeItem", id: expectedMinted0 }),
        idSeed,
        batchOpIndex: 5,
      },
      { action: "getSnapshot", indent: 0 },
      // Idempotent dispose + post-dispose error envelope
      { action: "dispose" },
      { action: "dispose" },
      { action: "getSnapshot", indent: 0 },
    ];

    const wasmResults = runCommandsOnModule(wasmCore, commands);

    if (RUN_NATIVE_TARGETS) {
      expect(existsSync(SMOKE_CLI_PATH)).toBe(true);
      expect(existsSync(NAPI_ADDON_PATH)).toBe(true);

      const napiCore = await loadDocumentCore({ napiPath: NAPI_ADDON_PATH });
      expect(napiCore.backend).toBe("napi");
      expect(napiCore.abiVersion).toBe(8);

      const cppResults = runStaticCppCli(commands);
      const napiResults = runCommandsOnModule(napiCore, commands);

      // Confirm comma-decimal locale actually activated in static C++20 binary on this host.
      expect(cppResults[0]?.applied).toBe("de_DE.UTF-8");

      // Every single command after setLocale must produce byte-identical { status, json }
      // across static C++20, N-API, and WASM!
      for (let i = 1; i < commands.length; i++) {
        expect(napiResults[i], `N-API vs C++ mismatch at command #${i} (${commands[i]?.action})`).toEqual(
          cppResults[i]
        );
        expect(wasmResults[i], `WASM vs C++ mismatch at command #${i} (${commands[i]?.action})`).toEqual(
          cppResults[i]
        );
      }
    }

    // Cross-check jsNumber outputs against V8 expected strings.
    for (let i = 0; i < numberCases.length; i++) {
      const parsed = JSON.parse(wasmResults[1 + i]!.json!) as { ok: boolean; formatted: string };
      expect(parsed.ok).toBe(true);
      expect(parsed.formatted).toBe(numberCases[i]!.expected);
    }

    // Cross-check SHA-256 deterministic idSeed outputs against node:crypto.
    const mintBaseIdx = 1 + numberCases.length + 2;
    expect(JSON.parse(wasmResults[mintBaseIdx]!.json!)).toEqual({
      ok: true,
      id: expectedMinted0,
    });
    expect(JSON.parse(wasmResults[mintBaseIdx + 1]!.json!)).toEqual({
      ok: true,
      id: sha256MintOracle(idSeed, 0, 1),
    });
    expect(JSON.parse(wasmResults[mintBaseIdx + 2]!.json!)).toEqual({
      ok: true,
      id: sha256MintOracle(idSeed, 42, 7),
    });

    // Verify minted item IDs inside addItem outcomes match SHA-256 oracle.
    const addFirstIdx = mintBaseIdx + 5;
    const addSecondIdx = mintBaseIdx + 6;
    expect(JSON.parse(wasmResults[addFirstIdx]!.json!).idMap).toEqual({ item: expectedMinted0 });
    expect(JSON.parse(wasmResults[addSecondIdx]!.json!).idMap).toEqual({ item: expectedMinted1 });

    // Verify trapped C ABI exceptions returned structured error codes on all 3 targets.
    const oomIdx = addSecondIdx + 3;
    expect(wasmResults[oomIdx]!.status).toBe(NT_DOC_STATUS.ERR_OUT_OF_MEMORY);
    expect(JSON.parse(wasmResults[oomIdx]!.json!)).toEqual({
      ok: false,
      error: { code: "out_of_memory", message: "Allocation failed" },
    });
    expect(wasmResults[oomIdx + 1]!.status).toBe(NT_DOC_STATUS.ERR_INTERNAL);
    expect(JSON.parse(wasmResults[oomIdx + 1]!.json!).error.code).toBe("internal_error");
    expect(wasmResults[oomIdx + 2]!.status).toBe(NT_DOC_STATUS.ERR_UNKNOWN);
    expect(JSON.parse(wasmResults[oomIdx + 2]!.json!).error.code).toBe("unknown_error");

    // Verify post-dispose call returns NT_DOC_ERR_DISPOSED cleanly across all 3 targets.
    const lastIdx = commands.length - 1;
    expect(wasmResults[lastIdx]!.status).toBe(NT_DOC_STATUS.ERR_DISPOSED);
    expect(JSON.parse(wasmResults[lastIdx]!.json!).error.code).toBe("handle_disposed");
  });

  it("supports stateless helpers identically across N-API and WASM without leaking handles", async () => {
    const wasmCore = await loadWasmDocumentCore();

    const seed = "fedcba9876543210fedcba9876543210";
    const wasmMint = wasmCore.mintId(seed, 3, 2);
    const wasmNum = wasmCore.jsNumber(1e-6);
    const wasmFmt = wasmCore.formatJson('{"b":2,"0":1}', 0);

    const op = JSON.stringify({ type: "addItem", label: "Stateless" });
    const wasmApplied = wasmCore.applyOpStateless("", op, seed, 0);
    expect(JSON.parse(wasmApplied.json).idMap.item).toBe(sha256MintOracle(seed, 0, 0));

    if (RUN_NAPI_CHECKS) {
      expect(existsSync(NAPI_ADDON_PATH)).toBe(true);
      const napiCore = await loadDocumentCore({ napiPath: NAPI_ADDON_PATH });
      expect(napiCore.mintId(seed, 3, 2)).toEqual(wasmMint);
      expect(napiCore.jsNumber(1e-6)).toEqual(wasmNum);
      expect(napiCore.formatJson('{"b":2,"0":1}', 0)).toEqual(wasmFmt);
      const napiApplied = napiCore.applyOpStateless("", op, seed, 0);
      expect(napiApplied).toEqual(wasmApplied);
    }
  });
});
