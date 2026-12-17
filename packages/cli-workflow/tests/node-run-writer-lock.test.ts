import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  WriterLockBusyError,
  tryAcquireWriterLock,
  type WriterLockHandle
} from "@nodetool-ai/config/writer-lock";
import { closeLocalDb } from "@nodetool-ai/cli-local/local-db";

const {
  mockRunSingleNode,
  mockRunDebug,
  mockPrintCommandError,
  mockInstallMissing,
  mockInitMasterKey
} = vi.hoisted(() => ({
  mockRunSingleNode: vi.fn(),
  mockRunDebug: vi.fn(),
  mockPrintCommandError: vi.fn(() => 1),
  mockInstallMissing: vi.fn(async () => null),
  mockInitMasterKey: vi.fn(async () => undefined)
}));

vi.mock("@nodetool-ai/cli-execution/node/run-node", () => ({
  runSingleNode: mockRunSingleNode
}));
vi.mock("@nodetool-ai/cli-execution/debug/index", () => ({
  runDebug: mockRunDebug,
  runWatchLoop: vi.fn(async () => undefined),
  snapshotDebugReport: vi.fn(() => ({}))
}));
vi.mock("@nodetool-ai/cli-execution/run-json", () => ({
  printRunJson: vi.fn(async () => undefined),
  previewJson: vi.fn((v: unknown) => JSON.stringify(v))
}));
vi.mock("@nodetool-ai/pack-manager/command-errors", () => ({
  printCommandError: mockPrintCommandError,
  commandMissingRuntime: vi.fn(() => false),
  commandMissingPack: vi.fn(() => false)
}));
vi.mock("../src/commands/install-missing-packs.js", () => ({
  installMissingPacksAndReexec: mockInstallMissing
}));
vi.mock("@nodetool-ai/security", () => ({
  initMasterKey: mockInitMasterKey,
  isKeychainBackendMissing: () => false
}));

