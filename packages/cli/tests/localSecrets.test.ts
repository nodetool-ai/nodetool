import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let onWriterLockAcquired:
  | ((handle: { lockPath: string; dbDir: string; helperPid?: number; isLost: boolean }) => void)
  | null = null;
let beforeWriterLockAcquire:
  | ((dbDir: string) => Promise<void> | void)
  | null = null;

vi.mock("@nodetool-ai/config/writer-lock", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@nodetool-ai/config/writer-lock")>();
  return {
    ...actual,
    tryAcquireWriterLockDetailed: async (
      ...args: Parameters<typeof actual.tryAcquireWriterLockDetailed>
    ) => {
      await beforeWriterLockAcquire?.(args[0]);
      const result = await actual.tryAcquireWriterLockDetailed(...args);
      if (result.status === "locked") {
        onWriterLockAcquired?.(result.handle);
      }
      return result;
    }
  };
});

import {
  WriterLockBusyError,
  tryAcquireWriterLock,
  type WriterLockHandle
} from "@nodetool-ai/config/writer-lock";
import { createSqliteRepository } from "@nodetool-ai/database-sqlite";
import { encrypt } from "@nodetool-ai/security-core";
import { createProgram } from "../src/lean/program.js";
import {
  SecretStoreLockLostError,
  legacySecretStorePaths,
  localSecretStorePath,
  withLocalSecretStore
} from "../src/lean/localSecrets.js";

const masterKey = "0123456789abcdef0123456789abcdef";

interface Fixture {
  readonly root: string;
  readonly legacyDirectory: string;
  readonly legacyPath: string;
  readonly sharedPath: string;
  readonly env: NodeJS.ProcessEnv;
}

let fixture: Fixture;
beforeEach(async () => {
  const root = await mkdtemp(join(tmpdir(), "nodetool-cli-secrets-"));
  const legacyDirectory = join(root, "nodetool-data");
  fixture = {
    root, legacyDirectory,
    legacyPath: join(legacyDirectory, "nodetool.db"),
    sharedPath: join(root, "xdg", "nodetool", "nodetool.sqlite3"),
    // XDG_DATA_HOME places the shared store the way an unconfigured install does.
    env: { NODETOOL_DATA_DIR: legacyDirectory, XDG_DATA_HOME: join(root, "xdg"), APPDATA: join(root, "xdg"), SECRETS_MASTER_KEY: masterKey, PATH: "" }
  };
});
afterEach(async () => {
  onWriterLockAcquired = null;
  beforeWriterLockAcquire = null;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(fixture.root, { recursive: true, force: true });
});

async function seed(path: string, rows: Record<string, string>, key = masterKey, userId = "1"): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const repository = createSqliteRepository(path);
  try {
    for (const [name, value] of Object.entries(rows)) {
      await repository.put("secrets", userId, { key: name, description: "", encrypted_value: encrypt(key, userId, value) });
    }
  } finally { repository.close(); }
}

async function keys(path: string, userId = "1"): Promise<string[]> {
  const repository = createSqliteRepository(path);
  try { return (await repository.list("secrets", userId)).map(row => String(row.key)).sort(); } finally { repository.close(); }
}

async function providers(env: NodeJS.ProcessEnv): Promise<Array<{ id: string; usable: boolean; source: string | null }>> {
  const stdout: string[] = [];
  await createProgram({ env, stdout: text => stdout.push(text) }).parseAsync(["node", "nodetool", "providers", "list", "--all"]);
  return JSON.parse(stdout.join(""));
}

