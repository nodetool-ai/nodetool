/**
 * Single-writer ownership tests for `workflows import-bundle`.
 */
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  WriterLockBusyError,
  tryAcquireWriterLock,
  type WriterLockHandle
} from "@nodetool-ai/config/writer-lock";
import { closeDb, getRawDb, initMigratedDb } from "@nodetool-ai/models";
import { setupLocalDb } from "@nodetool-ai/cli-local/local-db";
import { packWorkflowBundle } from "@nodetool-ai/workflow-services";
import { runImportWorkflowBundle } from "../src/commands/import-bundle.js";
import { createProgram } from "../src/index.js";

async function makeTestBundle(dir: string, name = "Bundled Flow"): Promise<string> {
  const { bytes } = await packWorkflowBundle({
    workflow: {
      name,
      description: "Bundle test",
      tags: ["test"],
      graph: { nodes: [], edges: [] },
      run_mode: "workflow"
    },
    resolveAsset: async () => null
  });
  const bundlePath = join(dir, "sample.nodetool");
  writeFileSync(bundlePath, bytes);
  return bundlePath;
}

describe("workflows import-bundle single-writer ownership", () => {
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
    await closeDb().catch(() => undefined);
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

  it("fails immediately with a clear error while another app/server holds writer.lock, then succeeds once released", async () => {
    tempDir = realpathSync(mkdtempSync(join(tmpdir(), "cli-import-bundle-offline-")));
    const dbDir = join(tempDir, "db");
    const assetsDir = join(tempDir, "assets");
    mkdirSync(dbDir, { recursive: true });
    mkdirSync(assetsDir, { recursive: true });
    const dbPath = join(dbDir, "nodetool.sqlite3");
    const bundlePath = await makeTestBundle(tempDir, "Offline Flow");

    // Hold writer.lock externally (simulating another running app or server)
    heldLock = await tryAcquireWriterLock(dbDir, {
      instanceId: "server-1",
      appName: "nodetool-server"
    });
    expect(heldLock).not.toBeNull();

    setEnv("DB_PATH", dbPath);
    setEnv("DATABASE_URL", undefined);
    setEnv("ASSET_FOLDER", assetsDir);

    const stdout: string[] = [];
    const stderr: string[] = [];
    vi.spyOn(console, "log").mockImplementation((msg) => stdout.push(String(msg)));
    vi.spyOn(console, "error").mockImplementation((msg) => stderr.push(String(msg)));
    vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error(`process.exit(${code})`);
    }) as never);

    const startedAt = Date.now();
    const program1 = await createProgram();
    await expect(
      program1.parseAsync([
        "node",
        "nodetool",
        "workflows",
        "import-bundle",
        bundlePath,
        "--json"
      ])
    ).rejects.toThrow(/process\.exit\(1\)/);
    expect(Date.now() - startedAt).toBeLessThan(3_000);
    expect(existsSync(dbPath)).toBe(false);
    expect(stdout.concat(stderr).join("\n")).toContain(
      `Database is already open in another app (nodetool-server, PID ${process.pid}). Close the other app and try again.`
    );

    // Release writer.lock -> offline import-bundle acquires writer.lock, writes, closes SQLite, and releases writer.lock
    await heldLock!.release();
    heldLock = null;
    stdout.length = 0;
    stderr.length = 0;

    const program2 = await createProgram();
    await program2.parseAsync([
      "node",
      "nodetool",
      "workflows",
      "import-bundle",
      bundlePath,
      "--json"
    ]);
    expect(existsSync(dbPath)).toBe(true);
    const created = JSON.parse(stdout.join("\n")) as { id: string; name: string }[];
    expect(created).toHaveLength(1);
    expect(created[0]?.name).toBe("Offline Flow");

    // Verify writer.lock was cleanly released after import-bundle finished
    const afterLock = await tryAcquireWriterLock(dbDir, "after-check");
    expect(afterLock).not.toBeNull();
    await afterLock?.release();
  });

  it("does not close an incumbent in-process DB connection when lock acquisition fails (A1-25)", async () => {
    tempDir = realpathSync(mkdtempSync(join(tmpdir(), "cli-import-bundle-incumbent-db-")));
    const dbDir = join(tempDir, "db");
    const assetsDir = join(tempDir, "assets");
    mkdirSync(dbDir, { recursive: true });
    mkdirSync(assetsDir, { recursive: true });
    const dbPath = join(dbDir, "nodetool.sqlite3");
    const bundlePath = await makeTestBundle(tempDir, "Blocked Flow");

    // Simulate an incumbent in-process server holding writer.lock AND an open DB connection
    heldLock = await tryAcquireWriterLock(dbDir, {
      instanceId: "in-process-server",
      appName: "nodetool-server"
    });
    expect(heldLock).not.toBeNull();
    await initMigratedDb(dbPath);
    const incumbentRawDb = getRawDb();

    setEnv("DB_PATH", dbPath);
    setEnv("DATABASE_URL", undefined);
    setEnv("ASSET_FOLDER", assetsDir);

    await expect(
      runImportWorkflowBundle(bundlePath, () => setupLocalDb())
    ).rejects.toBeInstanceOf(WriterLockBusyError);

    // Incumbent's in-process SQLite connection must still be open and usable!
    expect(getRawDb()).toBe(incumbentRawDb);
    expect(incumbentRawDb.isOpen).toBe(true);
    expect(await tryAcquireWriterLock(dbDir, "still-held-check")).toBeNull();
  });
});
