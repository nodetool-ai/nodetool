/**
 * Regression tests for CLI exit cleanup (`closeLocalDb()` + flushed stdout
 * before `process.exit()`) in `src/commands/js-script.ts` and default executor
 * context setup (`secretResolver` + canonical `JS_SCRIPT_CHAIN_KEY` seeding) in
 * `src/js-script-debug/harness.ts`.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const events: string[] = [];
const capturedContextInits: Array<Record<string, unknown>> = [];
const capturedContextSets: Array<{ key: string; value: unknown }> = [];

const closeLocalDbMock = vi.fn(async () => {
  events.push("closeLocalDb");
});
const setupLocalDbMock = vi.fn(async () => undefined);
const getSecretMock = vi.fn(async () => "secret-value");
const runCodeBodyMock = vi.fn(async () => ({
  ok: true,
  outputs: { total: 2 },
  logs: [],
  duration_ms: 1
}));
const installSandboxCatalogMock = vi.fn(() => null);
const discoverPackDtsSourcesMock = vi.fn(() => new Map<string, string>());

const runJsScriptValidateMock = vi.fn();
const runJsScriptOnceMock = vi.fn();
const runJsScriptTestsMock = vi.fn();
const runJsScriptDebugMock = vi.fn();

vi.mock("@nodetool-ai/cli-local/local-db", () => ({
  setupLocalDb: setupLocalDbMock,
  closeLocalDb: closeLocalDbMock
}));

vi.mock("@nodetool-ai/cli-execution/sandbox-catalog", () => ({
  installSandboxCatalog: installSandboxCatalogMock,
  discoverPackDtsSources: discoverPackDtsSourcesMock
}));

vi.mock("@nodetool-ai/models", () => ({
  JsScript: { findById: vi.fn(async () => null) },
  getSecret: getSecretMock
}));

vi.mock("@nodetool-ai/runtime", () => ({
  PERMISSION_GATE_CONTEXT_KEY: "__permission_gate",
  headlessGate: (label: string) => ({ label }),
  ProcessingContext: class MockProcessingContext {
    constructor(init: Record<string, unknown>) {
      capturedContextInits.push(init);
    }
    set(key: string, value: unknown): void {
      capturedContextSets.push({ key, value });
    }
  }
}));

vi.mock("@nodetool-ai/storage", () => ({
  FileStorageAdapter: class MockFileStorageAdapter {
    constructor(_path: string) {}
  }
}));

vi.mock("@nodetool-ai/config", () => ({
  getDefaultAssetsPath: () => "/tmp/assets"
}));

vi.mock("@nodetool-ai/agents", () => ({
  JS_SCRIPT_CHAIN_KEY: "__js_script_chain",
  runCodeBody: runCodeBodyMock,
  gradeCodeCases: async (
    cases: Array<{
      name: string;
      inputs: Record<string, unknown>;
      inputStreams?: Record<string, unknown[]>;
    }>,
    runCase: (testCase: {
      name: string;
      inputs: Record<string, unknown>;
      inputStreams?: Record<string, unknown[]>;
    }) => Promise<unknown>
  ) => {
    for (const testCase of cases) {
      await runCase(testCase);
    }
    return { ok: true, passed: cases.length, failed: 0, results: [] };
  }
}));

vi.mock("../src/js-script-debug/index.js", async () => {
  const actual = await vi.importActual<
    typeof import("../src/js-script-debug/index.js")
  >("../src/js-script-debug/index.js");
  return {
    ...actual,
    runJsScriptValidate: runJsScriptValidateMock,
    runJsScriptOnce: runJsScriptOnceMock,
    runJsScriptTests: runJsScriptTestsMock,
    runJsScriptDebug: runJsScriptDebugMock
  };
});

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
  vi.restoreAllMocks();
});

beforeEach(() => {
  events.length = 0;
  capturedContextInits.length = 0;
  capturedContextSets.length = 0;
  closeLocalDbMock.mockClear();
  setupLocalDbMock.mockClear();
  runCodeBodyMock.mockClear();
  runJsScriptValidateMock.mockReset();
  runJsScriptOnceMock.mockReset();
  runJsScriptTestsMock.mockReset();
  runJsScriptDebugMock.mockReset();
});

describe("jsscript CLI exit cleanup and stdout flushing", () => {
  async function invokeCommand(argv: string[]) {
    const { registerJsScriptCommands } = await import(
      "../src/commands/js-script.js"
    );
    const program = new Command();
    program.exitOverride();
    registerJsScriptCommands(program);

    let exitCode: number | null = null;
    const origWrite = process.stdout.write.bind(process.stdout);
    const writeSpy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation(((
        chunk: string | Uint8Array,
        encodingOrCb?: BufferEncoding | ((err?: Error | null) => void),
        cb?: (err?: Error | null) => void
      ) => {
        const callback =
          typeof encodingOrCb === "function" ? encodingOrCb : cb;
        if (callback) {
          setTimeout(() => {
            events.push("stdout.flushed");
            callback(null);
          }, 5);
          return false;
        }
        return origWrite(chunk as string);
      }) as typeof process.stdout.write);

    const exitSpy = vi.spyOn(process, "exit").mockImplementation(((
      code?: number
    ) => {
      exitCode = code ?? 0;
      events.push(`process.exit:${exitCode}`);
      throw new Error(`__EXIT__${exitCode}`);
    }) as typeof process.exit);

    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "log").mockImplementation(() => undefined);

    try {
      await program.parseAsync(["node", "cli", "jsscript", ...argv]);
    } catch (e) {
      if (!(e instanceof Error) || !e.message.startsWith("__EXIT__")) {
        throw e;
      }
    } finally {
      writeSpy.mockRestore();
      exitSpy.mockRestore();
    }
    return exitCode;
  }

  it.each([
    {
      name: "validate",
      argv: ["validate", "script.json", "--json"],
      setup: () =>
        runJsScriptValidateMock.mockResolvedValue({
          target: { kind: "file", ref: "script.json" },
          validation: { ok: true, errors: [], warnings: [] }
        })
    },
    {
      name: "run",
      argv: ["run", "script.json", "--json"],
      setup: () =>
        runJsScriptOnceMock.mockResolvedValue({
          target: { kind: "file", ref: "script.json" },
          result: { ok: true, outputs: { total: 2 }, logs: [], duration_ms: 1 }
        })
    },
    {
      name: "test",
      argv: ["test", "script.json", "--json"],
      setup: () =>
        runJsScriptTestsMock.mockResolvedValue({
          target: { kind: "file", ref: "script.json" },
          report: { ok: true, passed: 1, failed: 0, results: [] }
        })
    },
    {
      name: "debug",
      argv: ["debug", "script.json", "--json"],
      setup: () =>
        runJsScriptDebugMock.mockResolvedValue({
          bundleDir: "/tmp/bundle",
          report: {
            target: { kind: "file", ref: "script.json" },
            meta: {
              inputCount: 1,
              outputCount: 1,
              packageCount: 0,
              secretCount: 0,
              testCount: 1,
              timeoutSeconds: 10,
              codeLength: 10
            },
            validation: { ok: true, errors: [], warnings: [] },
            interactions: [],
            notSimulated: [],
            verdict: { ok: true, headline: "ok", issues: [] }
          }
        })
    }
  ])(
    "flushes --json stdout and awaits closeLocalDb before process.exit in $name",
    async ({ argv, setup }) => {
      setup();
      const exitCode = await invokeCommand(argv);
      expect(exitCode).toBe(0);
      expect(events).toEqual([
        "stdout.flushed",
        "closeLocalDb",
        "process.exit:0"
      ]);
    }
  );

  it("awaits closeLocalDb before process.exit when a command throws", async () => {
    runJsScriptTestsMock.mockRejectedValue(new Error("boom"));
    const exitCode = await invokeCommand(["test", "script.json", "--json"]);
    expect(exitCode).toBe(1);
    expect(events).toEqual(["closeLocalDb", "process.exit:1"]);
  });
});

describe("default executor secretResolver and call-chain seeding", () => {
  const docWithoutSecrets = {
    schemaVersion: 1,
    description: "Adds one.",
    code: 'await output("total", inputs.n + 1);',
    inputs: [{ name: "n", type: "int" }],
    outputs: [{ name: "total", type: "int" }],
    packages: [],
    secrets: [],
    timeoutSeconds: 10,
    tests: [{ name: "adds one", inputs: { n: 1 }, expect: { total: 2 } }]
  };

  it("wires secretResolver on ProcessingContext even when document.secrets is empty", async () => {
    const { runJsScriptOnce } = await import(
      "../src/js-script-debug/harness.js"
    );
    const dir = mkdtempSync(join(tmpdir(), "jsscript-exec-"));
    tempDirs.push(dir);
    const file = join(dir, "script.json");
    writeFileSync(file, JSON.stringify(docWithoutSecrets), "utf8");

    await runJsScriptOnce(
      file,
      { n: 1 },
      {
        loadScript: async () => null,
        core: {
          validateJsScriptDoc: async () => ({
            ok: true,
            errors: [],
            warnings: []
          }),
          buildJsScriptDebugReport: vi.fn(),
          renderJsScriptReportMarkdown: () => ""
        }
      }
    );

    expect(capturedContextInits).toHaveLength(1);
    expect(capturedContextInits[0]?.secretResolver).toBe(getSecretMock);
  });

  it("seeds JS_SCRIPT_CHAIN_KEY with the canonical full ID in runJsScriptTests", async () => {
    const { runJsScriptTests } = await import(
      "../src/js-script-debug/harness.js"
    );
    const fullId = "0123456789abcdef0123456789abcdef";
    const shortId = fullId.slice(0, 12);

    await runJsScriptTests(shortId, {
      loadScript: async (id) =>
        id === shortId
          ? {
              id: fullId,
              name: "Self",
              document: JSON.stringify(docWithoutSecrets)
            }
          : null,
      core: {
        validateJsScriptDoc: async () => ({
          ok: true,
          errors: [],
          warnings: []
        }),
        buildJsScriptDebugReport: vi.fn(),
        renderJsScriptReportMarkdown: () => ""
      }
    });

    expect(capturedContextInits).toHaveLength(1);
    expect(capturedContextInits[0]?.secretResolver).toBe(getSecretMock);
    expect(capturedContextSets).toContainEqual({
      key: "__js_script_chain",
      value: [fullId]
    });
  });
});