describe("nodetool node run writer.lock enforcement (A1R4-4)", () => {
  let tempDir: string | null = null;
  let heldLock: WriterLockHandle | null = null;
  const savedEnv: Record<string, string | undefined> = {};

  function setEnv(key: string, value: string | undefined): void {
    if (!(key in savedEnv)) savedEnv[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }

  afterEach(async () => {
    vi.restoreAllMocks();
    mockRunSingleNode.mockReset();
    mockRunDebug.mockReset();
    mockPrintCommandError.mockClear();
    mockInstallMissing.mockClear();
    mockInitMasterKey.mockClear();
    await closeLocalDb().catch(() => undefined);
    if (heldLock) {
      await heldLock.release().catch(() => undefined);
      heldLock = null;
    }
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
      delete savedEnv[k];
    }
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true });
      tempDir = null;
    }
  });

  async function invokeNodeRun(args: string[]): Promise<number | undefined> {
    const { registerNodeCommands } = await import("../src/commands/node.js");
    let exitCode: number | undefined;
    const exitSentinel = new Error("PROCESS_EXIT");
    vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      if (exitCode === undefined) exitCode = code;
      throw exitSentinel;
    }) as never);
    vi.spyOn(console, "log").mockImplementation(() => undefined);

    const program = new Command();
    program.exitOverride();
    registerNodeCommands(program);
    try {
      await program.parseAsync(["node", "nodetool", "node", "run", ...args]);
    } catch (err) {
      if (err !== exitSentinel) throw err;
    }
    return exitCode;
  }

  it("fails with WriterLockBusyError when writer.lock is held, then acquires and closes cleanly after running", async () => {
    tempDir = realpathSync(mkdtempSync(join(tmpdir(), "cli-workflow-node-run-")));
    const dbDir = join(tempDir, "db");
    mkdirSync(dbDir, { recursive: true });
    const dbPath = join(dbDir, "node-run.sqlite3");

    setEnv("DB_PATH", dbPath);
    setEnv("DATABASE_URL", undefined);

    heldLock = await tryAcquireWriterLock(dbDir, {
      instanceId: "server-holder",
      appName: "nodetool-server"
    });
    expect(heldLock).not.toBeNull();

    // 1. While writer.lock is held, `node run` (with secrets) must fail with WriterLockBusyError
    const busyExit = await invokeNodeRun(["nodetool.text.Join", "--props", "{}"]);
    expect(busyExit).toBe(1);
    expect(mockRunSingleNode).not.toHaveBeenCalled();
    expect(mockPrintCommandError).toHaveBeenCalledWith(
      expect.any(WriterLockBusyError),
      undefined
    );
    expect(existsSync(dbPath)).toBe(false);

    // 2. `--no-secrets` stays hermetic and succeeds without touching writer.lock or DB
    mockRunSingleNode.mockResolvedValueOnce({
      ok: true,
      title: "Join",
      durationMs: 1,
      chunks: []
    });
    const hermeticExit = await invokeNodeRun([
      "nodetool.text.Join",
      "--no-secrets",
      "--props",
      "{}"
    ]);
    expect(hermeticExit).toBe(0);
    expect(mockRunSingleNode).toHaveBeenCalledOnce();
    expect(existsSync(dbPath)).toBe(false);

    // 3. After releasing writer.lock, `node run` acquires it, runs, and closes cleanly before exit
    await heldLock!.release();
    heldLock = null;

    let lockHeldDuringRun = false;
    mockRunSingleNode.mockImplementationOnce(async () => {
      lockHeldDuringRun = (await tryAcquireWriterLock(dbDir, "probe-during-node-run")) === null;
      return { ok: true, title: "Join", durationMs: 2, chunks: [] };
    });

    const okExit = await invokeNodeRun(["nodetool.text.Join", "--props", "{}"]);
    expect(okExit).toBe(0);
    expect(lockHeldDuringRun).toBe(true);
    expect(existsSync(dbPath)).toBe(true);

    // Lock must be released cleanly before exit
    const afterLock = await tryAcquireWriterLock(dbDir, "probe-after-node-run");
    expect(afterLock).not.toBeNull();
    await afterLock?.release();
  }, 30_000);

  it("enforces writer.lock in `nodetool debug` and releases before exit or re-exec (A1R5-2)", async () => {
    tempDir = realpathSync(mkdtempSync(join(tmpdir(), "cli-workflow-debug-lock-")));
    const dbDir = join(tempDir, "db");
    mkdirSync(dbDir, { recursive: true });
    const dbPath = join(dbDir, "debug.sqlite3");

    setEnv("DB_PATH", dbPath);
    setEnv("DATABASE_URL", undefined);

    const invokeDebug = async (args: string[]): Promise<number | undefined> => {
      const { registerDebugCommands } = await import("../src/commands/debug.js");
      let exitCode: number | undefined;
      const exitSentinel = new Error("PROCESS_EXIT");
      vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
        if (exitCode === undefined) exitCode = code;
        throw exitSentinel;
      }) as never);
      vi.spyOn(console, "log").mockImplementation(() => undefined);

      const program = new Command();
      program.exitOverride();
      registerDebugCommands(program);
      try {
        await program.parseAsync(["node", "nodetool", "debug", ...args]);
      } catch (err) {
        if (err !== exitSentinel) throw err;
      }
      return exitCode;
    };

    heldLock = await tryAcquireWriterLock(dbDir, {
      instanceId: "server-holder",
      appName: "nodetool-server"
    });
    expect(heldLock).not.toBeNull();

    // 1. While writer.lock is held, `debug` must fail with WriterLockBusyError without creating SQLite
    const busyExit = await invokeDebug(["workflow.json", "--json"]);
    expect(busyExit).toBe(1);
    expect(mockRunDebug).not.toHaveBeenCalled();
    expect(mockPrintCommandError).toHaveBeenCalledWith(
      expect.any(WriterLockBusyError),
      true
    );
    expect(existsSync(dbPath)).toBe(false);

    // 2. After releasing writer.lock, `debug` acquires writer.lock during execution and closes before exit
    await heldLock!.release();
    heldLock = null;

    let lockHeldDuringDebug = false;
    mockRunDebug.mockImplementationOnce(async () => {
      lockHeldDuringDebug = (await tryAcquireWriterLock(dbDir, "probe-during-debug")) === null;
      return {
        verdict: { ok: true, headline: "OK", issues: [] },
        bundleDir: null,
        server: null,
        browser: null
      };
    });

    const okExit = await invokeDebug(["workflow.json", "--json"]);
    expect(okExit).toBe(0);
    expect(lockHeldDuringDebug).toBe(true);
    expect(existsSync(dbPath)).toBe(true);

    const afterLock = await tryAcquireWriterLock(dbDir, "probe-after-debug");
    expect(afterLock).not.toBeNull();
    await afterLock?.release();
  }, 30_000);

  it("propagates closeLocalDb() EPERM and gates process.exit() in both `node run` and `validate` (A1R7-7)", async () => {
    const localDbMod = await import("@nodetool-ai/cli-local/local-db");
    vi.spyOn(localDbMod, "setupLocalDb").mockResolvedValue(undefined);
    const eperm = Object.assign(new Error("operation not permitted"), { code: "EPERM" });
    const closeSpy = vi.spyOn(localDbMod, "closeLocalDb").mockRejectedValue(eperm);
    const exitSpy = vi
      .spyOn(process, "exit")
      .mockImplementation((() => undefined) as never);
    vi.spyOn(console, "log").mockImplementation(() => undefined);

    // 1. `node run` must NOT swallow EPERM or call process.exit()
    mockRunSingleNode.mockResolvedValueOnce({
      ok: true,
      title: "Join",
      durationMs: 1,
      chunks: []
    });
    const { registerNodeCommands } = await import("../src/commands/node.js");
    const nodeProgram = new Command();
    nodeProgram.exitOverride();
    registerNodeCommands(nodeProgram);
    await expect(
      nodeProgram.parseAsync(["node", "nodetool", "node", "run", "nodetool.text.Join", "--props", "{}"])
    ).rejects.toThrow(/operation not permitted/i);
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(exitSpy).not.toHaveBeenCalled();

    // 2. `validate` (with DB lookup) must NOT swallow EPERM or call process.exit()
    closeSpy.mockClear();
    const validateExecMod = await import("@nodetool-ai/cli-execution/validate/index");
    vi.spyOn(validateExecMod, "runValidate").mockImplementationOnce(async (ref, hooks) => {
      await hooks?.loadFromDb?.(ref);
      return {
        target: { kind: "db", ref },
        report: {
          ok: true,
          issues: [],
          counts: { errors: 0, warnings: 0, info: 0 }
        }
      } as Awaited<ReturnType<typeof validateExecMod.runValidate>>;
    });
    const modelsMod = await import("@nodetool-ai/models");
    vi.spyOn(modelsMod.Workflow, "get").mockResolvedValueOnce(null);

    const { registerValidateCommand } = await import("../src/commands/validate.js");
    const validateProgram = new Command();
    validateProgram.exitOverride();
    registerValidateCommand(validateProgram);
    await expect(
      validateProgram.parseAsync(["node", "nodetool", "validate", "wf-db-id"])
    ).rejects.toThrow(/operation not permitted/i);
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(exitSpy).not.toHaveBeenCalled();

    // 3. When closeLocalDb() succeeds, process.exit(0) IS called strictly AFTER cleanup
    const order: string[] = [];
    closeSpy.mockReset();
    closeSpy.mockImplementation(async () => {
      order.push("closeLocalDb");
    });
    exitSpy.mockImplementation(((code?: number) => {
      order.push(`exit:${code}`);
    }) as never);
    vi.spyOn(validateExecMod, "runValidate").mockImplementationOnce(async (ref, hooks) => {
      await hooks?.loadFromDb?.(ref);
      return {
        target: { kind: "db", ref },
        report: {
          ok: true,
          issues: [],
          counts: { errors: 0, warnings: 0, info: 0 }
        }
      } as Awaited<ReturnType<typeof validateExecMod.runValidate>>;
    });
    vi.spyOn(modelsMod.Workflow, "get").mockResolvedValueOnce(null);

    await validateProgram.parseAsync(["node", "nodetool", "validate", "wf-db-id"]);
    expect(order).toEqual(["closeLocalDb", "exit:0"]);
  });
});
