import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { closeDb, getRawDb, initDb, initMigratedDb, migrateSqliteDb } from "../src/db.js";
import {
  AbortableSQLiteMigrationAdapter,
  MigrationRunner,
  SQLiteMigrationAdapter
} from "../src/migrations/index.js";
import { applySqliteBaseline } from "../src/migrations/sqlite-baseline.js";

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

      // Simulate a DB that had recorded 20261001_000000 through the old plain-object
      // adapter that skipped applySqliteBaseline: drop the OAuth unique indexes and
      // insert duplicate (user_id, provider, account_id) rows.
      setup.exec("DROP INDEX IF EXISTS idx_oauth_user_provider_account");
      setup.exec("DROP INDEX IF EXISTS idx_oauth_credentials_user_provider_account");
      setup
        .prepare(
          `INSERT INTO nodetool_oauth_credentials
            (id, user_id, provider, account_id, encrypted_access_token, token_type, received_at, created_at, updated_at)
           VALUES
            ('old-row', 'u1', 'google', 'acct-1', 'enc-old', 'Bearer', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z'),
            ('new-row', 'u1', 'google', 'acct-1', 'enc-new', 'Bearer', '2026-02-01T00:00:00Z', '2026-02-01T00:00:00Z', '2026-02-01T00:00:00Z')`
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

      // Duplicate removed, newest row preserved
      const rows = check
        .prepare("SELECT id FROM nodetool_oauth_credentials WHERE user_id='u1'")
        .all() as Array<{ id: string }>;
      expect(rows).toEqual([{ id: "new-row" }]);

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
});
