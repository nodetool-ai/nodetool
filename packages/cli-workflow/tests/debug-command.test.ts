/**
 * Tests for the `nodetool debug` command registration (src/commands/debug.ts).
 *
 * Verifies the command + its options are wired up. Heavy dependencies are only
 * imported lazily inside the action, so registration is testable without them.
 */
import { describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { registerDebugCommands } from "../src/commands/debug.js";

function debugCommand() {
  const program = new Command();
  registerDebugCommands(program);
  const cmd = program.commands.find((c) => c.name() === "debug");
  if (!cmd) throw new Error("debug command not registered");
  return cmd;
}

describe("registerDebugCommands", () => {
  it("registers the debug command", () => {
    expect(debugCommand().description()).toMatch(/end-to-end/i);
  });

  it("exposes the surface, opt-in cost, params, out, timeout and json options", () => {
    const flags = debugCommand()
      .options.map((o) => o.long)
      .filter(Boolean);
    expect(flags).toEqual(
      expect.arrayContaining([
        "--no-server",
        "--browser",
        "--trace",
        "--stages",
        "--params",
        "--out",
        "--timeout",
        "--json"
      ])
    );
  });

  it("defaults the expensive surfaces (browser/trace/stages) off", () => {
    const opts = debugCommand().opts<{ browser?: boolean; trace?: boolean; stages?: boolean }>();
    expect(opts.browser).toBeUndefined();
    expect(opts.trace).toBeUndefined();
    expect(opts.stages).toBeUndefined();
  });

  it("defaults server on and browser off", () => {
    const cmd = debugCommand();
    // `--no-server` yields `server: true` by default in commander.
    const opts = cmd.opts<{ server?: boolean; browser?: boolean }>();
    expect(opts.server).toBe(true);
    expect(opts.browser).toBeUndefined();
  });

  it("takes a required workflow argument", () => {
    const args = debugCommand().registeredArguments.map((a) => a.name());
    expect(args).toContain("workflow_id_or_file");
  });

  it("waits for an active watch run() to settle before calling closeLocalDb() on stop (A1R6-15)", async () => {
    vi.resetModules();
    const events: string[] = [];
    let resolveSecondRun!: () => void;
    let secondRunStartedResolve!: () => void;
    const secondRunStarted = new Promise<void>((res) => {
      secondRunStartedResolve = res;
    });
    let runCall = 0;

    const fakeReport = {
      verdict: { ok: true, headline: "Passed", issues: [] as string[] },
      bundleDir: null,
      server: null,
      browser: null
    };

    let watchOnChange: (() => void) | null = null;
    const dir = mkdtempSync(join(tmpdir(), "nodetool-debug-watch-"));
    const wfPath = join(dir, "wf.json");
    writeFileSync(wfPath, JSON.stringify({ nodes: [], edges: [] }));

    vi.doMock("@nodetool-ai/cli-local/local-db", () => ({
      setupLocalDb: vi.fn(async () => {
        events.push("setupLocalDb");
      }),
      closeLocalDb: vi.fn(async () => {
        events.push("closeLocalDb");
      })
    }));
    vi.doMock("@nodetool-ai/models", () => ({
      Workflow: { get: vi.fn(async () => null) }
    }));
    vi.doMock("@nodetool-ai/security", () => ({
      initMasterKey: vi.fn(async () => undefined)
    }));
    vi.doMock("@nodetool-ai/cli-execution/debug/index", async () => {
      const { runWatchLoop } = await import("@nodetool-ai/cli-execution/debug/watch");
      return {
        runDebug: vi.fn(async () => {
          runCall += 1;
          events.push(`run:${runCall}:start`);
          if (runCall === 2) {
            secondRunStartedResolve();
            await new Promise<void>((res) => {
              resolveSecondRun = res;
            });
          }
          events.push(`run:${runCall}:end`);
          return fakeReport;
        }),
        snapshotDebugReport: () => ({
          ok: true,
          status: "completed",
          issues: [],
          tokens: null,
          cost: null
        }),
        runWatchLoop: (opts: Parameters<typeof runWatchLoop>[0]) =>
          runWatchLoop({
            ...opts,
            debounceMs: 5,
            watchFile: (_file, onChange) => {
              watchOnChange = onChange;
              return { close: () => events.push("watcher.close") };
            }
          })
      };
    });

    const exitSpy = vi
      .spyOn(process, "exit")
      .mockImplementation((() => undefined) as never);
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    try {
      const { registerDebugCommands: registerFresh } = await import("../src/commands/debug.js");
      const program = new Command();
      registerFresh(program);
      const parsePromise = program.parseAsync(["node", "nodetool", "debug", wfPath, "--watch"]);

      // Wait until watch watcher is registered
      for (let i = 0; i < 50 && !watchOnChange; i++) {
        await new Promise((r) => setTimeout(r, 10));
      }
      expect(watchOnChange).not.toBeNull();

      // Trigger a rerun and wait for it to be actively in flight
      watchOnChange!();
      await secondRunStarted;

      // Queue another change and emit SIGINT while run #2 is still in flight
      watchOnChange!();
      process.emit("SIGINT");
      await new Promise((r) => setTimeout(r, 25));

      // closeLocalDb MUST NOT have been called yet while run #2 is active
      expect(events).not.toContain("closeLocalDb");

      // Finish run #2 -> watch loop resolves -> closeLocalDb runs -> exit(0)
      resolveSecondRun();
      await parsePromise;

      expect(runCall).toBe(2);
      expect(events).toEqual([
        "setupLocalDb",
        "run:1:start",
        "run:1:end",
        "run:2:start",
        "watcher.close",
        "run:2:end",
        "closeLocalDb"
      ]);
      expect(exitSpy).toHaveBeenCalledWith(0);
    } finally {
      exitSpy.mockRestore();
      logSpy.mockRestore();
      errSpy.mockRestore();
      vi.doUnmock("@nodetool-ai/cli-local/local-db");
      vi.doUnmock("@nodetool-ai/models");
      vi.doUnmock("@nodetool-ai/security");
      vi.doUnmock("@nodetool-ai/cli-execution/debug/index");
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("runs closeLocalDb and blocks process.exit when setupLocalDb fails and helper release rejects with EPERM (A1R7-6)", async () => {
    vi.resetModules();
    const closeLocalDbMock = vi.fn(async () => {
      throw Object.assign(new Error("operation not permitted"), { code: "EPERM" });
    });
    const setupErr = new AggregateError(
      [
        new Error("migration failed"),
        Object.assign(new Error("operation not permitted"), { code: "EPERM" })
      ],
      "migration failed; additionally failed to release writer.lock: operation not permitted"
    );

    vi.doMock("@nodetool-ai/cli-local/local-db", () => ({
      setupLocalDb: vi.fn(async () => {
        throw setupErr;
      }),
      closeLocalDb: closeLocalDbMock
    }));
    vi.doMock("@nodetool-ai/models", () => ({
      Workflow: { get: vi.fn(async () => null) }
    }));
    vi.doMock("@nodetool-ai/security", () => ({
      initMasterKey: vi.fn(async () => undefined)
    }));
    vi.doMock("@nodetool-ai/cli-execution/debug/index", () => ({
      runDebug: vi.fn(),
      runWatchLoop: vi.fn(),
      snapshotDebugReport: vi.fn()
    }));

    const exitSpy = vi
      .spyOn(process, "exit")
      .mockImplementation((() => undefined) as never);
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    try {
      const { registerDebugCommands: registerFresh } = await import("../src/commands/debug.js");
      const program = new Command();
      registerFresh(program);

      await expect(
        program.parseAsync(["node", "nodetool", "debug", "wf.json"])
      ).rejects.toThrow(/operation not permitted/i);
      expect(closeLocalDbMock).toHaveBeenCalledTimes(1);
      expect(exitSpy).not.toHaveBeenCalled();
    } finally {
      exitSpy.mockRestore();
      errSpy.mockRestore();
      vi.doUnmock("@nodetool-ai/cli-local/local-db");
      vi.doUnmock("@nodetool-ai/models");
      vi.doUnmock("@nodetool-ai/security");
      vi.doUnmock("@nodetool-ai/cli-execution/debug/index");
    }
  });

  it("keeps SIGINT handler installed through watch drain AND closeLocalDb() on double Ctrl-C (A1R7-16)", async () => {
    vi.resetModules();
    let resolveSecondRun!: () => void;
    let secondRunStartedResolve!: () => void;
    const secondRunStarted = new Promise<void>((res) => {
      secondRunStartedResolve = res;
    });
    let resolveCloseDb!: () => void;
    let closeDbStartedResolve!: () => void;
    const closeDbStarted = new Promise<void>((res) => {
      closeDbStartedResolve = res;
    });
    let runCall = 0;

    const fakeReport = {
      verdict: { ok: true, headline: "Passed", issues: [] as string[] },
      bundleDir: null,
      server: null,
      browser: null
    };

    let watchOnChange: (() => void) | null = null;
    const dir = mkdtempSync(join(tmpdir(), "nodetool-debug-double-sigint-"));
    const wfPath = join(dir, "wf.json");
    writeFileSync(wfPath, JSON.stringify({ nodes: [], edges: [] }));

    vi.doMock("@nodetool-ai/cli-local/local-db", () => ({
      setupLocalDb: vi.fn(async () => undefined),
      closeLocalDb: vi.fn(async () => {
        closeDbStartedResolve();
        await new Promise<void>((res) => {
          resolveCloseDb = res;
        });
      })
    }));
    vi.doMock("@nodetool-ai/models", () => ({
      Workflow: { get: vi.fn(async () => null) }
    }));
    vi.doMock("@nodetool-ai/security", () => ({
      initMasterKey: vi.fn(async () => undefined)
    }));
    vi.doMock("@nodetool-ai/cli-execution/debug/index", async () => {
      const { runWatchLoop } = await import("@nodetool-ai/cli-execution/debug/watch");
      return {
        runDebug: vi.fn(async () => {
          runCall += 1;
          if (runCall === 2) {
            secondRunStartedResolve();
            await new Promise<void>((res) => {
              resolveSecondRun = res;
            });
          }
          return fakeReport;
        }),
        snapshotDebugReport: () => ({
          ok: true,
          status: "completed",
          issues: [],
          tokens: null,
          cost: null
        }),
        runWatchLoop: (opts: Parameters<typeof runWatchLoop>[0]) =>
          runWatchLoop({
            ...opts,
            debounceMs: 5,
            watchFile: (_file, onChange) => {
              watchOnChange = onChange;
              return { close: () => undefined };
            }
          })
      };
    });

    const exitSpy = vi
      .spyOn(process, "exit")
      .mockImplementation((() => undefined) as never);
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const baselineListeners = process.listenerCount("SIGINT");

    try {
      const { registerDebugCommands: registerFresh } = await import("../src/commands/debug.js");
      const program = new Command();
      registerFresh(program);
      const parsePromise = program.parseAsync(["node", "nodetool", "debug", wfPath, "--watch"]);

      for (let i = 0; i < 50 && !watchOnChange; i++) {
        await new Promise((r) => setTimeout(r, 10));
      }
      expect(process.listenerCount("SIGINT")).toBe(baselineListeners + 1);

      watchOnChange!();
      await secondRunStarted;

      // Emit first and second SIGINT while active run #2 is draining
      process.emit("SIGINT");
      await new Promise((r) => setTimeout(r, 15));
      expect(process.listenerCount("SIGINT")).toBe(baselineListeners + 1);
      process.emit("SIGINT");
      await new Promise((r) => setTimeout(r, 15));
      expect(process.listenerCount("SIGINT")).toBe(baselineListeners + 1);

      // Finish active run #2 -> enters finally { closeLocalDb() }
      resolveSecondRun();
      await closeDbStarted;

      // SIGINT handler MUST STILL remain installed while closeLocalDb() is running!
      expect(process.listenerCount("SIGINT")).toBe(baselineListeners + 1);
      process.emit("SIGINT");
      expect(exitSpy).not.toHaveBeenCalled();

      // Finish closeLocalDb() -> SIGINT handler removed, then exit(0)
      resolveCloseDb();
      await parsePromise;

      expect(process.listenerCount("SIGINT")).toBe(baselineListeners);
      expect(exitSpy).toHaveBeenCalledWith(0);
    } finally {
      exitSpy.mockRestore();
      logSpy.mockRestore();
      errSpy.mockRestore();
      vi.doUnmock("@nodetool-ai/cli-local/local-db");
      vi.doUnmock("@nodetool-ai/models");
      vi.doUnmock("@nodetool-ai/security");
      vi.doUnmock("@nodetool-ai/cli-execution/debug/index");
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("installs SIGINT protection before the initial watch run and retains it across closeLocalDb() EPERM retries until release succeeds (A1R8-11)", async () => {
    vi.resetModules();
    const baselineListeners = process.listenerCount("SIGINT");
    let listenerCountDuringInitialRun = -1;
    let blockRelease = true;
    let closeCalls = 0;

    const fakeReport = {
      verdict: { ok: true, headline: "Passed", issues: [] as string[] },
      bundleDir: null,
      server: null,
      browser: null
    };

    const dir = mkdtempSync(join(tmpdir(), "nodetool-debug-a1r8-11-"));
    const wfPath = join(dir, "wf.json");
    writeFileSync(wfPath, JSON.stringify({ nodes: [], edges: [] }));

    vi.doMock("@nodetool-ai/cli-local/local-db", () => ({
      setupLocalDb: vi.fn(async () => undefined),
      closeLocalDb: vi.fn(async () => {
        closeCalls += 1;
        if (blockRelease) {
          throw Object.assign(new Error("operation not permitted"), { code: "EPERM" });
        }
      })
    }));
    vi.doMock("@nodetool-ai/models", () => ({
      Workflow: { get: vi.fn(async () => null) }
    }));
    vi.doMock("@nodetool-ai/security", () => ({
      initMasterKey: vi.fn(async () => undefined)
    }));
    vi.doMock("@nodetool-ai/cli-execution/debug/index", async () => {
      const { runWatchLoop } = await import("@nodetool-ai/cli-execution/debug/watch");
      return {
        runDebug: vi.fn(async () => {
          listenerCountDuringInitialRun = process.listenerCount("SIGINT");
          return fakeReport;
        }),
        snapshotDebugReport: () => ({
          ok: true,
          status: "completed",
          issues: [],
          tokens: null,
          cost: null
        }),
        runWatchLoop: (opts: Parameters<typeof runWatchLoop>[0]) =>
          runWatchLoop({
            ...opts,
            debounceMs: 5,
            watchFile: () => ({ close: () => undefined })
          })
      };
    });

    const exitSpy = vi
      .spyOn(process, "exit")
      .mockImplementation((() => undefined) as never);
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    try {
      const { registerDebugCommands: registerFresh } = await import("../src/commands/debug.js");
      const program = new Command();
      registerFresh(program);
      const parsePromise = program.parseAsync(["node", "nodetool", "debug", wfPath, "--watch"]);

      await vi.waitFor(() => expect(listenerCountDuringInitialRun).toBe(baselineListeners + 1));

      // First SIGINT stops watch loop -> enters finally -> closeLocalDb rejects with EPERM
      process.emit("SIGINT");
      await expect(parsePromise).rejects.toThrow(/operation not permitted/i);
      expect(closeCalls).toBe(1);
      expect(exitSpy).not.toHaveBeenCalled();

      // SIGINT handler MUST remain installed after failed closeLocalDb()!
      expect(process.listenerCount("SIGINT")).toBe(baselineListeners + 1);

      // Second SIGINT while still blocked retries closeLocalDb() and STILL keeps handler installed
      process.emit("SIGINT");
      await vi.waitFor(() => expect(closeCalls).toBe(2));
      await new Promise((r) => setTimeout(r, 10));
      expect(process.listenerCount("SIGINT")).toBe(baselineListeners + 1);

      // Unblock release -> next SIGINT retry succeeds and removes SIGINT handler cleanly
      blockRelease = false;
      process.emit("SIGINT");
      await vi.waitFor(() => expect(closeCalls).toBe(3));
      await vi.waitFor(() => expect(process.listenerCount("SIGINT")).toBe(baselineListeners));
    } finally {
      // Defensive cleanup in case of assertion failure
      blockRelease = false;
      if (process.listenerCount("SIGINT") > baselineListeners) {
        process.emit("SIGINT");
        await new Promise((r) => setTimeout(r, 20));
      }
      exitSpy.mockRestore();
      logSpy.mockRestore();
      errSpy.mockRestore();
      vi.doUnmock("@nodetool-ai/cli-local/local-db");
      vi.doUnmock("@nodetool-ai/models");
      vi.doUnmock("@nodetool-ai/security");
      vi.doUnmock("@nodetool-ai/cli-execution/debug/index");
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
