import { existsSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let onWriterLockAcquired:
  | ((handle: { lockPath: string; dbDir: string; helperPid?: number; isLost: boolean }) => void)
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
    "closes SQLite immediately and fails with a lock-lost error if writer.lock dies mid-operation (A1R-2)",
    async () => {
      const dbDir = dirname(fixture.sharedPath);
      await mkdir(dbDir, { recursive: true });

      let acquiredHandle: { lockPath: string; helperPid?: number; isLost: boolean } | null = null;
      onWriterLockAcquired = (handle) => {
        acquiredHandle = handle;
      };

      // Case 1: lock helper dies while operate() is awaiting work (before returning)
      await expect(
        withLocalSecretStore({ env: fixture.env, userId: "1", create: true }, async (repo) => {
          expect(acquiredHandle?.helperPid).toBeTypeOf("number");
          process.kill(acquiredHandle!.helperPid!, "SIGKILL");
          const deadline = Date.now() + 3_000;
          while (!acquiredHandle!.isLost && Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, 10));
          }
          expect(acquiredHandle!.isLost).toBe(true);
          // Subsequent write must immediately reject with a clear lock-lost error
          await expect(
            repo.put("secrets", "1", {
              key: "SHOULD_NOT_WRITE",
              description: "",
              encrypted_value: encrypt(masterKey, "1", "val")
            })
          ).rejects.toThrow(/Writer lock lost/i);
          return "should-not-succeed";
        })
      ).rejects.toThrow(/Writer lock lost/i);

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

  it("locks disk-backed file: URI targets like file:shared.db while exempting :memory: and file::memory: (A1R-3)", async () => {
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

      // Disk-backed `file:shared.db` MUST acquire writer.lock in its directory
      await expect(
        withLocalSecretStore(
          { env: { ...fixture.env, DB_PATH: "file:shared.db" }, userId: "1", create: true },
          async () => "unreachable"
        )
      ).rejects.toBeInstanceOf(WriterLockBusyError);
      expect(existsSync(join(workDir, "shared.db"))).toBe(false);
      expect(existsSync(join(workDir, "file:shared.db"))).toBe(false);

      // Genuinely transient targets (`:memory:`, `file::memory:`, `file:m?mode=memory`) bypass destination locking
      for (const transientTarget of [":memory:", "file::memory:", "file:mem?mode=memory&cache=shared"]) {
        const res = await withLocalSecretStore(
          { env: { ...fixture.env, DB_PATH: transientTarget }, userId: "1", create: true },
          async (repo) => {
            await repo.put("secrets", "1", {
              key: "TRANSIENT_KEY",
              description: "",
              encrypted_value: encrypt(masterKey, "1", "val")
            });
            return (await repo.list("secrets", "1")).map((r) => String(r.key));
          }
        );
        expect(res).toEqual(["TRANSIENT_KEY"]);
      }
      expect(existsSync(join(workDir, "file::memory:"))).toBe(false);

      // Unsupported `file:` URI spellings are explicitly rejected
      await expect(
        withLocalSecretStore(
          { env: { ...fixture.env, DB_PATH: "file://remotehost/shared.db" }, userId: "1", create: true },
          async () => "unreachable"
        )
      ).rejects.toThrow(/Unsupported SQLite file: URI authority/i);

      await heldLock!.release();
      heldLock = null;

      // Once unlocked, `file:shared.db` succeeds, locks while open, and writes to `shared.db`
      await withLocalSecretStore(
        { env: { ...fixture.env, DB_PATH: "file:shared.db" }, userId: "1", create: true },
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
      expect(await keys(join(workDir, "shared.db"))).toEqual(["URI_KEY"]);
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

  it("does not write durable migrated_users marker when migrating into :memory: or mode=memory (A1R-5)", async () => {
    await seed(fixture.legacyPath, { FAL_API_KEY: "fal-secret" });

    for (const transientTarget of [":memory:", "file:tmpdb?mode=memory"]) {
      const copiedInMemory = await withLocalSecretStore(
        { env: { ...fixture.env, DB_PATH: transientTarget }, userId: "1", create: true },
        async (repo) => (await repo.list("secrets", "1")).map((r) => String(r.key))
      );
      expect(copiedInMemory).toEqual(["FAL_API_KEY"]);
      expect(existsSync(`${fixture.legacyPath}.secrets-migrated.json`)).toBe(false);
    }

    // A subsequent persistent run still migrates the legacy secrets and writes the marker
    const persistentKeys = await withLocalSecretStore(
      { env: fixture.env, userId: "1", create: true },
      async (repo) => (await repo.list("secrets", "1")).map((r) => String(r.key))
    );
    expect(persistentKeys).toEqual(["FAL_API_KEY"]);
    expect(existsSync(`${fixture.legacyPath}.secrets-migrated.json`)).toBe(true);
  });
});
