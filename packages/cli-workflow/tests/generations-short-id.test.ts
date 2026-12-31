import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeLocalDb, setupLocalDb } from "@nodetool-ai/cli-local/local-db";
import { Prediction } from "@nodetool-ai/models";

const { mockReconcileGeneration } = vi.hoisted(() => ({
  mockReconcileGeneration: vi.fn()
}));

vi.mock("@nodetool-ai/execution", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@nodetool-ai/execution")>();
  return {
    ...actual,
    reconcileGeneration: mockReconcileGeneration
  };
});

describe("generations get|await|cancel|reconcile short ID resolution", () => {
  let tempDir: string;
  const savedEnv: Record<string, string | undefined> = {};

  function setEnv(key: string, value: string | undefined): void {
    if (!(key in savedEnv)) savedEnv[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }

  // Each test migrates a fresh SQLite database before running the command.
  beforeEach(async () => {
    tempDir = realpathSync(mkdtempSync(join(tmpdir(), "cli-workflow-gen-short-id-")));
    const dbDir = join(tempDir, "db");
    mkdirSync(dbDir, { recursive: true });
    setEnv("DB_PATH", join(dbDir, "generations.sqlite3"));
    setEnv("DATABASE_URL", undefined);
    setEnv("NODETOOL_DAEMON", "0");
    await setupLocalDb({ unlockSecrets: false });
  }, 30_000);

  afterEach(async () => {
    vi.restoreAllMocks();
    mockReconcileGeneration.mockReset();
    await closeLocalDb().catch(() => undefined);
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
      delete savedEnv[k];
    }
    rmSync(tempDir, { recursive: true, force: true });
  });

  async function invokeGenerations(args: string[]): Promise<{
    exitCode: number | undefined;
    stdout: string[];
    stderr: string[];
  }> {
    const { registerGenerationsCommands } = await import("../src/commands/generations.js");
    const stdout: string[] = [];
    const stderr: string[] = [];
    let exitCode: number | undefined;
    const exitSentinel = new Error("PROCESS_EXIT");

    vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      if (exitCode === undefined) exitCode = code;
      throw exitSentinel;
    }) as never);
    vi.spyOn(console, "log").mockImplementation((...parts: unknown[]) => {
      stdout.push(parts.map(String).join(" "));
    });
    vi.spyOn(console, "error").mockImplementation((...parts: unknown[]) => {
      stderr.push(parts.map(String).join(" "));
    });

    const program = new Command();
    program.exitOverride();
    registerGenerationsCommands(program);
    try {
      await program.parseAsync(["node", "nodetool", "generations", ...args]);
    } catch (err) {
      if (err !== exitSentinel) throw err;
    }
    return { exitCode, stdout, stderr };
  }

  it("resolves unique 12-character short IDs across get, await, cancel, and reconcile", async () => {
    const doneId = "aaaa1111bbbb00000000000000000001";
    const legacyRunningId = "bbbb2222cccc00000000000000000002";
    const durableRunningId = "cccc3333dddd00000000000000000003";

    await Prediction.create<Prediction>({
      id: doneId,
      user_id: "1",
      provider: "fal_ai",
      model: "flux",
      status: "completed"
    });
    await Prediction.create<Prediction>({
      id: legacyRunningId,
      user_id: "1",
      provider: "fal_ai",
      model: "flux",
      status: "running",
      lifecycle_owner: "legacy"
    });
    await Prediction.create<Prediction>({
      id: durableRunningId,
      user_id: "1",
      provider: "fal_ai",
      model: "flux",
      status: "running",
      lifecycle_owner: "durable"
    });

    // get
    const got = await invokeGenerations(["get", doneId.slice(0, 12), "--json"]);
    expect(got.exitCode).toBeUndefined();
    expect(JSON.parse(got.stdout.join("\n"))).toMatchObject({
      generation_id: doneId,
      status: "completed"
    });

    // await
    const awaited = await invokeGenerations([
      "await",
      doneId.slice(0, 12),
      "--timeout",
      "1",
      "--json"
    ]);
    expect(awaited.exitCode).toBe(0);
    expect(JSON.parse(awaited.stdout.join("\n"))).toMatchObject({
      generation_id: doneId,
      status: "completed"
    });

    // cancel (legacy)
    const legacyCancelled = await invokeGenerations([
      "cancel",
      legacyRunningId.slice(0, 12),
      "--json"
    ]);
    expect(legacyCancelled.exitCode).toBe(0);
    expect(JSON.parse(legacyCancelled.stdout.join("\n"))).toEqual({
      generation_id: legacyRunningId,
      cancelled: true,
      cancellation_requested: false
    });
    expect((await Prediction.findForUser("1", legacyRunningId))?.status).toBe("cancelled");

    // cancel (durable)
    const durableCancelled = await invokeGenerations([
      "cancel",
      durableRunningId.slice(0, 12),
      "--json"
    ]);
    expect(durableCancelled.exitCode).toBe(0);
    expect(JSON.parse(durableCancelled.stdout.join("\n"))).toEqual({
      generation_id: durableRunningId,
      cancelled: false,
      cancellation_requested: true
    });
    expect((await Prediction.findForUser("1", durableRunningId))?.cancel_requested_at).not.toBeNull();

    // reconcile
    mockReconcileGeneration.mockResolvedValueOnce({
      found: true,
      reconciled: true,
      before: null,
      after: 0.05
    });
    const reconciled = await invokeGenerations([
      "reconcile",
      doneId.slice(0, 12),
      "--json"
    ]);
    expect(reconciled.exitCode).toBe(0);
    expect(mockReconcileGeneration).toHaveBeenCalledWith(
      doneId,
      "1",
      expect.any(Function)
    );
    expect(JSON.parse(reconciled.stdout.join("\n"))).toMatchObject({
      generation_id: doneId,
      reconciled: true,
      after: 0.05
    });
  });

  it("polls with the resolved full ID in generations await when a short ID settles mid-wait", async () => {
    const settlingId = "eeee5555ffff00000000000000000004";
    const row = await Prediction.create<Prediction>({
      id: settlingId,
      user_id: "1",
      provider: "fal_ai",
      model: "flux",
      status: "running",
      lifecycle_owner: "legacy"
    });

    const timer = setTimeout(() => {
      row.status = "completed";
      void row.save();
    }, 50);

    try {
      const awaited = await invokeGenerations([
        "await",
        settlingId.slice(0, 12),
        "--timeout",
        "10",
        "--json"
      ]);
      expect(awaited.exitCode).toBe(0);
      expect(JSON.parse(awaited.stdout.join("\n"))).toMatchObject({
        generation_id: settlingId,
        status: "completed"
      });
    } finally {
      clearTimeout(timer);
    }
  });

  it("fails with an ambiguity error when a 12-character short ID matches multiple rows", async () => {
    const sharedPrefix = "dddd4444eeee";
    const firstId = `${sharedPrefix}00000000000000000001`;
    const secondId = `${sharedPrefix}00000000000000000002`;

    await Prediction.create<Prediction>({
      id: firstId,
      user_id: "1",
      provider: "fal_ai",
      model: "flux",
      status: "running"
    });
    await Prediction.create<Prediction>({
      id: secondId,
      user_id: "1",
      provider: "fal_ai",
      model: "flux",
      status: "running"
    });

    for (const args of [
      ["get", sharedPrefix],
      ["await", sharedPrefix, "--timeout", "1"],
      ["cancel", sharedPrefix],
      ["reconcile", sharedPrefix]
    ]) {
      const result = await invokeGenerations(args);
      expect(result.exitCode).toBe(1);
      expect(result.stderr.join("\n")).toMatch(/ambiguous/i);
    }

    expect(mockReconcileGeneration).not.toHaveBeenCalled();
    expect((await Prediction.findForUser("1", firstId))?.status).toBe("running");
    expect((await Prediction.findForUser("1", secondId))?.status).toBe("running");
  });
});
