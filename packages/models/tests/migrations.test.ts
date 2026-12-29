/**
 * Tests for the database migration system.
 */

import { describe, it, expect, beforeEach, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import {
  SQLiteMigrationAdapter,
  MigrationRunner,
  DatabaseState,
  MIGRATION_TRACKING_TABLE,
  MIGRATION_LOCK_TABLE,
  detectDatabaseState,
  MigrationError,
  ChecksumError,
  LockError,
  BaselineError,
  RollbackError,
  migrations
} from "../src/migrations/index.js";
import {
  TABLE_COLUMNS,
  getTableColumns,
  applySqliteBaseline
} from "../src/migrations/sqlite-baseline.js";
import type { MigrationDef } from "../src/migrations/index.js";

function createInMemoryAdapter(): SQLiteMigrationAdapter {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA journal_mode = WAL");
  return new SQLiteMigrationAdapter(db);
}

// Simple test migrations for isolated testing
const testMigrations: MigrationDef[] = [
  {
    version: "001",
    name: "create_users",
    createsTables: ["users"],
    modifiesTables: [],
    async up(db) {
      await db.execute(`
        CREATE TABLE IF NOT EXISTS users (
          id TEXT PRIMARY KEY,
          name TEXT,
          email TEXT
        )
      `);
    },
    async down(db) {
      await db.execute("DROP TABLE IF EXISTS users");
    }
  },
  {
    version: "002",
    name: "add_age_to_users",
    createsTables: [],
    modifiesTables: ["users"],
    async up(db) {
      const columns = await db.getColumns("users");
      if (!columns.includes("age")) {
        await db.execute("ALTER TABLE users ADD COLUMN age INTEGER");
      }
    },
    async down() {
      // no-op for SQLite
    }
  },
  {
    version: "003",
    name: "create_posts",
    createsTables: ["posts"],
    modifiesTables: [],
    async up(db) {
      await db.execute(`
        CREATE TABLE IF NOT EXISTS posts (
          id TEXT PRIMARY KEY,
          user_id TEXT,
          title TEXT,
          body TEXT
        )
      `);
    },
    async down(db) {
      await db.execute("DROP TABLE IF EXISTS posts");
    }
  }
];

// ── SQLiteMigrationAdapter tests ─────────────────────────────────────

describe("SQLiteMigrationAdapter", () => {
  let adapter: SQLiteMigrationAdapter;

  beforeEach(() => {
    adapter = createInMemoryAdapter();
  });

  it("should report dbType as sqlite", () => {
    expect(adapter.dbType).toBe("sqlite");
  });

  it("should execute DDL statements", async () => {
    await adapter.execute("CREATE TABLE test (id TEXT PRIMARY KEY, val TEXT)");
    expect(await adapter.tableExists("test")).toBe(true);
  });

  it("should execute with params", async () => {
    await adapter.execute("CREATE TABLE test (id TEXT PRIMARY KEY, val TEXT)");
    await adapter.execute("INSERT INTO test (id, val) VALUES (?, ?)", [
      "1",
      "hello"
    ]);
    const row = await adapter.fetchone("SELECT * FROM test WHERE id = ?", [
      "1"
    ]);
    expect(row).toEqual({ id: "1", val: "hello" });
  });

  it("should fetchall rows", async () => {
    await adapter.execute("CREATE TABLE test (id TEXT PRIMARY KEY, val TEXT)");
    await adapter.execute("INSERT INTO test (id, val) VALUES (?, ?)", [
      "1",
      "a"
    ]);
    await adapter.execute("INSERT INTO test (id, val) VALUES (?, ?)", [
      "2",
      "b"
    ]);
    const rows = await adapter.fetchall("SELECT * FROM test ORDER BY id");
    expect(rows).toHaveLength(2);
    expect(rows[0].val).toBe("a");
    expect(rows[1].val).toBe("b");
  });

  it("should return null for fetchone with no results", async () => {
    await adapter.execute("CREATE TABLE test (id TEXT PRIMARY KEY)");
    const row = await adapter.fetchone("SELECT * FROM test WHERE id = ?", [
      "nope"
    ]);
    expect(row).toBeNull();
  });

  it("should detect table existence", async () => {
    expect(await adapter.tableExists("nonexistent")).toBe(false);
    await adapter.execute("CREATE TABLE mytest (id TEXT PRIMARY KEY)");
    expect(await adapter.tableExists("mytest")).toBe(true);
  });

  it("should detect column existence", async () => {
    await adapter.execute("CREATE TABLE test (id TEXT PRIMARY KEY, name TEXT)");
    expect(await adapter.columnExists("test", "name")).toBe(true);
    expect(await adapter.columnExists("test", "age")).toBe(false);
  });

  it("should get column list", async () => {
    await adapter.execute(
      "CREATE TABLE test (id TEXT PRIMARY KEY, name TEXT, age INTEGER)"
    );
    const columns = await adapter.getColumns("test");
    expect(columns).toContain("id");
    expect(columns).toContain("name");
    expect(columns).toContain("age");
  });

  it("should detect index existence", async () => {
    await adapter.execute("CREATE TABLE test (id TEXT PRIMARY KEY, name TEXT)");
    expect(await adapter.indexExists("idx_test_name")).toBe(false);
    await adapter.execute("CREATE INDEX idx_test_name ON test(name)");
    expect(await adapter.indexExists("idx_test_name")).toBe(true);
  });

  it("should track row changes", async () => {
    await adapter.execute("CREATE TABLE test (id TEXT PRIMARY KEY, val TEXT)");
    await adapter.execute("INSERT INTO test (id, val) VALUES (?, ?)", [
      "1",
      "a"
    ]);
    expect(adapter.getRowcount()).toBe(1);

    await adapter.execute("UPDATE test SET val = ? WHERE id = ?", [
      "b",
      "nope"
    ]);
    expect(adapter.getRowcount()).toBe(0);
  });
});

// ── Database state detection tests ───────────────────────────────────

describe("detectDatabaseState", () => {
  it("should detect FRESH_INSTALL on empty database", async () => {
    const adapter = createInMemoryAdapter();
    expect(await detectDatabaseState(adapter)).toBe(
      DatabaseState.FRESH_INSTALL
    );
  });

  it("should detect LEGACY_DATABASE when app tables exist", async () => {
    const adapter = createInMemoryAdapter();
    await adapter.execute(
      "CREATE TABLE nodetool_workflows (id TEXT PRIMARY KEY)"
    );
    expect(await detectDatabaseState(adapter)).toBe(
      DatabaseState.LEGACY_DATABASE
    );
  });

  it("should detect MIGRATION_TRACKED when tracking table exists", async () => {
    const adapter = createInMemoryAdapter();
    await adapter.execute(
      `CREATE TABLE ${MIGRATION_TRACKING_TABLE} (version TEXT PRIMARY KEY)`
    );
    expect(await detectDatabaseState(adapter)).toBe(
      DatabaseState.MIGRATION_TRACKED
    );
  });
});

// ── MigrationRunner tests ────────────────────────────────────────────

describe("MigrationRunner", () => {
  let adapter: SQLiteMigrationAdapter;
  let runner: MigrationRunner;

  beforeEach(() => {
    adapter = createInMemoryAdapter();
    runner = new MigrationRunner(adapter, testMigrations);
  });

  describe("discoverMigrations", () => {
    it("should discover all test migrations", () => {
      const found = runner.discoverMigrations();
      expect(found).toHaveLength(3);
      expect(found[0].version).toBe("001");
      expect(found[1].version).toBe("002");
      expect(found[2].version).toBe("003");
    });

    it("should cache discovered migrations", () => {
      const first = runner.discoverMigrations();
      const second = runner.discoverMigrations();
      expect(first).toBe(second);
    });
  });

  describe("migrate", () => {
    it("should apply all migrations on fresh database", async () => {
      const applied = await runner.migrate();
      expect(applied).toHaveLength(3);
      expect(applied).toEqual(["001", "002", "003"]);

      expect(await adapter.tableExists("users")).toBe(true);
      expect(await adapter.tableExists("posts")).toBe(true);
      expect(await adapter.columnExists("users", "age")).toBe(true);
    });

    it("should create tracking tables", async () => {
      await runner.migrate();
      expect(await adapter.tableExists(MIGRATION_TRACKING_TABLE)).toBe(true);
      expect(await adapter.tableExists(MIGRATION_LOCK_TABLE)).toBe(true);
    });

    it("should not re-apply migrations", async () => {
      await runner.migrate();
      const secondRun = await runner.migrate();
      expect(secondRun).toHaveLength(0);
    });

    it("should apply only pending migrations", async () => {
      const twoMigrations = testMigrations.slice(0, 2);
      const runner1 = new MigrationRunner(adapter, twoMigrations);
      await runner1.migrate();

      const runner2 = new MigrationRunner(adapter, testMigrations);
      const applied = await runner2.migrate();
      expect(applied).toHaveLength(1);
      expect(applied[0]).toBe("003");
    });

    it("should respect target version", async () => {
      const applied = await runner.migrate({ target: "002" });
      expect(applied).toHaveLength(2);
      expect(applied).toEqual(["001", "002"]);
      expect(await adapter.tableExists("posts")).toBe(false);
    });

    it("should handle dry run", async () => {
      const applied = await runner.migrate({ dryRun: true });
      expect(applied).toHaveLength(3);
      expect(await adapter.tableExists("users")).toBe(false);
      expect(await adapter.tableExists(MIGRATION_TRACKING_TABLE)).toBe(false);
    });

    it("should throw MigrationError on failure", async () => {
      const badMigrations: MigrationDef[] = [
        {
          version: "001",
          name: "bad_migration",
          createsTables: [],
          modifiesTables: [],
          async up() {
            throw new Error("intentional failure");
          },
          async down() {}
        }
      ];

      const badRunner = new MigrationRunner(adapter, badMigrations);
      await expect(badRunner.migrate()).rejects.toThrow(MigrationError);
    });
  });

  describe("status", () => {
    it("should report fresh install status", async () => {
      const status = await runner.status();
      expect(status.state).toBe(DatabaseState.FRESH_INSTALL);
      expect(status.currentVersion).toBeNull();
      expect(status.applied).toHaveLength(0);
      expect(status.pending).toHaveLength(3);
    });

    it("should report applied and pending after partial migration", async () => {
      const partialRunner = new MigrationRunner(
        adapter,
        testMigrations.slice(0, 2)
      );
      await partialRunner.migrate();

      const fullRunner = new MigrationRunner(adapter, testMigrations);
      const status = await fullRunner.status();

      expect(status.state).toBe(DatabaseState.MIGRATION_TRACKED);
      expect(status.currentVersion).toBe("002");
      expect(status.applied).toHaveLength(2);
      expect(status.pending).toHaveLength(1);
      expect(status.pending[0].version).toBe("003");
    });

    it("should report all applied after full migration", async () => {
      await runner.migrate();
      const status = await runner.status();

      expect(status.currentVersion).toBe("003");
      expect(status.applied).toHaveLength(3);
      expect(status.pending).toHaveLength(0);
    });
  });

  describe("rollback", () => {
    it("should rollback the last migration", async () => {
      await runner.migrate();
      expect(await adapter.tableExists("posts")).toBe(true);

      const rolledBack = await runner.rollback(1);
      expect(rolledBack).toHaveLength(1);
      expect(rolledBack[0]).toBe("003");
      expect(await adapter.tableExists("posts")).toBe(false);
    });

    it("should rollback multiple migrations", async () => {
      await runner.migrate();
      const rolledBack = await runner.rollback(2);
      expect(rolledBack).toHaveLength(2);
      expect(rolledBack[0]).toBe("003");
      expect(rolledBack[1]).toBe("002");
    });

    it("should return empty for no migrations to rollback", async () => {
      await runner.migrate({ target: "000" });
      const rolledBack = await runner.rollback(1);
      expect(rolledBack).toHaveLength(0);
    });

    it("should throw RollbackError if migration not found", async () => {
      await runner.migrate();
      const partial = new MigrationRunner(adapter, testMigrations.slice(0, 2));
      await expect(partial.rollback(1)).rejects.toThrow(RollbackError);
    });
  });

  describe("getCurrentVersion", () => {
    it("should return null on fresh database", async () => {
      expect(await runner.getCurrentVersion()).toBeNull();
    });

    it("should return latest version after migration", async () => {
      await runner.migrate();
      expect(await runner.getCurrentVersion()).toBe("003");
    });
  });

  describe("validateChecksums", () => {
    it("should return empty for matching checksums", async () => {
      await runner.migrate();
      const mismatches = await runner.validateChecksums();
      expect(mismatches).toHaveLength(0);
    });
  });

  describe("baseline", () => {
    it("should baseline existing tables", async () => {
      await adapter.execute(
        "CREATE TABLE users (id TEXT PRIMARY KEY, name TEXT, email TEXT)"
      );
      await adapter.execute(
        "CREATE TABLE posts (id TEXT PRIMARY KEY, user_id TEXT, title TEXT, body TEXT)"
      );

      const baselined = await runner.baseline();
      expect(baselined).toBeGreaterThan(0);
    });

    it("should throw BaselineError if tracking exists and not forced", async () => {
      await runner.migrate();
      await expect(runner.baseline()).rejects.toThrow(BaselineError);
    });

    it("should allow forced re-baseline", async () => {
      await runner.migrate();
      const baselined = await runner.baseline(true);
      expect(baselined).toBeGreaterThanOrEqual(0);
    });
  });
});

// ── Built-in migrations smoke test ───────────────────────────────────

describe("Built-in migrations", () => {
  const EXPECTED_BUILT_IN_MIGRATION_COUNT = 153;

  it("should have correct count of migrations", () => {
    expect(migrations.length).toBe(EXPECTED_BUILT_IN_MIGRATION_COUNT);
  });

  it("should have unique versions", () => {
    const versions = migrations.map((m) => m.version);
    const unique = new Set(versions);
    expect(unique.size).toBe(versions.length);
  });

  it("should be sorted by version", () => {
    const versions = migrations.map((m) => m.version);
    const sorted = [...versions].sort();
    expect(versions).toEqual(sorted);
  });

  it("repairs application duplicates before adding identity indexes", async () => {
    const adapter = createInMemoryAdapter();
    const migration = migrations.find(
      (entry) => entry.version === "20260829_000004"
    );
    if (!migration) throw new Error("Expected application identity migration");

    await adapter.execute(`
      CREATE TABLE application_deployments (
        id TEXT PRIMARY KEY,
        application_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        token TEXT NOT NULL,
        created_at TEXT NOT NULL,
        revoked_at TEXT
      )
    `);
    await adapter.execute(`
      CREATE TABLE application_invocations (
        id TEXT PRIMARY KEY,
        application_id TEXT NOT NULL,
        invocation_id TEXT NOT NULL,
        created_at TEXT NOT NULL
      )
    `);
    await adapter.execute(`
      INSERT INTO application_deployments VALUES
        ('deployment-old', 'app-1', 'owner-1', 'token-old', '2026-01-01', NULL),
        ('deployment-new', 'app-1', 'owner-1', 'token-new', '2026-01-02', NULL)
    `);
    await adapter.execute(`
      INSERT INTO application_invocations VALUES
        ('invocation-old', 'app-1', 'run-1', '2026-01-01'),
        ('invocation-new', 'app-1', 'run-1', '2026-01-02')
    `);

    await migration.up(adapter);

    expect(
      await adapter.fetchall(
        "SELECT id FROM application_deployments WHERE application_id = ? AND revoked_at IS NULL",
        ["app-1"]
      )
    ).toEqual([{ id: "deployment-new" }]);
    expect(
      await adapter.fetchall(
        "SELECT invocation_id FROM application_invocations WHERE id = ?",
        ["invocation-old"]
      )
    ).toEqual([{ invocation_id: "legacy:invocation-old" }]);
    await expect(
      adapter.execute(
        "INSERT INTO application_invocations VALUES ('invocation-again', 'app-1', 'run-1', '2026-01-03')"
      )
    ).rejects.toThrow();
  });

  it("should all apply cleanly to a fresh database", async () => {
    const adapter = createInMemoryAdapter();
    const runner = new MigrationRunner(adapter);

    const applied = await runner.migrate();
    expect(applied).toHaveLength(EXPECTED_BUILT_IN_MIGRATION_COUNT);

    expect(await adapter.tableExists("nodetool_workflows")).toBe(true);
    expect(await adapter.tableExists("nodetool_assets")).toBe(true);
    expect(await adapter.tableExists("nodetool_threads")).toBe(true);
    expect(await adapter.tableExists("nodetool_messages")).toBe(true);
    expect(await adapter.tableExists("nodetool_jobs")).toBe(true);
    expect(await adapter.columnExists("nodetool_jobs", "has_run_trace")).toBe(true);
    expect(await adapter.tableExists("nodetool_predictions")).toBe(true);
    expect(await adapter.tableExists("nodetool_secrets")).toBe(true);
    expect(await adapter.tableExists("nodetool_oauth_credentials")).toBe(true);
    expect(await adapter.tableExists("nodetool_workflow_versions")).toBe(true);
    expect(await adapter.tableExists("nodetool_workspaces")).toBe(true);
    expect(await adapter.tableExists("run_state")).toBe(true);
    expect(await adapter.tableExists("run_inbox_messages")).toBe(true);
    expect(await adapter.tableExists("trigger_inputs")).toBe(true);
    expect(await adapter.tableExists("trigger_registrations")).toBe(true);
    expect(await adapter.tableExists("run_events")).toBe(true);
    expect(await adapter.tableExists("timeline_sequences")).toBe(true);
    expect(await adapter.tableExists("image_documents")).toBe(true);
    expect(await adapter.tableExists("worker_profiles")).toBe(true);
    expect(await adapter.tableExists("worker_instances")).toBe(true);
    expect(await adapter.tableExists("nodetool_workflow_collaborators")).toBe(
      true
    );
    expect(await adapter.tableExists("nodetool_workflow_shares")).toBe(true);
    expect(await adapter.tableExists("projects")).toBe(true);

    for (const table of [
      "nodetool_workflows",
      "nodetool_threads",
      "nodetool_jobs",
      "nodetool_workspaces"
    ]) {
      expect(await adapter.columnExists(table, "project_id")).toBe(true);
    }

    // Ledger rows carry the project (and document) they were spent on.
    expect(
      await adapter.columnExists("nodetool_predictions", "project_id")
    ).toBe(true);
    expect(
      await adapter.columnExists("nodetool_predictions", "document_id")
    ).toBe(true);

    // The provider_session continuation token column is added by migration.
    expect(
      await adapter.columnExists("nodetool_messages", "provider_session")
    ).toBe(true);

    // The owning-instance stamp multi-machine routing reads.
    expect(await adapter.columnExists("nodetool_jobs", "runner_instance")).toBe(
      true
    );

    // The trigger safety counters are added by migration onto a table an
    // earlier migration created.
    for (const column of [
      "disabled_reason",
      "consecutive_failures",
      "run_count",
      "expires_at",
      "max_runs"
    ]) {
      expect(await adapter.columnExists("trigger_registrations", column)).toBe(
        true
      );
    }
  });

  it("should be idempotent (running twice produces same result)", async () => {
    const adapter = createInMemoryAdapter();
    const runner = new MigrationRunner(adapter);

    await runner.migrate();
    const secondRun = await runner.migrate();
    expect(secondRun).toHaveLength(0);
  });

  it("should handle baselining of legacy database", async () => {
    const adapter = createInMemoryAdapter();

    // Simulate legacy: create the initial tables without migration tracking
    await adapter.execute(
      "CREATE TABLE nodetool_workflows (id TEXT PRIMARY KEY, user_id TEXT, access TEXT, created_at TEXT, updated_at TEXT, name TEXT, tags TEXT, description TEXT, thumbnail TEXT, graph TEXT, settings TEXT, receive_clipboard INTEGER)"
    );
    await adapter.execute(
      "CREATE TABLE nodetool_assets (id TEXT PRIMARY KEY, type TEXT, user_id TEXT, workflow_id TEXT, parent_id TEXT, file_id TEXT, name TEXT, content_type TEXT, metadata TEXT, created_at TEXT, duration REAL)"
    );
    await adapter.execute(
      "CREATE TABLE nodetool_threads (id TEXT PRIMARY KEY, user_id TEXT, title TEXT, created_at TEXT, updated_at TEXT)"
    );
    await adapter.execute(
      "CREATE TABLE nodetool_messages (id TEXT PRIMARY KEY, user_id TEXT, workflow_id TEXT, graph TEXT, thread_id TEXT, tools TEXT, tool_call_id TEXT, role TEXT, name TEXT, content TEXT, tool_calls TEXT, collections TEXT, input_files TEXT, output_files TEXT, created_at TEXT, provider TEXT, model TEXT, cost REAL, agent_mode INTEGER, help_mode INTEGER, agent_execution_id TEXT, execution_event_type TEXT, workflow_target TEXT)"
    );
    await adapter.execute(
      "CREATE TABLE nodetool_jobs (id TEXT PRIMARY KEY, user_id TEXT, job_type TEXT, status TEXT, workflow_id TEXT, started_at TEXT, finished_at TEXT, graph TEXT, error TEXT, cost REAL)"
    );
    await adapter.execute(
      "CREATE TABLE nodetool_predictions (id TEXT PRIMARY KEY, user_id TEXT, node_id TEXT, provider TEXT, model TEXT, workflow_id TEXT, error TEXT, logs TEXT, status TEXT, created_at TEXT, started_at TEXT, completed_at TEXT, cost REAL, duration REAL, hardware TEXT, input_tokens INTEGER, output_tokens INTEGER)"
    );

    const runner = new MigrationRunner(adapter);
    await runner.migrate();

    // All tables should exist after migration
    expect(await adapter.tableExists("nodetool_secrets")).toBe(true);
    expect(await adapter.tableExists("nodetool_workspaces")).toBe(true);
    expect(await adapter.tableExists("run_state")).toBe(true);
    expect(await adapter.tableExists("run_events")).toBe(true);

    // Verify status shows everything applied
    const status = await runner.status();
    expect(status.pending).toHaveLength(0);
    expect(status.applied.length).toBe(EXPECTED_BUILT_IN_MIGRATION_COUNT);
  });

  it("does not release a lock that was taken over by another runner", async () => {
    const adapter = createInMemoryAdapter();
    const takeoverOwner = "other-runner:deadbeef";
    const takeoverTime = new Date().toISOString();

    const slowMigrations: MigrationDef[] = [
      {
        version: "001",
        name: "create_items",
        createsTables: ["items"],
        modifiesTables: [],
        async up(db) {
          await db.execute("CREATE TABLE items (id TEXT PRIMARY KEY)");
        },
        async down(db) {
          await db.execute("DROP TABLE IF EXISTS items");
        }
      }
    ];

    // Simulate another runner taking over the lock immediately after migration
    // 001 commits (outside the rolled-back/committed migration transaction)
    // right before `finally { releaseLock(lockId) }` runs.
    const origCommit = adapter.commit.bind(adapter);
    let commitCount = 0;
    vi.spyOn(adapter, "commit").mockImplementation(async () => {
      await origCommit();
      commitCount += 1;
      // Commit #1 = createTrackingTables, #2 = acquireLock, #3 = migration 001.
      if (commitCount === 3) {
        await adapter.execute(
          `UPDATE ${MIGRATION_LOCK_TABLE}
           SET locked_at = ?, locked_by = ?
           WHERE id = 1`,
          [takeoverTime, takeoverOwner]
        );
      }
    });

    const runner = new MigrationRunner(adapter, slowMigrations);
    await runner.migrate();

    const lockRow = await adapter.fetchone(
      `SELECT locked_at, locked_by FROM ${MIGRATION_LOCK_TABLE} WHERE id = 1`
    );
    expect(lockRow?.locked_by).toBe(takeoverOwner);
    expect(lockRow?.locked_at).toBe(takeoverTime);
  });

  it("releases its own lock normally after migration completes", async () => {
    const adapter = createInMemoryAdapter();
    const runner = new MigrationRunner(adapter, testMigrations);
    await runner.migrate();

    const lockRow = await adapter.fetchone(
      `SELECT locked_at, locked_by FROM ${MIGRATION_LOCK_TABLE} WHERE id = 1`
    );
    expect(lockRow?.locked_at).toBeNull();
    expect(lockRow?.locked_by).toBeNull();
  });
});

// ── Atomic SQLite transactions, idempotent rebuilds & fast path ──────

describe("SQLite atomic migration transactions, idempotent rebuilds, and fast path", () => {
  it("rolls back partial DDL/DML atomically when a SQLite migration throws midway and restores PRAGMA foreign_keys (MIG-LOCK-1)", async () => {
    const db = new DatabaseSync(":memory:");
    try {
      db.exec("PRAGMA foreign_keys = ON");
      const adapter = new SQLiteMigrationAdapter(db);
      const failingMigrations: MigrationDef[] = [
        {
          version: "001",
          name: "create_parent",
          createsTables: ["parent_t"],
          modifiesTables: [],
          async up(a) {
            await a.execute("CREATE TABLE parent_t (id TEXT PRIMARY KEY)");
            await a.execute("INSERT INTO parent_t (id) VALUES ('p1')");
          },
          async down(a) {
            await a.execute("DROP TABLE IF EXISTS parent_t");
          }
        },
        {
          version: "002",
          name: "partial_fail",
          createsTables: ["partial_t"],
          modifiesTables: [],
          async up(a) {
            await a.execute("CREATE TABLE partial_t (id TEXT PRIMARY KEY)");
            await a.execute("INSERT INTO partial_t (id) VALUES ('row1')");
            throw new Error("simulated crash mid-migration");
          },
          async down(a) {
            await a.execute("DROP TABLE IF EXISTS partial_t");
          }
        }
      ];

      const runner = new MigrationRunner(adapter, failingMigrations);
      await expect(runner.migrate()).rejects.toThrow(MigrationError);

      expect(await adapter.tableExists("parent_t")).toBe(true);
      expect(await adapter.tableExists("partial_t")).toBe(false);
      const applied = await adapter.fetchall(
        `SELECT version FROM ${MIGRATION_TRACKING_TABLE} ORDER BY version`
      );
      expect(applied).toEqual([{ version: "001" }]);
      const fk = db.prepare("PRAGMA foreign_keys").get() as { foreign_keys: number };
      expect(fk.foreign_keys).toBe(1);
    } finally {
      db.close();
    }
  });

  it("nests applySqliteBaseline savepoints cleanly inside SQLiteMigrationAdapter.beginTransaction() (MIG-LOCK-1)", async () => {
    const db = new DatabaseSync(":memory:");
    try {
      const adapter = new SQLiteMigrationAdapter(db);
      await adapter.beginTransaction();
      applySqliteBaseline(adapter.rawDatabase);
      expect(await adapter.tableExists("nodetool_workflows")).toBe(true);
      await adapter.rollback();
      expect(await adapter.tableExists("nodetool_workflows")).toBe(false);
    } finally {
      db.close();
    }
  });

  it("recovers 20261004_000001 cleanly from both a leftover __runs table and a post-rename missing trigger/index (MIG-LOCK-1)", async () => {
    const db = new DatabaseSync(":memory:");
    try {
      const adapter = new SQLiteMigrationAdapter(db);
      const runner = new MigrationRunner(adapter);
      await runner.migrate({ target: "20261004_000000" });

      db.exec(`
        INSERT INTO applications (id, user_id, project_id, name, description, document, created_at, updated_at)
        VALUES ('app1', 'u1', 'default', 'App', '', '{}', '2026-01-01', '2026-01-01');
        INSERT INTO application_invocations (id, application_id, user_id, invocation_id, operation_id, estimated_usd, status, created_at)
        VALUES ('inv1', 'app1', 'u1', 'run-1', 'op', 0, 'completed', '2026-01-01');
        CREATE TABLE application_invocations__runs (stale_col TEXT);
      `);

      const mig = migrations.find((m) => m.version === "20261004_000001")!;
      await adapter.beginTransaction();
      await mig.up(adapter);
      await adapter.commit();

      const rows = db
        .prepare("SELECT id, application_id FROM application_invocations")
        .all();
      expect(rows).toEqual([{ id: "inv1", application_id: "app1" }]);
      expect(
        db
          .prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND name='app_run_delete_attachments'")
          .get()
      ).toEqual({ name: "app_run_delete_attachments" });

      // Simulate a legacy DB that crashed after RENAME but before creating trigger/indexes.
      db.exec("DROP TRIGGER app_run_delete_attachments");
      db.exec("DROP INDEX idx_app_run_instance_created");

      await adapter.beginTransaction();
      await mig.up(adapter);
      await adapter.commit();

      expect(
        db
          .prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND name='app_run_delete_attachments'")
          .get()
      ).toEqual({ name: "app_run_delete_attachments" });
      expect(await adapter.indexExists("idx_app_run_instance_created")).toBe(true);
    } finally {
      db.close();
    }
  });

  it("recovers 20261201_000001 cleanly when a leftover nodetool_workflow_versions__new table exists (MIG-LOCK-1)", async () => {
    const db = new DatabaseSync(":memory:");
    try {
      db.exec(`
        CREATE TABLE nodetool_workflow_versions (
          id TEXT PRIMARY KEY,
          workflow_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          name TEXT DEFAULT '',
          description TEXT DEFAULT '',
          graph TEXT DEFAULT '{}',
          version INTEGER NOT NULL DEFAULT 1,
          save_type TEXT DEFAULT 'manual' CHECK(save_type IN ('autosave', 'manual', 'checkpoint', 'restore')),
          autosave_metadata TEXT DEFAULT '{}',
          created_at TEXT NOT NULL
        );
        INSERT INTO nodetool_workflow_versions (id, workflow_id, user_id, graph, version, save_type, created_at)
        VALUES ('v1', 'wf1', 'u1', '{}', 1, 'manual', '2026-01-01');
        CREATE TABLE nodetool_workflow_versions__new (stale TEXT);
      `);
      const adapter = new SQLiteMigrationAdapter(db);
      const mig = migrations.find((m) => m.version === "20261201_000001")!;
      await adapter.beginTransaction();
      await mig.up(adapter);
      await adapter.commit();

      expect(await adapter.tableExists("nodetool_workflow_versions__new")).toBe(false);
      db.prepare(
        "INSERT INTO nodetool_workflow_versions (id, workflow_id, user_id, graph, version, save_type, created_at) VALUES ('v2', 'wf1', 'u1', '{}', 2, 'publish', '2026-01-02')"
      ).run();
      expect(db.prepare("SELECT COUNT(*) AS n FROM nodetool_workflow_versions").get()).toEqual({ n: 2 });
    } finally {
      db.close();
    }
  });

  it("takes a zero-write read-only fast path when 0 migrations are pending and lock row is free (MIG-PERF-1)", async () => {
    const adapter = createInMemoryAdapter();
    const runner = new MigrationRunner(adapter, testMigrations);
    await runner.migrate();

    const executeSpy = vi.spyOn(adapter, "execute");
    const beginSpy = vi.spyOn(adapter, "beginTransaction");
    const commitSpy = vi.spyOn(adapter, "commit");

    const second = await runner.migrate();
    expect(second).toEqual([]);
    expect(executeSpy).not.toHaveBeenCalled();
    expect(beginSpy).not.toHaveBeenCalled();
    expect(commitSpy).not.toHaveBeenCalled();
  });

  it("exposes TABLE_COLUMNS lazily via getTableColumns() with identical keys (MIG-PERF-1)", () => {
    expect(Object.keys(TABLE_COLUMNS).sort()).toEqual(
      Object.keys(getTableColumns()).sort()
    );
  });

  it("preserves caller transaction depth across full MigrationRunner execution on success and failure (ASTRA-R3-OTH-1)", async () => {
    const db = new DatabaseSync(":memory:");
    try {
      db.exec("CREATE TABLE caller_notes (id TEXT PRIMARY KEY, body TEXT)");
      const adapter = new SQLiteMigrationAdapter(db);

      // 1. Success path: complete MigrationRunner.migrate() inside caller tx,
      // then caller rolls back and unrelated caller writes must disappear too.
      await adapter.beginTransaction();
      await adapter.execute(
        "INSERT INTO caller_notes (id, body) VALUES (?, ?)",
        ["n1", "must-rollback-on-success"]
      );
      const runner = new MigrationRunner(adapter, testMigrations);
      const applied = await runner.migrate();
      expect(applied).toEqual(["001", "002", "003"]);
      expect(db.isTransaction).toBe(true);

      await adapter.rollback();
      expect(db.isTransaction).toBe(false);
      expect(
        db.prepare("SELECT * FROM caller_notes").all()
      ).toEqual([]);
      expect(await adapter.tableExists("users")).toBe(false);

      // 2. Failure path: a migration fails after acquireLock(); releaseLock()
      // must also stay balanced so caller can roll back its earlier writes.
      await adapter.beginTransaction();
      await adapter.execute(
        "INSERT INTO caller_notes (id, body) VALUES (?, ?)",
        ["n2", "must-rollback-on-failure"]
      );
      const failingChain: MigrationDef[] = [
        testMigrations[0]!,
        {
          version: "002",
          name: "always_fail",
          createsTables: [],
          modifiesTables: [],
          async up() {
            throw new Error("boom");
          },
          async down() {}
        }
      ];
      await expect(
        new MigrationRunner(adapter, failingChain).migrate()
      ).rejects.toThrow(MigrationError);
      expect(db.isTransaction).toBe(true);

      await adapter.rollback();
      expect(db.isTransaction).toBe(false);
      expect(db.prepare("SELECT * FROM caller_notes").all()).toEqual([]);
      expect(await adapter.tableExists("users")).toBe(false);
    } finally {
      db.close();
    }
  });

  it("never replays OR ROLLBACK failures in autocommit and rejects lost transactions before recording migrations (ASTRA-R3-OTH-2)", async () => {
    const db = new DatabaseSync(":memory:");
    try {
      db.exec("PRAGMA foreign_keys = ON");
      db.exec("CREATE TABLE uniq_items (id TEXT PRIMARY KEY, label TEXT)");
      const adapter = new SQLiteMigrationAdapter(db);

      // Case 1: unswallowed INSERT OR ROLLBACK fails and rolls back the whole migration.
      const rollbackMig: MigrationDef[] = [
        {
          version: "001",
          name: "or_rollback_conflict",
          createsTables: [],
          modifiesTables: ["uniq_items"],
          async up(a) {
            await a.execute(
              "INSERT INTO uniq_items (id, label) VALUES ('k1', 'first')"
            );
            await a.execute(
              "INSERT OR ROLLBACK INTO uniq_items (id, label) VALUES ('k1', 'second')"
            );
          },
          async down() {}
        }
      ];
      await expect(
        new MigrationRunner(adapter, rollbackMig).migrate()
      ).rejects.toThrow(MigrationError);
      expect(db.prepare("SELECT * FROM uniq_items").all()).toEqual([]);
      expect(
        db.prepare(`SELECT version FROM ${MIGRATION_TRACKING_TABLE}`).all()
      ).toEqual([]);
      expect(
        (db.prepare("PRAGMA foreign_keys").get() as { foreign_keys: number })
          .foreign_keys
      ).toBe(1);

      // Case 2: even if a migration swallows the OR ROLLBACK error, the runner
      // must detect the lost transaction before writing the tracking row.
      const swallowedRollbackMig: MigrationDef[] = [
        {
          version: "002",
          name: "swallowed_or_rollback",
          createsTables: [],
          modifiesTables: ["uniq_items"],
          async up(a) {
            await a.execute(
              "INSERT INTO uniq_items (id, label) VALUES ('k2', 'first')"
            );
            try {
              await a.execute(
                "INSERT OR ROLLBACK INTO uniq_items (id, label) VALUES ('k2', 'second')"
              );
            } catch {
              // Intentionally swallowed to verify lost-tx guard.
            }
          },
          async down() {}
        }
      ];
      await expect(
        new MigrationRunner(adapter, swallowedRollbackMig).migrate()
      ).rejects.toThrow(MigrationError);
      expect(db.prepare("SELECT * FROM uniq_items").all()).toEqual([]);
      expect(
        db.prepare(`SELECT version FROM ${MIGRATION_TRACKING_TABLE}`).all()
      ).toEqual([]);
      expect(
        (db.prepare("PRAGMA foreign_keys").get() as { foreign_keys: number })
          .foreign_keys
      ).toBe(1);
    } finally {
      db.close();
    }
  });

  it("recovers interrupted 20261201_000001 rebuild with legacy uniqueness and rejects invalid replacement schemas (ASTRA-R3-OTH-3, ASTRA-R4-OTH-2, ASTRA-R4-OTH-3)", async () => {
    const mig = migrations.find((m) => m.version === "20261201_000001")!;

    // 1. Crash after DROP TABLE nodetool_workflow_versions and before RENAME:
    //    only a validated legacy nodetool_workflow_versions__new survives.
    //    Must restore legacy UNIQUE (workflow_id, version) index and reject duplicates.
    const crashDb = new DatabaseSync(":memory:");
    try {
      crashDb.exec(`
        CREATE TABLE nodetool_workflow_versions__new (
          id TEXT PRIMARY KEY,
          workflow_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          name TEXT DEFAULT '',
          description TEXT DEFAULT '',
          graph TEXT DEFAULT '{}',
          version INTEGER NOT NULL DEFAULT 1,
          save_type TEXT DEFAULT 'manual',
          autosave_metadata TEXT DEFAULT '{}',
          created_at TEXT NOT NULL
        );
        INSERT INTO nodetool_workflow_versions__new
          (id, workflow_id, user_id, graph, version, save_type, created_at)
        VALUES ('v1', 'wf1', 'u1', '{}', 1, 'manual', '2026-01-01');
      `);
      const adapter = new SQLiteMigrationAdapter(crashDb);
      const runner = new MigrationRunner(adapter, [mig]);
      expect(await runner.migrate()).toEqual(["20261201_000001"]);
      expect(await adapter.tableExists("nodetool_workflow_versions")).toBe(true);
      expect(await adapter.tableExists("nodetool_workflow_versions__new")).toBe(false);
      expect(
        await adapter.indexExists("idx_nodetool_workflow_versions_workflow_version")
      ).toBe(true);
      expect(
        await adapter.indexExists("idx_nodetool_workflow_versions_workflow_id")
      ).toBe(true);
      expect(
        await adapter.indexExists("idx_nodetool_workflow_versions_save_type")
      ).toBe(true);

      crashDb
        .prepare(
          "INSERT INTO nodetool_workflow_versions (id, workflow_id, user_id, graph, version, save_type, created_at) VALUES ('v2', 'wf1', 'u1', '{}', 2, 'publish', '2026-01-02')"
        )
        .run();
      // Legacy uniqueness contract must reject duplicate (workflow_id, version).
      expect(() =>
        crashDb
          .prepare(
            "INSERT INTO nodetool_workflow_versions (id, workflow_id, user_id, graph, version, save_type, created_at) VALUES ('v2-dup', 'wf1', 'u1', '{}', 2, 'manual', '2026-01-03')"
          )
          .run()
      ).toThrow(/UNIQUE constraint failed/i);
      expect(
        crashDb.prepare("SELECT COUNT(*) AS n FROM nodetool_workflow_versions").get()
      ).toEqual({ n: 2 });
    } finally {
      crashDb.close();
    }

    // 2. Crash after RENAME before index restoration on a legacy table:
    //    main table has no CHECK and no indexes -> restores legacy UNIQUE index too.
    const postRenameDb = new DatabaseSync(":memory:");
    try {
      postRenameDb.exec(`
        CREATE TABLE nodetool_workflow_versions (
          id TEXT PRIMARY KEY,
          workflow_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          name TEXT DEFAULT '',
          description TEXT DEFAULT '',
          graph TEXT DEFAULT '{}',
          version INTEGER NOT NULL DEFAULT 1,
          save_type TEXT DEFAULT 'manual',
          autosave_metadata TEXT DEFAULT '{}',
          created_at TEXT NOT NULL
        );
        INSERT INTO nodetool_workflow_versions
          (id, workflow_id, user_id, graph, version, save_type, created_at)
        VALUES ('v1', 'wf1', 'u1', '{}', 1, 'manual', '2026-01-01');
      `);
      const adapter = new SQLiteMigrationAdapter(postRenameDb);
      const runner = new MigrationRunner(adapter, [mig]);
      expect(await runner.migrate()).toEqual(["20261201_000001"]);
      expect(
        await adapter.indexExists("idx_nodetool_workflow_versions_workflow_version")
      ).toBe(true);
      expect(() =>
        postRenameDb
          .prepare(
            "INSERT INTO nodetool_workflow_versions (id, workflow_id, user_id, graph, version, save_type, created_at) VALUES ('v1-dup', 'wf1', 'u1', '{}', 1, 'publish', '2026-01-02')"
          )
          .run()
      ).toThrow(/UNIQUE constraint failed/i);
    } finally {
      postRenameDb.close();
    }

    // 2b. Fresh baseline schema (sqlite-baseline.ts) keeps baseline indexes
    //     without imposing the legacy unique (workflow_id, version) index.
    const baselineDb = new DatabaseSync(":memory:");
    try {
      baselineDb.exec(`
        CREATE TABLE "nodetool_workflow_versions" (
          "id" text PRIMARY KEY NOT NULL,
          "workflow_id" text NOT NULL,
          "user_id" text NOT NULL,
          "name" text,
          "description" text,
          "graph" text NOT NULL,
          "version" integer NOT NULL DEFAULT 1,
          "save_type" text NOT NULL DEFAULT 'manual',
          "autosave_metadata" text,
          "created_at" text NOT NULL
        );
      `);
      const adapter = new SQLiteMigrationAdapter(baselineDb);
      const runner = new MigrationRunner(adapter, [mig]);
      expect(await runner.migrate()).toEqual(["20261201_000001"]);
      expect(await adapter.indexExists("idx_wv_workflow_id")).toBe(true);
      expect(await adapter.indexExists("idx_wv_user_id")).toBe(true);
      expect(
        await adapter.indexExists(
          "idx_nodetool_workflow_versions_workflow_id_save_type_created_at"
        )
      ).toBe(true);
      expect(
        await adapter.indexExists("idx_nodetool_workflow_versions_workflow_version")
      ).toBe(false);
    } finally {
      baselineDb.close();
    }

    // 3. Neither table exists -> must fail and NOT record migration as applied.
    const missingDb = new DatabaseSync(":memory:");
    try {
      const adapter = new SQLiteMigrationAdapter(missingDb);
      const runner = new MigrationRunner(adapter, [mig]);
      await expect(runner.migrate()).rejects.toThrow(MigrationError);
      expect(
        missingDb.prepare(`SELECT version FROM ${MIGRATION_TRACKING_TABLE}`).all()
      ).toEqual([]);
    } finally {
      missingDb.close();
    }

    // 4. Structurally invalid surviving __new tables MUST all be rejected before rename.
    const invalidNewTables: Array<{ label: string; ddl: string }> = [
      {
        label: "missing required application columns (only 7 columns)",
        ddl: `CREATE TABLE nodetool_workflow_versions__new (
          id TEXT PRIMARY KEY,
          workflow_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          graph TEXT NOT NULL,
          version INTEGER NOT NULL DEFAULT 1,
          save_type TEXT DEFAULT 'manual',
          created_at TEXT NOT NULL
        )`
      },
      {
        label: "missing PRIMARY KEY on id",
        ddl: `CREATE TABLE nodetool_workflow_versions__new (
          id TEXT NOT NULL,
          workflow_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          name TEXT DEFAULT '',
          description TEXT DEFAULT '',
          graph TEXT DEFAULT '{}',
          version INTEGER NOT NULL DEFAULT 1,
          save_type TEXT DEFAULT 'manual',
          autosave_metadata TEXT DEFAULT '{}',
          created_at TEXT NOT NULL
        )`
      },
      {
        label: "composite PRIMARY KEY instead of single id PK",
        ddl: `CREATE TABLE nodetool_workflow_versions__new (
          id TEXT NOT NULL,
          workflow_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          name TEXT DEFAULT '',
          description TEXT DEFAULT '',
          graph TEXT DEFAULT '{}',
          version INTEGER NOT NULL DEFAULT 1,
          save_type TEXT DEFAULT 'manual',
          autosave_metadata TEXT DEFAULT '{}',
          created_at TEXT NOT NULL,
          PRIMARY KEY (id, workflow_id)
        )`
      },
      {
        label: "wrong column type for version (TEXT instead of INTEGER)",
        ddl: `CREATE TABLE nodetool_workflow_versions__new (
          id TEXT PRIMARY KEY,
          workflow_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          name TEXT DEFAULT '',
          description TEXT DEFAULT '',
          graph TEXT DEFAULT '{}',
          version TEXT NOT NULL DEFAULT 1,
          save_type TEXT DEFAULT 'manual',
          autosave_metadata TEXT DEFAULT '{}',
          created_at TEXT NOT NULL
        )`
      },
      {
        label: "missing NOT NULL on workflow_id",
        ddl: `CREATE TABLE nodetool_workflow_versions__new (
          id TEXT PRIMARY KEY,
          workflow_id TEXT,
          user_id TEXT NOT NULL,
          name TEXT DEFAULT '',
          description TEXT DEFAULT '',
          graph TEXT DEFAULT '{}',
          version INTEGER NOT NULL DEFAULT 1,
          save_type TEXT DEFAULT 'manual',
          autosave_metadata TEXT DEFAULT '{}',
          created_at TEXT NOT NULL
        )`
      },
      {
        label: "unexpected extra column",
        ddl: `CREATE TABLE nodetool_workflow_versions__new (
          id TEXT PRIMARY KEY,
          workflow_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          name TEXT DEFAULT '',
          description TEXT DEFAULT '',
          graph TEXT DEFAULT '{}',
          version INTEGER NOT NULL DEFAULT 1,
          save_type TEXT DEFAULT 'manual',
          autosave_metadata TEXT DEFAULT '{}',
          created_at TEXT NOT NULL,
          extra_junk TEXT
        )`
      },
      {
        label: "still carries obsolete save_type CHECK constraint",
        ddl: `CREATE TABLE nodetool_workflow_versions__new (
          id TEXT PRIMARY KEY,
          workflow_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          name TEXT DEFAULT '',
          description TEXT DEFAULT '',
          graph TEXT DEFAULT '{}',
          version INTEGER NOT NULL DEFAULT 1,
          save_type TEXT DEFAULT 'manual' CHECK(save_type IN ('autosave', 'manual', 'checkpoint', 'restore')),
          autosave_metadata TEXT DEFAULT '{}',
          created_at TEXT NOT NULL
        )`
      }
    ];

    for (const testCase of invalidNewTables) {
      const invalidDb = new DatabaseSync(":memory:");
      try {
        invalidDb.exec(testCase.ddl);
        const adapter = new SQLiteMigrationAdapter(invalidDb);
        const runner = new MigrationRunner(adapter, [mig]);
        await expect(
          runner.migrate(),
          `expected rejection for ${testCase.label}`
        ).rejects.toThrow(MigrationError);
        expect(await adapter.tableExists("nodetool_workflow_versions")).toBe(false);
        expect(
          invalidDb
            .prepare(`SELECT version FROM ${MIGRATION_TRACKING_TABLE}`)
            .all()
        ).toEqual([]);
      } finally {
        invalidDb.close();
      }
    }

    // 5. Ambiguous state: CHECK-free main table AND leftover __new -> must fail.
    const ambiguousDb = new DatabaseSync(":memory:");
    try {
      ambiguousDb.exec(`
        CREATE TABLE nodetool_workflow_versions (
          id TEXT PRIMARY KEY,
          workflow_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          name TEXT DEFAULT '',
          description TEXT DEFAULT '',
          graph TEXT DEFAULT '{}',
          version INTEGER NOT NULL DEFAULT 1,
          save_type TEXT DEFAULT 'manual',
          autosave_metadata TEXT DEFAULT '{}',
          created_at TEXT NOT NULL
        );
        CREATE TABLE nodetool_workflow_versions__new (id TEXT PRIMARY KEY);
      `);
      const adapter = new SQLiteMigrationAdapter(ambiguousDb);
      const runner = new MigrationRunner(adapter, [mig]);
      await expect(runner.migrate()).rejects.toThrow(MigrationError);
      expect(
        ambiguousDb.prepare(`SELECT version FROM ${MIGRATION_TRACKING_TABLE}`).all()
      ).toEqual([]);
    } finally {
      ambiguousDb.close();
    }
  });

  it("propagates built-in 20260104_000001 and 20260124_000000 repair SQL errors and preserves baselined=1 (ASTRA-R4-OTH-4)", async () => {
    const createWv = migrations.find((m) => m.version === "20260102_000000")!;
    const autosaveMig = migrations.find((m) => m.version === "20260104_000001")!;

    const db = new DatabaseSync(":memory:");
    try {
      const adapter = new SQLiteMigrationAdapter(db);
      const runner = new MigrationRunner(adapter, [createWv, autosaveMig]);
      await runner.migrate({ target: "20260102_000000" });
      await adapter.execute(
        `INSERT INTO ${MIGRATION_TRACKING_TABLE}
         (version, name, checksum, applied_at, execution_time_ms, baselined)
         VALUES ('20260104_000001', 'add_autosave_fields_to_workflow_versions_v2', 'legacy', '2026-01-01', 0, 1)`
      );

      // Fail ALTER TABLE during built-in 20260104_000001 repair.
      let failAlter = true;
      const origExecute = adapter.execute.bind(adapter);
      vi.spyOn(adapter, "execute").mockImplementation(async (sql, params) => {
        if (failAlter && /ALTER TABLE nodetool_workflow_versions/i.test(sql)) {
          throw new Error("simulated SQLite ALTER failure");
        }
        return origExecute(sql, params);
      });

      await expect(runner.migrate()).rejects.toThrow(MigrationError);
      expect(await adapter.columnExists("nodetool_workflow_versions", "save_type")).toBe(
        false
      );
      expect(
        db
          .prepare(
            `SELECT baselined FROM ${MIGRATION_TRACKING_TABLE} WHERE version = '20260104_000001'`
          )
          .get()
      ).toEqual({ baselined: 1 });

      // Clear ALTER failure and fail CREATE INDEX instead: must also propagate and roll back.
      failAlter = false;
      let failIndex = true;
      vi.mocked(adapter.execute).mockImplementation(async (sql, params) => {
        if (failIndex && /CREATE INDEX/i.test(sql)) {
          throw new Error("simulated SQLite CREATE INDEX failure");
        }
        return origExecute(sql, params);
      });

      await expect(runner.migrate()).rejects.toThrow(MigrationError);
      expect(await adapter.columnExists("nodetool_workflow_versions", "save_type")).toBe(
        false
      );
      expect(
        db
          .prepare(
            `SELECT baselined FROM ${MIGRATION_TRACKING_TABLE} WHERE version = '20260104_000001'`
          )
          .get()
      ).toEqual({ baselined: 1 });

      // Once healthy, retry succeeds and clears baselined.
      failIndex = false;
      expect(await runner.migrate()).toEqual([]);
      expect(await adapter.columnExists("nodetool_workflow_versions", "save_type")).toBe(
        true
      );
      expect(
        await adapter.columnExists("nodetool_workflow_versions", "autosave_metadata")
      ).toBe(true);
      expect(
        await adapter.indexExists("idx_nodetool_workflow_versions_save_type")
      ).toBe(true);
      expect(
        db
          .prepare(
            `SELECT baselined FROM ${MIGRATION_TRACKING_TABLE} WHERE version = '20260104_000001'`
          )
          .get()
      ).toEqual({ baselined: 0 });
    } finally {
      db.close();
    }

    // Built-in 20260124_000000 (nodetool_assets) also propagates real ALTER errors.
    const assetMig = migrations.find((m) => m.version === "20260124_000000")!;
    const assetDb = new DatabaseSync(":memory:");
    try {
      assetDb.exec("CREATE TABLE nodetool_assets (id TEXT PRIMARY KEY)");
      const adapter = new SQLiteMigrationAdapter(assetDb);
      const runner = new MigrationRunner(adapter, [assetMig]);
      await runner.baseline();
      // Force baselined=1 for 20260124_000000 without its columns present.
      assetDb.exec(`DROP TABLE nodetool_assets; CREATE TABLE nodetool_assets (id TEXT PRIMARY KEY);`);
      assetDb
        .prepare(
          `UPDATE ${MIGRATION_TRACKING_TABLE} SET baselined = 1 WHERE version = '20260124_000000'`
        )
        .run();

      const origExec = adapter.execute.bind(adapter);
      vi.spyOn(adapter, "execute").mockImplementationOnce(async (sql, params) => origExec(sql, params));
      let failAssetAlter = true;
      vi.spyOn(adapter, "execute").mockImplementation(async (sql, params) => {
        if (failAssetAlter && /ALTER TABLE nodetool_assets/i.test(sql)) {
          throw new Error("simulated asset ALTER failure");
        }
        return origExec(sql, params);
      });

      await expect(runner.migrate()).rejects.toThrow(MigrationError);
      expect(
        assetDb
          .prepare(
            `SELECT baselined FROM ${MIGRATION_TRACKING_TABLE} WHERE version = '20260124_000000'`
          )
          .get()
      ).toEqual({ baselined: 1 });

      failAssetAlter = false;
      expect(await runner.migrate()).toEqual([]);
      expect(await adapter.columnExists("nodetool_assets", "node_id")).toBe(true);
      expect(await adapter.columnExists("nodetool_assets", "job_id")).toBe(true);
      expect(
        assetDb
          .prepare(
            `SELECT baselined FROM ${MIGRATION_TRACKING_TABLE} WHERE version = '20260124_000000'`
          )
          .get()
      ).toEqual({ baselined: 0 });
    } finally {
      assetDb.close();
    }
  });

  it("propagates failed baselined alter migration repairs and preserves baselined=1 for retry (ASTRA-R3-OTH-4)", async () => {
    const db = new DatabaseSync(":memory:");
    try {
      let shouldFail = true;
      const custom: MigrationDef[] = [
        {
          version: "001",
          name: "create_items",
          createsTables: ["items"],
          modifiesTables: [],
          async up(a) {
            await a.execute("CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY)");
          },
          async down(a) {
            await a.execute("DROP TABLE IF EXISTS items");
          }
        },
        {
          version: "002",
          name: "alter_items_add_tag",
          createsTables: [],
          modifiesTables: ["items"],
          async up(a) {
            if (shouldFail) {
              throw new Error("simulated repair failure");
            }
            if (!(await a.columnExists("items", "tag"))) {
              await a.execute("ALTER TABLE items ADD COLUMN tag TEXT");
            }
          },
          async down() {}
        }
      ];

      const adapter = new SQLiteMigrationAdapter(db);
      const runner = new MigrationRunner(adapter, custom);
      await runner.migrate({ target: "001" });
      // Seed migration 002 as baselined=1 without having run its ALTER.
      await adapter.execute(
        `INSERT INTO ${MIGRATION_TRACKING_TABLE}
         (version, name, checksum, applied_at, execution_time_ms, baselined)
         VALUES ('002', 'alter_items_add_tag', 'legacy', '2026-01-01', 0, 1)`
      );

      await expect(runner.migrate()).rejects.toThrow(MigrationError);
      expect(await adapter.columnExists("items", "tag")).toBe(false);
      const rowAfterFail = db
        .prepare(
          `SELECT baselined FROM ${MIGRATION_TRACKING_TABLE} WHERE version = '002'`
        )
        .get() as { baselined: number };
      expect(rowAfterFail.baselined).toBe(1);

      // Once the underlying failure is cleared, retry repairs and clears baselined.
      shouldFail = false;
      expect(await runner.migrate()).toEqual([]);
      expect(await adapter.columnExists("items", "tag")).toBe(true);
      const rowAfterSuccess = db
        .prepare(
          `SELECT baselined FROM ${MIGRATION_TRACKING_TABLE} WHERE version = '002'`
        )
        .get() as { baselined: number };
      expect(rowAfterSuccess.baselined).toBe(0);
    } finally {
      db.close();
    }
  });

  it("uses structured lock owner IDs, renews leases across migrations, and aborts on lock loss inside every transaction (ASTRA-R3-OTH-5, ASTRA-R4-OTH-1)", async () => {
    // 1. Default runner emits `ts-runner:<pid>:<16hex>:<host>` and helper emits
    //    `helper-migrate-lock:<pid>:<16hex>:<host>`, so no hostname can spoof helper prefix.
    const fmtDb = new DatabaseSync(":memory:");
    try {
      const adapter = new SQLiteMigrationAdapter(fmtDb);
      let defaultOwner = "";
      let helperOwner = "";
      await new MigrationRunner(adapter, [
        {
          version: "001",
          name: "capture_default_owner",
          createsTables: ["o1"],
          modifiesTables: [],
          async up(a) {
            const row = await a.fetchone(
              `SELECT locked_by FROM ${MIGRATION_LOCK_TABLE} WHERE id = 1`
            );
            defaultOwner = String(row?.locked_by ?? "");
            await a.execute("CREATE TABLE o1 (id TEXT PRIMARY KEY)");
          },
          async down() {}
        }
      ]).migrate();
      await new MigrationRunner(
        adapter,
        [
          {
            version: "001",
            name: "capture_default_owner",
            createsTables: ["o1"],
            modifiesTables: [],
            async up() {},
            async down() {}
          },
          {
            version: "002",
            name: "capture_helper_owner",
            createsTables: ["o2"],
            modifiesTables: [],
            async up(a) {
              const row = await a.fetchone(
                `SELECT locked_by FROM ${MIGRATION_LOCK_TABLE} WHERE id = 1`
              );
              helperOwner = String(row?.locked_by ?? "");
              await a.execute("CREATE TABLE o2 (id TEXT PRIMARY KEY)");
            },
            async down() {}
          }
        ],
        { lockOwnerPrefix: "helper-migrate-lock", lockOwnerPid: 4242 }
      ).migrate();

      expect(defaultOwner).toMatch(/^ts-runner:[0-9]+:[0-9a-f]{16}:/);
      expect(defaultOwner.startsWith("helper-migrate-lock:")).toBe(false);
      expect(helperOwner).toMatch(/^helper-migrate-lock:4242:[0-9a-f]{16}:/);

      expect(
        () =>
          new MigrationRunner(adapter, [], { lockOwnerPrefix: "bad:prefix" })
      ).toThrow(LockError);
      expect(
        () =>
          new MigrationRunner(adapter, [], { lockOwnerPrefix: "ts-runner" })
      ).toThrow(LockError);
    } finally {
      fmtDb.close();
    }

    // 2. Lease renewal across a chain exceeding lockStaleMs prevents takeover.
    const renewDb = new DatabaseSync(":memory:");
    try {
      const adapter = new SQLiteMigrationAdapter(renewDb);
      const timestamps: string[] = [];
      const slowChain: MigrationDef[] = [1, 2, 3, 4].map((idx) => ({
        version: `00${idx}`,
        name: `step_${idx}`,
        createsTables: [`s${idx}`],
        modifiesTables: [],
        async up(a) {
          await new Promise((resolve) => setTimeout(resolve, 35));
          const row = await a.fetchone(
            `SELECT locked_at FROM ${MIGRATION_LOCK_TABLE} WHERE id = 1`
          );
          timestamps.push(String(row?.locked_at ?? ""));
          await a.execute(`CREATE TABLE s${idx} (id TEXT PRIMARY KEY)`);
        },
        async down() {}
      }));

      const runnerA = new MigrationRunner(adapter, slowChain, {
        lockStaleMs: 80
      });
      expect(await runnerA.migrate()).toEqual(["001", "002", "003", "004"]);
      expect(new Set(timestamps).size).toBe(4);
      // Total runtime (> 140ms) exceeded lockStaleMs (80ms) while every step renewed locked_at.
      for (let i = 1; i < timestamps.length; i++) {
        expect(new Date(timestamps[i]!).getTime()).toBeGreaterThan(
          new Date(timestamps[i - 1]!).getTime()
        );
      }
    } finally {
      renewDb.close();
    }

    // 3. If another owner takes over the lock row between migrations, the next
    //    migration verifies ownership inside its transaction BEFORE running up(),
    //    aborts with LockError, and releaseLock() leaves the new owner intact.
    const hijackDb = new DatabaseSync(":memory:");
    try {
      const adapter = new SQLiteMigrationAdapter(hijackDb);
      let mig2Ran = false;
      const origCommit = adapter.commit.bind(adapter);
      let commitsAfterFirst = 0;
      vi.spyOn(adapter, "commit").mockImplementation(async () => {
        await origCommit();
        commitsAfterFirst += 1;
        // Commit #1 = createTrackingTables, #2 = acquireLock, #3 = migration 001.
        if (commitsAfterFirst === 3) {
          hijackDb
            .prepare(
              `UPDATE ${MIGRATION_LOCK_TABLE}
               SET locked_at = ?, locked_by = 'ts-runner:9999:abcdef0123456789:other'
               WHERE id = 1`
            )
            .run(new Date().toISOString());
        }
      });

      const chain: MigrationDef[] = [
        {
          version: "001",
          name: "first_ok",
          createsTables: ["t1"],
          modifiesTables: [],
          async up(a) {
            await a.execute("CREATE TABLE t1 (id TEXT PRIMARY KEY)");
          },
          async down() {}
        },
        {
          version: "002",
          name: "must_not_run_after_lock_loss",
          createsTables: ["t2"],
          modifiesTables: [],
          async up(a) {
            mig2Ran = true;
            await a.execute("CREATE TABLE t2 (id TEXT PRIMARY KEY)");
          },
          async down() {}
        }
      ];

      const runner = new MigrationRunner(adapter, chain, {
        lockOwnerPrefix: "helper-migrate-lock",
        lockOwnerPid: 111
      });
      await expect(runner.migrate()).rejects.toThrow(LockError);
      expect(mig2Ran).toBe(false);
      expect(await adapter.tableExists("t1")).toBe(true);
      expect(await adapter.tableExists("t2")).toBe(false);
      expect(
        hijackDb.prepare(`SELECT version FROM ${MIGRATION_TRACKING_TABLE}`).all()
      ).toEqual([{ version: "001" }]);

      // releaseLock() MUST leave the new owner's lock intact!
      const lockRow = hijackDb
        .prepare(
          `SELECT locked_at, locked_by FROM ${MIGRATION_LOCK_TABLE} WHERE id = 1`
        )
        .get() as { locked_at: string | null; locked_by: string | null };
      expect(lockRow.locked_at).not.toBeNull();
      expect(lockRow.locked_by).toBe("ts-runner:9999:abcdef0123456789:other");

      // A contending runner cannot steal the active non-stale lock.
      const contender = new MigrationRunner(adapter, chain, {
        lockTimeoutMs: 60
      });
      await expect(contender.migrate()).rejects.toThrow(LockError);
    } finally {
      hijackDb.close();
    }

    // 4. Ownership loss before repairBaselinedAlterMigrations() also aborts
    //    before running repair up() and preserves baselined=1 and the new lock owner.
    const repairHijackDb = new DatabaseSync(":memory:");
    try {
      const adapter = new SQLiteMigrationAdapter(repairHijackDb);
      let repairRan = false;
      const chain: MigrationDef[] = [
        {
          version: "001",
          name: "create_items",
          createsTables: ["r_items"],
          modifiesTables: [],
          async up(a) {
            await a.execute("CREATE TABLE IF NOT EXISTS r_items (id TEXT PRIMARY KEY)");
          },
          async down() {}
        },
        {
          version: "002",
          name: "alter_items",
          createsTables: [],
          modifiesTables: ["r_items"],
          async up(a) {
            repairRan = true;
            await a.execute("ALTER TABLE r_items ADD COLUMN note TEXT");
          },
          async down() {}
        }
      ];
      await new MigrationRunner(adapter, chain).migrate({ target: "001" });
      await adapter.execute(
        `INSERT INTO ${MIGRATION_TRACKING_TABLE}
         (version, name, checksum, applied_at, execution_time_ms, baselined)
         VALUES ('002', 'alter_items', 'legacy', '2026-01-01', 0, 1)`
      );

      const origCommit = adapter.commit.bind(adapter);
      let committedLock = false;
      vi.spyOn(adapter, "commit").mockImplementation(async () => {
        await origCommit();
        if (!committedLock) {
          committedLock = true;
          repairHijackDb
            .prepare(
              `UPDATE ${MIGRATION_LOCK_TABLE}
               SET locked_at = ?, locked_by = 'ts-runner:8888:fedcba9876543210:other'
               WHERE id = 1`
            )
            .run(new Date().toISOString());
        }
      });

      await expect(new MigrationRunner(adapter, chain).migrate()).rejects.toThrow(
        LockError
      );
      expect(repairRan).toBe(false);
      expect(await adapter.columnExists("r_items", "note")).toBe(false);
      expect(
        repairHijackDb
          .prepare(
            `SELECT baselined FROM ${MIGRATION_TRACKING_TABLE} WHERE version = '002'`
          )
          .get()
      ).toEqual({ baselined: 1 });
      expect(
        repairHijackDb
          .prepare(`SELECT locked_by FROM ${MIGRATION_LOCK_TABLE} WHERE id = 1`)
          .get()
      ).toEqual({ locked_by: "ts-runner:8888:fedcba9876543210:other" });
    } finally {
      repairHijackDb.close();
    }
  });

  it("evaluates the read-only fast path inside a single consistent snapshot (ASTRA-R3-OTH-6)", async () => {
    const db = new DatabaseSync(":memory:");
    try {
      const adapter = new SQLiteMigrationAdapter(db);
      const runner = new MigrationRunner(adapter, testMigrations);
      await runner.migrate();

      let snapshotActiveDuringRead = false;
      const fetchallSpy = vi.spyOn(adapter, "fetchall").mockImplementation(
        async (sql, params) => {
          snapshotActiveDuringRead = db.isTransaction;
          return SQLiteMigrationAdapter.prototype.fetchall.call(
            adapter,
            sql,
            params
          );
        }
      );

      const applied = await runner.migrate();
      expect(applied).toEqual([]);
      expect(fetchallSpy).toHaveBeenCalledTimes(1);
      expect(snapshotActiveDuringRead).toBe(true);
      expect(db.isTransaction).toBe(false);
    } finally {
      db.close();
    }
  });

  it("snapshots migration implementations with their checksums on the same runner and honors dryRun validateChecksums (ASTRA-R3-OTH-9, ASTRA-R4-OTH-6)", async () => {
    const db = new DatabaseSync(":memory:");
    try {
      let ranVersion = "";
      const mutableDef: MigrationDef = {
        version: "001",
        name: "mutable_mig",
        createsTables: ["m_items"],
        modifiesTables: [],
        async up(a) {
          ranVersion = "v1";
          await a.execute("CREATE TABLE IF NOT EXISTS m_items (id TEXT PRIMARY KEY)");
        },
        async down(a) {
          await a.execute("DROP TABLE IF EXISTS m_items");
        }
      };

      const adapter = new SQLiteMigrationAdapter(db);
      const sameRunner = new MigrationRunner(adapter, [mutableDef]);

      // 1. Discover first, then mutate def.up BEFORE migrating on the SAME runner.
      //    The previously returned Migration keeps its own consistent snapshot,
      //    while sameRunner.migrate() snapshots the new up AND records its matching checksum.
      const beforeMutation = sameRunner.discoverMigrations();
      const oldChecksum = beforeMutation[0]!.checksum;

      mutableDef.up = async (a) => {
        ranVersion = "v2";
        await a.execute(
          "CREATE TABLE IF NOT EXISTS m_items (id TEXT PRIMARY KEY, extra TEXT)"
        );
      };

      // The already-returned snapshot never disagrees with its own up function.
      expect(beforeMutation[0]!.checksum).toBe(oldChecksum);

      expect(await sameRunner.migrate()).toEqual(["001"]);
      expect(ranVersion).toBe("v2");
      expect(await adapter.columnExists("m_items", "extra")).toBe(true);
      expect(await sameRunner.validateChecksums()).toEqual([]);

      const recorded = db
        .prepare(
          `SELECT checksum FROM ${MIGRATION_TRACKING_TABLE} WHERE version = '001'`
        )
        .get() as { checksum: string };
      expect(recorded.checksum).not.toBe(oldChecksum);
      expect(recorded.checksum).toBe(sameRunner.discoverMigrations()[0]!.checksum);

      // 2. Mutate def.up AGAIN on the SAME runner after migration 001 is applied.
      mutableDef.up = async (a) => {
        ranVersion = "v3";
        await a.execute(
          "CREATE TABLE IF NOT EXISTS m_items (id TEXT PRIMARY KEY, extra TEXT, third TEXT)"
        );
      };

      expect(await sameRunner.validateChecksums()).toEqual(["001"]);

      // Fast path (0 pending) MUST honor explicit validateChecksums: true.
      await expect(
        sameRunner.migrate({ validateChecksums: true })
      ).rejects.toThrow(ChecksumError);

      // Dry-run path (0 pending) MUST ALSO honor explicit validateChecksums: true!
      await expect(
        sameRunner.migrate({ dryRun: true, validateChecksums: true })
      ).rejects.toThrow(ChecksumError);

      // Slow path & dry-run path (with pending migration) MUST BOTH honor validateChecksums: true.
      const withPending: MigrationDef[] = [
        mutableDef,
        {
          version: "002",
          name: "second_mig",
          createsTables: ["m_other"],
          modifiesTables: [],
          async up(a) {
            await a.execute("CREATE TABLE m_other (id TEXT PRIMARY KEY)");
          },
          async down(a) {
            await a.execute("DROP TABLE IF EXISTS m_other");
          }
        }
      ];
      const pendingRunner = new MigrationRunner(adapter, withPending);
      await expect(
        pendingRunner.migrate({ dryRun: true, validateChecksums: true })
      ).rejects.toThrow(ChecksumError);
      await expect(
        pendingRunner.migrate({ validateChecksums: true })
      ).rejects.toThrow(ChecksumError);
      expect(await adapter.tableExists("m_other")).toBe(false);

      // Mutating createsTables metadata on the same runner also invalidates cached snapshot.
      const mutableMeta: MigrationDef = {
        version: "001",
        name: "meta_mig",
        createsTables: ["meta_t"],
        modifiesTables: [],
        async up(a) {
          await a.execute("CREATE TABLE IF NOT EXISTS meta_t (id TEXT PRIMARY KEY)");
        },
        async down(a) {
          await a.execute("DROP TABLE IF EXISTS meta_t");
        }
      };
      const metaDb = new DatabaseSync(":memory:");
      try {
        const metaAdapter = new SQLiteMigrationAdapter(metaDb);
        const metaRunner = new MigrationRunner(metaAdapter, [mutableMeta]);
        await metaRunner.migrate();
        mutableMeta.createsTables.push("extra_t");
        expect(await metaRunner.validateChecksums()).toEqual(["001"]);
        await expect(
          metaRunner.migrate({ dryRun: true, validateChecksums: true })
        ).rejects.toThrow(ChecksumError);
      } finally {
        metaDb.close();
      }
    } finally {
      db.close();
    }
  });
});
