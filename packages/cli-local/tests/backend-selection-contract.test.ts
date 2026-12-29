/**
 * PR1 characterization contract fixtures for `shouldUseDaemonForLocalDb()` in
 * `packages/cli-local/src/local-db.ts` exercised through `setupLocalDb()`.
 *
 * Uses the real `@nodetool-ai/config` `getDefaultDbPath()`, real
 * `classifySqliteTarget()`, and real `daemonBinary()` precedence (with an
 * isolated virtual filesystem so host `/Applications/Nodetool.app` never
 * interferes), freezing the exact live decision matrix before PR2 migrates
 * locators onto `@nodetool-ai/native-services`.
 */

import { dirname } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ClientErrorCode,
  DaemonCapability,
  DaemonError,
  type DaemonClient
} from "@nodetool-ai/daemon-client";

const state = vi.hoisted(() => ({
  daemonConnect: vi.fn(),
  initDb: vi.fn(),
  initDaemonDb: vi.fn(),
  closeDb: vi.fn(),
  migrate: vi.fn(),
  runnerMigrate: vi.fn(),
  initMasterKey: vi.fn(),
  tryAcquireLock: vi.fn(),
  releaseLock: vi.fn(),
  existingPaths: new Set<string>(),
  fileContents: new Map<string, string>(),
  packageDirs: {} as Record<string, string | null>,
  daemonBinaryCalls: [] as Array<string | undefined>
}));

vi.mock("@nodetool-ai/daemon-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@nodetool-ai/daemon-client")>();
  return {
    ...actual,
    DaemonClient: Object.assign(actual.DaemonClient, {
      connect: state.daemonConnect
    }),
    hasDaemonBinaryOrThrow: (daemonPath?: string) => {
      state.daemonBinaryCalls.push(daemonPath);
      return actual.hasDaemonBinaryOrThrow(daemonPath, {
        platform: "linux",
        arch: "x64",
        execPath: "/nonexistent/node",
        env: process.env,
        isFile: (candidate: string) => state.existingPaths.has(candidate),
        isExecutable: (candidate: string) => state.existingPaths.has(candidate),
        readFile: (candidate: string) => {
          const text = state.fileContents.get(candidate);
          if (text === undefined) {
            throw new Error(`ENOENT: ${candidate}`);
          }
          return text;
        },
        resolvePackageDir: (packageName: string) => state.packageDirs[packageName] ?? null
      });
    }
  };
});

vi.mock("@nodetool-ai/models", () => ({
  initDb: state.initDb,
  initDaemonDb: state.initDaemonDb,
  closeDb: state.closeDb,
  isDaemonDb: () => false,
  ModelObserver: {
    subscribe: vi.fn(),
    unsubscribe: vi.fn()
  },
  consumeCommittedDaemonTxEvent: () => false,
  enqueueDaemonTxEvent: () => false,
  modelChangeToDaemonWriteEvent: () => null,
  getRawDb: () => ({ mockRawDb: true }),
  runGuardedSqliteMigration: state.migrate,
  SQLiteMigrationAdapter: class {
    constructor(public readonly db: unknown) {}
  },
  MigrationRunner: class {
    constructor(public readonly adapter: unknown) {}
    migrate = state.runnerMigrate;
  }
}));

vi.mock("@nodetool-ai/security", () => ({
  initMasterKey: state.initMasterKey,
  isKeychainBackendMissing: () => false
}));

vi.mock("@nodetool-ai/config/writer-lock", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@nodetool-ai/config/writer-lock")>();
  return {
    ...actual,
    resolveCanonicalDbLocation: async (rawDiskPath: string) => ({
      dbDir: dirname(rawDiskPath),
      dbPath: rawDiskPath
    }),
    tryAcquireWriterLockDetailed: state.tryAcquireLock
  };
});

