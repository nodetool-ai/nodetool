import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { sqlitePragma, sqlitePragmaSimple } from "@nodetool-ai/models-core/node-sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  closeDb,
  getPortableDb,
  getRawDb,
  initDb,
  initMigratedDb,
  initTestDb,
  migrateSqliteDb,
  pingDb,
  resolvePostgresClientOptions
} from "../src/db.js";

import {
  MigrationRunner,
  SQLiteMigrationAdapter
} from "../src/migrations/index.js";

describe("db", () => {
  let tempDir: string | null = null;

  beforeEach(async () => {
    await closeDb();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await closeDb();
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true });
      tempDir = null;
    }
  });

  it("throws when database accessors are used before initialization", () => {
    expect(() => getPortableDb()).toThrow(/not initialized/i);
    expect(() => getRawDb()).toThrow(/not initialized/i);
  });

  it("initializes a file-backed database and exposes the raw connection", () => {
    tempDir = mkdtempSync(join(tmpdir(), "nodetool-models-db-"));
    const dbPath = join(tempDir, "models.sqlite");

    const db = initDb(dbPath);
    expect(db).toBe(getPortableDb());
    expect(sqlitePragmaSimple(getRawDb(), "journal_mode")).toBe("wal");
    expect(initDb(dbPath)).toBe(db);
  });

  it("rejects conflicting SQLite targets in initDb and initMigratedDb until closeDb completes (A1R5-3)", async () => {
    tempDir = mkdtempSync(join(tmpdir(), "nodetool-models-conflict-"));
    const dbPathA = join(tempDir, "a.sqlite3");
    const dbPathB = join(tempDir, "b.sqlite3");

    initDb(dbPathA);
    // Same path remains idempotent
    expect(() => initDb(dbPathA)).not.toThrow();

    // Conflicting paths must throw rather than silently returning/migrating dbPathA
    expect(() => initDb(dbPathB)).toThrow(/already open/i);
    expect(() => initDb(":memory:")).toThrow(/already open/i);
    expect(() => initDb("")).toThrow(/already open/i);

    await expect(initMigratedDb(":memory:")).rejects.toThrow(/already open/i);
    await expect(initMigratedDb("")).rejects.toThrow(/already open/i);
    await expect(initMigratedDb(dbPathB)).rejects.toThrow(/already open/i);

    // Verify dbPathA was NOT silently migrated by initMigratedDb(":memory:")
    const appliedCount = getRawDb()
      .prepare("SELECT COUNT(*) AS count FROM _nodetool_migrations")
      .get() as { count: number };
    expect(appliedCount.count).toBe(1);

    // After closeDb(), switching targets succeeds cleanly
    await closeDb();
    await expect(initMigratedDb(":memory:")).resolves.toBeUndefined();
    expect(() => initDb(dbPathA)).toThrow(/already open/i);
    expect(() => initDb("")).toThrow(/already open/i);
  });

  it("pings SQLite with a constant-time query instead of an integrity scan", async () => {
    initTestDb();
    const sqlite = getRawDb();
    const prepare = vi.spyOn(sqlite, "prepare");
    const exec = vi.spyOn(sqlite, "exec");

    await expect(pingDb()).resolves.toBeUndefined();

    expect(prepare).toHaveBeenCalledTimes(1);
    expect(prepare).toHaveBeenCalledWith("select 1");
    expect(exec).not.toHaveBeenCalled();
  });

  it("adds missing columns to existing tables during initDb", () => {
    tempDir = mkdtempSync(join(tmpdir(), "nodetool-models-db-"));
    const dbPath = join(tempDir, "upgrade.sqlite");

    const legacyDb = new DatabaseSync(dbPath);
    legacyDb.exec(`
      CREATE TABLE "nodetool_workflows" (
        "id" text PRIMARY KEY NOT NULL,
        "user_id" text NOT NULL,
        "name" text NOT NULL DEFAULT '',
        "graph" text NOT NULL,
        "access" text NOT NULL DEFAULT 'private',
        "created_at" text NOT NULL,
        "updated_at" text NOT NULL
      );
      CREATE TABLE "nodetool_jobs" (
        "id" text PRIMARY KEY NOT NULL,
        "user_id" text NOT NULL,
        "workflow_id" text NOT NULL,
        "status" text NOT NULL DEFAULT 'scheduled',
        "created_at" text NOT NULL,
        "updated_at" text NOT NULL
      );
    `);
    legacyDb.close();

    initDb(dbPath);

    const sqlite = getRawDb();
    const workflowCols = sqlitePragma<{ name: string }>(
      sqlite,
      'table_info("nodetool_workflows")'
    ).map((row) => row.name);
    expect(workflowCols).toContain("html_app");
    expect(workflowCols).toContain("receive_clipboard");
    expect(workflowCols).toContain("workspace_id");
    expect(workflowCols).toContain("tool_name");

    const jobCols = sqlitePragma<{ name: string }>(
      sqlite,
      'table_info("nodetool_jobs")'
    ).map((row) => row.name);
    expect(jobCols).toContain("execution_strategy");
    expect(jobCols).toContain("execution_id");
    expect(jobCols).toContain("metadata_json");
  });

  it("repairs legacy application duplicates before creating unique indexes", () => {
    tempDir = mkdtempSync(join(tmpdir(), "nodetool-models-db-"));
    const dbPath = join(tempDir, "application-duplicates.sqlite");
    const legacyDb = new DatabaseSync(dbPath);
    legacyDb.exec(`
      CREATE TABLE application_deployments (
        id TEXT PRIMARY KEY,
        application_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        token TEXT NOT NULL,
        created_at TEXT NOT NULL,
        revoked_at TEXT
      );
      CREATE TABLE application_invocations (
        id TEXT PRIMARY KEY,
        application_id TEXT NOT NULL,
        user_id TEXT,
        version INTEGER,
        invocation_id TEXT NOT NULL,
        operation_id TEXT NOT NULL DEFAULT '',
        estimated_usd REAL NOT NULL DEFAULT 0,
        actual_usd REAL,
        status TEXT NOT NULL DEFAULT 'running',
        created_at TEXT NOT NULL,
        settled_at TEXT
      );
      INSERT INTO application_deployments VALUES
        ('deployment-old', 'app-1', 'owner-1', 'token-old', '2026-01-01', NULL),
        ('deployment-new', 'app-1', 'owner-1', 'token-new', '2026-01-02', NULL);
      INSERT INTO application_invocations VALUES
        ('invocation-old', 'app-1', NULL, NULL, 'run-1', '', 0, NULL, 'running', '2026-01-01', NULL),
        ('invocation-new', 'app-1', NULL, NULL, 'run-1', '', 0, NULL, 'running', '2026-01-02', NULL);
    `);
    legacyDb.close();

    expect(() => initDb(dbPath)).not.toThrow();

    const sqlite = getRawDb();
    expect(
      sqlite
        .prepare(
          "SELECT id FROM application_deployments WHERE application_id = ? AND revoked_at IS NULL"
        )
        .all("app-1")
    ).toEqual([{ id: "deployment-new" }]);
    expect(
      sqlite
        .prepare(
          "SELECT invocation_id FROM application_invocations WHERE id = ?"
        )
        .get("invocation-old")
    ).toEqual({ invocation_id: "legacy:invocation-old" });
    expect(() =>
      sqlite.exec(
        "INSERT INTO application_invocations (id, application_id, invocation_id, operation_id, estimated_usd, status, created_at) VALUES ('invocation-again', 'app-1', 'run-1', '', 0, 'running', '2026-01-03')"
      )
    ).toThrow();
  });

  it("migrateSqliteDb applies SQLite migrations without initializing the global DB", async () => {
    tempDir = mkdtempSync(join(tmpdir(), "nodetool-models-db-"));
    const dbPath = join(tempDir, "migrations.sqlite");

    const applied = await migrateSqliteDb(dbPath);

    expect(applied.length).toBeGreaterThan(0);
    expect(() => getPortableDb()).toThrow(/not initialized/i);

    const sqlite = new DatabaseSync(dbPath);
    try {
      const imageDocuments = sqlite
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'image_documents'"
        )
        .get();
      expect(imageDocuments).toBeTruthy();
    } finally {
      sqlite.close();
    }
  });

  it("runs both startup orders without skipping historical migrations", async () => {
    tempDir = mkdtempSync(join(tmpdir(), "nodetool-startup-orders-"));
    for (const migrateFirst of [false, true]) {
      const path = join(tempDir, `${migrateFirst}.sqlite`);
      if (migrateFirst) {
        await migrateSqliteDb(path);
      }
      initDb(path);
      const count = getRawDb()
        .prepare("SELECT COUNT(*) AS count FROM _nodetool_migrations")
        .get() as { count: number };
      if (!migrateFirst) {
        // Opening synchronously cannot pretend historical data transformations ran.
        expect(count.count).toBe(1);
      }
      await closeDb();
      const pending = await migrateSqliteDb(path);
      expect(pending.length > 0).toBe(!migrateFirst);
      initDb(path);
      const exec = vi.spyOn(getRawDb(), "exec");
      await closeDb();
      exec.mockRestore();
      expect(await migrateSqliteDb(path)).toEqual([]);
    }
  });

  it("records the compatibility migration once and preserves existing rows", async () => {
    tempDir = mkdtempSync(join(tmpdir(), "nodetool-legacy-once-"));
    const path = join(tempDir, "legacy.sqlite");
    const legacy = new DatabaseSync(path);
    legacy.exec(`CREATE TABLE nodetool_workflows (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL, name TEXT NOT NULL,
      graph TEXT NOT NULL, access TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    ); INSERT INTO nodetool_workflows VALUES ('existing', 'owner', 'name', '{"nodes":[],"edges":[]}', 'private', 'old', 'old')`);
    legacy.close();
    initDb(path);
    expect(
      getRawDb()
        .prepare(
          "SELECT name, receive_clipboard FROM nodetool_workflows WHERE id = 'existing'"
        )
        .get()
    ).toEqual({ name: "name", receive_clipboard: null });
    const applied = getRawDb()
      .prepare(
        "SELECT applied_at FROM _nodetool_migrations WHERE version = '20261001_000000'"
      )
      .get();
    await closeDb();
    initDb(path);
    expect(
      getRawDb()
        .prepare(
          "SELECT applied_at FROM _nodetool_migrations WHERE version = '20261001_000000'"
        )
        .get()
    ).toEqual(applied);
    await closeDb();
    await migrateSqliteDb(path);
    initDb(path);
    expect(
      getRawDb()
        .prepare("SELECT name FROM nodetool_workflows WHERE id = 'existing'")
        .get()
    ).toEqual({ name: "name" });
  });

  it.each(["20260103_000001", "20260829_000004", "20260927_000001", "20261004_000000"])(
    "upgrades a tracked database at historical level %s",
    // Replays durable file-backed migrations before testing the upgrade.
    { timeout: 30_000 },
    async (version) => {
      tempDir = mkdtempSync(join(tmpdir(), "nodetool-historical-level-"));
      const path = join(tempDir, "tracked.sqlite");
      const historical = new DatabaseSync(path);
      try {
        await new MigrationRunner(
          new SQLiteMigrationAdapter(historical)
        ).migrate({ target: version });
        historical
          .prepare(
            `INSERT INTO nodetool_workflows (id, user_id, name, graph, access, created_at, updated_at)
          VALUES ('kept', 'owner', 'historical row', '{"nodes":[],"edges":[]}', 'private', 'old', 'old')`
          )
          .run();
      } finally {
        historical.close();
      }
      await migrateSqliteDb(path);
      initDb(path);
      expect(
        getRawDb()
          .prepare("SELECT name FROM nodetool_workflows WHERE id = 'kept'")
          .get()
      ).toEqual({ name: "historical row" });
      expect(
        getRawDb()
          .prepare(
            "SELECT version FROM _nodetool_migrations ORDER BY version DESC LIMIT 1"
          )
          .get()
      ).toEqual({ version: "20261212_000001" });
      expect(
        getRawDb()
          .prepare("SELECT name FROM pragma_table_info('nodetool_jobs') WHERE name = 'has_run_trace'")
          .get()
      ).toEqual({ name: "has_run_trace" });
      expect(await migrateSqliteDb(path)).toEqual([]);
    }
  );

  it("drops all 31 change_log triggers and table when upgrading from 20261208_000001 and supports rollback", async () => {
    tempDir = mkdtempSync(join(tmpdir(), "nodetool-drop-change-log-"));
    const path = join(tempDir, "change-log-upgrade.sqlite");
    const sqlite = new DatabaseSync(path);
    try {
      const adapter = new SQLiteMigrationAdapter(sqlite);
      const runner = new MigrationRunner(adapter);
      // Migrate up to 20261208_000001 so all 31 change_log triggers are installed
      await runner.migrate({ target: "20261208_000001" });
      const triggersBefore = sqlite
        .prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND name LIKE 'change_log%'")
        .all() as { name: string }[];
      expect(triggersBefore.length).toBe(31);
      const tableBefore = sqlite
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='change_log'")
        .get();
      expect(tableBefore).toEqual({ name: "change_log" });

      // Apply 20261209_000001 (drop_change_log)
      const applied = await runner.migrate({ target: "20261209_000001" });
      expect(applied).toContain("20261209_000001");

      const triggersAfter = sqlite
        .prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND name LIKE 'change_log%'")
        .all() as { name: string }[];
      expect(triggersAfter).toEqual([]);
      const tableAfter = sqlite
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='change_log'")
        .get();
      expect(tableAfter).toBeUndefined();

      // Inserting into timeline_sequences must not fail or attempt to write to change_log
      const now = new Date().toISOString();
      sqlite
        .prepare(
          `INSERT INTO timeline_sequences
            (id, user_id, project_id, name, fps, width, height, duration_ms, document, created_at, updated_at)
           VALUES ('tl_after_drop', 'u1', 'default', 'After Drop', 30, 1920, 1080, 1000, '{}', ?, ?)`
        )
        .run(now, now);

      // Rollback 20261209_000001 and then 20261208_000001 without failing on missing 20261208_000001
      const rolledBack1 = await runner.rollback(1);
      expect(rolledBack1).toEqual(["20261209_000001"]);
      const rolledBack2 = await runner.rollback(1);
      expect(rolledBack2).toEqual(["20261208_000001"]);
    } finally {
      sqlite.close();
    }
  });

  it("does not expose a connection after compatibility migration failure", () => {
    tempDir = mkdtempSync(join(tmpdir(), "nodetool-failed-baseline-"));
    const path = join(tempDir, "invalid.sqlite");
    const invalid = new DatabaseSync(path);
    invalid.exec(
      "CREATE TABLE application_deployments (id TEXT, token TEXT); INSERT INTO application_deployments VALUES ('a', 'same'), ('b', 'same')"
    );
    invalid.close();
    expect(() => initDb(path)).toThrow();
    expect(() => getPortableDb()).toThrow(/not initialized/i);
    expect(() => getRawDb()).toThrow(/not initialized/i);
  });

  it("closeDb resets both the drizzle and raw database handles", async () => {
    tempDir = mkdtempSync(join(tmpdir(), "nodetool-models-db-"));
    const dbPath = join(tempDir, "close.sqlite");

    initDb(dbPath);
    await closeDb();

    expect(() => getPortableDb()).toThrow(/not initialized/i);
    expect(() => getRawDb()).toThrow(/not initialized/i);
  });

  it("swallows close errors when replacing an existing test database", () => {
    initTestDb();
    const rawDb = getRawDb();
    const originalClose = rawDb.close.bind(rawDb);
    (rawDb as DatabaseSync & { close: () => void }).close = () => {
      throw new Error("close failed");
    };

    try {
      expect(() => initTestDb()).not.toThrow();
    } finally {
      (rawDb as DatabaseSync & { close: () => void }).close =
        originalClose;
      originalClose();
    }
  });

  it("retains the active connection and rethrows when sqlite close fails, then clears on retry (A1R8-1)", async () => {
    initTestDb();
    const rawDb = getRawDb();
    const originalClose = rawDb.close.bind(rawDb);
    (rawDb as DatabaseSync & { close: () => void }).close = () => {
      throw new Error("close failed");
    };

    try {
      await expect(closeDb()).rejects.toThrow("close failed");
      expect(getRawDb()).toBe(rawDb);
      expect(() => getPortableDb()).not.toThrow();
    } finally {
      (rawDb as DatabaseSync & { close: () => void }).close =
        originalClose;
    }

    await expect(closeDb()).resolves.toBeUndefined();
    expect(() => getPortableDb()).toThrow(/not initialized/i);
    expect(() => getRawDb()).toThrow(/not initialized/i);
  });
});

describe("resolvePostgresClientOptions", () => {
  const sessionUrl =
    "postgresql://u:p@aws-0-eu-central-1.pooler.supabase.com:5432/postgres";
  const transactionUrl =
    "postgresql://u:p@aws-0-eu-central-1.pooler.supabase.com:6543/postgres";

  it("keeps the default pool and prepared statements on a session pooler", () => {
    expect(resolvePostgresClientOptions(sessionUrl, {})).toMatchObject({
      max: 10,
      prepare: true
    });
  });

  it("caps the pool at DATABASE_POOL_MAX", () => {
    expect(
      resolvePostgresClientOptions(sessionUrl, { DATABASE_POOL_MAX: " 4 " }).max
    ).toBe(4);
  });

  it("rejects a DATABASE_POOL_MAX that is not a positive integer", () => {
    for (const value of ["0", "-2", "3.5", "many"]) {
      expect(() =>
        resolvePostgresClientOptions(sessionUrl, { DATABASE_POOL_MAX: value })
      ).toThrow(/DATABASE_POOL_MAX/);
    }
  });

  it("disables prepared statements on the transaction pooler port", () => {
    expect(resolvePostgresClientOptions(transactionUrl, {}).prepare).toBe(
      false
    );
  });
});
