import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tryAcquireWriterLock } from "@nodetool-ai/config/writer-lock";
import { closeLocalDb } from "@nodetool-ai/cli-local/local-db";
import { createMissingPackError } from "@nodetool-ai/node-catalog";
import { ExecutionSession } from "@nodetool-ai/execution";

const {
  mockInstallMissing,
  mockRunDslFileSupervised,
  mockCreateSupervisorHandle,
  mockPrintCommandError,
  mockInitMasterKey
} = vi.hoisted(() => ({
  mockInstallMissing: vi.fn(),
  mockRunDslFileSupervised: vi.fn(),
  mockCreateSupervisorHandle: vi.fn(),
  mockPrintCommandError: vi.fn(() => 1),
  mockInitMasterKey: vi.fn(async () => undefined)
}));

vi.mock("../src/commands/install-missing-packs.js", () => ({
  installMissingPacksAndReexec: mockInstallMissing
}));

vi.mock("@nodetool-ai/cli-execution/run-dsl-supervised", () => ({
  runDslFileSupervised: mockRunDslFileSupervised
}));

vi.mock("@nodetool-ai/cli-execution/supervisor", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@nodetool-ai/cli-execution/supervisor")>();
  return {
    ...actual,
    createSupervisorHandle: mockCreateSupervisorHandle,
    streamInterventionLines: vi.fn(async () => undefined),
    recordSupervisorCost: vi.fn(async () => undefined),
    printSupervisedSummary: vi.fn()
  };
});

vi.mock("@nodetool-ai/pack-manager/command-errors", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@nodetool-ai/pack-manager/command-errors")>();
  return {
    ...actual,
    printCommandError: mockPrintCommandError
  };
});

vi.mock("@nodetool-ai/security", () => ({
  initMasterKey: mockInitMasterKey,
  isKeychainBackendMissing: () => false
}));