const TRACKED_ENV_KEYS = [
  "DATABASE_URL",
  "DB_PATH",
  "NODETOOL_DAEMON",
  "NODETOOL_DAEMON_PATH",
  "NODETOOL_DATA_DIR",
  "XDG_DATA_HOME",
  "APPDATA"
] as const;

const savedEnv = new Map<string, string | undefined>();
let beforeExitBaseline: NodeJS.BeforeExitListener[] = [];

function makeFakeClient(): DaemonClient {
  return {
    call: vi.fn(async () => ({ result: {} })),
    close: vi.fn(async () => undefined)
  } as unknown as DaemonClient;
}

type ExpectedMode = "daemon" | "sqlite-disk" | "sqlite-transient";

interface DecisionMatrixCase {
  readonly name: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly daemonPath?: string;
  readonly bundledBinaryPresent: boolean;
  readonly expectedMode: ExpectedMode;
  readonly expectedDaemonPathArg?: string;
  readonly expectDaemonBinaryCalled?: boolean;
}

const DECISION_MATRIX_CASES: readonly DecisionMatrixCase[] = [
  // Default persistent SQLite target x NODETOOL_DAEMON x binary availability.
  {
    name: "unset NODETOOL_DAEMON with no binary opens direct SQLite under writer.lock",
    env: {},
    bundledBinaryPresent: false,
    expectedMode: "sqlite-disk",
    expectDaemonBinaryCalled: true
  },
  {
    name: "unset NODETOOL_DAEMON with bundled npm daemon package selects daemon",
    env: {},
    bundledBinaryPresent: true,
    expectedMode: "daemon",
    expectDaemonBinaryCalled: true
  },
  {
    name: "NODETOOL_DAEMON=0 forces direct SQLite without throwing even when overrides are invalid",
    env: {
      NODETOOL_DAEMON: "0",
      NODETOOL_DAEMON_PATH: "/nonexistent/override/nodetool-daemon"
    },
    daemonPath: "/nonexistent/explicit/nodetool-daemon",
    bundledBinaryPresent: true,
    expectedMode: "sqlite-disk",
    expectDaemonBinaryCalled: false
  },
  {
    name: "NODETOOL_DAEMON=1 forces daemon even when no daemon binary is discoverable",
    env: { NODETOOL_DAEMON: "1" },
    bundledBinaryPresent: false,
    expectedMode: "daemon",
    expectDaemonBinaryCalled: false
  },
  {
    name: "NODETOOL_DAEMON=1 with bundled binary selects daemon without probing daemonBinary",
    env: { NODETOOL_DAEMON: "1" },
    bundledBinaryPresent: true,
    expectedMode: "daemon",
    expectDaemonBinaryCalled: false
  },
  {
    name: "non-canonical NODETOOL_DAEMON='false' falls through to binary presence (present -> daemon)",
    env: { NODETOOL_DAEMON: "false" },
    bundledBinaryPresent: true,
    expectedMode: "daemon",
    expectDaemonBinaryCalled: true
  },
  {
    name: "non-canonical NODETOOL_DAEMON='true' falls through to binary presence (absent -> sqlite-disk)",
    env: { NODETOOL_DAEMON: "true" },
    bundledBinaryPresent: false,
    expectedMode: "sqlite-disk",
    expectDaemonBinaryCalled: true
  },

  // Transient SQLite targets always bypass daemon and writer.lock.
  {
    name: "DB_PATH=:memory: forces transient SQLite even with NODETOOL_DAEMON=1 and explicit daemonPath",
    env: {
      DB_PATH: ":memory:",
      NODETOOL_DAEMON: "1",
      NODETOOL_DAEMON_PATH: "/override/nodetool-daemon"
    },
    daemonPath: "/explicit/nodetool-daemon",
    bundledBinaryPresent: true,
    expectedMode: "sqlite-transient",
    expectDaemonBinaryCalled: false
  },
  {
    name: "DB_PATH='' forces transient SQLite even with NODETOOL_DAEMON=1",
    env: {
      DB_PATH: "",
      NODETOOL_DAEMON: "1"
    },
    bundledBinaryPresent: true,
    expectedMode: "sqlite-transient",
    expectDaemonBinaryCalled: false
  },

  // DATABASE_URL matrix (freezing exact live behavior of cli-local + getDefaultDbPath).
  {
    name: "DATABASE_URL=postgres:// falls back to default local SQLite path and selects daemon when binary present",
    env: {
      DATABASE_URL: "postgres://user:pass@localhost:5432/nodetool"
    },
    bundledBinaryPresent: true,
    expectedMode: "daemon",
    expectDaemonBinaryCalled: true
  },
  {
    name: "DATABASE_URL=postgres:// falls back to direct SQLite when binary absent and NODETOOL_DAEMON unset",
    env: {
      DATABASE_URL: "postgres://user:pass@localhost:5432/nodetool"
    },
    bundledBinaryPresent: false,
    expectedMode: "sqlite-disk",
    expectDaemonBinaryCalled: true
  },
  {
    name: "DATABASE_URL=postgres:// with NODETOOL_DAEMON=0 stays on direct SQLite",
    env: {
      DATABASE_URL: "postgres://user:pass@localhost:5432/nodetool",
      NODETOOL_DAEMON: "0"
    },
    bundledBinaryPresent: true,
    expectedMode: "sqlite-disk",
    expectDaemonBinaryCalled: false
  },
  {
    name: "DATABASE_URL=postgres:// with NODETOOL_DAEMON=1 selects daemon even without binary",
    env: {
      DATABASE_URL: "postgres://user:pass@localhost:5432/nodetool",
      NODETOOL_DAEMON: "1"
    },
    bundledBinaryPresent: false,
    expectedMode: "daemon",
    expectDaemonBinaryCalled: false
  },
  {
    name: "DATABASE_URL=sqlite:///path selects daemon when binary present",
    env: {
      DATABASE_URL: "sqlite:///fixture/from-sqlite-url.sqlite3"
    },
    bundledBinaryPresent: true,
    expectedMode: "daemon",
    expectDaemonBinaryCalled: true
  },
  {
    name: "DATABASE_URL=file:/path with NODETOOL_DAEMON=0 stays on direct SQLite",
    env: {
      DATABASE_URL: "file:/fixture/from-file-url.sqlite3",
      NODETOOL_DAEMON: "0"
    },
    bundledBinaryPresent: true,
    expectedMode: "sqlite-disk",
    expectDaemonBinaryCalled: false
  }
];

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  beforeExitBaseline = process.listeners("beforeExit") as NodeJS.BeforeExitListener[];
  for (const key of TRACKED_ENV_KEYS) {
    savedEnv.set(key, process.env[key]);
    delete process.env[key];
  }
  process.env["XDG_DATA_HOME"] = "/fixture/xdg";
  process.env["APPDATA"] = "/fixture/xdg";
  state.existingPaths.clear();
  state.fileContents.clear();
  state.packageDirs = {};
  state.daemonBinaryCalls.length = 0;
  state.closeDb.mockResolvedValue(undefined);
  state.migrate.mockResolvedValue(undefined);
  state.runnerMigrate.mockResolvedValue([]);
  state.initMasterKey.mockResolvedValue(undefined);
  state.releaseLock.mockResolvedValue(undefined);
  state.tryAcquireLock.mockResolvedValue({
    status: "locked" as const,
    handle: {
      lockPath: "/fixture/writer.lock",
      dbDir: "/fixture",
      isLost: false,
      release: state.releaseLock
    }
  });
});

