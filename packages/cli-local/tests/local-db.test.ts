import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  calls: [] as string[],
  dbPath: "/fixture/local.sqlite3",
  migrate: vi.fn(),
  initialize: vi.fn(),
  close: vi.fn(),
  unlock: vi.fn(),
  releaseLock: vi.fn(),
  runnerMigrate: vi.fn(),
  lastOnLost: null as ((reason: string) => void) | null
}));
vi.mock("@nodetool-ai/models", () => ({
  migrateSqliteDb: state.migrate,
  runGuardedSqliteMigration: state.migrate,
  initDb: state.initialize,
  closeDb: state.close,
  getRawDb: () => ({ mockRawDb: true }),
  SQLiteMigrationAdapter: class {
    constructor(public readonly db: unknown) {}
  },
  MigrationRunner: class {
    constructor(public readonly adapter: unknown) {}
    migrate = state.runnerMigrate;
  }
}));
vi.mock("@nodetool-ai/security", () => ({ initMasterKey: state.unlock, isKeychainBackendMissing: () => false }));
vi.mock("@nodetool-ai/config", () => ({ getDefaultDbPath: () => state.dbPath }));
vi.mock("@nodetool-ai/config/writer-lock", () => ({
  WRITER_LOCK_FILE: "writer.lock",
  WriterLockBusyError: class extends Error {},
  classifySqliteTarget: (p: string) =>
    p === "" || p === ":memory:"
      ? { transient: true as const, sqlitePath: p }
      : { transient: false as const, rawDiskPath: p },
  readWriterLockHolder: () => undefined,
  resolveCanonicalDbLocation: async (p: string) => ({ dbDir: "/fixture", dbPath: p }),
  tryAcquireWriterLock: async (_dir: string, opts?: { onLost?: (reason: string) => void }) => {
    state.lastOnLost = opts?.onLost ?? null;
    return {
      lockPath: "/fixture/writer.lock",
      dbDir: "/fixture",
      isLost: false,
      release: state.releaseLock
    };
  },
  tryAcquireWriterLockDetailed: async (
    _dir: string,
    opts?: { onLost?: (reason: string) => void }
  ) => {
    state.lastOnLost = opts?.onLost ?? null;
    return {
      status: "locked" as const,
      handle: {
        lockPath: "/fixture/writer.lock",
        dbDir: "/fixture",
        isLost: false,
        release: state.releaseLock
      }
    };
  }
}));

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  state.calls.length = 0;
  state.dbPath = "/fixture/local.sqlite3";
  state.lastOnLost = null;
  state.migrate.mockImplementation(async (path: string) => { state.calls.push(`migrate:${path}`); });
  state.runnerMigrate.mockImplementation(async () => { state.calls.push("runnerMigrate"); return []; });
  state.initialize.mockImplementation((path: string) => { state.calls.push(`initialize:${path}`); });
  state.close.mockResolvedValue(undefined);
  state.releaseLock.mockResolvedValue(undefined);
  state.unlock.mockImplementation(async () => { state.calls.push("unlock"); });
});
afterEach(() => { vi.restoreAllMocks(); });

