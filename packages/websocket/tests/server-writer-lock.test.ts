/**
 * End-to-end single-writer lock & server.instance.json contract test for
 * the production Node server (`startServer`).
 */
import { spawn, type ChildProcess } from "node:child_process";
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
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";

let onWriterLockAcquired: ((handle: { lockPath: string; helperPid?: number; isLost: boolean; release: () => Promise<void> }) => void) | null = null;
let wrapAcquiredLockHandle:
  | (<T extends { lockPath: string; helperPid?: number; isLost: boolean; release: () => Promise<void> }>(handle: T) => T)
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
let superviseSearchIndexerHook:
  | ((
      actual: typeof import("../src/search-indexer.js").superviseSearchIndexer,
      options?: import("../src/search-indexer.js").SuperviseSearchIndexerOptions
    ) => import("../src/search-indexer.js").SearchIndexerSupervisor)
  | null = null;

vi.mock("@nodetool-ai/config/writer-lock", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@nodetool-ai/config/writer-lock")>();
  return {
    ...actual,
    tryAcquireWriterLockDetailed: async (
      ...args: Parameters<typeof actual.tryAcquireWriterLockDetailed>
    ) => {
      const result = await actual.tryAcquireWriterLockDetailed(...args);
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
        : actual.closeDb()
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

import {
  ReservedDbPathError,
  WRITER_LOCK_FILE,
  WriterLockBusyError
} from "@nodetool-ai/config/writer-lock";
import {
  MIGRATION_LOCK_TABLE,
  MIGRATION_TRACKING_TABLE,
  getRawDb,
  openSqliteFile
} from "@nodetool-ai/models";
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

  afterEach(async () => {
    onWriterLockAcquired = null;
    wrapAcquiredLockHandle = null;
    startupMigrationHook = null;
    closeDbHook = null;
    superviseSearchIndexerHook = null;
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
    const startedAt = Date.now();
    let caught: unknown;
    try {
      await startServer({ packSource: EMPTY_PACK_SOURCE });
    } catch (err) {
      caught = err;
    }
    const elapsedMs = Date.now() - startedAt;

    expect(caught).toBeInstanceOf(WriterLockBusyError);
    expect((caught as Error).message).toBe(
      "Database is already open in another app (nodetool-timeline, PID 98765). Close the other app and try again."
    );
    expect(elapsedMs).toBeLessThan(8_000);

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
      expect(capturedMigrationConn!.open).toBe(false);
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
});
