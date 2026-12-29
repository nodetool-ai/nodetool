import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DaemonCapability, DaemonError, type DaemonClient } from "@nodetool-ai/daemon-client";

const state = vi.hoisted(() => ({
  dbPath: "/fixture/local.sqlite3",
  daemonConnect: vi.fn(),
  initDb: vi.fn(),
  initDaemonDb: vi.fn(),
  closeDb: vi.fn(),
  getSecret: vi.fn(),
  migrate: vi.fn(),
  runnerMigrate: vi.fn(),
  initMasterKey: vi.fn(),
  tryAcquireLock: vi.fn(),
  releaseLock: vi.fn(),
  observerSubscribe: vi.fn(),
  observerUnsubscribe: vi.fn(),
  isDaemonDb: vi.fn(),
  modelChangeToDaemonWriteEvent: vi.fn(),
  enqueueDaemonTxEvent: vi.fn(),
  consumeCommittedDaemonTxEvent: vi.fn()
}));

vi.mock("@nodetool-ai/daemon-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@nodetool-ai/daemon-client")>();
  return {
    ...actual,
    DaemonClient: Object.assign(actual.DaemonClient, {
      connect: state.daemonConnect
    })
  };
});

vi.mock("@nodetool-ai/models", () => ({
  initDb: state.initDb,
  initDaemonDb: state.initDaemonDb,
  closeDb: state.closeDb,
  getSecret: state.getSecret,
  getRawDb: () => ({ mockRawDb: true }),
  runGuardedSqliteMigration: state.migrate,
  ModelObserver: {
    subscribe: state.observerSubscribe,
    unsubscribe: state.observerUnsubscribe
  },
  isDaemonDb: state.isDaemonDb,
  modelChangeToDaemonWriteEvent: state.modelChangeToDaemonWriteEvent,
  enqueueDaemonTxEvent: state.enqueueDaemonTxEvent,
  consumeCommittedDaemonTxEvent: state.consumeCommittedDaemonTxEvent,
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

vi.mock("@nodetool-ai/config", () => ({
  getDefaultDbPath: () => state.dbPath
}));

vi.mock("@nodetool-ai/config/writer-lock", () => ({
  WriterLockBusyError: class extends Error {},
  classifySqliteTarget: (p: string) =>
    p === "" || p === ":memory:"
      ? { transient: true as const, sqlitePath: p }
      : { transient: false as const, rawDiskPath: p },
  resolveCanonicalDbLocation: async (p: string) => ({ dbDir: "/fixture", dbPath: p }),
  tryAcquireWriterLockDetailed: state.tryAcquireLock
}));

function makeFakeClient(secrets: Record<string, string | null> = {}, errorByKey: Record<string, DaemonError> = {}) {
  const calls: Array<{ method: string; params: unknown }> = [];
  const close = vi.fn(async () => undefined);
  const client = {
    call: vi.fn(async (method: string, params: unknown = {}) => {
      calls.push({ method, params });
      if (method === "secrets.get") {
        const name = String((params as Record<string, unknown>).name ?? "");
        if (name in errorByKey) {
          throw errorByKey[name];
        }
        return { result: { value: name in secrets ? secrets[name] : null } };
      }
      throw new DaemonError("unsupported", `unexpected method ${method}`);
    }),
    close
  };
  return { client: client as unknown as DaemonClient, calls, close };
}

let fakeDaemonDir: string;
let fakeDaemonPath: string;

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  fakeDaemonDir = mkdtempSync(join(tmpdir(), "cli-local-fake-daemon-"));
  const exeName = process.platform === "win32" ? "nodetool-daemon.exe" : "nodetool-daemon";
  const migrateName = process.platform === "win32" ? "nodetool-migrate.exe" : "nodetool-migrate";
  fakeDaemonPath = join(fakeDaemonDir, exeName);
  mkdirSync(join(fakeDaemonDir, "modules"), { recursive: true });
  writeFileSync(fakeDaemonPath, "#!/bin/sh\nexit 0\n");
  writeFileSync(join(fakeDaemonDir, migrateName), "#!/bin/sh\nexit 0\n");
  writeFileSync(join(fakeDaemonDir, "modules", "descriptors.json"), "{}");
  writeFileSync(join(fakeDaemonDir, "modules", "migrate.bin"), "");
  if (process.platform !== "win32") {
    chmodSync(fakeDaemonPath, 0o755);
    chmodSync(join(fakeDaemonDir, migrateName), 0o755);
  }
  state.dbPath = "/fixture/local.sqlite3";
  state.closeDb.mockResolvedValue(undefined);
  state.migrate.mockResolvedValue(undefined);
  state.runnerMigrate.mockResolvedValue([]);
  state.initMasterKey.mockResolvedValue(undefined);
  state.releaseLock.mockResolvedValue(undefined);
  state.isDaemonDb.mockReturnValue(true);
  state.modelChangeToDaemonWriteEvent.mockReturnValue(null);
  state.enqueueDaemonTxEvent.mockReturnValue(false);
  state.consumeCommittedDaemonTxEvent.mockReturnValue(false);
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
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(fakeDaemonDir, { recursive: true, force: true });
});

describe("cli-local daemon bootstrap and secret resolution", () => {
  it("bootstraps via DaemonClient + initDaemonDb without writer.lock, migrations, or initMasterKey", async () => {
    vi.stubEnv("NODETOOL_DAEMON", "");
    vi.stubEnv("NODETOOL_DAEMON_PATH", fakeDaemonPath);
    const fake = makeFakeClient({ OPENAI_API_KEY: "sk-daemon" });
    state.daemonConnect.mockResolvedValue(fake.client);

    const { setupLocalDb, closeLocalDb, getActiveDaemonClient, isUsingDaemon } = await import(
      "../src/local-db.js"
    );
    const { resolveLocalSecret } = await import("../src/local-secrets.js");

    expect(isUsingDaemon()).toBe(false);
    expect(getActiveDaemonClient()).toBeNull();

    await setupLocalDb();

    expect(state.daemonConnect).toHaveBeenCalledWith({
      database: "/fixture/local.sqlite3",
      identity: { kind: "trusted", name: "nodetool-cli" },
      want: [DaemonCapability.sql, DaemonCapability.rowsRead, DaemonCapability.secrets],
      unrefWhenIdle: true
    });
    expect(state.initDaemonDb).toHaveBeenCalledWith(fake.client, { ownsClient: true });
    expect(isUsingDaemon()).toBe(true);
    expect(getActiveDaemonClient()).toBe(fake.client);

    // Must NEVER touch writer.lock, node:sqlite, migrations, or keytar/initMasterKey.
    expect(state.tryAcquireLock).not.toHaveBeenCalled();
    expect(state.initDb).not.toHaveBeenCalled();
    expect(state.migrate).not.toHaveBeenCalled();
    expect(state.runnerMigrate).not.toHaveBeenCalled();
    expect(state.initMasterKey).not.toHaveBeenCalled();

    // resolveLocalSecret delegates to shared daemon-aware getSecret (retaining Settings fallback).
    state.getSecret.mockResolvedValueOnce("sk-daemon");
    expect(await resolveLocalSecret("OPENAI_API_KEY")).toBe("sk-daemon");
    expect(state.getSecret).toHaveBeenCalledExactlyOnceWith("OPENAI_API_KEY", "1");

    // closeLocalDb calls closeDb() and resets daemon state.
    await closeLocalDb();
    expect(state.closeDb).toHaveBeenCalledOnce();
    expect(isUsingDaemon()).toBe(false);
    expect(getActiveDaemonClient()).toBeNull();
  });

  it("delegates resolveLocalSecret to shared getSecret in daemon mode so Settings and errors propagate", async () => {
    vi.stubEnv("NODETOOL_DAEMON", "1");
    const unavailable = new DaemonError("unavailable", "keychain locked");
    const fake = makeFakeClient();
    state.daemonConnect.mockResolvedValue(fake.client);
    state.getSecret
      .mockResolvedValueOnce("from-daemon")
      .mockResolvedValueOnce("https://hf-mirror.example")
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(unavailable);

    const { setupLocalDb, closeLocalDb } = await import("../src/local-db.js");
    const { resolveLocalSecret } = await import("../src/local-secrets.js");
    await setupLocalDb();
    try {
      expect(await resolveLocalSecret("STORED_KEY")).toBe("from-daemon");
      expect(await resolveLocalSecret("HF_ENDPOINT")).toBe("https://hf-mirror.example");
      expect(await resolveLocalSecret("MISSING_EVERYWHERE")).toBeNull();
      await expect(resolveLocalSecret("BROKEN_KEY")).rejects.toBe(unavailable);
      expect(state.getSecret).toHaveBeenCalledTimes(4);
    } finally {
      await closeLocalDb();
    }
  });

  it("throws directly when NODETOOL_DAEMON=1 and daemon connect fails without falling back to SQLite", async () => {
    vi.stubEnv("NODETOOL_DAEMON", "1");
    const failure = new DaemonError("daemon_not_found", "no daemon binary installed");
    state.daemonConnect.mockRejectedValue(failure);

    const { setupLocalDb, isUsingDaemon } = await import("../src/local-db.js");
    await expect(setupLocalDb()).rejects.toBe(failure);
    expect(isUsingDaemon()).toBe(false);
    expect(state.tryAcquireLock).not.toHaveBeenCalled();
    expect(state.initDb).not.toHaveBeenCalled();
  });

  it("falls back to SQLite + writer.lock + getSecret when NODETOOL_DAEMON=0", async () => {
    vi.stubEnv("NODETOOL_DAEMON", "0");
    vi.stubEnv("NODETOOL_DAEMON_PATH", fakeDaemonPath);
    state.getSecret.mockResolvedValue("sqlite-secret");

    const { setupLocalDb, closeLocalDb, isUsingDaemon, getActiveDaemonClient } = await import(
      "../src/local-db.js"
    );
    const { resolveLocalSecret } = await import("../src/local-secrets.js");

    await setupLocalDb();
    try {
      expect(state.daemonConnect).not.toHaveBeenCalled();
      expect(state.initDaemonDb).not.toHaveBeenCalled();
      expect(isUsingDaemon()).toBe(false);
      expect(getActiveDaemonClient()).toBeNull();
      expect(state.tryAcquireLock).toHaveBeenCalledOnce();
      expect(state.migrate).toHaveBeenCalledOnce();
      expect(state.initDb).toHaveBeenCalledWith("/fixture/local.sqlite3");
      expect(state.initMasterKey).toHaveBeenCalledOnce();
      expect(await resolveLocalSecret("OPENAI_API_KEY")).toBe("sqlite-secret");
      expect(state.getSecret).toHaveBeenCalledWith("OPENAI_API_KEY", "1");
    } finally {
      await closeLocalDb();
    }
  });
});