afterEach(() => {
  for (const listener of process.listeners("beforeExit") as NodeJS.BeforeExitListener[]) {
    if (!beforeExitBaseline.includes(listener)) {
      process.removeListener("beforeExit", listener);
    }
  }
  for (const key of TRACKED_ENV_KEYS) {
    const prev = savedEnv.get(key);
    if (prev === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = prev;
    }
  }
  savedEnv.clear();
  vi.restoreAllMocks();
});

describe("shouldUseDaemonForLocalDb contract matrix", () => {
  it.each(DECISION_MATRIX_CASES)(
    "$name",
    async ({
      env,
      daemonPath,
      bundledBinaryPresent,
      expectedMode,
      expectedDaemonPathArg,
      expectDaemonBinaryCalled
    }) => {
      for (const [key, value] of Object.entries(env)) {
        if (value !== undefined) {
          process.env[key] = value;
        }
      }
      if (bundledBinaryPresent) {
        state.packageDirs["@nodetool-ai/daemon-linux-x64"] = "/fixture/pkg";
        state.existingPaths.add("/fixture/pkg/package.json");
        state.existingPaths.add("/fixture/pkg/bin/nodetool-daemon");
        state.existingPaths.add("/fixture/pkg/bin/nodetool-migrate");
        state.existingPaths.add("/fixture/pkg/bin/modules/descriptors.json");
        state.existingPaths.add("/fixture/pkg/bin/modules/migrate.bin");
        state.fileContents.set(
          "/fixture/pkg/package.json",
          JSON.stringify({ name: "@nodetool-ai/daemon-linux-x64", version: "0.8.21" })
        );
      }
      const fakeClient = makeFakeClient();
      state.daemonConnect.mockResolvedValue(fakeClient);

      const { setupLocalDb, closeLocalDb, isUsingDaemon } = await import("../src/local-db.js");
      const setupOptions = daemonPath
        ? { unlockSecrets: false, daemonPath }
        : { unlockSecrets: false };
      await setupLocalDb(setupOptions);

      try {
        if (expectedMode === "daemon") {
          expect(isUsingDaemon()).toBe(true);
          expect(state.daemonConnect).toHaveBeenCalledOnce();
          expect(state.daemonConnect).toHaveBeenCalledWith(
            expect.objectContaining({
              identity: { kind: "trusted", name: "nodetool-cli" },
              want: [DaemonCapability.sql, DaemonCapability.rowsRead, DaemonCapability.secrets],
              unrefWhenIdle: true
            })
          );
          if (expectedDaemonPathArg !== undefined) {
            expect(state.daemonConnect).toHaveBeenCalledWith(
              expect.objectContaining({ daemonPath: expectedDaemonPathArg })
            );
          }
          expect(state.initDaemonDb).toHaveBeenCalledWith(fakeClient, { ownsClient: true });
          expect(state.tryAcquireLock).not.toHaveBeenCalled();
          expect(state.initDb).not.toHaveBeenCalled();
        } else if (expectedMode === "sqlite-disk") {
          expect(isUsingDaemon()).toBe(false);
          expect(state.daemonConnect).not.toHaveBeenCalled();
          expect(state.initDaemonDb).not.toHaveBeenCalled();
          expect(state.tryAcquireLock).toHaveBeenCalledOnce();
          expect(state.migrate).toHaveBeenCalledOnce();
          expect(state.initDb).toHaveBeenCalledOnce();
        } else {
          expect(isUsingDaemon()).toBe(false);
          expect(state.daemonConnect).not.toHaveBeenCalled();
          expect(state.initDaemonDb).not.toHaveBeenCalled();
          expect(state.tryAcquireLock).not.toHaveBeenCalled();
          expect(state.migrate).not.toHaveBeenCalled();
          expect(state.initDb).toHaveBeenCalledOnce();
          expect(state.runnerMigrate).toHaveBeenCalledOnce();
        }

        if (expectDaemonBinaryCalled !== undefined) {
          expect(state.daemonBinaryCalls.length > 0).toBe(expectDaemonBinaryCalled);
        }
      } finally {
        await closeLocalDb();
      }
    }
  );

  it.each([
    {
      name: "rejects unsupported sqlite::memory: DATABASE_URL without opening daemon or SQLite",
      env: { DATABASE_URL: "sqlite::memory:", NODETOOL_DAEMON: "1" },
      pattern: /in-memory SQLite URI/i
    },
    {
      name: "rejects unsupported file::memory: DATABASE_URL without opening daemon or SQLite",
      env: { DATABASE_URL: "file::memory:", NODETOOL_DAEMON: "1" },
      pattern: /in-memory SQLite URI/i
    },
    {
      name: "rejects conflicting DB_PATH and DATABASE_URL without opening daemon or SQLite",
      env: {
        DB_PATH: "/fixture/a.sqlite3",
        DATABASE_URL: "postgres://localhost/nodetool",
        NODETOOL_DAEMON: "1"
      },
      pattern: /DB_PATH and DATABASE_URL are both set/i
    }
  ])("$name", async ({ env, pattern }) => {
    for (const [key, value] of Object.entries(env)) {
      process.env[key] = value;
    }
    const { setupLocalDb, isUsingDaemon } = await import("../src/local-db.js");
    await expect(setupLocalDb({ unlockSecrets: false })).rejects.toThrow(pattern);
    expect(isUsingDaemon()).toBe(false);
    expect(state.daemonConnect).not.toHaveBeenCalled();
    expect(state.tryAcquireLock).not.toHaveBeenCalled();
    expect(state.initDb).not.toHaveBeenCalled();
  });

  it("OPUS-3: fails closed with DaemonError on invalid NODETOOL_DAEMON_PATH, explicit daemonPath, or incomplete npm package instead of opening SQLite", async () => {
    // 1. Invalid NODETOOL_DAEMON_PATH env override throws instead of silently opening SQLite
    process.env["NODETOOL_DAEMON_PATH"] = "/nonexistent/custom/nodetool-daemon";
    const { setupLocalDb, isUsingDaemon } = await import("../src/local-db.js");
    await expect(setupLocalDb({ unlockSecrets: false })).rejects.toMatchObject({
      name: "DaemonError",
      code: ClientErrorCode.daemonNotFound,
      details: expect.objectContaining({
        subject: "invalid_daemon_installation",
        source: "env",
        reason: "invalid_override"
      })
    });
    expect(isUsingDaemon()).toBe(false);
    expect(state.daemonConnect).not.toHaveBeenCalled();
    expect(state.tryAcquireLock).not.toHaveBeenCalled();
    expect(state.initDb).not.toHaveBeenCalled();

    // 2. Invalid explicit options.daemonPath throws DaemonError
    delete process.env["NODETOOL_DAEMON_PATH"];
    await expect(
      setupLocalDb({ unlockSecrets: false, daemonPath: "/explicit/missing-daemon" })
    ).rejects.toThrow(DaemonError);
    expect(state.tryAcquireLock).not.toHaveBeenCalled();
    expect(state.initDb).not.toHaveBeenCalled();

    // 3. Incomplete npm daemon package (missing companion migrate.bin) throws DaemonError
    state.packageDirs["@nodetool-ai/daemon-linux-x64"] = "/fixture/pkg";
    state.existingPaths.add("/fixture/pkg/package.json");
    state.existingPaths.add("/fixture/pkg/bin/nodetool-daemon");
    state.existingPaths.add("/fixture/pkg/bin/nodetool-migrate");
    state.existingPaths.add("/fixture/pkg/bin/modules/descriptors.json");
    state.fileContents.set(
      "/fixture/pkg/package.json",
      JSON.stringify({ name: "@nodetool-ai/daemon-linux-x64", version: "0.8.21" })
    );
    await expect(setupLocalDb({ unlockSecrets: false })).rejects.toMatchObject({
      name: "DaemonError",
      code: ClientErrorCode.daemonNotFound,
      details: expect.objectContaining({
        subject: "invalid_daemon_installation",
        source: "npm-package",
        reason: "missing_asset"
      })
    });
    expect(state.tryAcquireLock).not.toHaveBeenCalled();
    expect(state.initDb).not.toHaveBeenCalled();
  });
});
