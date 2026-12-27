import { ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  WriterLockBusyError,
  tryAcquireWriterLock,
  type WriterLockHandle
} from "@nodetool-ai/config/writer-lock";
import { closeDb, getRawDb, initMigratedDb } from "@nodetool-ai/models";

describe("local-db writer.lock protection (FD-5)", () => {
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
    try {
      const mod = await import("../src/local-db.js");
      if ("closeLocalDb" in mod && typeof mod.closeLocalDb === "function") {
        await mod.closeLocalDb();
      }
    } catch {
      // ignore
    }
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
    vi.resetModules();
  });

  it("refuses concurrent SQLite setup while writer.lock is held, then acquires and releases on closeLocalDb", async () => {
    tempDir = realpathSync(mkdtempSync(join(tmpdir(), "cli-local-writer-lock-")));
    const dbDir = join(tempDir, "db");
    mkdirSync(dbDir, { recursive: true });
    const dbPath = join(dbDir, "local.sqlite3");

    setEnv("DB_PATH", dbPath);
    setEnv("DATABASE_URL", undefined);

    heldLock = await tryAcquireWriterLock(dbDir, {
      instanceId: "other-writer",
      appName: "nodetool-server"
    });
    expect(heldLock).not.toBeNull();

    const { setupLocalDb, closeLocalDb } = await import("../src/local-db.js");
    const startedAt = Date.now();
    let caught: unknown;
    try {
      await setupLocalDb();
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(WriterLockBusyError);
    expect((caught as Error).message).toBe(
      `Database is already open in another app (nodetool-server, PID ${process.pid}). Close the other app and try again.`
    );
    expect(Date.now() - startedAt).toBeLessThan(2_000);
    expect(existsSync(dbPath)).toBe(false);

    // Release external lock -> setupLocalDb acquires writer.lock, migrates, and opens SQLite
    await heldLock!.release();
    heldLock = null;

    await setupLocalDb();
    expect(existsSync(dbPath)).toBe(true);
    // While open, writer.lock must be held by setupLocalDb
    expect(await tryAcquireWriterLock(dbDir, "contender")).toBeNull();

    // Closing releases SQLite and writer.lock cleanly
    await closeLocalDb();
    const afterClose = await tryAcquireWriterLock(dbDir, "after-close");
    expect(afterClose).not.toBeNull();
    await afterClose?.release();
  }, 15_000);

  it("leaves :memory: SQLite unaffected by writer.lock and runs migrations on the retained connection (A1R2-11)", async () => {
    setEnv("DB_PATH", ":memory:");
    setEnv("DATABASE_URL", undefined);
    const modelsMod = await import("@nodetool-ai/models");
    const { setupLocalDb, closeLocalDb } = await import("../src/local-db.js");
    await expect(setupLocalDb()).resolves.toBeUndefined();
    // Verify post-baseline migrations are present on the retained :memory: connection
    const rawDb = modelsMod.getRawDb();
    const appliedRows = rawDb
      .prepare(`SELECT version FROM ${modelsMod.MIGRATION_TRACKING_TABLE}`)
      .all() as Array<{ version: string }>;
    expect(appliedRows.length).toBeGreaterThan(1);
    const searchItemsTable = rawDb
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='nodetool_search_items'")
      .get();
    expect(searchItemsTable).toBeDefined();
    await closeLocalDb();
  });

  it("rejects SQLite file: URIs in DB_PATH and query-bearing DATABASE_URL cleanly (A1R2-3, A1R2-12)", async () => {
    tempDir = realpathSync(mkdtempSync(join(tmpdir(), "cli-local-uri-reject-")));
    const origCwd = process.cwd();
    process.chdir(tempDir);
    try {
      setEnv("DB_PATH", "file:shared.db");
      setEnv("DATABASE_URL", undefined);
      let mod = await import("../src/local-db.js");
      await expect(mod.setupLocalDb()).rejects.toThrow(/Unsupported SQLite URI in DB_PATH/i);
      expect(existsSync(join(tempDir, "shared.db"))).toBe(false);

      vi.resetModules();
      setEnv("DB_PATH", undefined);
      setEnv("DATABASE_URL", "file:session?mode=memory");
      mod = await import("../src/local-db.js");
      await expect(mod.setupLocalDb()).rejects.toThrow(/Unsupported SQLite URI/i);
      expect(existsSync(join(tempDir, "session"))).toBe(false);
    } finally {
      process.chdir(origCwd);
    }
  });

  it("closeLocalDb does not close an incumbent in-process DB when setupLocalDb failed to acquire writer.lock (A1-25)", async () => {
    tempDir = realpathSync(mkdtempSync(join(tmpdir(), "cli-local-incumbent-db-")));
    const dbDir = join(tempDir, "db");
    mkdirSync(dbDir, { recursive: true });
    const dbPath = join(dbDir, "local.sqlite3");

    setEnv("DB_PATH", dbPath);
    setEnv("DATABASE_URL", undefined);

    // Import fresh module instances after `vi.resetModules()` so lock, models,
    // and local-db all share the exact same in-process singletons.
    const lockMod = await import("@nodetool-ai/config/writer-lock");
    const modelsMod = await import("@nodetool-ai/models");
    const { setupLocalDb, closeLocalDb } = await import("../src/local-db.js");

    heldLock = await lockMod.tryAcquireWriterLock(dbDir, {
      instanceId: "incumbent-server",
      appName: "nodetool-server"
    });
    expect(heldLock).not.toBeNull();
    await modelsMod.initMigratedDb(dbPath);
    const incumbentRawDb = modelsMod.getRawDb();

    try {
      await expect(setupLocalDb()).rejects.toBeInstanceOf(lockMod.WriterLockBusyError);
      await closeLocalDb();

      // Incumbent's DB handle must remain open and intact
      expect(modelsMod.getRawDb()).toBe(incumbentRawDb);
      expect(incumbentRawDb.isOpen).toBe(true);
    } finally {
      await modelsMod.closeDb().catch(() => undefined);
    }
  });

  it.skipIf(process.platform === "win32")(
    "forcefully terminates a SIGSTOPped writer.lock helper after ping() timeout and BEFORE invoking CLI exit (A1R5-6)",
    async () => {
      tempDir = realpathSync(mkdtempSync(join(tmpdir(), "cli-local-sigstop-")));
      const dbDir = join(tempDir, "db");
      mkdirSync(dbDir, { recursive: true });
      const dbPath = join(dbDir, "stopped-helper.sqlite3");

      setEnv("DB_PATH", dbPath);
      setEnv("DATABASE_URL", undefined);

      const lockMod = await import("@nodetool-ai/config/writer-lock");
      const modelsMod = await import("@nodetool-ai/models");
      const origTryAcquire = lockMod.tryAcquireWriterLockDetailed;
      let capturedHandle: WriterLockHandle | null = null;
      vi.spyOn(lockMod, "tryAcquireWriterLockDetailed").mockImplementation(async (...args) => {
        const res = await origTryAcquire(...args);
        if (res.status === "locked") {
          capturedHandle = res.handle;
        }
        return res;
      });
      const stderrSpy = vi.spyOn(process.stderr, "write").mockReturnValue(true);

      let resolveExit!: (code: number) => void;
      const exitPromise = new Promise<number>((res) => {
        resolveExit = res;
      });
      let lockAcquirableAtExit = false;
      let helperAliveAtExit = true;
      let dbOpenAtExit = true;

      const { setupLocalDb } = await import("../src/local-db.js");
      await setupLocalDb({
        unlockSecrets: false,
        rpcTimeoutMs: 150,
        onUnexpectedLockLossExit: (code) => {
          try {
            dbOpenAtExit = modelsMod.getRawDb().isOpen;
          } catch {
            dbOpenAtExit = false;
          }
          if (capturedHandle?.helperPid) {
            try {
              process.kill(capturedHandle.helperPid, 0);
              helperAliveAtExit = true;
            } catch {
              helperAliveAtExit = false;
            }
          }
          void lockMod
            .tryAcquireWriterLock(dbDir, "probe-at-exit")
            .then(async (probe) => {
              lockAcquirableAtExit = probe !== null;
              await probe?.release();
            })
            .finally(() => resolveExit(code));
        }
      });

      expect(capturedHandle).not.toBeNull();
      expect(capturedHandle!.helperPid).toBeTypeOf("number");
      const stoppedPid = capturedHandle!.helperPid!;

      try {
        // Freeze the helper process with SIGSTOP so EOF is ignored and ping() times out
        process.kill(stoppedPid, "SIGSTOP");

        // Trigger ping() timeout -> onLost closes SQLite, SIGKILLs stopped helper, awaits exit, THEN calls exit(1)
        const alive = await capturedHandle!.ping();
        expect(alive).toBe(false);

        const exitCode = await exitPromise;
        expect(exitCode).toBe(1);
        expect(dbOpenAtExit).toBe(false);
        expect(helperAliveAtExit).toBe(false);
        expect(lockAcquirableAtExit).toBe(true);
        expect(stderrSpy).toHaveBeenCalledWith(expect.stringContaining("timed out"));
      } finally {
        try {
          process.kill(stoppedPid, "SIGCONT");
        } catch {
          // already reaped
        }
        try {
          process.kill(stoppedPid, "SIGKILL");
        } catch {
          // already reaped
        }
      }
    },
    30_000
  );

  it.skipIf(process.platform === "win32")(
    "does not swallow EPERM from terminateLostHelper, shares teardown across onLost and closeLocalDb, and permits exit only after confirmed helper exit (A1R6-4)",
    async () => {
      tempDir = realpathSync(mkdtempSync(join(tmpdir(), "cli-local-eperm-")));
      const dbDir = join(tempDir, "db");
      mkdirSync(dbDir, { recursive: true });
      const dbPath = join(dbDir, "eperm-helper.sqlite3");

      setEnv("DB_PATH", dbPath);
      setEnv("DATABASE_URL", undefined);

      const lockMod = await import("@nodetool-ai/config/writer-lock");
      const origTryAcquire = lockMod.tryAcquireWriterLockDetailed;
      let capturedHandle: WriterLockHandle | null = null;
      vi.spyOn(lockMod, "tryAcquireWriterLockDetailed").mockImplementation(async (...args) => {
        const res = await origTryAcquire(...args);
        if (res.status === "locked") {
          capturedHandle = res.handle;
        }
        return res;
      });
      vi.spyOn(process.stderr, "write").mockReturnValue(true);

      let exitCalledWith: number | null = null;
      const { setupLocalDb, closeLocalDb } = await import("../src/local-db.js");
      await setupLocalDb({
        unlockSecrets: false,
        rpcTimeoutMs: 120,
        onUnexpectedLockLossExit: (code) => {
          exitCalledWith = code;
        }
      });

      expect(capturedHandle).not.toBeNull();
      const stoppedPid = capturedHandle!.helperPid!;
      const origKill = ChildProcess.prototype.kill;
      let blockKill = true;
      const killSpy = vi.spyOn(ChildProcess.prototype, "kill").mockImplementation(function (
        this: ChildProcess,
        signal?: NodeJS.Signals | number
      ) {
        if (this.pid === stoppedPid && blockKill) {
          throw Object.assign(new Error("operation not permitted"), { code: "EPERM" });
        }
        return origKill.call(this, signal as NodeJS.Signals);
      });

      try {
        process.kill(stoppedPid, "SIGSTOP");

        // Trigger ping() timeout -> onLost attempts terminateLostHelper -> EPERM!
        const alive = await capturedHandle!.ping();
        expect(alive).toBe(false);
        await new Promise((r) => setTimeout(r, 150));

        // Command exit MUST NOT have been permitted while stopped helper still holds writer.lock
        expect(exitCalledWith).toBeNull();
        expect(await lockMod.tryAcquireWriterLock(dbDir, "probe-while-eperm")).toBeNull();

        // closeLocalDb() MUST propagate EPERM rather than swallowing it
        await expect(closeLocalDb()).rejects.toThrow(/operation not permitted/i);
        expect(exitCalledWith).toBeNull();

        // Unblock kill -> retry closeLocalDb() terminates helper and confirms exit
        blockKill = false;
        await closeLocalDb();

        const reacquired = await lockMod.tryAcquireWriterLock(dbDir, "probe-after-retry");
        expect(reacquired).not.toBeNull();
        await reacquired?.release();
      } finally {
        killSpy.mockRestore();
        try {
          process.kill(stoppedPid, "SIGCONT");
        } catch {
          // already reaped
        }
        try {
          process.kill(stoppedPid, "SIGKILL");
        } catch {
          // already reaped
        }
      }
    },
    30_000
  );

  it(
    "preserves both migration failure and writer.lock release EPERM via shared teardown and retains lock handle for retry (A1R7-6)",
    async () => {
      tempDir = realpathSync(mkdtempSync(join(tmpdir(), "cli-local-a1r7-6-")));
      const dbDir = join(tempDir, "db");
      mkdirSync(dbDir, { recursive: true });
      const dbPath = join(dbDir, "setup-fail.sqlite3");

      setEnv("DB_PATH", dbPath);
      setEnv("DATABASE_URL", undefined);

      const lockMod = await import("@nodetool-ai/config/writer-lock");
      const modelsMod = await import("@nodetool-ai/models");

      let releaseCalls = 0;
      let blockRelease = true;
      const fakeHandle: WriterLockHandle = {
        lockPath: join(dbDir, "writer.lock"),
        isLost: false,
        isAliveSync: () => true,
        verifyAlive: async () => true,
        ping: async () => true,
        publishDiscovery: async () => undefined,
        removeDiscovery: async () => undefined,
        terminateLostHelper: async () => {
          releaseCalls += 1;
          if (blockRelease) {
            throw Object.assign(new Error("operation not permitted"), { code: "EPERM" });
          }
        },
        release: async () => {
          releaseCalls += 1;
          if (blockRelease) {
            throw Object.assign(new Error("operation not permitted"), { code: "EPERM" });
          }
        }
      };

      vi.spyOn(lockMod, "tryAcquireWriterLockDetailed").mockResolvedValueOnce({
        status: "locked",
        handle: fakeHandle
      });
      vi.spyOn(modelsMod, "runGuardedSqliteMigration").mockRejectedValueOnce(
        new Error("migration syntax exploded")
      );

      const { setupLocalDb, closeLocalDb } = await import("../src/local-db.js");

      let caught: unknown;
      try {
        await setupLocalDb({ unlockSecrets: false });
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(AggregateError);
      const agg = caught as AggregateError;
      expect(agg.message).toMatch(/migration syntax exploded/i);
      expect(agg.message).toMatch(/operation not permitted/i);
      expect(agg.errors).toHaveLength(2);
      expect(releaseCalls).toBe(1);

      // Handle is STILL retained in local-db state so closeLocalDb() retries and still propagates EPERM
      await expect(closeLocalDb()).rejects.toThrow(/operation not permitted/i);
      expect(releaseCalls).toBe(2);

      // Once unblocked, retry succeeds cleanly
      blockRelease = false;
      await closeLocalDb();
      expect(releaseCalls).toBe(3);

      // Subsequent closeLocalDb() is a no-op because handle was cleared after confirmed exit
      await closeLocalDb();
      expect(releaseCalls).toBe(3);
    }
  );

  it(
    "cancels in-flight setupLocalDb on closeLocalDb, joins pending lock acquisition, forbids SQLite open, and releases late handle before either resolves (A1R7-8)",
    async () => {
      tempDir = realpathSync(mkdtempSync(join(tmpdir(), "cli-local-a1r7-8-")));
      const dbDir = join(tempDir, "db");
      mkdirSync(dbDir, { recursive: true });
      const dbPath = join(dbDir, "late-acquire.sqlite3");

      setEnv("DB_PATH", dbPath);
      setEnv("DATABASE_URL", undefined);

      const lockMod = await import("@nodetool-ai/config/writer-lock");
      const modelsMod = await import("@nodetool-ai/models");

      const events: string[] = [];
      let resolveAcquire!: (res: { status: "locked"; handle: WriterLockHandle }) => void;
      let acquireStartedResolve!: () => void;
      const acquireStarted = new Promise<void>((res) => {
        acquireStartedResolve = res;
      });

      const lateHandle: WriterLockHandle = {
        lockPath: join(dbDir, "writer.lock"),
        isLost: false,
        isAliveSync: () => true,
        verifyAlive: async () => true,
        ping: async () => true,
        publishDiscovery: async () => undefined,
        removeDiscovery: async () => undefined,
        terminateLostHelper: async () => {
          events.push("handle.terminate");
        },
        release: async () => {
          events.push("handle.release:start");
          await new Promise((r) => setTimeout(r, 20));
          events.push("handle.release:done");
        }
      };

      vi.spyOn(lockMod, "tryAcquireWriterLockDetailed").mockImplementationOnce(() => {
        events.push("acquire:start");
        acquireStartedResolve();
        return new Promise((res) => {
          resolveAcquire = res;
        });
      });
      const migrateSpy = vi.spyOn(modelsMod, "runGuardedSqliteMigration");
      const initDbSpy = vi.spyOn(modelsMod, "initDb");

      const { setupLocalDb, closeLocalDb } = await import("../src/local-db.js");

      // Start setupLocalDb() — pauses inside tryAcquireWriterLockDetailed()
      const setupPromise = setupLocalDb({ unlockSecrets: false }).then(
        () => {
          events.push("setup:resolved");
        },
        (err) => {
          events.push("setup:rejected");
          throw err;
        }
      );
      await acquireStarted;

      // Call closeLocalDb() while acquisition is still pending
      let closeResolved = false;
      const closePromise = closeLocalDb().then(() => {
        closeResolved = true;
        events.push("close:resolved");
      });

      await new Promise((r) => setTimeout(r, 20));
      // Teardown MUST NOT resolve while acquisition is still pending
      expect(closeResolved).toBe(false);

      // Now acquisition completes with a late lock handle
      events.push("acquire:resolve");
      resolveAcquire({ status: "locked", handle: lateHandle });

      await expect(setupPromise).rejects.toThrow(/cancelled/i);
      await closePromise;

      expect(migrateSpy).not.toHaveBeenCalled();
      expect(initDbSpy).not.toHaveBeenCalled();
      expect(events.indexOf("handle.release:done")).toBeGreaterThan(-1);
      expect(events.indexOf("handle.release:done")).toBeLessThan(events.indexOf("close:resolved"));
      expect(events.indexOf("handle.release:done")).toBeLessThan(events.indexOf("setup:rejected"));
    }
  );

  it(
    "blocks writer.lock release and retries closeDb() when a live SQLite iterator causes close() to throw (A1R8-1)",
    async () => {
      tempDir = realpathSync(mkdtempSync(join(tmpdir(), "cli-local-a1r8-1-")));
      const dbDir = join(tempDir, "db");
      mkdirSync(dbDir, { recursive: true });
      const dbPath = join(dbDir, "iter-busy.sqlite3");

      setEnv("DB_PATH", dbPath);
      setEnv("DATABASE_URL", undefined);

      const lockMod = await import("@nodetool-ai/config/writer-lock");
      const modelsMod = await import("@nodetool-ai/models");
      const { setupLocalDb, closeLocalDb } = await import("../src/local-db.js");

      await setupLocalDb({ unlockSecrets: false });
      const raw = modelsMod.getRawDb();
      const originalClose = raw.close.bind(raw);
      let failClose = true;
      raw.close = () => {
        if (failClose) {
          throw new Error("unable to close due to unfinalized statements or unfinished backups");
        }
        originalClose();
      };

      try {
        // closeLocalDb MUST reject while SQLite fails to close AND MUST keep writer.lock held!
        await expect(closeLocalDb()).rejects.toThrow(/busy|unfinalized|unable to close|cannot close/i);
        expect(raw.isOpen).toBe(true);
        expect(await lockMod.tryAcquireWriterLock(dbDir, "contender-while-busy")).toBeNull();
      } finally {
        failClose = false;
        raw.close = originalClose;
      }

      // After close succeeds, retrying closeLocalDb() closes SQLite and releases writer.lock!
      await closeLocalDb();
      expect(raw.isOpen).toBe(false);
      const probe = await lockMod.tryAcquireWriterLock(dbDir, "after-retry");
      expect(probe).not.toBeNull();
      await probe?.release();
    },
    30_000
  );

  it(
    "refuses a fresh setupLocalDb() for DB B while DB A's unreleased helper is retained after EPERM (A1R8-2)",
    async () => {
      tempDir = realpathSync(mkdtempSync(join(tmpdir(), "cli-local-a1r8-2-")));
      const dirA = join(tempDir, "dbA");
      const dirB = join(tempDir, "dbB");
      mkdirSync(dirA, { recursive: true });
      mkdirSync(dirB, { recursive: true });
      const dbA = join(dirA, "a.sqlite3");
      const dbB = join(dirB, "b.sqlite3");

      setEnv("DB_PATH", dbA);
      setEnv("DATABASE_URL", undefined);

      const lockMod = await import("@nodetool-ai/config/writer-lock");
      const modelsMod = await import("@nodetool-ai/models");

      let blockReleaseA = true;
      let releaseACalls = 0;
      let acquireCalls = 0;
      const handleA: WriterLockHandle = {
        lockPath: join(dirA, "writer.lock"),
        isLost: false,
        isAliveSync: () => true,
        verifyAlive: async () => true,
        ping: async () => true,
        publishDiscovery: async () => undefined,
        removeDiscovery: async () => undefined,
        terminateLostHelper: async () => {
          releaseACalls += 1;
          if (blockReleaseA) {
            throw Object.assign(new Error("operation not permitted"), { code: "EPERM" });
          }
        },
        release: async () => {
          releaseACalls += 1;
          if (blockReleaseA) {
            throw Object.assign(new Error("operation not permitted"), { code: "EPERM" });
          }
        }
      };

      const origTryAcquire = lockMod.tryAcquireWriterLockDetailed;
      vi.spyOn(lockMod, "tryAcquireWriterLockDetailed").mockImplementation(async (...args) => {
        acquireCalls += 1;
        if (acquireCalls === 1) {
          return { status: "locked", handle: handleA };
        }
        return origTryAcquire(...args);
      });
      vi.spyOn(modelsMod, "runGuardedSqliteMigration").mockRejectedValueOnce(
        new Error("setup A migration exploded")
      );

      const { setupLocalDb, closeLocalDb } = await import("../src/local-db.js");

      // Setup A fails and helper A release rejects with EPERM -> handleA stays retained
      await expect(setupLocalDb({ unlockSecrets: false })).rejects.toBeInstanceOf(AggregateError);
      expect(acquireCalls).toBe(1);
      expect(releaseACalls).toBe(1);

      // Attempting setup for DB B MUST reject WITHOUT acquiring a second lock or overwriting handleA!
      setEnv("DB_PATH", dbB);
      await expect(setupLocalDb({ unlockSecrets: false })).rejects.toThrow(
        /not been cleanly released|closeLocalDb/i
      );
      expect(acquireCalls).toBe(1);

      // Unblocking EPERM and calling closeLocalDb() releases handleA cleanly
      blockReleaseA = false;
      await closeLocalDb();
      expect(releaseACalls).toBe(2);

      // Now setup for DB B succeeds cleanly
      await setupLocalDb({ unlockSecrets: false });
      expect(acquireCalls).toBe(2);
      await closeLocalDb();
    },
    30_000
  );

  it(
    "does not let a cancelled setup A rejection clear successor setup B's dbOpenReady or ready promise (A1R8-3)",
    async () => {
      tempDir = realpathSync(mkdtempSync(join(tmpdir(), "cli-local-a1r8-3-")));
      const dbDir = join(tempDir, "db");
      mkdirSync(dbDir, { recursive: true });
      const dbPath = join(dbDir, "successor.sqlite3");

      setEnv("DB_PATH", dbPath);
      setEnv("DATABASE_URL", undefined);

      const lockMod = await import("@nodetool-ai/config/writer-lock");
      const secMod = await import("@nodetool-ai/security");
      vi.spyOn(secMod, "initMasterKey").mockResolvedValue(undefined as never);

      let resolveAcquireA!: (res: { status: "locked"; handle: WriterLockHandle }) => void;
      let acquireAStartedResolve!: () => void;
      const acquireAStarted = new Promise<void>((res) => {
        acquireAStartedResolve = res;
      });
      let resolveAcquireB!: (res: { status: "locked"; handle: WriterLockHandle }) => void;
      let acquireBStartedResolve!: () => void;
      const acquireBStarted = new Promise<void>((res) => {
        acquireBStartedResolve = res;
      });
      let acquireCount = 0;

      const makeHandle = (label: string): WriterLockHandle => ({
        lockPath: join(dbDir, "writer.lock"),
        isLost: false,
        isAliveSync: () => true,
        verifyAlive: async () => true,
        ping: async () => true,
        publishDiscovery: async () => undefined,
        removeDiscovery: async () => undefined,
        terminateLostHelper: async () => undefined,
        release: async () => {
          void label;
        }
      });

      vi.spyOn(lockMod, "tryAcquireWriterLockDetailed").mockImplementation(() => {
        acquireCount += 1;
        if (acquireCount === 1) {
          acquireAStartedResolve();
          return new Promise((res) => {
            resolveAcquireA = res;
          });
        }
        acquireBStartedResolve();
        return new Promise((res) => {
          resolveAcquireB = res;
        });
      });

      const { setupLocalDb, closeLocalDb } = await import("../src/local-db.js");

      // Start setup A (default unlockSecrets: true)
      const setupA = setupLocalDb();
      await acquireAStarted;

      // Cancel setup A with closeLocalDb() and unblock setup A's acquisition
      const closePromise = closeLocalDb();
      resolveAcquireA({ status: "locked", handle: makeHandle("A") });
      await closePromise;

      // Immediately start successor setup B right after closeLocalDb() resolves,
      // while setup A's rejection handler is settling on the microtask queue!
      const setupB1 = setupLocalDb();
      await expect(setupA).rejects.toThrow(/cancelled/i);
      await acquireBStarted;

      // Another caller calling setupLocalDb() MUST join setup B1 (same ready/dbOpenReady),
      // NOT trigger a 3rd lock acquisition because setup A cleared B's promises!
      const setupB2 = setupLocalDb();
      expect(setupB2).toBe(setupB1);
      expect(acquireCount).toBe(2);

      resolveAcquireB({ status: "locked", handle: makeHandle("B") });
      await Promise.all([setupB1, setupB2]);
      expect(acquireCount).toBe(2);
      await closeLocalDb();
    },
    15_000
  );

  it(
    "rejects default setupLocalDb() when closeLocalDb() runs while initMasterKey() is paused (A1R8-10)",
    async () => {
      tempDir = realpathSync(mkdtempSync(join(tmpdir(), "cli-local-a1r8-10-")));
      const dbDir = join(tempDir, "db");
      mkdirSync(dbDir, { recursive: true });
      const dbPath = join(dbDir, "masterkey-race.sqlite3");

      setEnv("DB_PATH", dbPath);
      setEnv("DATABASE_URL", undefined);

      const lockMod = await import("@nodetool-ai/config/writer-lock");
      const secMod = await import("@nodetool-ai/security");

      let masterKeyStartedResolve!: () => void;
      const masterKeyStarted = new Promise<void>((res) => {
        masterKeyStartedResolve = res;
      });
      let resumeMasterKey!: () => void;
      vi.spyOn(secMod, "initMasterKey").mockImplementation(async () => {
        masterKeyStartedResolve();
        await new Promise<void>((res) => {
          resumeMasterKey = res;
        });
        return Buffer.alloc(32);
      });

      const { setupLocalDb, closeLocalDb } = await import("../src/local-db.js");

      // Start default setupLocalDb() -> opens SQLite under writer.lock, then pauses in initMasterKey()
      const setupPromise = setupLocalDb();
      await masterKeyStarted;

      // Close DB and release writer.lock while initMasterKey() is still pending
      await closeLocalDb();
      const probe = await lockMod.tryAcquireWriterLock(dbDir, "after-close-mid-masterkey");
      expect(probe).not.toBeNull();
      await probe?.release();

      // Resume initMasterKey() -> setupLocalDb() MUST reject instead of falsely resolving!
      resumeMasterKey();
      await expect(setupPromise).rejects.toThrow(/cancelled.*unlocking secrets/i);
    },
    30_000
  );

  it(
    "rejects setupLocalDb() when closeLocalDb() cancels in the microtask after post-open verifyAlive() resolves",
    async () => {
      tempDir = realpathSync(mkdtempSync(join(tmpdir(), "cli-local-post-open-sync-")));
      const dbDir = join(tempDir, "db");
      mkdirSync(dbDir, { recursive: true });
      const dbPath = join(dbDir, "post-open-sync.sqlite3");

      setEnv("DB_PATH", dbPath);
      setEnv("DATABASE_URL", undefined);

      const lockMod = await import("@nodetool-ai/config/writer-lock");
      const modelsMod = await import("@nodetool-ai/models");

      let verifyCalls = 0;
      let resolvePostOpenVerify!: (alive: boolean) => void;
      let postOpenVerifyPromise: Promise<boolean> | null = null;
      let postOpenVerifyStartedResolve!: () => void;
      const postOpenVerifyStarted = new Promise<void>((res) => {
        postOpenVerifyStartedResolve = res;
      });
      let released = false;

      const handle: WriterLockHandle = {
        lockPath: join(dbDir, "writer.lock"),
        isLost: false,
        isAliveSync: () => true,
        verifyAlive: () => {
          verifyCalls += 1;
          if (verifyCalls < 3) {
            return Promise.resolve(true);
          }
          postOpenVerifyPromise = new Promise<boolean>((res) => {
            resolvePostOpenVerify = res;
          });
          postOpenVerifyStartedResolve();
          return postOpenVerifyPromise;
        },
        ping: async () => true,
        publishDiscovery: async () => undefined,
        removeDiscovery: async () => undefined,
        terminateLostHelper: async () => {
          released = true;
        },
        release: async () => {
          released = true;
        }
      };

      vi.spyOn(lockMod, "tryAcquireWriterLockDetailed").mockResolvedValueOnce({
        status: "locked",
        handle
      });
      vi.spyOn(modelsMod, "runGuardedSqliteMigration").mockResolvedValueOnce([]);

      const { setupLocalDb, closeLocalDb } = await import("../src/local-db.js");

      const setupPromise = setupLocalDb({ unlockSecrets: false });
      await postOpenVerifyStarted;
      expect(postOpenVerifyPromise).not.toBeNull();

      // Attach closeLocalDb() AFTER assertLockHealthyAsync's await reaction on
      // postOpenVerifyPromise so it runs in the microtask gap between
      // assertLockHealthyAsync resolving and openLocalSqliteDb resuming.
      let closePromise: Promise<void> | null = null;
      void postOpenVerifyPromise!.then(() => {
        closePromise = closeLocalDb();
      });

      resolvePostOpenVerify(true);

      await expect(setupPromise).rejects.toThrow(/cancelled while opening database/i);
      expect(closePromise).not.toBeNull();
      await closePromise;
      expect(released).toBe(true);
    },
    15_000
  );

  it(
    "clears onUnexpectedLockLossExit after a failed setup so a subsequent default setup does not inherit it",
    async () => {
      tempDir = realpathSync(mkdtempSync(join(tmpdir(), "cli-local-exit-leak-")));
      const dbDir = join(tempDir, "db");
      mkdirSync(dbDir, { recursive: true });
      const dbPath = join(dbDir, "exit-leak.sqlite3");

      setEnv("DB_PATH", dbPath);
      setEnv("DATABASE_URL", undefined);

      const lockMod = await import("@nodetool-ai/config/writer-lock");
      const modelsMod = await import("@nodetool-ai/models");
      vi.spyOn(process.stderr, "write").mockReturnValue(true);

      let capturedOnLost: ((reason: string) => Promise<void> | void) | null = null;
      const makeHandle = (): WriterLockHandle => ({
        lockPath: join(dbDir, "writer.lock"),
        isLost: false,
        isAliveSync: () => true,
        verifyAlive: async () => true,
        ping: async () => true,
        publishDiscovery: async () => undefined,
        removeDiscovery: async () => undefined,
        terminateLostHelper: async () => undefined,
        release: async () => undefined
      });

      vi.spyOn(lockMod, "tryAcquireWriterLockDetailed")
        .mockResolvedValueOnce({
          status: "busy",
          lockPath: join(dbDir, "writer.lock")
        })
        .mockImplementationOnce(async (_dir, opts) => {
          if (typeof opts === "object" && opts !== null && "onLost" in opts && typeof opts.onLost === "function") {
            capturedOnLost = opts.onLost;
          }
          return {
            status: "locked",
            handle: makeHandle()
          };
        });
      vi.spyOn(modelsMod, "runGuardedSqliteMigration").mockResolvedValue([]);

      const { setupLocalDb } = await import("../src/local-db.js");

      const leakedExit = vi.fn();
      await expect(
        setupLocalDb({ unlockSecrets: false, onUnexpectedLockLossExit: leakedExit })
      ).rejects.toBeInstanceOf(lockMod.WriterLockBusyError);

      // Second setup does not pass onUnexpectedLockLossExit and must not inherit leakedExit.
      await setupLocalDb({ unlockSecrets: false });
      expect(capturedOnLost).toBeTypeOf("function");

      await capturedOnLost!("writer.lock helper died");
      expect(leakedExit).not.toHaveBeenCalled();
    },
    15_000
  );

  it(
    "does not let a concurrent closeLocalDb() clobber a successor setupLocalDb()'s onUnexpectedLockLossExit",
    async () => {
      tempDir = realpathSync(mkdtempSync(join(tmpdir(), "cli-local-exit-clobber-")));
      const dbDir = join(tempDir, "db");
      mkdirSync(dbDir, { recursive: true });
      const dbPath = join(dbDir, "exit-clobber.sqlite3");

      setEnv("DB_PATH", dbPath);
      setEnv("DATABASE_URL", undefined);

      const lockMod = await import("@nodetool-ai/config/writer-lock");
      const modelsMod = await import("@nodetool-ai/models");
      vi.spyOn(process.stderr, "write").mockReturnValue(true);

      let capturedOnLostA: ((reason: string) => Promise<void> | void) | null = null;
      let capturedOnLostB: ((reason: string) => Promise<void> | void) | null = null;
      let acquireCount = 0;
      let resolveTerminateA!: () => void;
      const terminateAPromise = new Promise<void>((res) => {
        resolveTerminateA = res;
      });

      vi.spyOn(lockMod, "tryAcquireWriterLockDetailed").mockImplementation(async (_dir, opts) => {
        acquireCount += 1;
        const isFirst = acquireCount === 1;
        if (
          typeof opts === "object" &&
          opts !== null &&
          "onLost" in opts &&
          typeof opts.onLost === "function"
        ) {
          if (isFirst) {
            capturedOnLostA = opts.onLost;
          } else {
            capturedOnLostB = opts.onLost;
          }
        }
        return {
          status: "locked",
          handle: {
            lockPath: join(dbDir, "writer.lock"),
            isLost: false,
            isAliveSync: () => true,
            verifyAlive: async () => true,
            ping: async () => true,
            publishDiscovery: async () => undefined,
            removeDiscovery: async () => undefined,
            terminateLostHelper: isFirst ? () => terminateAPromise : async () => undefined,
            release: async () => undefined
          }
        };
      });
      vi.spyOn(modelsMod, "runGuardedSqliteMigration").mockResolvedValue([]);

      const { setupLocalDb, closeLocalDb } = await import("../src/local-db.js");

      const exitB = vi.fn();
      let setupB: Promise<void> | null = null;
      const exitA = vi.fn(() => {
        // Start successor setup B as soon as teardown for A finishes, before
        // concurrent closeLocalDb()'s post-teardown continuation runs.
        setupB = setupLocalDb({ unlockSecrets: false, onUnexpectedLockLossExit: exitB });
      });

      await setupLocalDb({ unlockSecrets: false, onUnexpectedLockLossExit: exitA });
      expect(capturedOnLostA).toBeTypeOf("function");

      // onLost starts teardown; concurrent closeLocalDb() joins the same activeTeardownPromise
      // on a later microtask while terminateLostHelper() is still in flight.
      const onLostPromise = capturedOnLostA!("writer.lock helper died on A");
      await Promise.resolve();
      const concurrentClose = closeLocalDb();

      resolveTerminateA();
      await Promise.all([onLostPromise, concurrentClose]);
      expect(exitA).toHaveBeenCalledExactlyOnceWith(1);
      expect(setupB).not.toBeNull();
      await setupB;

      expect(capturedOnLostB).toBeTypeOf("function");
      await capturedOnLostB!("writer.lock helper died on B");
      expect(exitB).toHaveBeenCalledExactlyOnceWith(1);
    },
    15_000
  );
});