describe("workflows run and run --supervise writer.lock release before re-exec", () => {
  let tempDir: string;
  let dbDir: string;
  const savedEnv: Record<string, string | undefined> = {};

  function setEnv(key: string, value: string | undefined): void {
    if (!(key in savedEnv)) savedEnv[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }

  beforeEach(() => {
    tempDir = realpathSync(mkdtempSync(join(tmpdir(), "cli-workflow-reexec-lock-")));
    dbDir = join(tempDir, "db");
    mkdirSync(dbDir, { recursive: true });
    setEnv("DB_PATH", join(dbDir, "reexec.sqlite3"));
    setEnv("DATABASE_URL", undefined);
    setEnv("NODETOOL_DAEMON", "0");
    setEnv("NODETOOL_TRACE_FILE", "");
    setEnv("NODETOOL_TRACE_STDOUT", "");
    setEnv("OTEL_EXPORTER_OTLP_ENDPOINT", "");
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    mockInstallMissing.mockReset();
    mockRunDslFileSupervised.mockReset();
    mockCreateSupervisorHandle.mockReset();
    mockPrintCommandError.mockClear();
    mockInitMasterKey.mockClear();
    await closeLocalDb().catch(() => undefined);
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
      delete savedEnv[k];
    }
    rmSync(tempDir, { recursive: true, force: true });
  });

  async function invokeProgram(args: string[]): Promise<number | undefined> {
    const { createProgram } = await import("../src/index.js");
    let exitCode: number | undefined;
    const exitSentinel = new Error("PROCESS_EXIT");
    vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      if (exitCode === undefined) exitCode = code;
      throw exitSentinel;
    }) as never);
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const program = await createProgram();
    program.exitOverride();
    try {
      await program.parseAsync(["node", "nodetool", ...args]);
    } catch (err) {
      if (err !== exitSentinel) throw err;
    }
    return exitCode;
  }

  it("releases writer.lock before installMissingPacksAndReexec on `run --supervise`", async () => {
    const missingPack = createMissingPackError("game");
    mockRunDslFileSupervised.mockRejectedValueOnce(missingPack);

    let lockFreeDuringReexec = false;
    mockInstallMissing.mockImplementationOnce(async () => {
      const probe = await tryAcquireWriterLock(dbDir, "probe-run-supervise-reexec");
      lockFreeDuringReexec = probe !== null;
      await probe?.release();
      return 0;
    });

    const dslPath = join(tempDir, "flow.ts");
    writeFileSync(dslPath, "export const x = 1;\n");

    const exitCode = await invokeProgram([
      "run",
      dslPath,
      "--supervise",
      "--install-missing"
    ]);

    expect(exitCode).toBe(0);
    expect(mockInstallMissing).toHaveBeenCalledOnce();
    expect(lockFreeDuringReexec).toBe(true);
  });

  it("closes supervisor and releases writer.lock before re-exec on `workflows run` failed result", async () => {
    const workflowFile = join(tempDir, "workflow.json");
    writeFileSync(workflowFile, JSON.stringify({ graph: { nodes: [], edges: [] } }));

    const events: string[] = [];
    const closeHandle = vi.fn(() => {
      events.push("supervisor.close");
    });
    mockCreateSupervisorHandle.mockResolvedValueOnce({
      providerId: "anthropic",
      model: "claude-sonnet",
      handle: { close: closeHandle }
    });

    const missingPack = createMissingPackError("game");
    vi.spyOn(ExecutionSession, "create").mockResolvedValueOnce({
      messages: (async function* () {})(),
      result: Promise.resolve({
        status: "failed",
        error: missingPack.message,
        outputs: {},
        missingPack: missingPack.details
      })
    } as never);

    let lockFreeDuringReexec = false;
    mockInstallMissing.mockImplementationOnce(async () => {
      events.push("reexec");
      const probe = await tryAcquireWriterLock(dbDir, "probe-workflows-run-reexec");
      lockFreeDuringReexec = probe !== null;
      await probe?.release();
      return 0;
    });

    const exitCode = await invokeProgram([
      "workflows",
      "run",
      workflowFile,
      "--supervise",
      "--install-missing",
      "--workspace",
      join(tempDir, "ws")
    ]);

    expect(exitCode).toBe(0);
    expect(closeHandle).toHaveBeenCalledOnce();
    expect(lockFreeDuringReexec).toBe(true);
    expect(events).toEqual(["supervisor.close", "reexec"]);
  });

  it("closes supervisor and releases writer.lock before re-exec when `workflows run` throws", async () => {
    const workflowFile = join(tempDir, "workflow.json");
    writeFileSync(workflowFile, JSON.stringify({ graph: { nodes: [], edges: [] } }));

    const events: string[] = [];
    const closeHandle = vi.fn(() => {
      events.push("supervisor.close");
    });
    mockCreateSupervisorHandle.mockResolvedValueOnce({
      providerId: "anthropic",
      model: "claude-sonnet",
      handle: { close: closeHandle }
    });

    const missingPack = createMissingPackError("game");
    vi.spyOn(ExecutionSession, "create").mockRejectedValueOnce(missingPack);

    let lockFreeDuringReexec = false;
    mockInstallMissing.mockImplementationOnce(async () => {
      events.push("reexec");
      const probe = await tryAcquireWriterLock(dbDir, "probe-workflows-run-throw-reexec");
      lockFreeDuringReexec = probe !== null;
      await probe?.release();
      return 0;
    });

    const exitCode = await invokeProgram([
      "workflows",
      "run",
      workflowFile,
      "--supervise",
      "--install-missing",
      "--workspace",
      join(tempDir, "ws")
    ]);

    expect(exitCode).toBe(0);
    expect(closeHandle).toHaveBeenCalledOnce();
    expect(lockFreeDuringReexec).toBe(true);
    expect(events).toEqual(["supervisor.close", "reexec"]);
  });
});
