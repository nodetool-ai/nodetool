/**
 * End-to-end single-writer lock & server.instance.json contract test for
 * the production Node server (`startServer`).
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { createHmac } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from "node:fs";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let onWriterLockAcquired: ((handle: { lockPath: string; helperPid?: number; isLost: boolean; release: () => Promise<void> }) => void) | null = null;
let tryAcquireWriterLockHook:
  | ((
      actual: typeof import("@nodetool-ai/config/writer-lock").tryAcquireWriterLockDetailed,
      ...args: Parameters<typeof import("@nodetool-ai/config/writer-lock").tryAcquireWriterLockDetailed>
    ) => ReturnType<typeof import("@nodetool-ai/config/writer-lock").tryAcquireWriterLockDetailed>)
  | null = null;
let wrapAcquiredLockHandle:
  | ((handle: import("@nodetool-ai/config/writer-lock").WriterLockHandle) => import("@nodetool-ai/config/writer-lock").WriterLockHandle)
  | null = null;
let startupMigrationHook:
  | ((
      actual: typeof import("../src/lib/startup-migration.js").runStartupSqliteMigration,
      dbPath: string,
      options: import("../src/lib/startup-migration.js").StartupSqliteMigrationOptions
    ) => Promise<string[]>)
  | null = null;
let closeDbHook:
  | ((actual: () => Promise<void>) => Promise<void>)
  | null = null;
let initPostgresDbHook:
  | ((actual: (url: string) => Promise<void>, url: string) => Promise<void>)
  | null = null;
let initMasterKeyHook:
  | ((actual: () => Promise<void>) => Promise<void>)
  | null = null;
let startGenerationReconcileWorkerHook:
  | ((
      actual: typeof import("@nodetool-ai/runtime").startGenerationReconcileWorker,
      ...args: Parameters<typeof import("@nodetool-ai/runtime").startGenerationReconcileWorker>
    ) => ReturnType<typeof import("@nodetool-ai/runtime").startGenerationReconcileWorker>)
  | null = null;
let startJobCancelPollerHook:
  | ((
      actual: typeof import("../src/job-control.js").startJobCancelPoller
    ) => ReturnType<typeof import("../src/job-control.js").startJobCancelPoller>)
  | null = null;
let runSeedsHook:
  | ((actual: () => Promise<void>) => Promise<void>)
  | null = null;
let getSettingHook:
  | ((
      actual: typeof import("../src/settings-registry.js").getSetting,
      key: string,
      userId?: string
    ) => Promise<string | undefined>)
  | null = null;
let superviseSearchIndexerHook:
  | ((
      actual: typeof import("../src/search-indexer.js").superviseSearchIndexer,
      options?: import("../src/search-indexer.js").SuperviseSearchIndexerOptions
    ) => import("../src/search-indexer.js").SearchIndexerSupervisor)
  | null = null;
let openResourceChangeChannelHook:
  | ((
      actual: typeof import("@nodetool-ai/models").openResourceChangeChannelWithFallback,
      ...args: Parameters<typeof import("@nodetool-ai/models").openResourceChangeChannelWithFallback>
    ) => ReturnType<typeof import("@nodetool-ai/models").openResourceChangeChannelWithFallback>)
  | null = null;
let startResourceChangeFeedsHook:
  | ((actual: typeof import("../src/lib/resource-change-bus.js").startResourceChangeFeeds) => void)
  | null = null;
let startTriggerServicesHook:
  | ((
      actual: typeof import("../src/triggers/boot.js").startTriggerServices,
      ...args: Parameters<typeof import("../src/triggers/boot.js").startTriggerServices>
    ) => ReturnType<typeof import("../src/triggers/boot.js").startTriggerServices>)
  | null = null;

vi.mock("@nodetool-ai/config/writer-lock", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@nodetool-ai/config/writer-lock")>();
  return {
    ...actual,
    tryAcquireWriterLockDetailed: async (
      ...args: Parameters<typeof actual.tryAcquireWriterLockDetailed>
    ) => {
      const result = tryAcquireWriterLockHook
        ? await tryAcquireWriterLockHook(actual.tryAcquireWriterLockDetailed, ...args)
        : await actual.tryAcquireWriterLockDetailed(...args);
      if (result.status === "locked") {
        const handle = wrapAcquiredLockHandle
          ? wrapAcquiredLockHandle(result.handle)
          : result.handle;
        onWriterLockAcquired?.(handle);
        return { ...result, handle };
      }
      return result;
    }
  };
});

vi.mock("@nodetool-ai/models", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@nodetool-ai/models")>();
  return {
    ...actual,
    closeDb: () =>
      closeDbHook
        ? closeDbHook(actual.closeDb)
        : actual.closeDb(),
    initPostgresDb: (url: string) =>
      initPostgresDbHook
        ? initPostgresDbHook(actual.initPostgresDb, url)
        : actual.initPostgresDb(url),
    openResourceChangeChannelWithFallback: (
      ...args: Parameters<typeof actual.openResourceChangeChannelWithFallback>
    ) =>
      openResourceChangeChannelHook
        ? openResourceChangeChannelHook(actual.openResourceChangeChannelWithFallback, ...args)
        : actual.openResourceChangeChannelWithFallback(...args),
    runSeeds: () =>
      runSeedsHook
        ? runSeedsHook(actual.runSeeds)
        : actual.runSeeds()
  };
});

vi.mock("@nodetool-ai/security", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@nodetool-ai/security")>();
  return {
    ...actual,
    initMasterKey: () =>
      initMasterKeyHook
        ? initMasterKeyHook(actual.initMasterKey)
        : actual.initMasterKey()
  };
});

vi.mock("@nodetool-ai/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@nodetool-ai/runtime")>();
  return {
    ...actual,
    startGenerationReconcileWorker: (
      ...args: Parameters<typeof actual.startGenerationReconcileWorker>
    ) =>
      startGenerationReconcileWorkerHook
        ? startGenerationReconcileWorkerHook(actual.startGenerationReconcileWorker, ...args)
        : actual.startGenerationReconcileWorker(...args)
  };
});

vi.mock("../src/job-control.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/job-control.js")>();
  return {
    ...actual,
    startJobCancelPoller: () =>
      startJobCancelPollerHook
        ? startJobCancelPollerHook(actual.startJobCancelPoller)
        : actual.startJobCancelPoller()
  };
});

vi.mock("../src/settings-registry.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/settings-registry.js")>();
  return {
    ...actual,
    getSetting: (key: string, userId?: string) =>
      getSettingHook
        ? getSettingHook(actual.getSetting, key, userId)
        : actual.getSetting(key, userId)
  };
});

vi.mock("../src/lib/startup-migration.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/startup-migration.js")>();
  return {
    ...actual,
    runStartupSqliteMigration: (
      dbPath: string,
      options: import("../src/lib/startup-migration.js").StartupSqliteMigrationOptions
    ) =>
      startupMigrationHook
        ? startupMigrationHook(actual.runStartupSqliteMigration, dbPath, options)
        : actual.runStartupSqliteMigration(dbPath, options)
  };
});

vi.mock("../src/search-indexer.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/search-indexer.js")>();
  return {
    ...actual,
    superviseSearchIndexer: (
      options?: import("../src/search-indexer.js").SuperviseSearchIndexerOptions
    ) =>
      superviseSearchIndexerHook
        ? superviseSearchIndexerHook(actual.superviseSearchIndexer, options)
        : actual.superviseSearchIndexer(options)
  };
});

vi.mock("../src/lib/resource-change-bus.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/resource-change-bus.js")>();
  return {
    ...actual,
    startResourceChangeFeeds: () =>
      startResourceChangeFeedsHook
        ? startResourceChangeFeedsHook(actual.startResourceChangeFeeds)
        : actual.startResourceChangeFeeds()
  };
});

vi.mock("../src/triggers/boot.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/triggers/boot.js")>();
  return {
    ...actual,
    startTriggerServices: (
      ...args: Parameters<typeof actual.startTriggerServices>
    ) =>
      startTriggerServicesHook
        ? startTriggerServicesHook(actual.startTriggerServices, ...args)
        : actual.startTriggerServices(...args)
  };
});

import {
  ReservedDbPathError,
  WRITER_LOCK_FILE,
  WriterLockBusyError,
  WriterLockRpcTimeoutError,
  discoveryAttemptTempPrefix,
  tryAcquireWriterLock
} from "@nodetool-ai/config/writer-lock";
import { findWriterLockBusySignal } from "@nodetool-ai/config/writer-lock-signal";
import {
  MIGRATION_LOCK_TABLE,
  MIGRATION_TRACKING_TABLE,
  SQLiteMigrationAdapter,
  getRawDb,
  openSqliteFile
} from "@nodetool-ai/models";
import {
  AbortableSQLiteMigrationAdapter,
  runStartupSqliteMigration
} from "../src/lib/startup-migration.js";
import {
  INSTANCE_NONCE_HEADER,
  INSTANCE_PROOF_HEADER
} from "../src/routes/health.js";
import {
  SERVER_INSTANCE_FILE,
  SERVER_INSTANCE_LOCK_FILE,
  createServerDiscoveryController
} from "../src/lib/server-instance.js";

const EMPTY_PACK_SOURCE = {
  register: () => undefined,
  setEnabled: () => undefined,
  unavailableReason: () => undefined,
  registerProviders: () => undefined
};

interface ExternalFlockHolder {
  pid: number;
  release(): Promise<void>;
  kill(): Promise<void>;
}

/**
 * Acquire a genuine OS BSD `flock(fd, LOCK_EX | LOCK_NB)` from a separate
 * process, matching C++ `native/documents/src/writer_lock.cpp`.
 */
async function spawnExternalFlock(
  lockPath: string,
  holderMeta?: Record<string, unknown>
): Promise<{ status: "locked"; holder: ExternalFlockHolder } | { status: "busy" }> {
  const script = `
    use strict;
    use warnings;
    use Fcntl qw(:DEFAULT :flock);
    my ($path, $meta) = @ARGV;
    sysopen(my $fh, $path, O_RDWR | O_CREAT, 0600) or die "open: $!";
    if (!flock($fh, LOCK_EX | LOCK_NB)) {
      print STDOUT "BUSY\\n";
      close($fh);
      exit 0;
    }
    if (defined $meta && length($meta) > 0) {
      truncate($fh, 0);
      sysseek($fh, 0, 0);
      syswrite($fh, $meta);
    }
    select((select(STDOUT), $| = 1)[0]);
    print STDOUT "LOCKED\\n";
    my $line = <STDIN>;
    truncate($fh, 0);
    flock($fh, LOCK_UN);
    close($fh);
    exit 0;
  `;

  const metaJson = holderMeta ? `${JSON.stringify(holderMeta)}\n` : "";

  return new Promise((resolve, reject) => {
    const child: ChildProcess = spawn("/usr/bin/perl", ["-e", script, lockPath, metaJson], {
      stdio: ["pipe", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    let settled = false;

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      fn();
    };

    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });

    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
      if (stdout.includes("LOCKED\n")) {
        finish(() =>
          resolve({
            status: "locked",
            holder: {
              pid: child.pid ?? 0,
              release: () =>
                new Promise<void>((res) => {
                  child.once("exit", () => res());
                  child.stdin?.end();
                }),
              kill: () =>
                new Promise<void>((res) => {
                  child.once("exit", () => res());
                  child.kill("SIGKILL");
                })
            }
          })
        );
      } else if (stdout.includes("BUSY\n")) {
        finish(() => resolve({ status: "busy" }));
      }
    });

    child.once("error", (err) => finish(() => reject(err)));
    child.once("exit", (code) => {
      finish(() =>
        reject(new Error(`flock helper exited prematurely (${code}): ${stderr || stdout}`))
      );
    });
  });
}