describe("standalone command database startup", () => {
  it("finishes migration before opening the database and unlocking credentials", async () => {
    let releaseMigration: () => void = () => {};
    const migration = new Promise<void>((resolve) => { releaseMigration = resolve; });
    state.migrate.mockImplementation(async (path: string) => {
      state.calls.push(`migrate:${path}`);
      await migration;
    });
    const { setupCliDb } = await import("../src/local-db.js");
    const setup = setupCliDb();
    await vi.waitFor(() => { expect(state.migrate).toHaveBeenCalledOnce(); });
    expect(state.initialize).not.toHaveBeenCalled();
    expect(state.unlock).not.toHaveBeenCalled();
    releaseMigration();
    await setup;
    expect(state.calls).toEqual(["migrate:/fixture/local.sqlite3", "initialize:/fixture/local.sqlite3", "unlock"]);
  });

  it("shares local initialization and secret unlock across concurrent callers", async () => {
    const { setupLocalDb } = await import("../src/local-db.js");
    const first = setupLocalDb();
    expect(setupLocalDb()).toBe(first);
    await Promise.all([first, setupLocalDb()]);
    expect(state.initialize).toHaveBeenCalledOnce();
    expect(state.unlock).toHaveBeenCalledOnce();
    expect(state.migrate).toHaveBeenCalledOnce();
  });

  it("does not initialize or unlock credentials after migration fails", async () => {
    const failure = new Error("fixture migration failure");
    state.migrate.mockRejectedValue(failure);
    const { setupCliDb } = await import("../src/local-db.js");
    await expect(setupCliDb()).rejects.toBe(failure);
    expect(state.initialize).not.toHaveBeenCalled();
    expect(state.unlock).not.toHaveBeenCalled();
  });

  it("keeps the database usable when secret-store unlock fails and reports the cause", async () => {
    state.unlock.mockRejectedValue(new Error("fixture keychain unavailable"));
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const { setupCliDb, setupLocalDb } = await import("../src/local-db.js");
    await expect(setupCliDb()).resolves.toBeUndefined();
    await expect(setupLocalDb()).resolves.toBeUndefined();
    expect(state.initialize).toHaveBeenCalledOnce();
    expect(state.unlock).toHaveBeenCalledOnce();
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining("fixture keychain unavailable"));
  });

  it("wires onLost to close SQLite and log to stderr when writer.lock helper dies unexpectedly (N4)", async () => {
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const { setupLocalDb } = await import("../src/local-db.js");
    await setupLocalDb({ unlockSecrets: false });
    expect(state.lastOnLost).toBeTypeOf("function");

    state.lastOnLost?.("writer.lock helper exited unexpectedly (signal SIGKILL)");
    await vi.waitFor(() => {
      expect(state.close).toHaveBeenCalledOnce();
    });
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining("SIGKILL"));
  });

  it("opens :memory: first and runs MigrationRunner on the retained connection instead of migrateSqliteDb (A1R2-11)", async () => {
    state.dbPath = ":memory:";
    const { setupLocalDb } = await import("../src/local-db.js");
    await setupLocalDb({ unlockSecrets: false });
    expect(state.migrate).not.toHaveBeenCalled();
    expect(state.calls).toEqual(["initialize::memory:", "runnerMigrate"]);
  });

  it("aborts and closes the active migration SQLite handle immediately when writer.lock is lost mid-migration (A1R4-3)", async () => {
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    let migrationSignal: AbortSignal | null = null;
    const mockConn = {
      isOpen: true,
      close: vi.fn(() => {
        mockConn.isOpen = false;
      })
    };

    state.migrate.mockImplementation(
      async (
        _path: string,
        opts?: {
          signal: AbortSignal;
          onOpenConnection?: (conn: { isOpen: boolean; close(): void } | null) => void;
        }
      ) => {
        migrationSignal = opts?.signal ?? null;
        opts?.onOpenConnection?.(mockConn);
        await new Promise<void>((_resolve, reject) => {
          opts?.signal.addEventListener("abort", () => {
            reject(
              opts.signal.reason instanceof Error
                ? opts.signal.reason
                : new Error("aborted")
            );
          });
        });
      }
    );

    const { setupLocalDb } = await import("../src/local-db.js");
    const setupPromise = setupLocalDb({ unlockSecrets: false });
    await vi.waitFor(() => {
      expect(migrationSignal).not.toBeNull();
    });
    expect(state.lastOnLost).toBeTypeOf("function");

    // Simulate writer.lock loss while migration is in progress (`localDbOpened` is still false!)
    state.lastOnLost?.("writer.lock helper exited unexpectedly (signal SIGKILL)");

    // Active migration connection must be aborted & closed synchronously
    expect(migrationSignal!.aborted).toBe(true);
    expect(mockConn.close).toHaveBeenCalledOnce();
    expect(mockConn.isOpen).toBe(false);

    await expect(setupPromise).rejects.toThrow(/Writer lock lost/i);
    expect(state.initialize).not.toHaveBeenCalled();
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining("SIGKILL"));
  });
});
