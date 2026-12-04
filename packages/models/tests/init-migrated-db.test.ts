import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { closeDb, getRawDb, initDb, initMigratedDb, migrateSqliteDb } from "../src/db.js";
import {
  AbortableSQLiteMigrationAdapter,
  MigrationRunner,
  SQLiteMigrationAdapter,
  migrations
} from "../src/migrations/index.js";
import {
  SQLITE_BASELINE_VERSION,
  applySqliteBaseline
} from "../src/migrations/sqlite-baseline.js";

function hasFavorite(path: string): boolean {
  const sqlite = new Database(path);
  try {
    const columns = sqlite.prepare("pragma table_info(nodetool_assets)").all() as { name: string }[];
    return columns.some((column) => column.name === "favorite");
  } finally {
    sqlite.close();
  }
}

describe("initMigratedDb", () => {
  const dirs: string[] = [];
  afterEach(async () => {
    await closeDb();
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it("opens a new file with columns that initDb's baseline lacks", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nodetool-migrated-"));
    dirs.push(dir);
    initDb(join(dir, "baseline.sqlite3"));
    await closeDb();
    expect(hasFavorite(join(dir, "baseline.sqlite3"))).toBe(false);

    await initMigratedDb(join(dir, "migrated.sqlite3"));
    await closeDb();
    expect(hasFavorite(join(dir, "migrated.sqlite3"))).toBe(true);
  });

  it("migrates the retained :memory: handle instead of discarding a temporary one (A1R4-4)", async () => {
    await initMigratedDb(":memory:");
    const columns = getRawDb()
      .prepare("pragma table_info(nodetool_assets)")
      .all() as Array<{ name: string }>;
    expect(columns.some((c) => c.name === "favorite")).toBe(true);
  });

  it("repairs existing DBs that recorded 20261001_000000 without applySqliteBaseline, deduplicating OAuth credentials and creating idx_oauth_user_provider_account (A1R4-1)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nodetool-repair-baseline-"));
    dirs.push(dir);
    const dbPath = join(dir, "broken-baseline.sqlite3");

    // Step 1: Migrate up to 20261209_000001 (right before the new repair migration).
    const setup = new Database(dbPath);
    try {
      const runner = new MigrationRunner(new SQLiteMigrationAdapter(setup));
      await runner.migrate({ target: "20261209_000001" });

      // Simulate a legacy DB that had recorded 20261001_000000 without applying
      // `applySqliteBaseline`: rebuild `nodetool_oauth_credentials` with nullable
      // timestamps (matching pre-baseline tables) and insert duplicate
      // (user_id, provider, account_id) rows — including rows with NULL
      // updated_at/created_at timestamps (A1R5-4).
      setup.exec("DROP TABLE nodetool_oauth_credentials");
      setup.exec(`
        CREATE TABLE nodetool_oauth_credentials (
          id TEXT PRIMARY KEY NOT NULL,
          user_id TEXT NOT NULL,
          provider TEXT NOT NULL,
          account_id TEXT NOT NULL DEFAULT '',
          encrypted_access_token TEXT NOT NULL,
          encrypted_refresh_token TEXT,
          token_type TEXT NOT NULL DEFAULT 'Bearer',
          scopes TEXT,
          expires_at TEXT,
          received_at TEXT NOT NULL,
          metadata TEXT,
          created_at TEXT,
          updated_at TEXT
        )
      `);
      setup
        .prepare(
          `INSERT INTO nodetool_oauth_credentials
            (id, user_id, provider, account_id, encrypted_access_token, token_type, received_at, created_at, updated_at)
           VALUES
            ('old-row', 'u1', 'google', 'acct-1', 'enc-old', 'Bearer', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z'),
            ('new-row', 'u1', 'google', 'acct-1', 'enc-new', 'Bearer', '2026-02-01T00:00:00Z', '2026-02-01T00:00:00Z', '2026-02-01T00:00:00Z'),
            ('null-row-a', 'u2', 'google', 'acct-null', 'enc-null-a', 'Bearer', '2026-01-01T00:00:00Z', NULL, NULL),
            ('null-row-b', 'u2', 'google', 'acct-null', 'enc-null-b', 'Bearer', '2026-01-01T00:00:00Z', NULL, NULL),
            ('mixed-null', 'u3', 'github', 'acct-mixed', 'enc-mixed-null', 'Bearer', '2026-01-01T00:00:00Z', NULL, NULL),
            ('mixed-dated', 'u3', 'github', 'acct-mixed', 'enc-mixed-dated', 'Bearer', '2026-02-01T00:00:00Z', '2026-02-01T00:00:00Z', '2026-02-01T00:00:00Z')`
        )
        .run();
      expect(
        setup
          .prepare(
            "SELECT name FROM sqlite_master WHERE type='index' AND name='idx_oauth_user_provider_account'"
          )
          .get()
      ).toBeUndefined();
      // Confirm 20261001_000000 is already recorded in tracking table
      expect(
        setup
          .prepare("SELECT version FROM _nodetool_migrations WHERE version = '20261001_000000'")
          .get()
      ).toEqual({ version: "20261001_000000" });
    } finally {
      setup.close();
    }

    // Step 2: Run full migration — 20261210_000001 must repair the DB idempotently.
    const applied = await migrateSqliteDb(dbPath);
    expect(applied).toEqual(["20261210_000001"]);

    const check = new Database(dbPath, { readonly: true });
    try {
      expect(
        check
          .prepare(
            "SELECT name FROM sqlite_master WHERE type='index' AND name='idx_oauth_user_provider_account'"
          )
          .get()
      ).toEqual({ name: "idx_oauth_user_provider_account" });

      // Duplicate removed, newest row preserved (including deterministic NULL-timestamp deduplication, A1R5-4)
      const rows = check
        .prepare("SELECT user_id, id FROM nodetool_oauth_credentials ORDER BY user_id")
        .all() as Array<{ user_id: string; id: string }>;
      expect(rows).toEqual([
        { user_id: "u1", id: "new-row" },
        { user_id: "u2", id: "null-row-b" },
        { user_id: "u3", id: "mixed-dated" }
      ]);

      // Superseded legacy workflow collaborator index must NOT be recreated
      expect(
        check
          .prepare(
            "SELECT name FROM sqlite_master WHERE type='index' AND name='idx_wcol_workflow_user'"
          )
          .get()
      ).toBeUndefined();
      expect(
        check
          .prepare(
            "SELECT name FROM sqlite_master WHERE type='index' AND name='idx_wcol_workflow_user_invitation'"
          )
          .get()
      ).toEqual({ name: "idx_wcol_workflow_user_invitation" });
    } finally {
      check.close();
    }

    // Second run is a no-op
    expect(await migrateSqliteDb(dbPath)).toEqual([]);
  });

  it("checks assertAlive during applySqliteBaseline and rolls back atomically on mid-baseline loss (A1R4-2)", () => {
    const sqlite = new Database(":memory:");
    try {
      let checks = 0;
      expect(() =>
        applySqliteBaseline(sqlite, () => {
          checks += 1;
          if (checks >= 4) {
            throw new Error("Writer lock lost mid-baseline");
          }
        })
      ).toThrow(/Writer lock lost mid-baseline/);

      // Entire baseline transaction must have rolled back cleanly (zero tables created)
      const tables = sqlite
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all() as Array<{ name: string }>;
      expect(tables).toEqual([]);
    } finally {
      sqlite.close();
    }
  });

  it("checks synchronous isAliveSync() immediately after async ping() resolves before touching SQLite (A1R4-2)", async () => {
    const sqlite = new Database(":memory:");
    try {
      sqlite.exec("CREATE TABLE test_guard (id INTEGER PRIMARY KEY)");
      const controller = new AbortController();
      let aliveSync = true;
      let pingCalls = 0;

      const adapter = new AbortableSQLiteMigrationAdapter(sqlite, {
        signal: controller.signal,
        lockHandle: {
          isLost: false,
          isAliveSync: () => aliveSync,
          ping: async () => {
            pingCalls += 1;
            // Simulate lock dying synchronously AFTER ping starts / resolves
            aliveSync = false;
            return true;
          }
        }
      });

      await expect(
        adapter.execute("INSERT INTO test_guard (id) VALUES (1)")
      ).rejects.toThrow(/Writer lock lost/i);
      expect(pingCalls).toBe(1);
      // Connection was closed before executing SQL; reopen check not needed because in-memory DB was never mutated before close
      expect(sqlite.open).toBe(false);
    } finally {
      if (sqlite.open) sqlite.close();
    }
  });

  it("does NOT execute CREATE TABLE when assertAliveSync flips false in the microtask after assertAliveAsync resolves (A1R5-1)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nodetool-microtask-guard-"));
    dirs.push(dir);
    const dbPath = join(dir, "microtask-guard.sqlite3");
    const sqlite = new Database(dbPath);
    try {
      const controller = new AbortController();
      let aliveSync = true;

      const adapter = new AbortableSQLiteMigrationAdapter(sqlite, {
        signal: controller.signal,
        lockHandle: {
          isLost: false,
          isAliveSync: () => aliveSync,
          ping: () => {
            let resolvePing!: (ok: boolean) => void;
            const promise = new Promise<boolean>((resolve) => {
              resolvePing = resolve;
            });
            queueMicrotask(() => {
              // Microtask 1: resolve ping -> assertAliveAsync resumes, runs its
              // internal assertAliveSync() (still true), and queues execute()'s continuation.
              resolvePing(true);
              // Microtask 2: runs AFTER assertAliveAsync's internal check and
              // BEFORE execute() resumes to run CREATE TABLE!
              queueMicrotask(() => {
                aliveSync = false;
              });
            });
            return promise;
          }
        }
      });

      await expect(
        adapter.execute("CREATE TABLE should_not_exist (id INTEGER PRIMARY KEY)")
      ).rejects.toThrow(/Writer lock lost/i);
      expect(sqlite.open).toBe(false);
    } finally {
      if (sqlite.open) sqlite.close();
    }

    const check = new Database(dbPath, { readonly: true });
    try {
      const table = check
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='should_not_exist'")
        .get();
      expect(table).toBeUndefined();
    } finally {
      check.close();
    }
  });

  it("preserves exact historical checksum of 20261001_000000 while still enforcing WeakMap baseline liveness guard (A1R5-16)", async () => {
    const rawDef = migrations.find((m) => m.version === SQLITE_BASELINE_VERSION)!;
    // Exact historical pre-refactor `up(db)` shape (single argument, zero assertAliveSync in source)
    expect(rawDef.up.toString()).toContain("applySqliteBaseline");
    expect(rawDef.up.toString()).toContain("(db.rawDatabase)");
    expect(rawDef.up.toString()).not.toContain("assertAliveSync");

    // Verify exact source block in `src/migrations/versions.ts` matches historical pre-refactor text
    const testDir = dirname(fileURLToPath(import.meta.url));
    const versionsSource = readFileSync(
      join(testDir, "../src/migrations/versions.ts"),
      "utf8"
    );
    expect(versionsSource).toContain(
      [
        "    version: SQLITE_BASELINE_VERSION,",
        '    name: "sqlite_legacy_baseline_compatibility",',
        "    createsTables: [],",
        "    modifiesTables: [],",
        "    async up(db) {",
        "      if (db instanceof SQLiteMigrationAdapter) {",
        "        applySqliteBaseline(db.rawDatabase);",
        "      }",
        "    },"
      ].join("\n")
    );

    // Verify compiled dist output under native Node ESM (without Vite SSR
    // rewriting) produces the EXACT historical pre-refactor SHA-256 hashes for
    // BOTH 20261001_000000 and 20261210_000001 (`A1R5-16`, `A1R6-14`).
    const distVersionsPath = join(testDir, "../dist/migrations/versions.js");
    if (existsSync(distVersionsPath)) {
      const distHashesRaw = execFileSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `import { createHash } from "node:crypto";
           const { migrations: ms } = await import(process.argv[1]);
           const out = {};
           for (const v of [${JSON.stringify(SQLITE_BASELINE_VERSION)}, "20261210_000001"]) {
             const m = ms.find((x) => x.version === v);
             const content = [m.version, m.name, m.up.toString(), m.down.toString(), JSON.stringify(m.createsTables), JSON.stringify(m.modifiesTables)].join("\\n");
             out[v] = createHash("sha256").update(content).digest("hex");
           }
           process.stdout.write(JSON.stringify(out));`,
          pathToFileURL(distVersionsPath).href
        ],
        { encoding: "utf8" }
      );
      const distHashes = JSON.parse(distHashesRaw) as Record<string, string>;
      expect(distHashes[SQLITE_BASELINE_VERSION]).toBe(
        "7db2359fe711ce8d9666e239e404032aea3bb30017881caa3af3b03d21859e24"
      );
      expect(distHashes["20261210_000001"]).toBe(
        "efad4d334a900080e7dfb9d57c863681caf1a4756254e22a5fba5e29f4f6724b"
      );
    }

    const sqlite = new Database(":memory:");
    try {
      const currentRunner = new MigrationRunner(new SQLiteMigrationAdapter(sqlite));
      await currentRunner.migrate();
      const mismatches = await currentRunner.validateChecksums();
      expect(mismatches).toEqual([]);
    } finally {
      sqlite.close();
    }

    // Verify AbortableSQLiteMigrationAdapter wires the WeakMap guard into applySqliteBaseline(db.rawDatabase)
    const dir = mkdtempSync(join(tmpdir(), "nodetool-weakmap-guard-"));
    dirs.push(dir);
    const guardedPath = join(dir, "weakmap-guard.sqlite3");
    const guardedDb = new Database(guardedPath);
    try {
      const controller = new AbortController();
      let checks = 0;
      const adapter = new AbortableSQLiteMigrationAdapter(guardedDb, {
        signal: controller.signal,
        assertLockAlive: () => {
          checks += 1;
          if (checks >= 4) {
            throw new Error("Writer lock lost via WeakMap guard");
          }
        }
      });
      const baselineDef = migrations.find((m) => m.version === SQLITE_BASELINE_VERSION)!;
      await expect(baselineDef.up(adapter)).rejects.toThrow(/Writer lock lost via WeakMap guard/);
      expect(guardedDb.open).toBe(false);
    } finally {
      if (guardedDb.open) guardedDb.close();
    }

    const verify = new Database(guardedPath, { readonly: true });
    try {
      const tables = verify
        .prepare("SELECT name FROM sqlite_master WHERE type='table'")
        .all();
      expect(tables).toEqual([]);
    } finally {
      verify.close();
    }
  });

  it("reserves the SQLite target synchronously during initMigratedDb so concurrent initDb(B) and initMigratedDb(B) are rejected, and coordinates release with closeDb() (A1R6-6)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nodetool-concurrent-init-"));
    dirs.push(dir);
    const dbA = join(dir, "a.sqlite3");
    const dbB = join(dir, "b.sqlite3");

    // Start initMigratedDb(A) without awaiting yet — reservation MUST be set synchronously.
    const pendingA = initMigratedDb(dbA);

    // Concurrent initDb(B) and initMigratedDb(B) must reject immediately.
    expect(() => initDb(dbB)).toThrow(/currently initializing/i);
    await expect(initMigratedDb(dbB)).rejects.toThrow(/currently initializing/i);

    // Concurrent initMigratedDb(A) for the same target joins cleanly.
    await Promise.all([pendingA, initMigratedDb(dbA)]);
    expect(hasFavorite(dbA)).toBe(true);
    expect(existsSync(dbB)).toBe(false);

    // Now test closeDb() coordinating with an in-flight initMigratedDb()
    await closeDb();
    const dbC = join(dir, "c.sqlite3");
    const pendingC = initMigratedDb(dbC);
    const closePromise = closeDb();
    await expect(pendingC).rejects.toThrow(/cancelled by closeDb/i);
    await closePromise;

    // After closeDb() settles, opening B succeeds cleanly.
    initDb(dbB);
    expect(existsSync(dbB)).toBe(true);
  });

  it.skipIf(process.platform === "win32")(
    "computes canonical SQLite identity in filesystem order without pre-collapsing symlink/.. (A1R6-7)",
    async () => {
      const root = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-symlink-id-")));
      dirs.push(root);
      const dirA = join(root, "dirA");
      const dirOther = join(root, "other");
      const dirOtherSub = join(dirOther, "sub");
      mkdirSync(dirA, { recursive: true });
      mkdirSync(dirOtherSub, { recursive: true });
      symlinkSync(dirOtherSub, join(dirA, "link"));

      // Construct the uncollapsed path directly (path.join() lexically collapses
      // `link/..` before initDb ever sees it). In filesystem order:
      //   dirA/link/../app.db -> other/app.db
      //   dirA/app.db         -> dirA/app.db (DISTINCT file!)
      const viaSymlinkParent = `${dirA}/link/../app.db`;
      const lexicalSibling = join(dirA, "app.db");
      const canonicalOther = join(dirOther, "app.db");

      initDb(viaSymlinkParent);
      // Opening the lexically-similar but distinct file MUST reject!
      expect(() => initDb(lexicalSibling)).toThrow(/already open/i);
      await expect(initMigratedDb(lexicalSibling)).rejects.toThrow(/already open/i);

      // Opening the true canonical target (`other/app.db`) matches the open DB!
      expect(() => initDb(canonicalOther)).not.toThrow();
    }
  );
});