describe("production server single-writer lock", () => {
  let tempDir: string | null = null;
  let app: FastifyInstance | null = null;
  let holder: ExternalFlockHolder | null = null;
  const savedEnv: Record<string, string | undefined> = {};

  function setEnv(key: string, value: string | undefined): void {
    if (!(key in savedEnv)) {
      savedEnv[key] = process.env[key];
    }
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }

  beforeEach(() => {
    setEnv("NODETOOL_DAEMON", "0");
  });

  afterEach(async () => {
    onWriterLockAcquired = null;
    tryAcquireWriterLockHook = null;
    wrapAcquiredLockHandle = null;
    startupMigrationHook = null;
    closeDbHook = null;
    initPostgresDbHook = null;
    initMasterKeyHook = null;
    startGenerationReconcileWorkerHook = null;
    startJobCancelPollerHook = null;
    runSeedsHook = null;
    getSettingHook = null;
    superviseSearchIndexerHook = null;
    openResourceChangeChannelHook = null;
    startResourceChangeFeedsHook = null;
    startTriggerServicesHook = null;
    if (holder) {
      await holder.kill().catch(() => undefined);
      holder = null;
    }
    if (app) {
      await app.close().catch(() => undefined);
      app = null;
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

  it("fails immediately when another app holds writer.lock without touching SQLite or incumbent server.instance.json", async () => {
    tempDir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-server-busy-")));
    const customDbDir = join(tempDir, "custom-db");
    const xdgDir = join(tempDir, "xdg-data");
    const dbPath = join(customDbDir, "custom.sqlite3");
    const lockPath = join(customDbDir, "writer.lock");
    const instancePath = join(customDbDir, SERVER_INSTANCE_FILE);

    mkdirSync(customDbDir, { recursive: true });
    mkdirSync(xdgDir, { recursive: true });

    const external = await spawnExternalFlock(lockPath, {
      pid: 98765,
      appName: "nodetool-timeline",
      instanceId: "native-1"
    });
    expect(external.status).toBe("locked");
    if (external.status !== "locked") return;
    holder = external.holder;

    const incumbentPayload = JSON.stringify({
      secret: "a".repeat(64),
      schema_version: "20261209_000001",
      baseUrl: "http://127.0.0.1:1",
      port: 1,
      dbPath,
      instanceId: "incumbent-1"
    });
    writeFileSync(instancePath, incumbentPayload, { mode: 0o600 });

    setEnv("DB_PATH", dbPath);
    setEnv("DATABASE_URL", undefined);
    setEnv("XDG_DATA_HOME", xdgDir);
    setEnv("NODETOOL_ENV", "development");
    setEnv("NODETOOL_STORAGE_BACKEND", "file");
    setEnv("PORT", "0");
    setEnv("HOST", "127.0.0.1");
    setEnv("NODETOOL_DISABLE_TRIGGERS", "1");
    setEnv("NODETOOL_SEARCH_INDEXER", "off");
    setEnv("NODETOOL_PYTHON_ON_DEMAND", "true");

    const { startServer } = await import("../src/server.js");
    const stderrWrite = vi.spyOn(process.stderr, "write");
    const startedAt = Date.now();
    let caught: unknown;
    try {
      await startServer({ packSource: EMPTY_PACK_SOURCE });
    } catch (err) {
      caught = err;
    }
    const elapsedMs = Date.now() - startedAt;
    // Read the calls before mockRestore, which clears them.
    const stderrText = stderrWrite.mock.calls.map(([chunk]) => String(chunk)).join("");
    stderrWrite.mockRestore();

    expect(caught).toBeInstanceOf(WriterLockBusyError);
    expect((caught as Error).message).toBe(
      "Database is already open in another app (nodetool-timeline, PID 98765). Close the other app and try again."
    );
    expect(elapsedMs).toBeLessThan(8_000);

    // The process that started the server reads the holder from one stderr line.
    expect(findWriterLockBusySignal(stderrText)).toEqual({
      lockPath,
      holder: { pid: 98765, appName: "nodetool-timeline", instanceId: "native-1" }
    });

    // Must not touch SQLite or clobber/unlink incumbent server.instance.json
    expect(existsSync(dbPath)).toBe(false);
    expect(existsSync(instancePath)).toBe(true);
    expect(readFileSync(instancePath, "utf8")).toBe(incumbentPayload);
  }, 30_000);

  it("fails a second server immediately on the same DB while keeping the first server healthy, locked, and serving proofs", async () => {
    tempDir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-server-incumbent-")));
    const customDbDir = join(tempDir, "shared-db");
    const xdgDir = join(tempDir, "xdg-data");
    const dbPath = join(customDbDir, "shared.sqlite3");
    const lockPath = join(customDbDir, "writer.lock");
    const instancePath = join(customDbDir, SERVER_INSTANCE_FILE);

    mkdirSync(customDbDir, { recursive: true });
    mkdirSync(xdgDir, { recursive: true });

    setEnv("DB_PATH", dbPath);
    setEnv("DATABASE_URL", undefined);
    setEnv("XDG_DATA_HOME", xdgDir);
    setEnv("NODETOOL_ENV", "development");
    setEnv("NODETOOL_STORAGE_BACKEND", "file");
    setEnv("PORT", "0");
    setEnv("HOST", "127.0.0.1");
    setEnv("NODETOOL_DISABLE_TRIGGERS", "1");
    setEnv("NODETOOL_SEARCH_INDEXER", "off");
    setEnv("NODETOOL_PYTHON_ON_DEMAND", "true");

    const { startServer } = await import("../src/server.js");
    app = await startServer({ packSource: EMPTY_PACK_SOURCE });

    expect(existsSync(dbPath)).toBe(true);
    expect(existsSync(join(xdgDir, "nodetool", SERVER_INSTANCE_FILE))).toBe(false);

    const incumbentRawBefore = readFileSync(instancePath, "utf8");
    const incumbentBefore = JSON.parse(incumbentRawBefore) as {
      secret: string;
      baseUrl: string;
      port: number;
      dbPath: string;
      instanceId: string;
    };
    expect(incumbentBefore.dbPath).toBe(dbPath);

    // External flock probe must observe BUSY while server is running
    const probeWhileRunning = await spawnExternalFlock(lockPath);
    expect(probeWhileRunning.status).toBe("busy");

    // Starting a second server on the same DB fails immediately
    const startedAt = Date.now();
    await expect(
      startServer({ packSource: EMPTY_PACK_SOURCE })
    ).rejects.toThrow(
      `Database is already open in another app (nodetool-server, PID ${process.pid}). Close the other app and try again.`
    );
    expect(Date.now() - startedAt).toBeLessThan(8_000);

    // Incumbent server.instance.json must remain intact and unchanged
    expect(existsSync(instancePath)).toBe(true);
    expect(readFileSync(instancePath, "utf8")).toBe(incumbentRawBefore);

    // Incumbent server still answers /ready and /trpc with valid HMAC proof
    const nonce = "fedcba9876543210fedcba9876543210";
    const expectedProof = createHmac("sha256", incumbentBefore.secret)
      .update(nonce)
      .digest("hex");
    const readyRes = await fetch(`${incumbentBefore.baseUrl}/ready`, {
      headers: { [INSTANCE_NONCE_HEADER]: nonce }
    });
    expect(readyRes.status).toBe(200);
    expect(readyRes.headers.get(INSTANCE_PROOF_HEADER)).toBe(expectedProof);
    expect(await readyRes.json()).toEqual({ status: "ok", db_path: dbPath });

    const trpcNonce = "00112233445566778899aabbccddeeff";
    const expectedTrpcProof = createHmac("sha256", incumbentBefore.secret)
      .update(trpcNonce)
      .digest("hex");
    const trpcRes = await fetch(
      `${incumbentBefore.baseUrl}/trpc/workflows.list?input=${encodeURIComponent(JSON.stringify({}))}`,
      {
        headers: { [INSTANCE_NONCE_HEADER]: trpcNonce }
      }
    );
    expect(trpcRes.status).toBe(200);
    expect(trpcRes.headers.get(INSTANCE_PROOF_HEADER)).toBe(expectedTrpcProof);
  }, 30_000);

  it("closes SQLite first, releases writer.lock, and removes server.instance.json cleanly on shutdown", async () => {
    tempDir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-server-close-")));
    const customDbDir = join(tempDir, "close-db");
    const xdgDir = join(tempDir, "xdg-data");
    const dbPath = join(customDbDir, "close.sqlite3");
    const lockPath = join(customDbDir, "writer.lock");
    const instancePath = join(customDbDir, SERVER_INSTANCE_FILE);

    mkdirSync(customDbDir, { recursive: true });
    mkdirSync(xdgDir, { recursive: true });

    setEnv("DB_PATH", dbPath);
    setEnv("DATABASE_URL", undefined);
    setEnv("XDG_DATA_HOME", xdgDir);
    setEnv("NODETOOL_ENV", "development");
    setEnv("NODETOOL_STORAGE_BACKEND", "file");
    setEnv("PORT", "0");
    setEnv("HOST", "127.0.0.1");
    setEnv("NODETOOL_DISABLE_TRIGGERS", "1");
    setEnv("NODETOOL_SEARCH_INDEXER", "off");
    setEnv("NODETOOL_PYTHON_ON_DEMAND", "true");

    const { startServer } = await import("../src/server.js");
    app = await startServer({ packSource: EMPTY_PACK_SOURCE });

    expect(existsSync(dbPath)).toBe(true);
    expect(existsSync(instancePath)).toBe(true);

    await app.close();
    app = null;

    expect(() => getRawDb()).toThrow(/not initialized/i);
    expect(existsSync(instancePath)).toBe(false);

    const probeAfterClose = await spawnExternalFlock(lockPath);
    expect(probeAfterClose.status).toBe("locked");
    if (probeAfterClose.status === "locked") {
      await probeAfterClose.holder.release();
    }
  }, 30_000);

  it.skipIf(process.platform === "win32")(
    "aborts startup without opening SQLite or publishing server.instance.json when writer.lock is lost mid-startup (A1-5)",
    async () => {
      tempDir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-server-lock-loss-")));
      const customDbDir = join(tempDir, "loss-db");
      const xdgDir = join(tempDir, "xdg-data");
      const dbPath = join(customDbDir, "loss.sqlite3");
      const instancePath = join(customDbDir, SERVER_INSTANCE_FILE);

      mkdirSync(customDbDir, { recursive: true });
      mkdirSync(xdgDir, { recursive: true });

      let acquiredHandle: { lockPath: string; helperPid?: number; isLost: boolean } | null = null;
      onWriterLockAcquired = (handle) => {
        if (handle.lockPath.endsWith("writer.lock")) {
          acquiredHandle = handle;
        }
      };

      startupMigrationHook = async (actual, pathArg, options) => {
        const applied = await actual(pathArg, options);
        // Simulate unexpected lock-helper death right after migrations finish
        // and before `initDb` / `server.instance.json` publication.
        expect(acquiredHandle?.helperPid).toBeTypeOf("number");
        process.kill(acquiredHandle!.helperPid!, "SIGKILL");
        const deadline = Date.now() + 3_000;
        while (!acquiredHandle!.isLost && Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 10));
        }
        expect(acquiredHandle!.isLost).toBe(true);
        return applied;
      };

      setEnv("DB_PATH", dbPath);
      setEnv("DATABASE_URL", undefined);
      setEnv("XDG_DATA_HOME", xdgDir);
      setEnv("NODETOOL_ENV", "development");
      setEnv("NODETOOL_STORAGE_BACKEND", "file");
      setEnv("PORT", "0");
      setEnv("HOST", "127.0.0.1");
      setEnv("NODETOOL_DISABLE_TRIGGERS", "1");
      setEnv("NODETOOL_SEARCH_INDEXER", "off");
      setEnv("NODETOOL_PYTHON_ON_DEMAND", "true");

      const { startServer } = await import("../src/server.js");
      await expect(startServer({ packSource: EMPTY_PACK_SOURCE })).rejects.toThrow(
        /Writer lock lost/i
      );

      // SQLite must NOT be left open and server.instance.json must NEVER be published
      expect(() => getRawDb()).toThrow(/not initialized/i);
      expect(existsSync(instancePath)).toBe(false);
    },
    30_000
  );

  it.skipIf(process.platform === "win32")(
    "enforces exclusive server.instance.json ownership across concurrent non-SQLite discovery owners (A1-6)",
    async () => {
      tempDir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-server-discovery-")));
      const xdgDir = join(tempDir, "xdg-data");
      const dataDir = join(xdgDir, "nodetool");
      const instancePath = join(dataDir, SERVER_INSTANCE_FILE);
      const discoveryLockPath = join(dataDir, SERVER_INSTANCE_LOCK_FILE);

      mkdirSync(dataDir, { recursive: true });
      setEnv("XDG_DATA_HOME", xdgDir);
      setEnv("APPDATA", xdgDir);
      setEnv("NODETOOL_ENV", "development");
      setEnv("NODETOOL_STORAGE_BACKEND", "file");

      const first = createServerDiscoveryController();
      const second = createServerDiscoveryController();
      const third = createServerDiscoveryController();

      try {
        // Server 1 (Postgres / dbPath: null) acquires server.instance.lock and publishes
        const inst1 = await first.publish({
          enforceAuth: false,
          dbPath: null,
          baseUrl: "http://127.0.0.1:7777",
          port: 7777,
          instanceId: "pg-server-1"
        });
        expect(inst1).not.toBeNull();
        expect(first.published).toBe(true);
        const raw1 = readFileSync(instancePath, "utf8");
        expect(JSON.parse(raw1)).toMatchObject({
          baseUrl: "http://127.0.0.1:7777",
          port: 7777,
          instanceId: "pg-server-1"
        });

        // External OS flock probe on server.instance.lock observes BUSY
        const probe = await spawnExternalFlock(discoveryLockPath);
        expect(probe.status).toBe("busy");

        // Server 2 sharing the same data dir must NOT overwrite server.instance.json
        const inst2 = await second.publish({
          enforceAuth: false,
          dbPath: null,
          baseUrl: "http://127.0.0.1:7778",
          port: 7778,
          instanceId: "pg-server-2"
        });
        expect(inst2).toBeNull();
        expect(second.published).toBe(false);
        expect(second.current).toBeNull();
        expect(readFileSync(instancePath, "utf8")).toBe(raw1);

        // Shutting down Server 2 must NOT delete Server 1's server.instance.json
        await second.close();
        expect(existsSync(instancePath)).toBe(true);
        expect(readFileSync(instancePath, "utf8")).toBe(raw1);

        // Shutting down Server 1 removes server.instance.json and releases server.instance.lock
        await first.close();
        expect(existsSync(instancePath)).toBe(false);

        // Server 3 can now acquire discovery ownership cleanly
        const inst3 = await third.publish({
          enforceAuth: false,
          dbPath: null,
          baseUrl: "http://127.0.0.1:7779",
          port: 7779,
          instanceId: "pg-server-3"
        });
        expect(inst3).not.toBeNull();
        expect(third.published).toBe(true);
        expect(JSON.parse(readFileSync(instancePath, "utf8"))).toMatchObject({
          baseUrl: "http://127.0.0.1:7779",
          port: 7779,
          instanceId: "pg-server-3"
        });

        // Serialized teardown: beginShutdown() before publish prevents writing
        await third.close();
        expect(existsSync(instancePath)).toBe(false);
        const late = createServerDiscoveryController();
        late.beginShutdown();
        expect(
          await late.publish({
            enforceAuth: false,
            dbPath: null,
            baseUrl: "http://127.0.0.1:7780",
            port: 7780,
            instanceId: "late-server"
          })
        ).toBeNull();
        expect(existsSync(instancePath)).toBe(false);
      } finally {
        await first.close().catch(() => undefined);
        await second.close().catch(() => undefined);
        await third.close().catch(() => undefined);
      }
    },
    30_000
  );

  it("rejects startup before opening SQLite or spawning lock helpers when DB_PATH collides with reserved control files (A1R-1)", async () => {
    tempDir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-server-collision-")));
    const customDbDir = join(tempDir, "db-dir");
    const xdgDir = join(tempDir, "xdg-data");
    mkdirSync(customDbDir, { recursive: true });
    mkdirSync(xdgDir, { recursive: true });

    const { startServer } = await import("../src/server.js");

    for (const reserved of [WRITER_LOCK_FILE, SERVER_INSTANCE_LOCK_FILE, SERVER_INSTANCE_FILE]) {
      const collidingDbPath = join(customDbDir, reserved);
      const sentinel = `preserve-${reserved}-bytes`;
      writeFileSync(collidingDbPath, sentinel, "utf8");

      setEnv("DB_PATH", collidingDbPath);
      setEnv("DATABASE_URL", undefined);
      setEnv("XDG_DATA_HOME", xdgDir);
      setEnv("NODETOOL_ENV", "development");
      setEnv("NODETOOL_STORAGE_BACKEND", "file");
      setEnv("PORT", "0");
      setEnv("HOST", "127.0.0.1");
      setEnv("NODETOOL_DISABLE_TRIGGERS", "1");
      setEnv("NODETOOL_SEARCH_INDEXER", "off");
      setEnv("NODETOOL_PYTHON_ON_DEMAND", "true");

      await expect(startServer({ packSource: EMPTY_PACK_SOURCE })).rejects.toBeInstanceOf(
        ReservedDbPathError
      );

      // Existing file must never be truncated or mutated, and SQLite must remain closed
      expect(readFileSync(collidingDbPath, "utf8")).toBe(sentinel);
      expect(() => getRawDb()).toThrow(/not initialized/i);
    }
  }, 30_000);

  it.skipIf(process.platform === "win32")(
    "aborts rename and prevents removing successor's server.instance.json when discovery lock is lost before rename or after publication (A1R-6)",
    async () => {
      tempDir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-server-disc-loss-")));
      const xdgDir = join(tempDir, "xdg-data");
      const dataDir = join(xdgDir, "nodetool");
      const instancePath = join(dataDir, SERVER_INSTANCE_FILE);
      mkdirSync(dataDir, { recursive: true });

      setEnv("XDG_DATA_HOME", xdgDir);
      setEnv("APPDATA", xdgDir);
      setEnv("NODETOOL_ENV", "development");
      setEnv("NODETOOL_STORAGE_BACKEND", "file");

      // Part A: Discovery lock helper dies immediately BEFORE the final atomic rename
      let firstHandle: { lockPath: string; helperPid?: number; isLost: boolean } | null = null;
      onWriterLockAcquired = (handle) => {
        if (!firstHandle && handle.lockPath.endsWith(SERVER_INSTANCE_LOCK_FILE)) {
          firstHandle = handle;
        }
      };

      const successor = createServerDiscoveryController();
      const first = createServerDiscoveryController({
        beforeRename: async () => {
          expect(firstHandle?.helperPid).toBeTypeOf("number");
          process.kill(firstHandle!.helperPid!, "SIGKILL");
          const deadline = Date.now() + 3_000;
          while (!firstHandle!.isLost && Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, 10));
          }
          expect(firstHandle!.isLost).toBe(true);

          // Successor acquires server.instance.lock and publishes before our pending rename
          const succInst = await successor.publish({
            enforceAuth: false,
            dbPath: null,
            baseUrl: "http://127.0.0.1:7799",
            port: 7799,
            instanceId: "successor-before-rename"
          });
          expect(succInst).not.toBeNull();
        }
      });

      try {
        const res = await first.publish({
          enforceAuth: false,
          dbPath: null,
          baseUrl: "http://127.0.0.1:7798",
          port: 7798,
          instanceId: "lost-before-rename"
        });
        expect(res).toBeNull();
        expect(first.published).toBe(false);
        expect(first.current).toBeNull();

        // Successor's server.instance.json must NOT be overwritten
        expect(JSON.parse(readFileSync(instancePath, "utf8"))).toMatchObject({
          instanceId: "successor-before-rename",
          port: 7799
        });

        await first.close();
        expect(existsSync(instancePath)).toBe(true);
        expect(JSON.parse(readFileSync(instancePath, "utf8"))).toMatchObject({
          instanceId: "successor-before-rename"
        });
      } finally {
        await first.close().catch(() => undefined);
        await successor.close().catch(() => undefined);
      }

      // Part B: Discovery lock helper dies AFTER publication — invalidates ownership so shutdown never unlinks file
      let postPubHandle: { lockPath: string; helperPid?: number; isLost: boolean } | null = null;
      onWriterLockAcquired = (handle) => {
        if (!postPubHandle && handle.lockPath.endsWith(SERVER_INSTANCE_LOCK_FILE)) {
          postPubHandle = handle;
        }
      };

      const owner = createServerDiscoveryController();
      try {
        const published = await owner.publish({
          enforceAuth: false,
          dbPath: null,
          baseUrl: "http://127.0.0.1:7801",
          port: 7801,
          instanceId: "owner-post-pub"
        });
        expect(published).not.toBeNull();
        expect(owner.published).toBe(true);
        expect(owner.current).not.toBeNull();

        // Kill discovery lock helper after publication
        expect(postPubHandle?.helperPid).toBeTypeOf("number");
        process.kill(postPubHandle!.helperPid!, "SIGKILL");
        const deadline = Date.now() + 3_000;
        while ((owner.published || owner.current !== null) && Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 10));
        }

        // Ownership must be immediately invalidated
        expect(owner.published).toBe(false);
        expect(owner.current).toBeNull();

        // Even before a successor overwrites it, close()/removeSync() must NOT unlink server.instance.json
        owner.removeSync();
        await owner.close();
        expect(existsSync(instancePath)).toBe(true);
        expect(JSON.parse(readFileSync(instancePath, "utf8"))).toMatchObject({
          instanceId: "owner-post-pub"
        });
      } finally {
        await owner.close().catch(() => undefined);
      }
    },
    30_000
  );

  it.skipIf(process.platform === "win32")(
    "closes SQLite immediately BEFORE discovery teardown on unexpected writer.lock loss (A1R-7)",
    async () => {
      tempDir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-server-loss-order-")));
      const customDbDir = join(tempDir, "order-db");
      const xdgDir = join(tempDir, "xdg-data");
      const dbPath = join(customDbDir, "order.sqlite3");
      mkdirSync(customDbDir, { recursive: true });
      mkdirSync(xdgDir, { recursive: true });

      const events: string[] = [];
      let writerHandle: { lockPath: string; helperPid?: number; isLost: boolean } | null = null;
      let releaseDiscoveryGate!: () => void;
      const discoveryGate = new Promise<void>((res) => {
        releaseDiscoveryGate = res;
      });
      let discoveryCloseStartedResolve!: () => void;
      const discoveryCloseStarted = new Promise<void>((res) => {
        discoveryCloseStartedResolve = res;
      });
      let dbAlreadyClosedWhenDiscoveryStarted = false;

      wrapAcquiredLockHandle = (handle) => {
        if (handle.lockPath.endsWith(SERVER_INSTANCE_LOCK_FILE)) {
          const origRelease = handle.release.bind(handle);
          return {
            ...handle,
            get isLost() {
              return handle.isLost;
            },
            async release() {
              events.push("discoveryRelease:start");
              try {
                getRawDb();
                dbAlreadyClosedWhenDiscoveryStarted = false;
              } catch {
                dbAlreadyClosedWhenDiscoveryStarted = true;
              }
              discoveryCloseStartedResolve();
              await discoveryGate;
              await origRelease();
              events.push("discoveryRelease:end");
            }
          };
        }
        return handle;
      };

      onWriterLockAcquired = (handle) => {
        if (handle.lockPath.endsWith(WRITER_LOCK_FILE)) {
          writerHandle = handle;
        }
      };

      closeDbHook = async (actual) => {
        events.push("closeDb:start");
        await actual();
        events.push("closeDb:end");
      };

      setEnv("DB_PATH", dbPath);
      setEnv("DATABASE_URL", undefined);
      setEnv("XDG_DATA_HOME", xdgDir);
      setEnv("NODETOOL_ENV", "development");
      setEnv("NODETOOL_STORAGE_BACKEND", "file");
      setEnv("PORT", "0");
      setEnv("HOST", "127.0.0.1");
      setEnv("NODETOOL_DISABLE_TRIGGERS", "1");
      setEnv("NODETOOL_SEARCH_INDEXER", "off");
      setEnv("NODETOOL_PYTHON_ON_DEMAND", "true");

      const { startServer } = await import("../src/server.js");
      app = await startServer({ packSource: EMPTY_PACK_SOURCE });

      expect(writerHandle?.helperPid).toBeTypeOf("number");
      // Trigger unexpected SQLite writer.lock loss while server is running
      process.kill(writerHandle!.helperPid!, "SIGKILL");

      // Wait for discovery teardown to begin (held at discoveryGate)
      await Promise.race([
        discoveryCloseStarted,
        new Promise<void>((_, rej) =>
          setTimeout(() => rej(new Error("Timed out waiting for discovery teardown")), 5_000)
        )
      ]);

      // SQLite MUST already be closed before discovery cleanup even finishes!
      expect(dbAlreadyClosedWhenDiscoveryStarted).toBe(true);
      expect(() => getRawDb()).toThrow(/not initialized/i);
      expect(events.indexOf("closeDb:end")).toBeGreaterThanOrEqual(0);
      expect(events.indexOf("closeDb:end")).toBeLessThan(events.indexOf("discoveryRelease:start"));

      releaseDiscoveryGate();
      // Wait for discovery teardown to finish cleanly before afterEach cleans up tempDir
      const endDeadline = Date.now() + 3_000;
      while (!events.includes("discoveryRelease:end") && Date.now() < endDeadline) {
        await new Promise((r) => setTimeout(r, 10));
      }
      expect(events).toContain("discoveryRelease:end");
      await new Promise((r) => setTimeout(r, 50));
      app = null;
    },
    30_000
  );

  it.skipIf(process.platform === "win32")(
    "stops and awaits the search indexer child exit BEFORE discovery teardown on unexpected writer.lock loss (A1R2-7)",
    async () => {
      tempDir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-server-indexer-loss-")));
      const customDbDir = join(tempDir, "indexer-db");
      const xdgDir = join(tempDir, "xdg-data");
      const dbPath = join(customDbDir, "indexer.sqlite3");
      mkdirSync(customDbDir, { recursive: true });
      mkdirSync(xdgDir, { recursive: true });

      const events: string[] = [];
      let writerHandle: { lockPath: string; helperPid?: number; isLost: boolean } | null = null;
      let passedIndexerDbPath: string | undefined;
      let discoveryStartedResolve!: () => void;
      const discoveryStarted = new Promise<void>((res) => {
        discoveryStartedResolve = res;
      });
      let indexerStoppedBeforeDiscovery = false;
      let indexerExited = false;

      superviseSearchIndexerHook = (_actual, options) => {
        passedIndexerDbPath = options?.dbPath;
        return {
          embedQuery: async () => null,
          async stop() {
            events.push("indexerStop:start");
            await new Promise((r) => setTimeout(r, 80));
            indexerExited = true;
            events.push("indexerStop:end");
          }
        };
      };

      wrapAcquiredLockHandle = (handle) => {
        if (handle.lockPath.endsWith(SERVER_INSTANCE_LOCK_FILE)) {
          const origRelease = handle.release.bind(handle);
          return {
            ...handle,
            get isLost() {
              return handle.isLost;
            },
            async release() {
              events.push("discoveryRelease:start");
              indexerStoppedBeforeDiscovery = indexerExited;
              discoveryStartedResolve();
              await origRelease();
              events.push("discoveryRelease:end");
            }
          };
        }
        return handle;
      };

      onWriterLockAcquired = (handle) => {
        if (handle.lockPath.endsWith(WRITER_LOCK_FILE)) {
          writerHandle = handle;
        }
      };

      setEnv("DB_PATH", dbPath);
      setEnv("DATABASE_URL", undefined);
      setEnv("XDG_DATA_HOME", xdgDir);
      setEnv("NODETOOL_ENV", "development");
      setEnv("NODETOOL_STORAGE_BACKEND", "file");
      setEnv("PORT", "0");
      setEnv("HOST", "127.0.0.1");
      setEnv("NODETOOL_DISABLE_TRIGGERS", "1");
      setEnv("NODETOOL_SEARCH_INDEXER", "child");
      setEnv("NODETOOL_PYTHON_ON_DEMAND", "true");

      const { startServer } = await import("../src/server.js");
      app = await startServer({ packSource: EMPTY_PACK_SOURCE });

      // A1R2-10: Canonical disk DB path was handed to the search indexer child
      expect(passedIndexerDbPath).toBe(dbPath);
      expect(writerHandle?.helperPid).toBeTypeOf("number");

      process.kill(writerHandle!.helperPid!, "SIGKILL");
      await Promise.race([
        discoveryStarted,
        new Promise<void>((_, rej) =>
          setTimeout(() => rej(new Error("Timed out waiting for discovery teardown")), 5_000)
        )
      ]);

      expect(indexerStoppedBeforeDiscovery).toBe(true);
      expect(events.indexOf("indexerStop:end")).toBeGreaterThanOrEqual(0);
      expect(events.indexOf("indexerStop:end")).toBeLessThan(
        events.indexOf("discoveryRelease:start")
      );
      await new Promise((r) => setTimeout(r, 50));
      app = null;
    },
    30_000
  );

  it.skipIf(process.platform === "win32")(
    "cancels startup migration retry loop and closes migration SQLite handle immediately on writer.lock loss before dbOpened (A1R2-8)",
    async () => {
      tempDir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-server-mig-loss-")));
      const customDbDir = join(tempDir, "mig-db");
      const xdgDir = join(tempDir, "xdg-data");
      const dbPath = join(customDbDir, "mig.sqlite3");
      const instancePath = join(customDbDir, SERVER_INSTANCE_FILE);
      mkdirSync(customDbDir, { recursive: true });
      mkdirSync(xdgDir, { recursive: true });

      // Pre-seed a DB whose migration lock row is actively held so MigrationRunner
      // enters its 30s retry loop (500ms sleep between attempts) during startup.
      const seedConn = openSqliteFile(dbPath);
      try {
        seedConn.exec(`
          CREATE TABLE ${MIGRATION_TRACKING_TABLE} (
            version TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            checksum TEXT NOT NULL,
            applied_at TEXT NOT NULL,
            execution_time_ms INTEGER NOT NULL,
            baselined INTEGER DEFAULT 0
          );
          CREATE TABLE ${MIGRATION_LOCK_TABLE} (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            locked_at TEXT,
            locked_by TEXT
          );
          INSERT INTO ${MIGRATION_LOCK_TABLE} (id, locked_at, locked_by)
          VALUES (1, '${new Date().toISOString()}', 'other-migrator');
        `);
      } finally {
        seedConn.close();
      }

      let writerHandle: { lockPath: string; helperPid?: number; isLost: boolean } | null = null;
      let capturedMigrationConn: { readonly open: boolean; close(): void } | null = null;

      onWriterLockAcquired = (handle) => {
        if (handle.lockPath.endsWith(WRITER_LOCK_FILE)) {
          writerHandle = handle;
        }
      };

      startupMigrationHook = async (actual, pathArg, options) => {
        return actual(pathArg, {
          ...options,
          onOpenConnection: (conn) => {
            if (conn) {
              capturedMigrationConn = conn;
              // Kill writer.lock shortly after MigrationRunner enters the retry sleep
              setTimeout(() => {
                if (writerHandle?.helperPid) {
                  try {
                    process.kill(writerHandle.helperPid, "SIGKILL");
                  } catch {
                    // ignore
                  }
                }
              }, 80);
            }
            options.onOpenConnection?.(conn);
          }
        });
      };

      setEnv("DB_PATH", dbPath);
      setEnv("DATABASE_URL", undefined);
      setEnv("XDG_DATA_HOME", xdgDir);
      setEnv("NODETOOL_ENV", "development");
      setEnv("NODETOOL_STORAGE_BACKEND", "file");
      setEnv("PORT", "0");
      setEnv("HOST", "127.0.0.1");
      setEnv("NODETOOL_DISABLE_TRIGGERS", "1");
      setEnv("NODETOOL_SEARCH_INDEXER", "off");
      setEnv("NODETOOL_PYTHON_ON_DEMAND", "true");

      const { startServer } = await import("../src/server.js");
      const startedAt = Date.now();
      await expect(startServer({ packSource: EMPTY_PACK_SOURCE })).rejects.toThrow(
        /Writer lock lost/i
      );
      // Must abort immediately instead of waiting for the 30_000ms migration lock timeout
      expect(Date.now() - startedAt).toBeLessThan(8_000);
      expect(capturedMigrationConn).not.toBeNull();
      expect(capturedMigrationConn!.isOpen).toBe(false);
      expect(() => getRawDb()).toThrow(/not initialized/i);
      expect(existsSync(instancePath)).toBe(false);
    },
    30_000
  );

  it("runs migrations on the retained :memory: connection and keeps search indexer off for :memory: (A1R2-10, A1R2-11)", async () => {
    tempDir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-server-mem-")));
    const xdgDir = join(tempDir, "xdg-data");
    mkdirSync(xdgDir, { recursive: true });

    let indexerSpawned = false;
    superviseSearchIndexerHook = () => {
      indexerSpawned = true;
      return { embedQuery: async () => null, stop: () => undefined };
    };

    setEnv("DB_PATH", ":memory:");
    setEnv("DATABASE_URL", undefined);
    setEnv("XDG_DATA_HOME", xdgDir);
    setEnv("NODETOOL_ENV", "development");
    setEnv("NODETOOL_STORAGE_BACKEND", "file");
    setEnv("PORT", "0");
    setEnv("HOST", "127.0.0.1");
    setEnv("NODETOOL_DISABLE_TRIGGERS", "1");
    setEnv("NODETOOL_SEARCH_INDEXER", "child");
    setEnv("NODETOOL_PYTHON_ON_DEMAND", "true");

    const { startServer } = await import("../src/server.js");
    app = await startServer({ packSource: EMPTY_PACK_SOURCE });

    // A1R2-10: child search indexer must NOT spawn for transient :memory: DB
    expect(indexerSpawned).toBe(false);

    // A1R2-11: post-baseline migrations must exist on the retained :memory: connection
    const rawDb = getRawDb();
    const appliedRows = rawDb
      .prepare(`SELECT version FROM ${MIGRATION_TRACKING_TABLE}`)
      .all() as Array<{ version: string }>;
    expect(appliedRows.length).toBeGreaterThan(1);
    const searchItemsTable = rawDb
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='nodetool_search_items'")
      .get();
    expect(searchItemsTable).toBeDefined();
  }, 30_000);

  it.skipIf(process.platform === "win32")(
    "prevents a killed discovery helper from overwriting or deleting a successor's server.instance.json even on an immediate post-SIGKILL race (A1R2-6)",
    async () => {
      tempDir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-server-helper-disc-")));
      const xdgDir = join(tempDir, "xdg-data");
      const dataDir = join(xdgDir, "nodetool");
      const instancePath = join(dataDir, SERVER_INSTANCE_FILE);
      mkdirSync(dataDir, { recursive: true });

      setEnv("XDG_DATA_HOME", xdgDir);
      setEnv("APPDATA", xdgDir);
      setEnv("NODETOOL_ENV", "development");
      setEnv("NODETOOL_STORAGE_BACKEND", "file");

      let ownerHandle: { lockPath: string; helperPid?: number; isLost: boolean } | null = null;
      onWriterLockAcquired = (handle) => {
        if (!ownerHandle && handle.lockPath.endsWith(SERVER_INSTANCE_LOCK_FILE)) {
          ownerHandle = handle;
        }
      };

      const owner = createServerDiscoveryController();
      const successor = createServerDiscoveryController();
      try {
        const inst1 = await owner.publish({
          enforceAuth: false,
          dbPath: null,
          baseUrl: "http://127.0.0.1:7811",
          port: 7811,
          instanceId: "helper-owner-1"
        });
        expect(inst1).not.toBeNull();
        expect(ownerHandle?.helperPid).toBeTypeOf("number");

        // Kill owner's helper, immediately acquire successor (which writes its own file),
        // and immediately invoke owner.removeSync() & owner.close() WITHOUT waiting for exit event.
        process.kill(ownerHandle!.helperPid!, "SIGKILL");
        // Wait briefly for OS to release flock so successor can acquire
        let succInst = null;
        const deadline = Date.now() + 3_000;
        while (!succInst && Date.now() < deadline) {
          succInst = await successor.publish({
            enforceAuth: false,
            dbPath: null,
            baseUrl: "http://127.0.0.1:7812",
            port: 7812,
            instanceId: "helper-successor-2"
          });
          if (!succInst) await new Promise((r) => setTimeout(r, 15));
        }
        expect(succInst).not.toBeNull();

        owner.removeSync();
        await owner.close();

        // Successor's server.instance.json must remain intact
        expect(existsSync(instancePath)).toBe(true);
        expect(JSON.parse(readFileSync(instancePath, "utf8"))).toMatchObject({
          instanceId: "helper-successor-2",
          port: 7812
        });
      } finally {
        await owner.close().catch(() => undefined);
        await successor.close().catch(() => undefined);
      }
    },
    30_000
  );

  it("runs baseline migration 20261001_000000 via SQLiteMigrationAdapter subclass and creates idx_oauth_user_provider_account (A1R3-1, A1R3-17)", async () => {
    tempDir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-server-a1r3-1-")));
    const dbPath = join(tempDir, "baseline.sqlite3");

    // Verify real subclass relationship directly
    const probeConn = openSqliteFile(":memory:");
    try {
      const adapter = new AbortableSQLiteMigrationAdapter(probeConn, {
        signal: new AbortController().signal
      });
      expect(adapter).toBeInstanceOf(SQLiteMigrationAdapter);
    } finally {
      probeConn.close();
    }

    // A1R3-17: Pre-create a rollback-mode DB and hold a brief read transaction
    // in a separate OS process while runStartupSqliteMigration runs so
    // busy_timeout MUST be applied before PRAGMA journal_mode = WAL.
    const seedReader = openSqliteFile(dbPath);
    try {
      seedReader.exec("PRAGMA journal_mode = DELETE");
      seedReader.exec("CREATE TABLE IF NOT EXISTS _probe_reader (id INTEGER PRIMARY KEY);");
    } finally {
      seedReader.close();
    }

    let readerChild: ChildProcess | null = null;
    if (process.platform !== "win32") {
      readerChild = spawn(
        "python3",
        [
          "-c",
          `import sqlite3, sys, time
conn = sqlite3.connect(sys.argv[1])
conn.execute("BEGIN")
conn.execute("SELECT count(*) FROM _probe_reader").fetchone()
sys.stdout.write("HOLDING\\n")
sys.stdout.flush()
time.sleep(0.15)
conn.commit()
conn.close()`,
          dbPath
        ],
        { stdio: ["ignore", "pipe", "pipe"] }
      );
      await new Promise<void>((resolveHolding, rejectHolding) => {
        let out = "";
        readerChild!.stdout?.on("data", (c: Buffer) => {
          out += c.toString("utf8");
          if (out.includes("HOLDING")) resolveHolding();
        });
        readerChild!.once("error", rejectHolding);
        readerChild!.once("exit", (code) => {
          if (!out.includes("HOLDING")) {
            rejectHolding(new Error(`reader exited early (${code})`));
          }
        });
      });
    }

    try {
      const applied = await runStartupSqliteMigration(dbPath, {
        signal: new AbortController().signal
      });
      expect(applied).toContain("20261001_000000");
    } finally {
      if (readerChild && readerChild.exitCode === null && readerChild.signalCode === null) {
        readerChild.kill("SIGKILL");
      }
    }

    const verifyConn = openSqliteFile(dbPath);
    try {
      const idx = verifyConn
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='index' AND name='idx_oauth_user_provider_account'"
        )
        .get() as { name: string } | undefined;
      expect(idx?.name).toBe("idx_oauth_user_provider_account");
    } finally {
      verifyConn.close();
    }
  }, 30_000);

  it.skipIf(process.platform === "win32")(
    "aborts subsequent migration statements without writing when writer.lock helper is killed mid-migration step (A1R3-2)",
    async () => {
      tempDir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-server-a1r3-2-")));
      const dbPath = join(tempDir, "mid-mig-kill.sqlite3");

      const lockHandle = await tryAcquireWriterLock(tempDir, {
        instanceId: "mig-kill-test",
        appName: "nodetool-server"
      });
      expect(lockHandle).not.toBeNull();

      let secondStatementAttempted = false;
      let secondStatementSucceeded = false;

      const customMigrations = [
        {
          version: "20261201_000001",
          name: "kill_helper_mid_step",
          createsTables: ["a1r3_2_probe"],
          modifiesTables: [],
          async up(db: import("@nodetool-ai/models").MigrationDBAdapter) {
            await db.execute("CREATE TABLE a1r3_2_probe (id INTEGER PRIMARY KEY, label TEXT)");
            await db.execute("INSERT INTO a1r3_2_probe (id, label) VALUES (1, 'before-kill')");
            // Kill the writer.lock helper WITHOUT aborting AbortController —
            // AbortableSQLiteMigrationAdapter must detect helper death via
            // assertAliveSync / ping() before executing the next statement!
            process.kill(lockHandle!.helperPid!, "SIGKILL");
            secondStatementAttempted = true;
            await db.execute("INSERT INTO a1r3_2_probe (id, label) VALUES (2, 'after-kill')");
            secondStatementSucceeded = true;
          },
          async down() {
            // no-op
          }
        }
      ];

      await expect(
        runStartupSqliteMigration(dbPath, {
          signal: new AbortController().signal,
          lockHandle: lockHandle!,
          migrations: customMigrations
        })
      ).rejects.toThrow(/Writer lock lost/i);

      expect(secondStatementAttempted).toBe(true);
      expect(secondStatementSucceeded).toBe(false);

      const checkConn = openSqliteFile(dbPath);
      try {
        // MigrationRunner executes each migration atomically inside a
        // transaction, so losing writer.lock mid-step rolls back both the DDL
        // and the uncommitted row rather than leaving partial schema state.
        const table = checkConn
          .prepare(
            "SELECT name FROM sqlite_master WHERE type='table' AND name='a1r3_2_probe'"
          )
          .get() as { name: string } | undefined;
        expect(table).toBeUndefined();
        const applied = checkConn
          .prepare(
            "SELECT version FROM _nodetool_migrations WHERE version = '20261201_000001'"
          )
          .get() as { version: string } | undefined;
        expect(applied).toBeUndefined();
      } finally {
        checkConn.close();
      }
    },
    30_000
  );

  it.skipIf(process.platform === "win32")(
    "closes parent DB immediately without waiting for slow search indexer, shares in-flight stop promise across concurrent shutdowns, and holds discovery until both settle (A1R3-4, A1R3-6)",
    async () => {
      tempDir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-server-a1r3-4-6-")));
      const customDbDir = join(tempDir, "order-db");
      const xdgDir = join(tempDir, "xdg-data");
      const dbPath = join(customDbDir, "order.sqlite3");
      mkdirSync(customDbDir, { recursive: true });
      mkdirSync(xdgDir, { recursive: true });

      const events: string[] = [];
      let writerHandle: { lockPath: string; helperPid?: number; isLost: boolean } | null = null;
      let releaseIndexerStop!: () => void;
      const indexerGate = new Promise<void>((res) => {
        releaseIndexerStop = res;
      });
      let indexerStopStartedResolve!: () => void;
      const indexerStopStarted = new Promise<void>((res) => {
        indexerStopStartedResolve = res;
      });
      let closeDbEndedResolve!: () => void;
      const closeDbEnded = new Promise<void>((res) => {
        closeDbEndedResolve = res;
      });
      let discoveryReleaseStarted = false;
      let discoveryReleaseEndedResolve!: () => void;
      const discoveryReleaseEnded = new Promise<void>((res) => {
        discoveryReleaseEndedResolve = res;
      });
      let stopCallCount = 0;

      superviseSearchIndexerHook = () => ({
        embedQuery: async () => null,
        async stop() {
          stopCallCount += 1;
          events.push("indexerStop:start");
          indexerStopStartedResolve();
          await indexerGate;
          events.push("indexerStop:end");
        }
      });

      closeDbHook = async (actual) => {
        events.push("closeDb:start");
        await actual();
        events.push("closeDb:end");
        closeDbEndedResolve();
      };

      wrapAcquiredLockHandle = (handle) => {
        if (handle.lockPath.endsWith(SERVER_INSTANCE_LOCK_FILE)) {
          const origRelease = handle.release.bind(handle);
          return {
            ...handle,
            get isLost() {
              return handle.isLost;
            },
            async release() {
              discoveryReleaseStarted = true;
              events.push("discoveryRelease:start");
              await origRelease();
              events.push("discoveryRelease:end");
              discoveryReleaseEndedResolve();
            }
          };
        }
        return handle;
      };

      onWriterLockAcquired = (handle) => {
        if (handle.lockPath.endsWith(WRITER_LOCK_FILE)) {
          writerHandle = handle;
        }
      };

      setEnv("DB_PATH", dbPath);
      setEnv("DATABASE_URL", undefined);
      setEnv("XDG_DATA_HOME", xdgDir);
      setEnv("NODETOOL_ENV", "development");
      setEnv("NODETOOL_STORAGE_BACKEND", "file");
      setEnv("PORT", "0");
      setEnv("HOST", "127.0.0.1");
      setEnv("NODETOOL_DISABLE_TRIGGERS", "1");
      setEnv("NODETOOL_SEARCH_INDEXER", "child");
      setEnv("NODETOOL_PYTHON_ON_DEMAND", "true");

      const { startServer } = await import("../src/server.js");
      app = await startServer({ packSource: EMPTY_PACK_SOURCE });

      // Trigger unexpected writer.lock loss while indexer stop is gated
      process.kill(writerHandle!.helperPid!, "SIGKILL");

      await Promise.all([indexerStopStarted, closeDbEnded]);

      // A1R3-4: Parent SQLite DB MUST ALREADY be closed while indexerStop is still pending!
      expect(() => getRawDb()).toThrow(/not initialized/i);
      expect(events).toContain("closeDb:end");
      expect(events).not.toContain("indexerStop:end");
      expect(discoveryReleaseStarted).toBe(false);

      // A1R3-6: Concurrent app.close() must await the SAME in-flight stopSearchIndexer promise
      // and must NOT release discovery while indexerStop is still pending!
      const concurrentClose = app.close();
      await new Promise((r) => setTimeout(r, 50));
      expect(discoveryReleaseStarted).toBe(false);
      expect(stopCallCount).toBe(1);

      // Now let the indexer finish exiting -> discovery releases cleanly after BOTH closed
      releaseIndexerStop();
      await Promise.all([concurrentClose, discoveryReleaseEnded]);

      expect(events.indexOf("closeDb:end")).toBeLessThan(events.indexOf("discoveryRelease:start"));
      expect(events.indexOf("indexerStop:end")).toBeLessThan(
        events.indexOf("discoveryRelease:start")
      );
      app = null;
    },
    30_000
  );

  it.skipIf(process.platform === "win32")(
    "rechecks writer.lock immediately before forking search indexer and aborts startup if lock was lost after discovery publish (A1R3-7)",
    async () => {
      tempDir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-server-a1r3-7-")));
      const customDbDir = join(tempDir, "fork-guard-db");
      const xdgDir = join(tempDir, "xdg-data");
      const dbPath = join(customDbDir, "fork-guard.sqlite3");
      mkdirSync(customDbDir, { recursive: true });
      mkdirSync(xdgDir, { recursive: true });

      let writerHandle: { lockPath: string; helperPid?: number; isLost: boolean } | null = null;
      let indexerForked = false;

      superviseSearchIndexerHook = () => {
        indexerForked = true;
        return { embedQuery: async () => null, stop: () => undefined };
      };

      wrapAcquiredLockHandle = (handle) => {
        if (handle.lockPath.endsWith(SERVER_INSTANCE_LOCK_FILE)) {
          const origPublish = handle.publishDiscovery.bind(handle);
          return {
            ...handle,
            get isLost() {
              return handle.isLost;
            },
            async publishDiscovery(payload: string) {
              await origPublish(payload);
              // Kill writer.lock right after server.instance.json publishes,
              // before search indexer forks and before server reports ready.
              if (writerHandle?.helperPid) {
                process.kill(writerHandle.helperPid, "SIGKILL");
              }
            }
          };
        }
        return handle;
      };

      onWriterLockAcquired = (handle) => {
        if (handle.lockPath.endsWith(WRITER_LOCK_FILE)) {
          writerHandle = handle;
        }
      };

      setEnv("DB_PATH", dbPath);
      setEnv("DATABASE_URL", undefined);
      setEnv("XDG_DATA_HOME", xdgDir);
      setEnv("NODETOOL_ENV", "development");
      setEnv("NODETOOL_STORAGE_BACKEND", "file");
      setEnv("PORT", "0");
      setEnv("HOST", "127.0.0.1");
      setEnv("NODETOOL_DISABLE_TRIGGERS", "1");
      setEnv("NODETOOL_SEARCH_INDEXER", "child");
      setEnv("NODETOOL_PYTHON_ON_DEMAND", "true");

      const { startServer } = await import("../src/server.js");
      await expect(startServer({ packSource: EMPTY_PACK_SOURCE })).rejects.toThrow(
        /Writer lock lost/i
      );
      expect(indexerForked).toBe(false);
      expect(() => getRawDb()).toThrow(/not initialized/i);
    },
    30_000
  );

  it.skipIf(process.platform === "win32")(
    "refuses to release discovery or writer.lock when search indexer termination fails with EPERM (A1R4-5)",
    async () => {
      tempDir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-server-a1r4-5-")));
      const customDbDir = join(tempDir, "eperm-db");
      const xdgDir = join(tempDir, "xdg-data");
      const dbPath = join(customDbDir, "eperm.sqlite3");
      const lockPath = join(customDbDir, WRITER_LOCK_FILE);
      const instancePath = join(customDbDir, SERVER_INSTANCE_FILE);
      mkdirSync(customDbDir, { recursive: true });
      mkdirSync(xdgDir, { recursive: true });

      let writerHandle: { lockPath: string; release: () => Promise<void> } | null = null;
      let discoveryHandle: { lockPath: string; release: () => Promise<void> } | null = null;
      let discoveryReleased = false;
      let writerReleased = false;
      let failStopWithEperm = true;
      let emitChildExit: (() => void) | null = null;

      superviseSearchIndexerHook = () => ({
        embedQuery: async () => null,
        isRunning: () => failStopWithEperm,
        onChildExit: (listener) => {
          emitChildExit = listener;
          return () => {
            if (emitChildExit === listener) emitChildExit = null;
          };
        },
        async stop() {
          if (failStopWithEperm) {
            const err = new Error("Operation not permitted") as NodeJS.ErrnoException;
            err.code = "EPERM";
            throw err;
          }
        }
      });

      wrapAcquiredLockHandle = (handle) => {
        const origRelease = handle.release.bind(handle);
        if (handle.lockPath.endsWith(SERVER_INSTANCE_LOCK_FILE)) {
          discoveryHandle = handle;
          return {
            ...handle,
            get isLost() {
              return handle.isLost;
            },
            async release() {
              discoveryReleased = true;
              await origRelease();
            }
          };
        }
        if (handle.lockPath.endsWith(WRITER_LOCK_FILE)) {
          writerHandle = handle;
          return {
            ...handle,
            get isLost() {
              return handle.isLost;
            },
            async release() {
              writerReleased = true;
              await origRelease();
            }
          };
        }
        return handle;
      };

      setEnv("DB_PATH", dbPath);
      setEnv("DATABASE_URL", undefined);
      setEnv("XDG_DATA_HOME", xdgDir);
      setEnv("NODETOOL_ENV", "development");
      setEnv("NODETOOL_STORAGE_BACKEND", "file");
      setEnv("PORT", "0");
      setEnv("HOST", "127.0.0.1");
      setEnv("NODETOOL_DISABLE_TRIGGERS", "1");
      setEnv("NODETOOL_SEARCH_INDEXER", "child");
      setEnv("NODETOOL_PYTHON_ON_DEMAND", "true");

      const { startServer } = await import("../src/server.js");
      app = await startServer({ packSource: EMPTY_PACK_SOURCE });

      try {
        // Closing server while indexer stop fails with EPERM MUST reject and MUST NOT
        // release discovery or writer.lock!
        await expect(app.close()).rejects.toThrow(/Operation not permitted/i);
        expect(discoveryReleased).toBe(false);
        expect(writerReleased).toBe(false);
        expect(existsSync(instancePath)).toBe(true);

        const externalProbe = await spawnExternalFlock(lockPath);
        expect(externalProbe.status).toBe("busy");

        // A1R5-5: Even after Fastify's onClose hook was consumed by the rejected
        // app.close(), once the indexer child later exits, the teardown
        // coordinator must automatically release discovery and writer.lock!
        failStopWithEperm = false;
        emitChildExit?.();
        await vi.waitFor(() => {
          expect(discoveryReleased).toBe(true);
          expect(writerReleased).toBe(true);
        });
        expect(existsSync(instancePath)).toBe(false);
      } finally {
        failStopWithEperm = false;
        emitChildExit?.();
        app = null;
        await discoveryHandle?.release().catch(() => undefined);
        await writerHandle?.release().catch(() => undefined);
      }
    },
    30_000
  );

  it.skipIf(process.platform === "win32")(
    "reconciles timed-out discovery publish (delayed ACK after rename) and removes only this attempt's orphan temp file and matching discovery file under reacquired lock (A1R4-8)",
    async () => {
      tempDir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-server-a1r4-8-")));
      const xdgDir = join(tempDir, "xdg-data");
      const dataDir = join(xdgDir, "nodetool");
      const instancePath = join(dataDir, SERVER_INSTANCE_FILE);
      mkdirSync(dataDir, { recursive: true });

      setEnv("XDG_DATA_HOME", xdgDir);
      setEnv("APPDATA", xdgDir);
      setEnv("NODETOOL_ENV", "development");
      setEnv("NODETOOL_STORAGE_BACKEND", "file");

      // Place an unrelated temp file that MUST NOT be deleted by reconciliation
      const unrelatedTmp = join(dataDir, `${SERVER_INSTANCE_FILE}.unrelated-other.tmp`);
      writeFileSync(unrelatedTmp, "keep-me", { mode: 0o600 });

      const events: string[] = [];
      let acquireCount = 0;
      let capturedAttemptTmp: string | null = null;

      wrapAcquiredLockHandle = (handle) => {
        if (!handle.lockPath.endsWith(SERVER_INSTANCE_LOCK_FILE)) return handle;
        acquireCount += 1;
        const idx = acquireCount;
        const origPublish = handle.publishDiscovery.bind(handle);
        const origRelease = handle.release.bind(handle);
        if (idx === 1) {
          return {
            ...handle,
            get isLost() {
              return handle.isLost;
            },
            async publishDiscovery(payloadJson: string, opts?: { attemptId?: string }) {
              events.push("attempt1:publish:start");
              expect(opts?.attemptId).toMatch(/^[0-9a-f]{32}$/);
              // Simulate a helper that performed the rename AND left an orphan temp
              // file, then timed out before its OK acknowledgment reached the parent!
              capturedAttemptTmp = join(
                dataDir,
                `${discoveryAttemptTempPrefix(opts!.attemptId!)}9999.1.tmp`
              );
              writeFileSync(capturedAttemptTmp, "orphan-temp", { mode: 0o600 });
              await origPublish(payloadJson, opts);
              events.push("attempt1:publish:renamed_then_timeout");
              throw new WriterLockRpcTimeoutError(SERVER_INSTANCE_LOCK_FILE, 1);
            },
            async release() {
              events.push("attempt1:release:start");
              await new Promise((r) => setTimeout(r, 30));
              await origRelease();
              events.push("attempt1:release:end");
            }
          };
        }
        events.push(`reconcile:acquired:${idx}`);
        return {
          ...handle,
          get isLost() {
            return handle.isLost;
          },
          async release() {
            await origRelease();
            events.push(`reconcile:released:${idx}`);
          }
        };
      };

      const controller = createServerDiscoveryController();
      try {
        const result = await controller.publish({
          enforceAuth: false,
          dbPath: null,
          baseUrl: "http://127.0.0.1:7855",
          port: 7855,
          instanceId: "timeout-after-rename"
        });
        expect(result).toBeNull();
        expect(controller.published).toBe(false);
        expect(controller.current).toBeNull();

        // Must have awaited helper release BEFORE reacquiring discovery lock for reconciliation
        expect(events.indexOf("attempt1:release:end")).toBeGreaterThanOrEqual(0);
        expect(events.indexOf("reconcile:acquired:2")).toBeGreaterThan(
          events.indexOf("attempt1:release:end")
        );
        expect(events).toContain("reconcile:released:2");

        // Timed-out attempt's orphan temp file AND matching server.instance.json must BOTH be cleaned up
        expect(capturedAttemptTmp).not.toBeNull();
        expect(existsSync(capturedAttemptTmp!)).toBe(false);
        expect(existsSync(instancePath)).toBe(false);

        // Unrelated temp file MUST remain untouched!
        expect(existsSync(unrelatedTmp)).toBe(true);
        expect(readFileSync(unrelatedTmp, "utf8")).toBe("keep-me");
      } finally {
        await controller.close().catch(() => undefined);
      }

      // Case 2: If a successor replaced server.instance.json with a DIFFERENT secret before
      // reconciliation acquires the lock, reconciliation MUST NOT delete the successor's file!
      acquireCount = 0;
      let successorSecret = "";
      wrapAcquiredLockHandle = (handle) => {
        if (!handle.lockPath.endsWith(SERVER_INSTANCE_LOCK_FILE)) return handle;
        acquireCount += 1;
        const idx = acquireCount;
        const origPublish = handle.publishDiscovery.bind(handle);
        const origRelease = handle.release.bind(handle);
        if (idx === 1) {
          return {
            ...handle,
            get isLost() {
              return handle.isLost;
            },
            async publishDiscovery(payloadJson: string, opts?: { attemptId?: string }) {
              await origPublish(payloadJson, opts);
              throw new WriterLockRpcTimeoutError(SERVER_INSTANCE_LOCK_FILE, 2);
            },
            async release() {
              await origRelease();
              // Successor takes over and writes its own server.instance.json before reconciliation
              successorSecret = "9".repeat(64);
              writeFileSync(
                instancePath,
                JSON.stringify({ secret: successorSecret, instanceId: "successor-wins" }),
                { mode: 0o600 }
              );
            }
          };
        }
        return handle;
      };

      const controller2 = createServerDiscoveryController();
      try {
        const res2 = await controller2.publish({
          enforceAuth: false,
          dbPath: null,
          baseUrl: "http://127.0.0.1:7856",
          port: 7856,
          instanceId: "timeout-loses-to-successor"
        });
        expect(res2).toBeNull();
        expect(existsSync(instancePath)).toBe(true);
        expect(JSON.parse(readFileSync(instancePath, "utf8"))).toEqual({
          secret: successorSecret,
          instanceId: "successor-wins"
        });
      } finally {
        await controller2.close().catch(() => undefined);
      }

      // Case 3: Timed-out removeDiscovery during close() awaits helper release and
      // reconciles removal under a reacquired discovery lock!
      acquireCount = 0;
      const closeEvents: string[] = [];
      wrapAcquiredLockHandle = (handle) => {
        if (!handle.lockPath.endsWith(SERVER_INSTANCE_LOCK_FILE)) return handle;
        acquireCount += 1;
        const idx = acquireCount;
        const origRelease = handle.release.bind(handle);
        if (idx === 1) {
          return {
            ...handle,
            get isLost() {
              return handle.isLost;
            },
            async removeDiscovery() {
              closeEvents.push("close:remove:timeout");
              throw new WriterLockRpcTimeoutError(SERVER_INSTANCE_LOCK_FILE, 3);
            },
            async release() {
              await origRelease();
              closeEvents.push("close:release:end");
            }
          };
        }
        closeEvents.push(`close:reconcile:acquired:${idx}`);
        return {
          ...handle,
          get isLost() {
            return handle.isLost;
          },
          async release() {
            await origRelease();
            closeEvents.push(`close:reconcile:released:${idx}`);
          }
        };
      };

      const controller3 = createServerDiscoveryController();
      const pub3 = await controller3.publish({
        enforceAuth: false,
        dbPath: null,
        baseUrl: "http://127.0.0.1:7857",
        port: 7857,
        instanceId: "timeout-on-clear"
      });
      expect(pub3).not.toBeNull();
      expect(existsSync(instancePath)).toBe(true);
      await controller3.close();
      expect(closeEvents).toEqual([
        "close:remove:timeout",
        "close:release:end",
        "close:reconcile:acquired:2",
        "close:reconcile:released:2"
      ]);
      expect(existsSync(instancePath)).toBe(false);
    },
    30_000
  );

  it.skipIf(process.platform === "win32")(
    "keeps timed-out discovery cleanup pending across lock contention instead of dropping it, and cleans up once contention clears (A1R5-9)",
    async () => {
      tempDir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-discovery-contend-")));
      const xdgDir = join(tempDir, "xdg-data");
      const dataDir = join(xdgDir, "nodetool");
      mkdirSync(dataDir, { recursive: true });
      const instancePath = join(dataDir, SERVER_INSTANCE_FILE);

      setEnv("DB_PATH", undefined);
      setEnv("DATABASE_URL", undefined);
      setEnv("XDG_DATA_HOME", xdgDir);
      setEnv("NODETOOL_ENV", "development");
      setEnv("NODETOOL_STORAGE_BACKEND", "file");

      let contenderLock: import("@nodetool-ai/config/writer-lock").WriterLockHandle | null = null;
      let orphanTempPath = "";
      let firstPublish = true;

      wrapAcquiredLockHandle = (handle) => {
        if (!handle.lockPath.endsWith(SERVER_INSTANCE_LOCK_FILE) || !firstPublish) return handle;
        firstPublish = false;
        const origRelease = handle.release.bind(handle);
        return {
          ...handle,
          get isLost() {
            return handle.isLost;
          },
          async publishDiscovery(payloadJson: string, opts?: { attemptId?: string }) {
            orphanTempPath = join(
              dataDir,
              `${discoveryAttemptTempPrefix(opts?.attemptId ?? "0".repeat(32))}1.tmp`
            );
            writeFileSync(orphanTempPath, payloadJson, { mode: 0o600 });
            writeFileSync(instancePath, payloadJson, { mode: 0o600 });
            throw new WriterLockRpcTimeoutError(SERVER_INSTANCE_LOCK_FILE, 11);
          },
          async release() {
            await origRelease();
            // Immediately grab server.instance.lock from a contender so reconcile contends past timeout!
            contenderLock = await tryAcquireWriterLock(dataDir, {
              lockFileName: SERVER_INSTANCE_LOCK_FILE,
              instanceId: "contender-holding-lock",
              appName: "nodetool-other"
            });
          }
        };
      };

      const controller = createServerDiscoveryController({
        reconcileLockTimeoutMs: 120,
        reconcileRetryIntervalMs: 60_000
      });
      try {
        const res = await controller.publish({
          enforceAuth: false,
          dbPath: null,
          baseUrl: "http://127.0.0.1:7890",
          port: 7890,
          instanceId: "contended-timeout"
        });
        expect(res).toBeNull();
        expect(contenderLock).not.toBeNull();
        // Contention timed out, so cleanup MUST remain pending (not dropped!)
        expect(controller.pendingCleanupCount).toBe(1);
        expect(existsSync(orphanTempPath)).toBe(true);
        expect(existsSync(instancePath)).toBe(true);

        // Release contender lock, then flush/close retries and removes both files
        await contenderLock!.release();
        contenderLock = null;
        await controller.close();
        expect(controller.pendingCleanupCount).toBe(0);
        expect(existsSync(orphanTempPath)).toBe(false);
        expect(existsSync(instancePath)).toBe(false);
      } finally {
        if (contenderLock) {
          await contenderLock.release().catch(() => undefined);
        }
        await controller.close().catch(() => undefined);
      }
    },
    15_000
  );

  it("keeps discovery, writer.lock, and process alive on EPERM during shutdown and recovers after child exit even if app.close() rejected (A1R5-5)", async () => {
    const { createServerTeardownCoordinator } = await import("../src/server.js");
    const Fastify = (await import("fastify")).default;

    const events: string[] = [];
    let indexerRunning = true;
    let stopShouldThrowEperm = true;
    let exitListener: (() => void) | null = null;
    const exitCodes: number[] = [];

    const coordinator = createServerTeardownCoordinator({
      markShuttingDown: () => {
        events.push("markShuttingDown");
      },
      closeParentDb: async () => {
        events.push("closeParentDb");
      },
      stopSearchIndexer: async () => {
        if (stopShouldThrowEperm) {
          events.push("stopSearchIndexer:EPERM");
          throw Object.assign(new Error("operation not permitted"), { code: "EPERM" });
        }
        events.push("stopSearchIndexer:ok");
      },
      isSearchIndexerRunning: () => indexerRunning,
      onSearchIndexerExit: (listener) => {
        exitListener = listener;
        return () => {
          if (exitListener === listener) exitListener = null;
        };
      },
      closeDiscovery: async () => {
        events.push("closeDiscovery");
      },
      releaseWriterLock: async () => {
        events.push("releaseWriterLock");
      },
      onComplete: () => {
        events.push("onComplete");
      },
      requestExit: (code) => {
        exitCodes.push(code);
        events.push(`requestExit:${code}`);
      }
    });

    // Wire into a real Fastify instance to verify failed app.close() recovery
    const server = Fastify({ logger: false });
    server.addHook("preClose", async () => {
      coordinator.beginShutdown();
    });
    server.addHook("onClose", async () => {
      await coordinator.run();
    });
    await server.listen({ port: 0, host: "127.0.0.1" });

    // Signal/shutdown attempts close -> Fastify runs onClose -> stopSearchIndexer throws EPERM
    coordinator.setPendingExitCode(1);
    await expect(server.close()).rejects.toThrow(/operation not permitted/i);

    // Must remain in awaiting_indexer_exit: NO discovery close, NO writer.lock release, NO early exit!
    expect(coordinator.state).toBe("awaiting_indexer_exit");
    expect(events).toContain("closeParentDb");
    expect(events).not.toContain("closeDiscovery");
    expect(events).not.toContain("releaseWriterLock");
    expect(exitCodes).toEqual([]);
    expect(exitListener).not.toBeNull();

    // Even though Fastify's onClose hook has already been consumed, when the child
    // later exits, the coordinator finishes discovery close, writer.lock release, and exit!
    stopShouldThrowEperm = false;
    indexerRunning = false;
    exitListener!();

    await coordinator.completed;
    expect(coordinator.state).toBe("completed");
    expect(exitCodes).toEqual([1]);
    expect(events.slice(-4)).toEqual([
      "closeDiscovery",
      "releaseWriterLock",
      "onComplete",
      "requestExit:1"
    ]);
  });

  it("marks shuttingDown and cancels pending search-indexer restart in Fastify preClose before connection drain completes (A1R5-11)", async () => {
    tempDir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-preclose-drain-")));
    const customDbDir = join(tempDir, "db");
    const xdgDir = join(tempDir, "xdg-data");
    const dbPath = join(customDbDir, "preclose.sqlite3");
    mkdirSync(customDbDir, { recursive: true });
    mkdirSync(xdgDir, { recursive: true });

    setEnv("DB_PATH", dbPath);
    setEnv("DATABASE_URL", undefined);
    setEnv("XDG_DATA_HOME", xdgDir);
    setEnv("NODETOOL_ENV", "development");
    setEnv("NODETOOL_STORAGE_BACKEND", "file");
    setEnv("PORT", "0");
    setEnv("HOST", "127.0.0.1");
    setEnv("NODETOOL_DISABLE_TRIGGERS", "1");
    setEnv("NODETOOL_SEARCH_INDEXER", "child");
    setEnv("NODETOOL_PYTHON_ON_DEMAND", "true");

    let cancelCalls = 0;
    let capturedCanStart: (() => boolean) | undefined;
    let canStartAtPreClose: boolean | null = null;
    let cancelCountBeforeOnClose = 0;
    let stopCalls = 0;

    superviseSearchIndexerHook = (_actual, opts) => {
      capturedCanStart = opts?.canStart;
      return {
        cancelPendingRestart: () => {
          cancelCalls += 1;
        },
        isRunning: () => false,
        onChildExit: () => () => undefined,
        stop: async () => {
          stopCalls += 1;
        },
        embedQuery: async () => null
      };
    };

    const { startServer } = await import("../src/server.js");
    app = await startServer({ packSource: EMPTY_PACK_SOURCE });

    const address = app.server.address();
    expect(address && typeof address === "object").toBe(true);
    const port = (address as { port: number }).port;

    // Hold an in-flight HTTP request open via raw TCP socket so Fastify enters
    // its connection-drain window between `preClose` and `onClose`!
    const { createConnection } = await import("node:net");
    const socket = createConnection({ host: "127.0.0.1", port });
    await new Promise<void>((resolve, reject) => {
      socket.once("connect", resolve);
      socket.once("error", reject);
    });
    socket.write("POST /health HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 1024\r\n\r\npartial");
    await new Promise((r) => setTimeout(r, 50));

    expect(capturedCanStart?.()).toBe(true);

    // Begin app.close() while the HTTP request is still in-flight (connection drain active)
    const closePromise = app.close();
    // Yield a macrotask so preClose runs while onClose is still blocked waiting for connection drain
    await new Promise((r) => setTimeout(r, 50));

    canStartAtPreClose = capturedCanStart ? capturedCanStart() : null;
    cancelCountBeforeOnClose = cancelCalls;
    const stopCallsBeforeDrain = stopCalls;

    // Close the socket so Fastify finishes connection drain and runs onClose
    socket.destroy();
    await closePromise;
    app = null;

    // preClose MUST have flipped canStart() to false and cancelled pending restart BEFORE onClose/stop ran!
    expect(canStartAtPreClose).toBe(false);
    expect(cancelCountBeforeOnClose).toBeGreaterThanOrEqual(1);
    expect(stopCallsBeforeDrain).toBe(0);
    expect(stopCalls).toBe(1);
  }, 20_000);

  it("initiates closeParentDb and stopSearchIndexer synchronously on tick 0 on writer.lock loss without persisting catch-up cursors (A1R6-1)", async () => {
    const { createServerTeardownCoordinator } = await import("../src/server.js");

    // Case 1: Lock loss triggers teardown directly
    const events: string[] = [];
    let cursorWrites = 0;
    let resolveBg!: () => void;
    const bgGate = new Promise<void>((res) => {
      resolveBg = res;
    });

    const coordinator = createServerTeardownCoordinator({
      markShuttingDown: () => {
        events.push("markShuttingDown");
      },
      stopBackgroundWork: async ({ persistCursors }) => {
        events.push(`stopBackgroundWork:persistCursors=${persistCursors}`);
        if (persistCursors) {
          cursorWrites += 1;
        }
        await bgGate;
        events.push("stopBackgroundWork:done");
      },
      closeParentDb: () => {
        events.push("closeParentDb:tick0");
        return Promise.resolve();
      },
      stopSearchIndexer: () => {
        events.push("stopSearchIndexer:tick0");
        return Promise.resolve();
      },
      closeDiscovery: async () => {
        events.push("closeDiscovery");
      },
      releaseWriterLock: async () => {
        events.push("releaseWriterLock");
      }
    });

    const runPromise = coordinator.run({ lockLost: true });
    // Synchronously on tick 0 (BEFORE awaiting ANY microtask), both writer shutdowns MUST have started!
    expect(events).toEqual([
      "markShuttingDown",
      "closeParentDb:tick0",
      "stopSearchIndexer:tick0"
    ]);
    expect(cursorWrites).toBe(0);

    resolveBg();
    await runPromise;

    expect(cursorWrites).toBe(0);
    expect(events).toContain("stopBackgroundWork:persistCursors=false");
    expect(events.indexOf("closeParentDb:tick0")).toBeLessThan(
      events.indexOf("stopBackgroundWork:persistCursors=false")
    );
    expect(events.indexOf("stopSearchIndexer:tick0")).toBeLessThan(
      events.indexOf("stopBackgroundWork:persistCursors=false")
    );

    // Case 2: Lock loss arrives mid-normal-shutdown while stopBackgroundWork is still pending
    const events2: string[] = [];
    let resolveSlowBg!: () => void;
    const slowBg = new Promise<void>((res) => {
      resolveSlowBg = res;
    });
    const coordinator2 = createServerTeardownCoordinator({
      markShuttingDown: () => undefined,
      stopBackgroundWork: async () => {
        events2.push("bg:start");
        await slowBg;
        events2.push("bg:end");
      },
      closeParentDb: () => {
        events2.push("closeParentDb:tick0");
        return Promise.resolve();
      },
      stopSearchIndexer: () => {
        events2.push("stopSearchIndexer:tick0");
        return Promise.resolve();
      },
      closeDiscovery: async () => {
        events2.push("closeDiscovery");
      },
      releaseWriterLock: async () => {
        events2.push("releaseWriterLock");
      }
    });

    const normalRun = coordinator2.run();
    await Promise.resolve();
    expect(events2).toEqual(["bg:start"]);

    // Lock loss arrives while bg is still blocked: closeParentDb and stopSearchIndexer MUST start synchronously on tick 0!
    void coordinator2.run({ lockLost: true });
    expect(events2).toEqual([
      "bg:start",
      "closeParentDb:tick0",
      "stopSearchIndexer:tick0"
    ]);

    resolveSlowBg();
    await normalRun;
  });

  it("propagates closeDiscovery EACCES/contention errors, holds writer.lock in awaiting_discovery_cleanup, and completes on retry (A1R6-10)", async () => {
    const { createServerTeardownCoordinator } = await import("../src/server.js");

    const events: string[] = [];
    let failDiscovery = true;
    const exitCodes: number[] = [];

    const coordinator = createServerTeardownCoordinator({
      markShuttingDown: () => {
        events.push("markShuttingDown");
      },
      closeParentDb: async () => {
        events.push("closeParentDb");
      },
      stopSearchIndexer: async () => {
        events.push("stopSearchIndexer");
      },
      closeDiscovery: async () => {
        if (failDiscovery) {
          events.push("closeDiscovery:EACCES");
          throw Object.assign(new Error("permission denied"), { code: "EACCES" });
        }
        events.push("closeDiscovery:ok");
      },
      releaseWriterLock: async () => {
        events.push("releaseWriterLock");
      },
      onComplete: () => {
        events.push("onComplete");
      },
      requestExit: (code) => {
        exitCodes.push(code);
        events.push(`requestExit:${code}`);
      },
      retryIntervalMs: 50
    });

    // First teardown attempt MUST reject with EACCES and MUST NOT release writer.lock or exit!
    await expect(coordinator.run({ exitCode: 1 })).rejects.toThrow(/permission denied/i);
    expect(coordinator.state).toBe("awaiting_discovery_cleanup");
    expect(events).not.toContain("releaseWriterLock");
    expect(events).not.toContain("onComplete");
    expect(exitCodes).toEqual([]);

    // Once permission recovers, retry (via keepalive timer or explicit run) succeeds and releases writer.lock LAST
    failDiscovery = false;
    await coordinator.completed;
    expect(coordinator.state).toBe("completed");
    expect(exitCodes).toEqual([1]);
    expect(events.slice(-4)).toEqual([
      "closeDiscovery:ok",
      "releaseWriterLock",
      "onComplete",
      "requestExit:1"
    ]);
  });

  it.skipIf(process.platform === "win32")(
    "rejects discovery controller close() when cleanup remains contended instead of silently returning with an unref timer (A1R6-10)",
    async () => {
      tempDir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-discovery-close-contend-")));
      const xdgDir = join(tempDir, "xdg-data");
      const dataDir = join(xdgDir, "nodetool");
      mkdirSync(dataDir, { recursive: true });
      const instancePath = join(dataDir, SERVER_INSTANCE_FILE);

      setEnv("DB_PATH", undefined);
      setEnv("DATABASE_URL", undefined);
      setEnv("XDG_DATA_HOME", xdgDir);
      setEnv("NODETOOL_ENV", "development");
      setEnv("NODETOOL_STORAGE_BACKEND", "file");

      let contenderLock: import("@nodetool-ai/config/writer-lock").WriterLockHandle | null = null;
      let firstPublish = true;

      wrapAcquiredLockHandle = (handle) => {
        if (!handle.lockPath.endsWith(SERVER_INSTANCE_LOCK_FILE) || !firstPublish) return handle;
        firstPublish = false;
        const origRelease = handle.release.bind(handle);
        return {
          ...handle,
          get isLost() {
            return handle.isLost;
          },
          async publishDiscovery(payloadJson: string) {
            writeFileSync(instancePath, payloadJson, { mode: 0o600 });
            throw new WriterLockRpcTimeoutError(SERVER_INSTANCE_LOCK_FILE, 21);
          },
          async release() {
            await origRelease();
            contenderLock = await tryAcquireWriterLock(dataDir, {
              lockFileName: SERVER_INSTANCE_LOCK_FILE,
              instanceId: "contender-during-close",
              appName: "nodetool-other"
            });
          }
        };
      };

      const controller = createServerDiscoveryController({
        reconcileLockTimeoutMs: 80,
        reconcileRetryIntervalMs: 60_000
      });
      try {
        await controller.publish({
          enforceAuth: false,
          dbPath: null,
          baseUrl: "http://127.0.0.1:7891",
          port: 7891,
          instanceId: "contended-close-test"
        });
        expect(controller.pendingCleanupCount).toBe(1);

        // Calling close() while contender STILL holds server.instance.lock MUST reject!
        await expect(controller.close()).rejects.toThrow(/contended/i);
        expect(controller.pendingCleanupCount).toBe(1);

        // Once contender releases lock, retrying close() drains cleanly
        await contenderLock!.release();
        contenderLock = null;
        await controller.close();
        expect(controller.pendingCleanupCount).toBe(0);
        expect(existsSync(instancePath)).toBe(false);
      } finally {
        if (contenderLock) {
          await contenderLock.release().catch(() => undefined);
        }
        await controller.close().catch(() => undefined);
      }
    },
    15_000
  );

  it.skipIf(process.platform === "win32")(
    "awaits confirmed search-indexer child exit before rethrowing late startup failure in startServer() (A1R6-2)",
    async () => {
      tempDir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-startup-eperm-")));
      const customDbDir = join(tempDir, "db");
      const xdgDir = join(tempDir, "xdg-data");
      const dbPath = join(customDbDir, "startup-eperm.sqlite3");
      mkdirSync(customDbDir, { recursive: true });
      mkdirSync(xdgDir, { recursive: true });

      setEnv("DB_PATH", dbPath);
      setEnv("DATABASE_URL", undefined);
      setEnv("XDG_DATA_HOME", xdgDir);
      setEnv("NODETOOL_ENV", "development");
      setEnv("NODETOOL_STORAGE_BACKEND", "file");
      setEnv("PORT", "0");
      setEnv("HOST", "127.0.0.1");
      setEnv("NODETOOL_DISABLE_TRIGGERS", "1");
      setEnv("NODETOOL_SEARCH_INDEXER", "child");
      setEnv("NODETOOL_PYTHON_ON_DEMAND", "true");

      let indexerRunning = true;
      let throwEpermOnStop = true;
      let childExitListener: (() => void) | null = null;
      let stopAttemptedResolve!: () => void;
      const stopAttempted = new Promise<void>((res) => {
        stopAttemptedResolve = res;
      });

      superviseSearchIndexerHook = () => ({
        cancelPendingRestart: () => undefined,
        isRunning: () => indexerRunning,
        onChildExit: (listener) => {
          childExitListener = listener;
          return () => {
            if (childExitListener === listener) childExitListener = null;
          };
        },
        stop: async () => {
          stopAttemptedResolve();
          if (throwEpermOnStop) {
            throw Object.assign(new Error("operation not permitted"), { code: "EPERM" });
          }
        },
        embedQuery: async () => null
      });

      // Fail at the VERY LAST startup settings query right before `return app`!
      getSettingHook = async (_actual, key) => {
        if (key === "NODETOOL_PYTHON_ON_DEMAND") {
          throw new Error("simulated late settings failure");
        }
        return undefined;
      };

      const { startServer } = await import("../src/server.js");
      let startSettled = false;
      const startPromise = startServer({ packSource: EMPTY_PACK_SOURCE }).finally(() => {
        startSettled = true;
      });
      startPromise.catch(() => undefined);

      await stopAttempted;
      await new Promise((r) => setTimeout(r, 80));

      // startServer() MUST NOT rethrow while the EPERM-blocked indexer child is still alive,
      // and writer.lock MUST still be held!
      expect(startSettled).toBe(false);
      expect(await tryAcquireWriterLock(customDbDir, "contender-during-eperm")).toBeNull();

      // Now child exits -> teardown completes -> writer.lock released -> startServer() rethrows!
      throwEpermOnStop = false;
      indexerRunning = false;
      childExitListener?.();

      await expect(startPromise).rejects.toThrow(/simulated late settings failure/);
      const reacquired = await tryAcquireWriterLock(customDbDir, "contender-after-exit");
      expect(reacquired).not.toBeNull();
      await reacquired?.release();
    },
    20_000
  );

  it.skipIf(process.platform === "win32")(
    "installs SIGTERM handler before forking indexer and running seeds, routing startup SIGTERM cleanly through teardown (A1R6-3)",
    async () => {
      tempDir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-sigterm-seeds-")));
      const customDbDir = join(tempDir, "db");
      const xdgDir = join(tempDir, "xdg-data");
      const dbPath = join(customDbDir, "sigterm-seeds.sqlite3");
      mkdirSync(customDbDir, { recursive: true });
      mkdirSync(xdgDir, { recursive: true });

      setEnv("DB_PATH", dbPath);
      setEnv("DATABASE_URL", undefined);
      setEnv("XDG_DATA_HOME", xdgDir);
      setEnv("NODETOOL_ENV", "development");
      setEnv("NODETOOL_STORAGE_BACKEND", "file");
      setEnv("PORT", "0");
      setEnv("HOST", "127.0.0.1");
      setEnv("NODETOOL_DISABLE_TRIGGERS", "1");
      setEnv("NODETOOL_SEARCH_INDEXER", "child");
      setEnv("NODETOOL_PYTHON_ON_DEMAND", "true");

      let indexerStopped = false;
      let seedsEnteredResolve!: () => void;
      const seedsEntered = new Promise<void>((res) => {
        seedsEnteredResolve = res;
      });
      let releaseSeeds!: () => void;
      const seedsGate = new Promise<void>((res) => {
        releaseSeeds = res;
      });
      let exitCodeObserved: number | null = null;
      let resolveExitObserved!: () => void;
      const exitObserved = new Promise<void>((res) => {
        resolveExitObserved = res;
      });

      superviseSearchIndexerHook = () => ({
        cancelPendingRestart: () => undefined,
        isRunning: () => !indexerStopped,
        onChildExit: () => () => undefined,
        stop: async () => {
          indexerStopped = true;
        },
        embedQuery: async () => null
      });

      runSeedsHook = async () => {
        seedsEnteredResolve();
        await seedsGate;
      };

      const { startServer } = await import("../src/server.js");
      const startPromise = startServer({
        packSource: EMPTY_PACK_SOURCE,
        requestExit: (code) => {
          exitCodeObserved = code;
          resolveExitObserved();
        }
      });
      startPromise.catch(() => undefined);

      // Wait until the server has acquired writer.lock, forked the indexer, and entered runSeeds()
      await seedsEntered;
      expect(await tryAcquireWriterLock(customDbDir, "contender-during-seeds")).toBeNull();

      // Emit SIGTERM DURING runSeeds() — early signal handler MUST intercept it and run teardown!
      process.emit("SIGTERM");
      releaseSeeds();

      await Promise.race([
        exitObserved,
        new Promise<void>((_, rej) =>
          setTimeout(() => rej(new Error("Timed out waiting for startup SIGTERM teardown")), 5_000)
        )
      ]);
      await expect(startPromise).rejects.toThrow();

      expect(indexerStopped).toBe(true);
      expect(exitCodeObserved).toBe(0);
      const reacquired = await tryAcquireWriterLock(customDbDir, "contender-after-sigterm");
      expect(reacquired).not.toBeNull();
      await reacquired?.release();
    },
    20_000
  );

  it("retains writer.lock handle on release EPERM, retries under coordinator keepalive, and completes only after confirmed release (A1R7-1)", async () => {
    const { createServerTeardownCoordinator } = await import("../src/server.js");

    const events: string[] = [];
    let releaseAttempts = 0;
    let blockRelease = true;
    const exitCodes: number[] = [];

    const coordinator = createServerTeardownCoordinator({
      markShuttingDown: () => {
        events.push("markShuttingDown");
      },
      closeParentDb: async () => {
        events.push("closeParentDb");
      },
      stopSearchIndexer: async () => {
        events.push("stopSearchIndexer");
      },
      closeDiscovery: async () => {
        events.push("closeDiscovery");
      },
      releaseWriterLock: async () => {
        releaseAttempts += 1;
        if (blockRelease) {
          events.push(`releaseWriterLock:EPERM:${releaseAttempts}`);
          throw Object.assign(new Error("operation not permitted"), { code: "EPERM" });
        }
        events.push(`releaseWriterLock:ok:${releaseAttempts}`);
      },
      onComplete: () => {
        events.push("onComplete");
      },
      requestExit: (code) => {
        exitCodes.push(code);
        events.push(`requestExit:${code}`);
      },
      retryIntervalMs: 30
    });

    // First teardown attempt rejects with EPERM and enters awaiting_writer_lock_release
    await expect(coordinator.run({ exitCode: 1 })).rejects.toThrow(/operation not permitted/i);
    expect(coordinator.state).toBe("awaiting_writer_lock_release");
    expect(events).not.toContain("onComplete");
    expect(exitCodes).toEqual([]);

    // Unblock release -> keepalive timer retries and completes teardown before permitting exit
    blockRelease = false;
    await coordinator.completed;
    expect(coordinator.state).toBe("completed");
    expect(releaseAttempts).toBeGreaterThanOrEqual(2);
    expect(exitCodes).toEqual([1]);
    expect(events.slice(-3)).toEqual([
      `releaseWriterLock:ok:${releaseAttempts}`,
      "onComplete",
      "requestExit:1"
    ]);
  });

  it.skipIf(process.platform === "win32")(
    "retains failed publication and reconciliation discovery lock handles on EPERM and retries releasing them BEFORE reacquiring (A1R7-2)",
    async () => {
      tempDir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-discovery-retain-")));
      const xdgDir = join(tempDir, "xdg-data");
      const dataDir = join(xdgDir, "nodetool");
      mkdirSync(dataDir, { recursive: true });
      const instancePath = join(dataDir, SERVER_INSTANCE_FILE);

      setEnv("DB_PATH", undefined);
      setEnv("DATABASE_URL", undefined);
      setEnv("XDG_DATA_HOME", xdgDir);
      setEnv("NODETOOL_ENV", "development");
      setEnv("NODETOOL_STORAGE_BACKEND", "file");

      // Part A: Publication lock fails release() with EPERM on first close()
      let blockPubRelease = true;
      let pubReleaseCalls = 0;
      let acquireCalls = 0;
      wrapAcquiredLockHandle = (handle) => {
        if (!handle.lockPath.endsWith(SERVER_INSTANCE_LOCK_FILE)) return handle;
        acquireCalls += 1;
        const origRelease = handle.release.bind(handle);
        return {
          ...handle,
          get isLost() {
            return handle.isLost;
          },
          async release() {
            pubReleaseCalls += 1;
            if (blockPubRelease) {
              throw Object.assign(new Error("operation not permitted"), { code: "EPERM" });
            }
            await origRelease();
          }
        };
      };

      const controller = createServerDiscoveryController({
        reconcileLockTimeoutMs: 100,
        reconcileRetryIntervalMs: 60_000
      });
      try {
        const published = await controller.publish({
          enforceAuth: false,
          dbPath: null,
          baseUrl: "http://127.0.0.1:7892",
          port: 7892,
          instanceId: "retain-pub-lock"
        });
        expect(published).not.toBeNull();
        expect(acquireCalls).toBe(1);

        // First close() MUST reject with EPERM and retain handle (never forget it)
        await expect(controller.close()).rejects.toThrow(/operation not permitted/i);
        expect(pubReleaseCalls).toBe(1);
        expect(acquireCalls).toBe(1);

        // Unblock release -> retry close() releases the retained handle WITHOUT reacquiring
        blockPubRelease = false;
        await controller.close();
        expect(pubReleaseCalls).toBe(2);
        expect(acquireCalls).toBe(1);
        expect(existsSync(instancePath)).toBe(false);
      } finally {
        blockPubRelease = false;
        await controller.close().catch(() => undefined);
      }

      // Part B: Reconciliation lock fails release() with EPERM -> retained and retried BEFORE any new acquire
      let pubCallCount = 0;
      let blockReconcileRelease = true;
      let reconcileReleaseCalls = 0;
      let totalAcquires = 0;
      wrapAcquiredLockHandle = (handle) => {
        if (!handle.lockPath.endsWith(SERVER_INSTANCE_LOCK_FILE)) return handle;
        totalAcquires += 1;
        const idx = totalAcquires;
        const origRelease = handle.release.bind(handle);
        if (idx === 1) {
          return {
            ...handle,
            get isLost() {
              return handle.isLost;
            },
            async publishDiscovery(payloadJson: string) {
              pubCallCount += 1;
              writeFileSync(instancePath, payloadJson, { mode: 0o600 });
              throw new WriterLockRpcTimeoutError(SERVER_INSTANCE_LOCK_FILE, 42);
            }
          };
        }
        return {
          ...handle,
          get isLost() {
            return handle.isLost;
          },
          async release() {
            reconcileReleaseCalls += 1;
            if (blockReconcileRelease) {
              throw Object.assign(new Error("reconcile EPERM"), { code: "EPERM" });
            }
            await origRelease();
          }
        };
      };

      const controller2 = createServerDiscoveryController({
        reconcileLockTimeoutMs: 100,
        reconcileRetryIntervalMs: 60_000
      });
      try {
        await controller2.publish({
          enforceAuth: false,
          dbPath: null,
          baseUrl: "http://127.0.0.1:7893",
          port: 7893,
          instanceId: "retain-reconcile-lock"
        });
        expect(pubCallCount).toBe(1);
        expect(totalAcquires).toBe(2);
        expect(reconcileReleaseCalls).toBe(1);

        // close() retries releasing the retained reconciliation handle BEFORE reacquiring
        await expect(controller2.close()).rejects.toThrow(/reconcile EPERM/i);
        expect(reconcileReleaseCalls).toBe(2);
        expect(totalAcquires).toBe(2);

        // Once unblocked, retry releases the retained handle cleanly
        blockReconcileRelease = false;
        await controller2.close();
        expect(reconcileReleaseCalls).toBe(3);
        expect(existsSync(instancePath)).toBe(false);
      } finally {
        blockReconcileRelease = false;
        await controller2.close().catch(() => undefined);
      }
    },
    20_000
  );

  it.skipIf(process.platform === "win32")(
    "awaits pending startup writer.lock acquisition and pending PostgreSQL open on SIGTERM before completing teardown (A1R7-3)",
    async () => {
      // Part A: SIGTERM while tryAcquireWriterLockDetailed() is pending
      tempDir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-pending-acquire-")));
      const customDbDir = join(tempDir, "db");
      const xdgDir = join(tempDir, "xdg-data");
      const dbPath = join(customDbDir, "pending-acquire.sqlite3");
      mkdirSync(customDbDir, { recursive: true });
      mkdirSync(xdgDir, { recursive: true });

      setEnv("DB_PATH", dbPath);
      setEnv("DATABASE_URL", undefined);
      setEnv("XDG_DATA_HOME", xdgDir);
      setEnv("NODETOOL_ENV", "development");
      setEnv("NODETOOL_STORAGE_BACKEND", "file");
      setEnv("PORT", "0");
      setEnv("HOST", "127.0.0.1");
      setEnv("NODETOOL_DISABLE_TRIGGERS", "1");
      setEnv("NODETOOL_SEARCH_INDEXER", "off");
      setEnv("NODETOOL_PYTHON_ON_DEMAND", "true");

      let acquireEnteredResolve!: () => void;
      const acquireEntered = new Promise<void>((res) => {
        acquireEnteredResolve = res;
      });
      let allowAcquireResolve!: () => void;
      const allowAcquire = new Promise<void>((res) => {
        allowAcquireResolve = res;
      });
      let exitCodeObserved: number | null = null;
      let resolveExitObserved!: () => void;
      const exitObserved = new Promise<void>((res) => {
        resolveExitObserved = res;
      });

      tryAcquireWriterLockHook = async (actual, ...args) => {
        acquireEnteredResolve();
        await allowAcquire;
        return actual(...args);
      };

      const { startServer } = await import("../src/server.js");
      const startPromise = startServer({
        packSource: EMPTY_PACK_SOURCE,
        requestExit: (code) => {
          exitCodeObserved = code;
          resolveExitObserved();
        }
      });
      startPromise.catch(() => undefined);

      await acquireEntered;
      // Fire SIGTERM while writer.lock acquisition is STILL pending!
      process.emit("SIGTERM");
      await new Promise((r) => setTimeout(r, 80));

      // Teardown MUST NOT mark complete or permit exit while acquisition is still pending
      expect(exitCodeObserved).toBeNull();

      // Release acquisition -> late handle is captured & released -> teardown completes!
      allowAcquireResolve();
      await Promise.race([
        exitObserved,
        new Promise<void>((_, rej) =>
          setTimeout(() => rej(new Error("Timed out waiting for pending-acquire teardown")), 5_000)
        )
      ]);
      await expect(startPromise).rejects.toThrow(/shutting down/i);
      expect(exitCodeObserved).toBe(0);
      // SQLite was never opened and writer.lock is cleanly released
      expect(() => getRawDb()).toThrow(/not initialized/i);
      const reacquired = await tryAcquireWriterLock(customDbDir, "after-pending-acquire");
      expect(reacquired).not.toBeNull();
      await reacquired?.release();

      // Part B: SIGTERM while initPostgresDb() is pending
      tryAcquireWriterLockHook = null;
      setEnv("DATABASE_URL", "postgres://user:pass@127.0.0.1:5432/nodetool");
      setEnv("DB_PATH", undefined);

      let pgEnteredResolve!: () => void;
      const pgEntered = new Promise<void>((res) => {
        pgEnteredResolve = res;
      });
      let allowPgResolve!: () => void;
      const allowPg = new Promise<void>((res) => {
        allowPgResolve = res;
      });
      let pgClosed = false;
      let pgExitCode: number | null = null;
      let resolvePgExit!: () => void;
      const pgExitObserved = new Promise<void>((res) => {
        resolvePgExit = res;
      });

      initPostgresDbHook = async () => {
        pgEnteredResolve();
        await allowPg;
      };
      closeDbHook = async (actual) => {
        pgClosed = true;
        await actual();
      };

      const pgStartPromise = startServer({
        packSource: EMPTY_PACK_SOURCE,
        requestExit: (code) => {
          pgExitCode = code;
          resolvePgExit();
        }
      });
      pgStartPromise.catch(() => undefined);

      await pgEntered;
      process.emit("SIGTERM");
      await new Promise((r) => setTimeout(r, 80));

      // Teardown MUST wait for pending initPostgresDb() before completing
      expect(pgExitCode).toBeNull();
      expect(pgClosed).toBe(false);

      allowPgResolve();
      await Promise.race([
        pgExitObserved,
        new Promise<void>((_, rej) =>
          setTimeout(() => rej(new Error("Timed out waiting for pending-pg teardown")), 5_000)
        )
      ]);
      await expect(pgStartPromise).rejects.toThrow(/shutting down/i);
      expect(pgClosed).toBe(true);
      expect(pgExitCode).toBe(0);
    },
    20_000
  );

  it.skipIf(process.platform === "win32")(
    "invokes search indexer stop() synchronously on tick 0 so lock loss and normal shutdown converge before microtask cleanup (A1R7-4)",
    async () => {
      tempDir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-sync-indexer-stop-")));
      const customDbDir = join(tempDir, "db");
      const xdgDir = join(tempDir, "xdg-data");
      const dbPath = join(customDbDir, "sync-stop.sqlite3");
      mkdirSync(customDbDir, { recursive: true });
      mkdirSync(xdgDir, { recursive: true });

      setEnv("DB_PATH", dbPath);
      setEnv("DATABASE_URL", undefined);
      setEnv("XDG_DATA_HOME", xdgDir);
      setEnv("NODETOOL_ENV", "development");
      setEnv("NODETOOL_STORAGE_BACKEND", "file");
      setEnv("PORT", "0");
      setEnv("HOST", "127.0.0.1");
      setEnv("NODETOOL_DISABLE_TRIGGERS", "1");
      setEnv("NODETOOL_SEARCH_INDEXER", "child");
      setEnv("NODETOOL_PYTHON_ON_DEMAND", "true");

      const events: string[] = [];
      let stopCalls = 0;
      let capturedOnLost: ((reason: string) => void | Promise<void>) | null = null;
      let resolveStop!: () => void;
      const stopGate = new Promise<void>((res) => {
        resolveStop = res;
      });

      tryAcquireWriterLockHook = async (actual, dir, opts) => {
        if (typeof opts === "object" && opts && (!opts.lockFileName || opts.lockFileName === WRITER_LOCK_FILE)) {
          capturedOnLost = opts.onLost ?? null;
        }
        return actual(dir, opts);
      };

      superviseSearchIndexerHook = () => ({
        cancelPendingRestart: () => undefined,
        isRunning: () => stopCalls === 0,
        onChildExit: () => () => undefined,
        stop: () => {
          stopCalls += 1;
          events.push("indexer.stop:sync");
          return stopGate;
        },
        embedQuery: async () => null
      });

      const { startServer } = await import("../src/server.js");
      app = await startServer({
        packSource: EMPTY_PACK_SOURCE,
        requestExit: () => undefined
      });

      expect(capturedOnLost).not.toBeNull();

      // Queue normal app.close() AND trigger lock loss in the EXACT SAME TURN.
      // `indexer.stop()` MUST be invoked synchronously before any microtask!
      queueMicrotask(() => {
        events.push("microtask");
      });
      const closePromise = app.close();
      const lossPromise = Promise.resolve(capturedOnLost!("same-turn lock loss"));

      // Before awaiting anything, indexer.stop() MUST ALREADY have been called synchronously!
      expect(events).toEqual(["indexer.stop:sync"]);
      expect(stopCalls).toBe(1);

      resolveStop();
      await Promise.all([closePromise, lossPromise]);
      expect(stopCalls).toBe(1);
      app = null;
    },
    20_000
  );

  it("revokes live shouldPersistCursors() immediately when lock loss arrives during normal teardown (A1R7-5)", async () => {
    const { createServerTeardownCoordinator } = await import("../src/server.js");

    let capturedShouldPersist: (() => boolean) | null = null;
    let resolveBg!: () => void;
    const bgGate = new Promise<void>((res) => {
      resolveBg = res;
    });

    const coordinator = createServerTeardownCoordinator({
      markShuttingDown: () => undefined,
      stopBackgroundWork: async (opts) => {
        capturedShouldPersist = opts.shouldPersistCursors;
        expect(opts.persistCursors).toBe(true);
        expect(opts.shouldPersistCursors()).toBe(true);
        await bgGate;
      },
      closeParentDb: async () => undefined,
      stopSearchIndexer: async () => undefined,
      closeDiscovery: async () => undefined,
      releaseWriterLock: async () => undefined
    });

    const normalRun = coordinator.run();
    await Promise.resolve();
    expect(capturedShouldPersist).not.toBeNull();
    expect(capturedShouldPersist!()).toBe(true);

    // Lock loss arrives mid-teardown -> live getter IMMEDIATELY returns false!
    void coordinator.run({ lockLost: true });
    expect(capturedShouldPersist!()).toBe(false);

    resolveBg();
    await normalRun;
  });

  it.skipIf(process.platform === "win32")(
    "places job-cancel poller and TLS redirect listener inside startup teardown protection and closes them on startup failure (A1R7-12)",
    async () => {
      tempDir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-tls-redirect-")));
      const customDbDir = join(tempDir, "db");
      const xdgDir = join(tempDir, "xdg-data");
      const dbPath = join(customDbDir, "tls.sqlite3");
      const certPath = join(tempDir, "cert.pem");
      const keyPath = join(tempDir, "key.pem");
      mkdirSync(customDbDir, { recursive: true });
      mkdirSync(xdgDir, { recursive: true });

      // Generate a disposable self-signed cert/key for TLS testing
      execFileSync(
        "openssl",
        [
          "req",
          "-x509",
          "-newkey",
          "rsa:2048",
          "-keyout",
          keyPath,
          "-out",
          certPath,
          "-days",
          "1",
          "-nodes",
          "-subj",
          "/CN=127.0.0.1"
        ],
        { stdio: "ignore" }
      );

      // Occupy an ephemeral port to trigger EADDRINUSE on main app.listen(),
      // and reserve a second free port for REDIRECT_PORT.
      const occupyPort = (): Promise<{ server: import("node:net").Server; port: number }> =>
        new Promise((resolve, reject) => {
          const s = createNetServer();
          s.once("error", reject);
          s.listen(0, "127.0.0.1", () => {
            const addr = s.address();
            if (!addr || typeof addr === "string") {
              s.close();
              reject(new Error("failed to get port"));
              return;
            }
            resolve({ server: s, port: addr.port });
          });
        });

      const occupied = await occupyPort();
      const redirectProbe = await occupyPort();
      const redirectPort = redirectProbe.port;
      await new Promise<void>((res) => redirectProbe.server.close(() => res()));

      let pollerStopped = 0;
      startJobCancelPollerHook = () => () => {
        pollerStopped += 1;
      };

      setEnv("DB_PATH", dbPath);
      setEnv("DATABASE_URL", undefined);
      setEnv("XDG_DATA_HOME", xdgDir);
      setEnv("NODETOOL_ENV", "development");
      setEnv("NODETOOL_STORAGE_BACKEND", "file");
      setEnv("HOST", "127.0.0.1");
      setEnv("PORT", String(occupied.port));
      setEnv("TLS_CERT", certPath);
      setEnv("TLS_KEY", keyPath);
      setEnv("REDIRECT_PORT", String(redirectPort));
      setEnv("NODETOOL_DISABLE_TRIGGERS", "1");
      setEnv("NODETOOL_SEARCH_INDEXER", "off");
      setEnv("NODETOOL_PYTHON_ON_DEMAND", "true");

      const { startServer } = await import("../src/server.js");
      try {
        // Case A: Main port occupied -> startServer() rejects, poller stopped, redirect port stays free!
        await expect(startServer({ packSource: EMPTY_PACK_SOURCE })).rejects.toThrow(/EADDRINUSE/i);
        expect(pollerStopped).toBe(1);

        // Verify redirectPort is NOT bound by a leaked redirect listener
        const checkFreeA = createNetServer();
        await new Promise<void>((res, rej) => {
          checkFreeA.once("error", rej);
          checkFreeA.listen(redirectPort, "0.0.0.0", () => {
            checkFreeA.close(() => res());
          });
        });

        // Case B: Main port binds (PORT=0), TLS redirect binds, then writer.lock is busy ->
        // teardown MUST close redirect listener and stop job-cancel poller before rejecting!
        setEnv("PORT", "0");
        const external = await spawnExternalFlock(join(customDbDir, WRITER_LOCK_FILE), {
          pid: 99991,
          appName: "nodetool-other"
        });
        expect(external.status).toBe("locked");
        if (external.status === "locked") holder = external.holder;

        await expect(startServer({ packSource: EMPTY_PACK_SOURCE })).rejects.toBeInstanceOf(
          WriterLockBusyError
        );
        expect(pollerStopped).toBe(2);

        // Verify redirectPort was closed by teardown and can immediately be rebound!
        const checkFreeB = createNetServer();
        await new Promise<void>((res, rej) => {
          checkFreeB.once("error", rej);
          checkFreeB.listen(redirectPort, "0.0.0.0", () => {
            checkFreeB.close(() => res());
          });
        });
      } finally {
        await new Promise<void>((res) => occupied.server.close(() => res()));
      }
    },
    20_000
  );

  it.skipIf(process.platform === "win32")(
    "does not start maintenance workers or history timers when teardown runs while startup awaits initMasterKey() (A1R7-13)",
    async () => {
      tempDir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-masterkey-shutdown-")));
      const customDbDir = join(tempDir, "db");
      const xdgDir = join(tempDir, "xdg-data");
      const dbPath = join(customDbDir, "masterkey-shutdown.sqlite3");
      mkdirSync(customDbDir, { recursive: true });
      mkdirSync(xdgDir, { recursive: true });

      setEnv("DB_PATH", dbPath);
      setEnv("DATABASE_URL", undefined);
      setEnv("XDG_DATA_HOME", xdgDir);
      setEnv("NODETOOL_ENV", "development");
      setEnv("NODETOOL_STORAGE_BACKEND", "file");
      setEnv("PORT", "0");
      setEnv("HOST", "127.0.0.1");
      setEnv("NODETOOL_DISABLE_TRIGGERS", "1");
      setEnv("NODETOOL_SEARCH_INDEXER", "off");
      setEnv("NODETOOL_PYTHON_ON_DEMAND", "true");

      let masterKeyEnteredResolve!: () => void;
      const masterKeyEntered = new Promise<void>((res) => {
        masterKeyEnteredResolve = res;
      });
      let allowMasterKeyResolve!: () => void;
      const allowMasterKey = new Promise<void>((res) => {
        allowMasterKeyResolve = res;
      });
      let maintenanceWorkerStarts = 0;
      let exitCodeObserved: number | null = null;
      let resolveExitObserved!: () => void;
      const exitObserved = new Promise<void>((res) => {
        resolveExitObserved = res;
      });

      initMasterKeyHook = async () => {
        masterKeyEnteredResolve();
        await allowMasterKey;
      };
      startGenerationReconcileWorkerHook = () => {
        maintenanceWorkerStarts += 1;
        return () => undefined;
      };

      const { startServer } = await import("../src/server.js");
      const startPromise = startServer({
        packSource: EMPTY_PACK_SOURCE,
        requestExit: (code) => {
          exitCodeObserved = code;
          resolveExitObserved();
        }
      });
      startPromise.catch(() => undefined);

      // Pause startup inside initMasterKey(), fire SIGTERM, and wait for teardown to finish!
      await masterKeyEntered;
      process.emit("SIGTERM");
      await Promise.race([
        exitObserved,
        new Promise<void>((_, rej) =>
          setTimeout(() => rej(new Error("Timed out waiting for masterKey SIGTERM teardown")), 5_000)
        )
      ]);
      expect(exitCodeObserved).toBe(0);

      // Now let initMasterKey() resolve — startup MUST abort before starting any maintenance workers!
      allowMasterKeyResolve();
      await expect(startPromise).rejects.toThrow(/shutting down/i);
      expect(maintenanceWorkerStarts).toBe(0);
    },
    20_000
  );

  it.skipIf(process.platform === "win32")(
    "blocks discovery cleanup and writer.lock release while a live SQLite iterator prevents sqlite.close(), then retries until native close succeeds (A1R8-1)",
    async () => {
      tempDir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-server-a1r8-1-")));
      const customDbDir = join(tempDir, "db");
      const xdgDir = join(tempDir, "xdg-data");
      const dbPath = join(customDbDir, "busy-close.sqlite3");
      mkdirSync(customDbDir, { recursive: true });
      mkdirSync(xdgDir, { recursive: true });

      setEnv("DB_PATH", dbPath);
      setEnv("DATABASE_URL", undefined);
      setEnv("XDG_DATA_HOME", xdgDir);
      setEnv("NODETOOL_ENV", "development");
      setEnv("NODETOOL_STORAGE_BACKEND", "file");
      setEnv("PORT", "0");
      setEnv("HOST", "127.0.0.1");
      setEnv("NODETOOL_DISABLE_TRIGGERS", "1");
      setEnv("NODETOOL_SEARCH_INDEXER", "off");
      setEnv("NODETOOL_PYTHON_ON_DEMAND", "true");

      const { startServer, createServerTeardownCoordinator } = await import("../src/server.js");
      app = await startServer({ packSource: EMPTY_PACK_SOURCE });

      const raw = getRawDb();
      const originalClose = raw.close.bind(raw);
      let failClose = true;
      raw.close = () => {
        if (failClose) {
          throw new Error("unable to close due to unfinalized statements or unfinished backups");
        }
        originalClose();
      };

      try {
        // Closing server while sqlite.close() fails MUST reject, keep SQLite open/retained,
        // and keep writer.lock held!
        await expect(app.close()).rejects.toThrow(/busy|unfinalized|unable to close|cannot close/i);
        expect(raw.isOpen).toBe(true);
        expect(await tryAcquireWriterLock(customDbDir, "contender-while-sqlite-busy")).toBeNull();
      } finally {
        failClose = false;
        raw.close = originalClose;
      }

      // Once sqlite.close() succeeds, teardown keepalive retries closeParentDb() ->
      // closes SQLite cleanly and releases writer.lock!
      await vi.waitFor(
        async () => {
          expect(raw.isOpen).toBe(false);
          const probe = await tryAcquireWriterLock(customDbDir, "after-native-close");
          expect(probe).not.toBeNull();
          await probe?.release();
        },
        { timeout: 5_000 }
      );
      app = null;

      // Also verify coordinator enters awaiting_db_close and blocks discovery + writer.lock
      // release until closeParentDb() succeeds on retry.
      let blockDbClose = true;
      let dbCloseAttempts = 0;
      let discoveryClosed = false;
      let lockReleased = false;
      const coord = createServerTeardownCoordinator({
        retryIntervalMs: 25,
        markShuttingDown: () => undefined,
        closeParentDb: async () => {
          dbCloseAttempts += 1;
          if (blockDbClose) {
            throw new Error("unable to close due to unfinalized statements");
          }
        },
        stopSearchIndexer: async () => undefined,
        closeDiscovery: async () => {
          discoveryClosed = true;
        },
        releaseWriterLock: async () => {
          lockReleased = true;
        }
      });

      await expect(coord.run()).rejects.toThrow(/unfinalized statements/i);
      expect(coord.state).toBe("awaiting_db_close");
      expect(discoveryClosed).toBe(false);
      expect(lockReleased).toBe(false);

      blockDbClose = false;
      await coord.completed;
      expect(dbCloseAttempts).toBeGreaterThanOrEqual(2);
      expect(discoveryClosed).toBe(true);
      expect(lockReleased).toBe(true);
      expect(coord.state).toBe("completed");
    },
    20_000
  );

  it.skipIf(process.platform === "win32")(
    "propagates combined error and schedules retry when discovery publish fails preparation or times out and release throws EPERM (A1R8-7)",
    async () => {
      tempDir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-discovery-a1r8-7-")));
      const xdgDir = join(tempDir, "xdg-data");
      const dataDir = join(xdgDir, "nodetool");
      mkdirSync(dataDir, { recursive: true });
      const instancePath = join(dataDir, SERVER_INSTANCE_FILE);

      setEnv("DB_PATH", undefined);
      setEnv("DATABASE_URL", undefined);
      setEnv("XDG_DATA_HOME", xdgDir);
      setEnv("NODETOOL_ENV", "development");
      setEnv("NODETOOL_STORAGE_BACKEND", "file");

      // Part A: Preparation failure (beforeRename throws) + release() rejects with EPERM
      let blockReleaseA = true;
      let releaseCallsA = 0;
      wrapAcquiredLockHandle = (handle) => {
        if (!handle.lockPath.endsWith(SERVER_INSTANCE_LOCK_FILE)) return handle;
        const origRelease = handle.release.bind(handle);
        return {
          ...handle,
          get isLost() {
            return handle.isLost;
          },
          async release() {
            releaseCallsA += 1;
            if (blockReleaseA) {
              throw Object.assign(new Error("prep release EPERM"), { code: "EPERM" });
            }
            await origRelease();
          }
        };
      };

      const controllerA = createServerDiscoveryController({
        reconcileRetryIntervalMs: 30,
        beforeRename: async () => {
          throw new Error("preparation exploded");
        }
      });
      try {
        let caughtA: unknown;
        try {
          await controllerA.publish({
            enforceAuth: false,
            dbPath: null,
            baseUrl: "http://127.0.0.1:7895",
            port: 7895,
            instanceId: "a1r8-7-prep"
          });
        } catch (err) {
          caughtA = err;
        }
        expect(caughtA).toBeInstanceOf(AggregateError);
        const aggA = caughtA as AggregateError;
        expect(aggA.message).toMatch(/preparation exploded/i);
        expect(aggA.message).toMatch(/prep release EPERM/i);
        expect(releaseCallsA).toBe(1);

        // Retry timer MUST automatically retry releasing the retained handle once EPERM clears!
        blockReleaseA = false;
        await vi.waitFor(
          async () => {
            expect(releaseCallsA).toBeGreaterThanOrEqual(2);
            const probe = await tryAcquireWriterLock(dataDir, {
              lockFileName: SERVER_INSTANCE_LOCK_FILE,
              instanceId: "probe-after-prep-retry"
            });
            expect(probe).not.toBeNull();
            await probe?.release();
          },
          { timeout: 3_000 }
        );
      } finally {
        blockReleaseA = false;
        await controllerA.close().catch(() => undefined);
      }

      // Part B: publishDiscovery RPC timeout + release() rejects with EPERM
      let blockReleaseB = true;
      let releaseCallsB = 0;
      let acquireIdxB = 0;
      wrapAcquiredLockHandle = (handle) => {
        if (!handle.lockPath.endsWith(SERVER_INSTANCE_LOCK_FILE)) return handle;
        acquireIdxB += 1;
        const idx = acquireIdxB;
        const origRelease = handle.release.bind(handle);
        if (idx === 1) {
          return {
            ...handle,
            get isLost() {
              return handle.isLost;
            },
            async publishDiscovery(payloadJson: string) {
              writeFileSync(instancePath, payloadJson, { mode: 0o600 });
              throw new WriterLockRpcTimeoutError(SERVER_INSTANCE_LOCK_FILE, 55);
            },
            async release() {
              releaseCallsB += 1;
              if (blockReleaseB) {
                throw Object.assign(new Error("timeout release EPERM"), { code: "EPERM" });
              }
              await origRelease();
            }
          };
        }
        return handle;
      };

      const controllerB = createServerDiscoveryController({
        reconcileLockTimeoutMs: 500,
        reconcileRetryIntervalMs: 30
      });
      try {
        let caughtB: unknown;
        try {
          await controllerB.publish({
            enforceAuth: false,
            dbPath: null,
            baseUrl: "http://127.0.0.1:7896",
            port: 7896,
            instanceId: "a1r8-7-timeout"
          });
        } catch (err) {
          caughtB = err;
        }
        expect(caughtB).toBeInstanceOf(AggregateError);
        const aggB = caughtB as AggregateError;
        expect(aggB.message).toMatch(/timed out/i);
        expect(aggB.message).toMatch(/timeout release EPERM/i);
        expect(releaseCallsB).toBe(1);
        expect(existsSync(instancePath)).toBe(true);

        // Once EPERM clears, the scheduled retry timer releases the retained handle
        // AND reconciles the orphaned discovery file!
        blockReleaseB = false;
        await vi.waitFor(
          () => {
            expect(releaseCallsB).toBeGreaterThanOrEqual(2);
            expect(existsSync(instancePath)).toBe(false);
          },
          { timeout: 3_000 }
        );
      } finally {
        blockReleaseB = false;
        await controllerB.close().catch(() => undefined);
      }
    },
    20_000
  );

  it.skipIf(process.platform === "win32")(
    "awaits pending PostgreSQL ResourceChangeChannel open and calls full channel.close() BEFORE closing the main pool on shutdown (A1R8-12)",
    async () => {
      tempDir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-pg-channel-a1r8-12-")));
      const xdgDir = join(tempDir, "xdg-data");
      mkdirSync(xdgDir, { recursive: true });

      setEnv("DB_PATH", undefined);
      setEnv("DATABASE_URL", "postgres://user:pass@127.0.0.1:5432/nodetool");
      setEnv("NODETOOL_INSTANCE_ID", "pg-inst-a1r8-12");
      setEnv("XDG_DATA_HOME", xdgDir);
      setEnv("NODETOOL_ENV", "development");
      setEnv("NODETOOL_STORAGE_BACKEND", "file");
      setEnv("PORT", "0");
      setEnv("HOST", "127.0.0.1");
      setEnv("NODETOOL_DISABLE_TRIGGERS", "1");
      setEnv("NODETOOL_SEARCH_INDEXER", "off");
      setEnv("NODETOOL_PYTHON_ON_DEMAND", "true");

      const events: string[] = [];
      let channelOpenEnteredResolve!: () => void;
      const channelOpenEntered = new Promise<void>((res) => {
        channelOpenEnteredResolve = res;
      });
      let resolveChannelOpen!: (ch: {
        publish: (message: string) => Promise<void>;
        stopListening: () => Promise<void>;
        close: () => Promise<void>;
      }) => void;

      initPostgresDbHook = async () => {
        events.push("initPostgresDb:done");
      };
      openResourceChangeChannelHook = () => {
        events.push("channelOpen:start");
        channelOpenEnteredResolve();
        return new Promise((res) => {
          resolveChannelOpen = res;
        });
      };
      closeDbHook = async () => {
        events.push("closeDb");
      };

      let exitObservedResolve!: () => void;
      const exitObserved = new Promise<void>((res) => {
        exitObservedResolve = res;
      });

      const { startServer } = await import("../src/server.js");
      const startPromise = startServer({
        packSource: EMPTY_PACK_SOURCE,
        requestExit: () => {
          exitObservedResolve();
        }
      });
      startPromise.catch(() => undefined);

      await channelOpenEntered;
      // Trigger SIGTERM while dedicated PG LISTEN channel is still opening
      process.emit("SIGTERM");
      await new Promise((r) => setTimeout(r, 30));

      // Main PG pool MUST NOT close before pending channel open resolves and closes!
      expect(events).not.toContain("closeDb");

      let closeCalls = 0;
      let stopListeningCalls = 0;
      resolveChannelOpen({
        publish: async () => undefined,
        stopListening: async () => {
          stopListeningCalls += 1;
          events.push("channel.stopListening");
        },
        close: async () => {
          closeCalls += 1;
          events.push("channel.close");
        }
      });

      await Promise.race([
        exitObserved,
        new Promise<void>((_, rej) =>
          setTimeout(() => rej(new Error("Timed out waiting for PG channel shutdown")), 5_000)
        )
      ]);
      await expect(startPromise).rejects.toThrow(/shutting down/i);

      expect(closeCalls).toBeGreaterThanOrEqual(1);
      expect(stopListeningCalls).toBe(0);
      expect(events.indexOf("channel.close")).toBeGreaterThan(-1);
      expect(events.indexOf("closeDb")).toBeGreaterThan(-1);
      expect(events.indexOf("channel.close")).toBeLessThan(events.indexOf("closeDb"));
    },
    20_000
  );

  it.skipIf(process.platform === "win32")(
    "aborts cleanly before startResourceChangeFeeds() on PG discovery shutdown AND before workerManager.reconcile() on trigger-registration lock loss (A1R8-13)",
    async () => {
      // Part A: Shutdown during PostgreSQL discovery publication MUST NOT reinstall
      // resource-change observers via startResourceChangeFeeds().
      tempDir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-a1r8-13-")));
      const xdgDir = join(tempDir, "xdg-data");
      mkdirSync(xdgDir, { recursive: true });

      setEnv("DB_PATH", undefined);
      setEnv("DATABASE_URL", "postgres://user:pass@127.0.0.1:5432/nodetool");
      setEnv("NODETOOL_INSTANCE_ID", undefined);
      setEnv("XDG_DATA_HOME", xdgDir);
      setEnv("NODETOOL_ENV", "development");
      setEnv("NODETOOL_STORAGE_BACKEND", "file");
      setEnv("PORT", "0");
      setEnv("HOST", "127.0.0.1");
      setEnv("NODETOOL_DISABLE_TRIGGERS", "1");
      setEnv("NODETOOL_SEARCH_INDEXER", "off");
      setEnv("NODETOOL_PYTHON_ON_DEMAND", "true");

      let discoveryEnteredResolve!: () => void;
      const discoveryEntered = new Promise<void>((res) => {
        discoveryEnteredResolve = res;
      });
      let resumeDiscovery!: () => void;
      let feedsStartedCount = 0;

      initPostgresDbHook = async () => undefined;
      closeDbHook = async () => undefined;
      startResourceChangeFeedsHook = () => {
        feedsStartedCount += 1;
      };
      tryAcquireWriterLockHook = async (actual, ...args) => {
        const opts = args[1];
        if (typeof opts === "object" && opts?.lockFileName === SERVER_INSTANCE_LOCK_FILE) {
          discoveryEnteredResolve();
          await new Promise<void>((res) => {
            resumeDiscovery = res;
          });
        }
        return actual(...args);
      };

      const { startServer } = await import("../src/server.js");
      let exitResolvedA!: () => void;
      const exitPromiseA = new Promise<void>((res) => {
        exitResolvedA = res;
      });
      const startPromiseA = startServer({
        packSource: EMPTY_PACK_SOURCE,
        requestExit: () => exitResolvedA()
      });
      startPromiseA.catch(() => undefined);

      await discoveryEntered;
      process.emit("SIGTERM");
      await new Promise((r) => setTimeout(r, 20));
      resumeDiscovery();

      await expect(startPromiseA).rejects.toThrow(/shutting down/i);
      await exitPromiseA;
      expect(feedsStartedCount).toBe(0);

      // Reset hooks for Part B
      initPostgresDbHook = null;
      closeDbHook = null;
      startResourceChangeFeedsHook = null;
      tryAcquireWriterLockHook = null;

      // Part B: Writer lock loss during `await registerTriggerServices()` MUST abort
      // cleanly BEFORE `workerManager.reconcile()` runs against a closing DB!
      const customDbDir = join(tempDir, "db-b");
      mkdirSync(customDbDir, { recursive: true });
      const dbPath = join(customDbDir, "reconcile-guard.sqlite3");

      setEnv("DB_PATH", dbPath);
      setEnv("DATABASE_URL", undefined);
      setEnv("NODETOOL_DISABLE_TRIGGERS", "0");

      const { WorkerManager } = await import("@nodetool-ai/compute");
      const reconcileSpy = vi.spyOn(WorkerManager.prototype, "reconcile");
      let triggerOnLost: ((reason: string) => void) | null = null;
      let lockAliveFlag = true;

      tryAcquireWriterLockHook = async (actual, ...args) => {
        const opts = args[1];
        if (typeof opts === "object" && !opts?.lockFileName && opts?.onLost) {
          triggerOnLost = (reason: string) => {
            lockAliveFlag = false;
            void opts.onLost!(reason);
          };
        }
        return actual(...args);
      };
      wrapAcquiredLockHandle = (handle) => {
        if (handle.lockPath.endsWith(SERVER_INSTANCE_LOCK_FILE)) return handle;
        return {
          ...handle,
          get isLost() {
            return !lockAliveFlag || handle.isLost;
          },
          isAliveSync: () => lockAliveFlag && (handle.isAliveSync?.() ?? true)
        };
      };
      startTriggerServicesHook = () => {
        // Lose writer.lock on the microtask while `await registerTriggerServices(...)`
        // yields so `registerTriggerServices` succeeds and the guard immediately before
        // `workerManager.reconcile()` is directly exercised (`A1R8-13`).
        queueMicrotask(() => {
          triggerOnLost?.("simulated lock loss during trigger registration");
        });
        return {
          stop: async () => undefined
        } as unknown as ReturnType<typeof import("../src/triggers/boot.js").startTriggerServices>;
      };

      try {
        await expect(
          startServer({
            packSource: EMPTY_PACK_SOURCE,
            requestExit: () => undefined
          })
        ).rejects.toThrow(/before starting worker reconcile/i);
        expect(reconcileSpy).not.toHaveBeenCalled();
      } finally {
        reconcileSpy.mockRestore();
      }
    },
    60_000
  );
});