describe("local secret store", () => {
  it("is the database runs read, not the data directory the CLI used before", () => {
    expect(localSecretStorePath(fixture.env)).toBe(fixture.sharedPath);
    expect(localSecretStorePath({ ...fixture.env, DB_PATH: join(fixture.root, "custom.sqlite3") })).toBe(join(fixture.root, "custom.sqlite3"));
    expect(legacySecretStorePaths(fixture.env)).toEqual([fixture.legacyPath]);
  });

  it("copies legacy secrets into the shared store once and reports them as stored", async () => {
    await seed(fixture.legacyPath, { FAL_API_KEY: "fal-secret" });
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    const fal = (await providers(fixture.env)).find(state => state.id === "fal_ai");

    expect(fal).toMatchObject({ usable: true, source: "stored" });
    expect(await keys(fixture.sharedPath)).toEqual(["FAL_API_KEY"]);
    expect(await keys(fixture.legacyPath)).toEqual(["FAL_API_KEY"]);
    expect(String(stderr.mock.calls[0]?.[0])).toContain(`Copied 1 secret(s) (FAL_API_KEY) from ${fixture.legacyPath}`);
    expect(existsSync(`${fixture.legacyPath}.secrets-migrated.json`)).toBe(true);
  });

  it("hands the migrated secret to the resolver that `nodetool node run` uses", async () => {
    await seed(fixture.legacyPath, { FAL_API_KEY: "fal-secret" });
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    await providers(fixture.env);

    vi.stubEnv("SECRETS_MASTER_KEY", masterKey);
    const { initMigratedDb, getSecret, clearAllSecretCache, closeDb } = await import("@nodetool-ai/models");
    await initMigratedDb(fixture.sharedPath);
    try {
      clearAllSecretCache();
      expect(await getSecret("FAL_API_KEY", "1")).toBe("fal-secret");
    } finally { await closeDb(); }
    // The first import of @nodetool-ai/models takes about 4 s on a CI runner.
  }, 30_000);

  it("keeps a value the shared store already has and does not copy a deleted secret back", async () => {
    await seed(fixture.legacyPath, { FAL_API_KEY: "old-fal", OPENAI_API_KEY: "old-openai" });
    await seed(fixture.sharedPath, { OPENAI_API_KEY: "current-openai" });
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    await providers(fixture.env);
    expect(String(stderr.mock.calls[0]?.[0])).toContain("Copied 1 secret(s) (FAL_API_KEY)");

    const shared = createSqliteRepository(fixture.sharedPath);
    try {
      const rows = await shared.list("secrets", "1");
      const openai = rows.find(row => row.key === "OPENAI_API_KEY");
      const { decrypt } = await import("@nodetool-ai/security-core");
      expect(decrypt(masterKey, "1", String(openai?.encrypted_value))).toBe("current-openai");
      const fal = rows.find(row => row.key === "FAL_API_KEY");
      await shared.delete("secrets", "1", String(fal?.id));
    } finally { shared.close(); }

    await providers(fixture.env);
    expect(await keys(fixture.sharedPath)).toEqual(["OPENAI_API_KEY"]);
  });

  it("reports a stored key that SECRETS_MASTER_KEY cannot decrypt as unusable", async () => {
    await seed(fixture.sharedPath, { FAL_API_KEY: "fal-secret" }, "another-master-key-another-master-key");

    const fal = (await providers(fixture.env)).find(state => state.id === "fal_ai");

    expect(fal).toMatchObject({ usable: false, source: null });
  });

  it("counts stored names without a master key, because a run may read it from the keychain", async () => {
    await seed(fixture.sharedPath, { FAL_API_KEY: "fal-secret" });
    const { SECRETS_MASTER_KEY: _omitted, ...env } = fixture.env;

    const fal = (await providers(env)).find(state => state.id === "fal_ai");

    expect(fal).toMatchObject({ usable: true, source: "stored" });
  });

  it("writes `secrets set` to the shared store", async () => {
    vi.spyOn(process, "stdin", "get").mockReturnValue(Object.assign(Readable.from(["fal-secret\n"]), { isTTY: false }) as unknown as typeof process.stdin);
    const stdout: string[] = [];

    await createProgram({ env: fixture.env, stdout: text => stdout.push(text) }).parseAsync(["node", "nodetool", "secrets", "set", "FAL_API_KEY"]);

    expect(await keys(fixture.sharedPath)).toEqual(["FAL_API_KEY"]);
    expect(existsSync(fixture.legacyPath)).toBe(false);
    expect(stdout.join("")).not.toContain("fal-secret");
  });

  it("does not create the shared store to answer a read", async () => {
    const stdout: string[] = [];
    await createProgram({ env: fixture.env, stdout: text => stdout.push(text) }).parseAsync(["node", "nodetool", "secrets", "list"]);
    expect(JSON.parse(stdout.join(""))).toEqual([]);
    expect(existsSync(fixture.sharedPath)).toBe(false);
  });

  it("does not create an empty shared store on create: false when an already-migrated legacy DB exists", async () => {
    await seed(fixture.legacyPath, { FAL_API_KEY: "fal-secret" });
    await writeFile(
      `${fixture.legacyPath}.secrets-migrated.json`,
      `${JSON.stringify({ migrated_users: ["1"] }, null, 2)}\n`
    );

    const operated = vi.fn(async () => "opened");
    const result = await withLocalSecretStore({ env: fixture.env, userId: "1", create: false }, operated);
    expect(result).toBeNull();
    expect(operated).not.toHaveBeenCalled();
    expect(existsSync(fixture.sharedPath)).toBe(false);

    const stdout: string[] = [];
    await createProgram({ env: fixture.env, stdout: text => stdout.push(text) }).parseAsync(["node", "nodetool", "secrets", "list"]);
    expect(JSON.parse(stdout.join(""))).toEqual([]);
    expect(existsSync(fixture.sharedPath)).toBe(false);
  });

  it("fails fast with WriterLockBusyError on `secrets set` while writer.lock is held, leaves DB untouched, and releases lock on success (A1-4)", async () => {
    const dbDir = dirname(fixture.sharedPath);
    await mkdir(dbDir, { recursive: true });
    await seed(fixture.legacyPath, { LEGACY_KEY: "legacy-secret" });

    let heldLock: WriterLockHandle | null = await tryAcquireWriterLock(dbDir, {
      instanceId: "server-incumbent",
      appName: "nodetool-server"
    });
    expect(heldLock).not.toBeNull();

    try {
      vi.spyOn(process, "stdin", "get").mockReturnValue(
        Object.assign(Readable.from(["fal-secret\n"]), { isTTY: false }) as unknown as typeof process.stdin
      );

      let caught: unknown;
      try {
        await createProgram({ env: fixture.env, stdout: () => undefined }).parseAsync([
          "node",
          "nodetool",
          "secrets",
          "set",
          "FAL_API_KEY"
        ]);
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(WriterLockBusyError);
      expect((caught as Error).message).toBe(
        `Database is already open in another app (nodetool-server, PID ${process.pid}). Close the other app and try again.`
      );
      // DB must not be created or migrated while writer.lock is held
      expect(existsSync(fixture.sharedPath)).toBe(false);
      expect(existsSync(`${fixture.legacyPath}.secrets-migrated.json`)).toBe(false);
    } finally {
      if (heldLock) {
        await heldLock.release();
        heldLock = null;
      }
    }

    // Once released, `secrets set` acquires writer.lock, writes, closes SQLite, and releases writer.lock
    vi.spyOn(process, "stdin", "get").mockReturnValue(
      Object.assign(Readable.from(["fal-secret\n"]), { isTTY: false }) as unknown as typeof process.stdin
    );
    await createProgram({ env: fixture.env, stdout: () => undefined }).parseAsync([
      "node",
      "nodetool",
      "secrets",
      "set",
      "FAL_API_KEY"
    ]);
    expect(await keys(fixture.sharedPath)).toEqual(["FAL_API_KEY", "LEGACY_KEY"]);

    // Verify writer.lock was cleanly released after succeeding
    const afterLock = await tryAcquireWriterLock(dbDir, "after-secrets-set");
    expect(afterLock).not.toBeNull();
    await afterLock?.release();

    // Verify withLocalSecretStore holds writer.lock while operating
    await withLocalSecretStore({ env: fixture.env, userId: "1", create: false }, async () => {
      expect(await tryAcquireWriterLock(dbDir, "during-secrets-op")).toBeNull();
    });
    const afterOp = await tryAcquireWriterLock(dbDir, "after-secrets-op");
    expect(afterOp).not.toBeNull();
    await afterOp?.release();
  });

  it.skipIf(process.platform === "win32")(
    "closes SQLite immediately and rejects post-loss writes even before the exit event fires when writer.lock dies mid-operation (A1R-2, A1R2-4)",
    async () => {
      const dbDir = dirname(fixture.sharedPath);
      await mkdir(dbDir, { recursive: true });

      let acquiredHandle: { lockPath: string; helperPid?: number; isLost: boolean } | null = null;
      onWriterLockAcquired = (handle) => {
        acquiredHandle = handle;
      };

      // Case 1a: immediate microtask write right after SIGKILL (BEFORE waiting for async `exit` event)
      let immediatePostKillError: unknown = null;
      let immediateDoneResolve!: () => void;
      const immediateDone = new Promise<void>((res) => {
        immediateDoneResolve = res;
      });
      await expect(
        withLocalSecretStore({ env: fixture.env, userId: "1", create: true }, async (repo) => {
          try {
            expect(acquiredHandle?.helperPid).toBeTypeOf("number");
            process.kill(acquiredHandle!.helperPid!, "SIGKILL");
            // Immediately attempt a write without polling `isLost`
            try {
              await repo.put("secrets", "1", {
                key: "SHOULD_NOT_WRITE_IMMEDIATE",
                description: "",
                encrypted_value: encrypt(masterKey, "1", "val")
              });
            } catch (err) {
              immediatePostKillError = err;
              throw err;
            }
            return "should-not-succeed";
          } finally {
            immediateDoneResolve();
          }
        })
      ).rejects.toThrow(/Writer lock lost/i);
      await immediateDone;
      // Independently verify the callback's post-loss write assertion outside Promise.race
      expect(immediatePostKillError).toBeInstanceOf(Error);
      expect((immediatePostKillError as Error).message).toMatch(/Writer lock lost/i);
      expect(await keys(fixture.sharedPath)).toEqual([]);

      // Case 1b: post-loss write after `isLost` fires — independently awaited outside outer rejection
      acquiredHandle = null;
      let postLossError: unknown = null;
      let callbackSettled!: () => void;
      const callbackDone = new Promise<void>((res) => {
        callbackSettled = res;
      });
      await expect(
        withLocalSecretStore({ env: fixture.env, userId: "1", create: true }, async (repo) => {
          try {
            expect(acquiredHandle?.helperPid).toBeTypeOf("number");
            process.kill(acquiredHandle!.helperPid!, "SIGKILL");
            const deadline = Date.now() + 3_000;
            while (!acquiredHandle!.isLost && Date.now() < deadline) {
              await new Promise((r) => setTimeout(r, 10));
            }
            expect(acquiredHandle!.isLost).toBe(true);
            try {
              await repo.put("secrets", "1", {
                key: "SHOULD_NOT_WRITE_AFTER_LOSS",
                description: "",
                encrypted_value: encrypt(masterKey, "1", "val")
              });
            } catch (err) {
              postLossError = err;
              throw err;
            }
            return "should-not-succeed";
          } finally {
            callbackSettled();
          }
        })
      ).rejects.toThrow(/Writer lock lost/i);
      await callbackDone;
      expect(postLossError).toBeInstanceOf(Error);
      expect((postLossError as Error).message).toMatch(/Writer lock lost/i);
      expect(await keys(fixture.sharedPath)).toEqual([]);

      // Case 2: lock helper dies during an awaited promise even if operate() never writes again
      acquiredHandle = null;
      await expect(
        withLocalSecretStore({ env: fixture.env, userId: "1", create: true }, async () => {
          expect(acquiredHandle?.helperPid).toBeTypeOf("number");
          setTimeout(() => {
            try {
              process.kill(acquiredHandle!.helperPid!, "SIGKILL");
            } catch {
              // ignore
            }
          }, 25);
          await new Promise((r) => setTimeout(r, 2_000));
          return "should-never-complete";
        })
      ).rejects.toThrow(/Writer lock lost/i);
    }
  );

  it("rejects SQLite file: URIs in DB_PATH and query-bearing DATABASE_URL while locking Prisma file: DATABASE_URL and exempting :memory: (A1R-3, A1R2-3, A1R2-12)", async () => {
    const rawWorkDir = join(fixture.root, "uri-cwd");
    await mkdir(rawWorkDir, { recursive: true });
    const workDir = await realpath(rawWorkDir);
    const origCwd = process.cwd();
    let heldLock: WriterLockHandle | null = null;

    process.chdir(workDir);
    try {
      heldLock = await tryAcquireWriterLock(workDir, {
        instanceId: "uri-incumbent",
        appName: "nodetool-server"
      });
      expect(heldLock).not.toBeNull();

      // All `file:` URIs in DB_PATH are explicitly rejected (never silently rewritten)
      for (const badDbPath of [
        "file:shared.db",
        "file::memory:",
        "file:mem?mode=memory&cache=shared",
        "file:missing.db?mode=rw",
        "file://remotehost/shared.db",
        "file:///C:/data/x.db"
      ]) {
        await expect(
          withLocalSecretStore(
            { env: { ...fixture.env, DB_PATH: badDbPath }, userId: "1", create: true },
            async () => "unreachable"
          )
        ).rejects.toThrow(/Unsupported SQLite URI in DB_PATH/i);
      }
      expect(existsSync(join(workDir, "shared.db"))).toBe(false);
      expect(existsSync(join(workDir, "file:shared.db"))).toBe(false);

      // Plain Prisma-style `DATABASE_URL=file:./shared.db` MUST acquire writer.lock
      await expect(
        withLocalSecretStore(
          { env: { ...fixture.env, DATABASE_URL: "file:./shared.db" }, userId: "1", create: true },
          async () => "unreachable"
        )
      ).rejects.toBeInstanceOf(WriterLockBusyError);
      expect(existsSync(join(workDir, "shared.db"))).toBe(false);

      // `DATABASE_URL=file:session?mode=memory` MUST be rejected (never writes disk `session` or migrates legacy!)
      await seed(fixture.legacyPath, { LEGACY_GUARD: "keep" });
      await expect(
        withLocalSecretStore(
          {
            env: { ...fixture.env, DATABASE_URL: "file:session?mode=memory" },
            userId: "1",
            create: true
          },
          async () => "unreachable"
        )
      ).rejects.toThrow(/Unsupported SQLite URI/i);
      expect(existsSync(join(workDir, "session"))).toBe(false);
      expect(existsSync(`${fixture.legacyPath}.secrets-migrated.json`)).toBe(false);

      // Plain `:memory:` bypasses destination locking
      const memRes = await withLocalSecretStore(
        { env: { ...fixture.env, DB_PATH: ":memory:" }, userId: "1", create: true },
        async (repo) => {
          await repo.put("secrets", "1", {
            key: "TRANSIENT_KEY",
            description: "",
            encrypted_value: encrypt(masterKey, "1", "val")
          });
          return (await repo.list("secrets", "1")).map((r) => String(r.key));
        }
      );
      expect(memRes).toEqual(["LEGACY_GUARD", "TRANSIENT_KEY"]);
      expect(existsSync(`${fixture.legacyPath}.secrets-migrated.json`)).toBe(false);

      await heldLock!.release();
      heldLock = null;

      // Once unlocked, plain Prisma `DATABASE_URL=file:./shared.db` locks while open and writes to `shared.db`
      await withLocalSecretStore(
        { env: { ...fixture.env, DATABASE_URL: "file:./shared.db" }, userId: "1", create: true },
        async (repo) => {
          expect(await tryAcquireWriterLock(workDir, "contender-during-uri")).toBeNull();
          await repo.put("secrets", "1", {
            key: "URI_KEY",
            description: "",
            encrypted_value: encrypt(masterKey, "1", "val")
          });
        }
      );
      expect(existsSync(join(workDir, "shared.db"))).toBe(true);
      expect(await keys(join(workDir, "shared.db"))).toEqual(["LEGACY_GUARD", "URI_KEY"]);
    } finally {
      if (heldLock) {
        await heldLock.release().catch(() => undefined);
      }
      process.chdir(origCwd);
    }
  });

  it("locks a legacy secret store in a separate directory before opening it and releases destination lock on contention (A1R-4)", async () => {
    await seed(fixture.legacyPath, { LEGACY_SECRET: "legacy-val" });
    const sharedDir = dirname(fixture.sharedPath);

    let legacyLock: WriterLockHandle | null = await tryAcquireWriterLock(fixture.legacyDirectory, {
      instanceId: "legacy-incumbent",
      appName: "nodetool-timeline"
    });
    expect(legacyLock).not.toBeNull();

    try {
      let caught: unknown;
      try {
        await withLocalSecretStore({ env: fixture.env, userId: "1", create: true }, async () => "unreachable");
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(WriterLockBusyError);
      expect((caught as Error).message).toContain("nodetool-timeline");
      // Destination DB and migration marker must NOT have been touched
      expect(existsSync(fixture.sharedPath)).toBe(false);
      expect(existsSync(`${fixture.legacyPath}.secrets-migrated.json`)).toBe(false);

      // Destination directory lock must NOT be leaked when legacy lock acquisition fails
      const destProbe = await tryAcquireWriterLock(sharedDir, "dest-probe");
      expect(destProbe).not.toBeNull();
      await destProbe?.release();
    } finally {
      await legacyLock!.release();
      legacyLock = null;
    }

    // Once legacy lock is released, migration acquires both locks, copies, and releases both locks
    await withLocalSecretStore({ env: fixture.env, userId: "1", create: true }, async () => {
      expect(await tryAcquireWriterLock(fixture.legacyDirectory, "probe-legacy")).toBeNull();
      expect(await tryAcquireWriterLock(sharedDir, "probe-shared")).toBeNull();
    });
    expect(await keys(fixture.sharedPath)).toEqual(["LEGACY_SECRET"]);

    const legacyAfter = await tryAcquireWriterLock(fixture.legacyDirectory, "after-legacy");
    expect(legacyAfter).not.toBeNull();
    await legacyAfter?.release();
    const sharedAfter = await tryAcquireWriterLock(sharedDir, "after-shared");
    expect(sharedAfter).not.toBeNull();
    await sharedAfter?.release();
  });

  it("does not write durable migrated_users marker when migrating into :memory: (A1R-5)", async () => {
    await seed(fixture.legacyPath, { FAL_API_KEY: "fal-secret" });

    const copiedInMemory = await withLocalSecretStore(
      { env: { ...fixture.env, DB_PATH: ":memory:" }, userId: "1", create: true },
      async (repo) => (await repo.list("secrets", "1")).map((r) => String(r.key))
    );
    expect(copiedInMemory).toEqual(["FAL_API_KEY"]);
    expect(existsSync(`${fixture.legacyPath}.secrets-migrated.json`)).toBe(false);

    // A subsequent persistent run still migrates the legacy secrets and writes the marker
    const persistentKeys = await withLocalSecretStore(
      { env: fixture.env, userId: "1", create: true },
      async (repo) => (await repo.list("secrets", "1")).map((r) => String(r.key))
    );
    expect(persistentKeys).toEqual(["FAL_API_KEY"]);
    expect(existsSync(`${fixture.legacyPath}.secrets-migrated.json`)).toBe(true);
  });

  it.skipIf(process.platform === "win32")(
    "opens and marks the canonical legacy DB path even if the raw legacy symlink is swapped during lock acquisition (A1R2-5)",
    async () => {
      const dirA = join(fixture.root, "legacy-a");
      const dirB = join(fixture.root, "legacy-b");
      const dbA = join(dirA, "real-a.db");
      const dbB = join(dirB, "real-b.db");
      await seed(dbA, { KEY_FROM_A: "val-a" });
      await seed(dbB, { KEY_FROM_B: "val-b" });

      await mkdir(fixture.legacyDirectory, { recursive: true });
      await symlink(dbA, fixture.legacyPath);
      const canonicalDirA = await realpath(dirA);

      let swapped = false;
      beforeWriterLockAcquire = async (dir) => {
        if (!swapped && dir === canonicalDirA) {
          swapped = true;
          await unlink(fixture.legacyPath);
          await symlink(dbB, fixture.legacyPath);
        }
      };

      const migratedKeys = await withLocalSecretStore(
        { env: fixture.env, userId: "1", create: true },
        async (repo) => (await repo.list("secrets", "1")).map((r) => String(r.key)).sort()
      );

      expect(swapped).toBe(true);
      // Must have opened and migrated canonical dbA (under dirA's lock), NEVER swapped dbB!
      expect(migratedKeys).toEqual(["KEY_FROM_A"]);
      expect(existsSync(`${dbA}.secrets-migrated.json`)).toBe(true);
      expect(existsSync(`${dbB}.secrets-migrated.json`)).toBe(false);
    }
  );

  it.skipIf(process.platform === "win32")(
    "honors pre-upgrade alias-side .secrets-migrated.json markers beside legacy symlinks and merges users into canonical marker (A1R3-10)",
    async () => {
      const realDir = join(fixture.root, "real-legacy");
      const realLegacyDb = join(realDir, "actual.db");
      await seed(realLegacyDb, { FAL_API_KEY: "old-fal", OPENAI_API_KEY: "old-openai" });
      await seed(fixture.sharedPath, { OPENAI_API_KEY: "current-openai" });

      await mkdir(fixture.legacyDirectory, { recursive: true });
      await symlink(realLegacyDb, fixture.legacyPath);

      // Simulate pre-upgrade marker written beside the alias symlink path (canonical marker absent)
      const aliasMarkerPath = `${fixture.legacyPath}.secrets-migrated.json`;
      const canonicalMarkerPath = `${await realpath(realLegacyDb)}.secrets-migrated.json`;
      await writeFile(
        aliasMarkerPath,
        `${JSON.stringify({ migrated_users: ["1", "2"] }, null, 2)}\n`
      );
      expect(existsSync(canonicalMarkerPath)).toBe(false);

      // User "1" already migrated & deleted FAL_API_KEY — must NOT re-copy it!
      await providers(fixture.env);
      expect(await keys(fixture.sharedPath)).toEqual(["OPENAI_API_KEY"]);

      // Merged users must now be persisted on the canonical marker
      expect(existsSync(canonicalMarkerPath)).toBe(true);
      const canonicalMarker = JSON.parse(await readFile(canonicalMarkerPath, "utf8")) as {
        migrated_users: string[];
      };
      expect(canonicalMarker.migrated_users).toEqual(["1", "2"]);

      // Even after removing the alias-side marker, canonical marker still prevents re-copying
      await unlink(aliasMarkerPath);
      await providers(fixture.env);
      expect(await keys(fixture.sharedPath)).toEqual(["OPENAI_API_KEY"]);
    }
  );

  it.skipIf(process.platform === "win32")(
    "locks both canonical and alias marker directories in sorted order, re-reads under lock, and atomically merges concurrent two-marker updates (A1R4-9)",
    async () => {
      const realDir = join(fixture.root, "real-legacy-concurrent");
      const realLegacyDb = join(realDir, "actual.db");
      await seed(realLegacyDb, { FAL_API_KEY: "old-fal" });
      await seed(fixture.sharedPath, { OPENAI_API_KEY: "current-openai" });

      await mkdir(fixture.legacyDirectory, { recursive: true });
      await symlink(realLegacyDb, fixture.legacyPath);

      const canonicalRealDb = await realpath(realLegacyDb);
      const canonicalDir = dirname(canonicalRealDb);
      const aliasDir = await realpath(fixture.legacyDirectory);
      const aliasMarkerPath = `${fixture.legacyPath}.secrets-migrated.json`;
      const canonicalMarkerPath = `${canonicalRealDb}.secrets-migrated.json`;

      // Pre-lock state: alias has ["1", "2"], canonical has ["1"]
      await writeFile(aliasMarkerPath, `${JSON.stringify({ migrated_users: ["1", "2"] }, null, 2)}\n`);
      await writeFile(canonicalMarkerPath, `${JSON.stringify({ migrated_users: ["1"] }, null, 2)}\n`);

      // Holding the alias directory lock must block marker sync with WriterLockBusyError
      const aliasLock = await tryAcquireWriterLock(aliasDir, {
        instanceId: "alias-holder",
        appName: "nodetool-other"
      });
      expect(aliasLock).not.toBeNull();
      try {
        await expect(
          withLocalSecretStore({ env: fixture.env, userId: "1", create: false }, async () => "ok")
        ).rejects.toBeInstanceOf(WriterLockBusyError);
      } finally {
        await aliasLock!.release();
      }

      // Now simulate a concurrent writer adding user "3" to canonical marker AND user "4"
      // to alias marker right before the multi-dir locks are acquired.
      const acquiredDirs: string[] = [];
      let injectedConcurrentWrites = false;
      beforeWriterLockAcquire = async (dir) => {
        acquiredDirs.push(dir);
        if (!injectedConcurrentWrites) {
          injectedConcurrentWrites = true;
          await writeFile(
            canonicalMarkerPath,
            `${JSON.stringify({ migrated_users: ["1", "3"] }, null, 2)}\n`
          );
          await writeFile(
            aliasMarkerPath,
            `${JSON.stringify({ migrated_users: ["1", "2", "4"] }, null, 2)}\n`
          );
        }
      };

      await withLocalSecretStore({ env: fixture.env, userId: "1", create: false }, async () => {
        // Both marker directories must be held under writer.lock during sync
        expect(await tryAcquireWriterLock(canonicalDir, "probe-canonical")).toBeNull();
        expect(await tryAcquireWriterLock(aliasDir, "probe-alias")).toBeNull();
      });

      // Locks must have been acquired in deterministic sorted order including BOTH marker dirs
      expect(acquiredDirs).toContain(canonicalDir);
      expect(acquiredDirs).toContain(aliasDir);
      expect(acquiredDirs).toEqual([...acquiredDirs].sort());

      // Both markers must contain the full merged union ["1", "2", "3", "4"] (no lost updates)
      const canonicalAfter = JSON.parse(await readFile(canonicalMarkerPath, "utf8")) as {
        migrated_users: string[];
      };
      const aliasAfter = JSON.parse(await readFile(aliasMarkerPath, "utf8")) as {
        migrated_users: string[];
      };
      expect([...canonicalAfter.migrated_users].sort()).toEqual(["1", "2", "3", "4"]);
      expect([...aliasAfter.migrated_users].sort()).toEqual(["1", "2", "3", "4"]);
    }
  );

  it.skipIf(process.platform === "win32")(
    "aborts pending atomic marker commit and propagates SecretStoreLockLostError when writer.lock is lost during marker sync (A1R5-8)",
    async () => {
      await seed(fixture.legacyPath, { FAL_API_KEY: "fal-secret" });
      const markerFile = `${fixture.legacyPath}.secrets-migrated.json`;
      const acquiredHandles: Array<{ lockPath: string; dbDir: string; helperPid?: number; isLost: boolean }> = [];
      onWriterLockAcquired = (handle) => {
        acquiredHandles.push(handle);
      };

      let killed = false;
      await expect(
        withLocalSecretStore(
          {
            env: fixture.env,
            userId: "1",
            create: true,
            beforeMarkerCommit: async () => {
              if (!killed) {
                killed = true;
                for (const h of acquiredHandles) {
                  if (h.helperPid) {
                    try {
                      process.kill(h.helperPid, "SIGKILL");
                    } catch {
                      // ignore
                    }
                  }
                }
                // Let the helper exit event propagate before commit check
                await new Promise((r) => setTimeout(r, 100));
              }
            }
          },
          async () => "should-not-succeed"
        )
      ).rejects.toBeInstanceOf(SecretStoreLockLostError);

      // Marker file must NOT have been committed after lock loss, and no orphan .tmp file may remain
      expect(existsSync(markerFile)).toBe(false);
      const { readdir } = await import("node:fs/promises");
      const leftoverTemps = (await readdir(fixture.legacyDirectory)).filter((name) =>
        name.includes(".secrets-migrated.json.")
      );
      expect(leftoverTemps).toEqual([]);
    }
  );

  it.skipIf(process.platform === "win32")(
    "aborts SQLite INSERT and DELETE inside withLocalSecretStore when lock dies after internal get() await (A1R6-8)",
    async () => {
      await seed(fixture.sharedPath, { KEEP_KEY: "original-val" });
      const initialRepo = createSqliteRepository(fixture.sharedPath);
      const existing = (await initialRepo.list("secrets", "1"))[0]!;
      initialRepo.close();

      // Part 1: Lock dies right after get() inside repository.put()
      let armed = false;
      let isAliveCallsAfterArmed = 0;
      onWriterLockAcquired = (handle) => {
        const origIsAliveSync = (handle as WriterLockHandle).isAliveSync.bind(handle);
        (handle as { isAliveSync: () => boolean }).isAliveSync = () => {
          if (armed) {
            isAliveCallsAfterArmed += 1;
            // Call 1: guardedRepository.put pre-check (passes)
            // Call 2: internal get() SELECT beforeDriverOp (passes)
            // Call 3: post-get() INSERT beforeDriverOp (lock lost!)
            if (isAliveCallsAfterArmed >= 3) {
              return false;
            }
          }
          return origIsAliveSync();
        };
      };

      await expect(
        withLocalSecretStore({ env: fixture.env, userId: "1", create: true }, async (repo) => {
          armed = true;
          isAliveCallsAfterArmed = 0;
          await repo.put("secrets", "1", {
            id: existing.id,
            key: "KEEP_KEY",
            description: "should-not-write",
            encrypted_value: encrypt(masterKey, "1", "mutated-val")
          });
        })
      ).rejects.toBeInstanceOf(SecretStoreLockLostError);

      // Verify UPDATE never committed
      const verifyPut = createSqliteRepository(fixture.sharedPath);
      try {
        const row = await verifyPut.get("secrets", "1", existing.id);
        expect(row?.description).not.toBe("should-not-write");
      } finally {
        verifyPut.close();
      }

      // Part 2: Lock dies right after get() inside repository.delete()
      armed = false;
      isAliveCallsAfterArmed = 0;
      await expect(
        withLocalSecretStore({ env: fixture.env, userId: "1", create: true }, async (repo) => {
          armed = true;
          isAliveCallsAfterArmed = 0;
          await repo.delete("secrets", "1", existing.id);
        })
      ).rejects.toBeInstanceOf(SecretStoreLockLostError);

      // Verify DELETE never committed
      const verifyDel = createSqliteRepository(fixture.sharedPath);
      try {
        const row = await verifyDel.get("secrets", "1", existing.id);
        expect(row?.key).toBe("KEEP_KEY");
      } finally {
        verifyDel.close();
      }
    }
  );
});
