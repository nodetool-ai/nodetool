import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import { createSqliteRepository } from "../src/index.js";
import { migrateSqliteCore } from "../src/migrations.js";

describe("SQLite repository", () => {
  it("preserves unavailable node documents across restart in the legacy workflow table", async () => {
    const directory = mkdtempSync(join(tmpdir(), "lean-db-"));
    const path = join(directory, "db.sqlite");
    const graph = { nodes: [{ id: "node", type: "optional.Unavailable", properties: { nested: [false, 0, { untouched: true }] } }], edges: [], links: [{ arbitrary: "lineage" }] };
    let repository = createSqliteRepository(path);
    try {
      const created = await repository.put("workflows", "alice", { name: "saved", graph });
      expect(created.id).toMatch(/^[0-9a-f]{32}$/);
      repository.close();
      const legacy = new DatabaseSync(path);
      const row = legacy.prepare("SELECT graph FROM nodetool_workflows WHERE id = ?").get(created.id);
      expect(row).toEqual({ graph: JSON.stringify(graph) });
      legacy.prepare("UPDATE nodetool_workflows SET name = ? WHERE id = ?").run("legacy edit", created.id);
      legacy.close();
      repository = createSqliteRepository(path);
      expect(await repository.get("workflows", "alice", created.id.slice(0, 12))).toMatchObject({ id: created.id, name: "legacy edit", graph });
      expect(await repository.get("workflows", "bob", created.id)).toBeNull();
      expect(await repository.delete("workflows", "bob", created.id)).toBe(false);
      await expect(repository.put("workflows", "bob", { id: created.id, graph: { nodes: [], edges: [] } })).rejects.toThrow("already owned");
      expect(await repository.get("workflows", "alice", created.id)).toMatchObject({ graph, file_path: null, file_hash: null, file_error: null, last_writer_instance: null, schema_version: 1 });
      const filed = await repository.put("workflows", "alice", { name: "on disk", graph, project_id: "film", file_path: "Workflows/on disk.workflow.json", file_hash: "b".repeat(64) });
      expect(await repository.get("workflows", "alice", filed.id)).toMatchObject({ file_path: "Workflows/on disk.workflow.json", file_hash: "b".repeat(64) });
    } finally {
      repository.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("accepts only exact unique twelve-character resource prefixes in the owner scope", async () => {
    const repository = createSqliteRepository(":memory:");
    try {
      const first = "abcdef12345600000000000000000000";
      const second = "abcdef12345611111111111111111111";
      await repository.put("workflows", "alice", { id: first, graph: { nodes: [], edges: [] } });
      await repository.put("workflows", "bob", { id: second, graph: { nodes: [], edges: [] } });
      expect(await repository.get("workflows", "alice", first.slice(0, 12))).toMatchObject({ id: first });
      expect(await repository.get("workflows", "alice", first.slice(0, 11))).toBeNull();
      await repository.put("workflows", "alice", { id: "abcdef12345622222222222222222222", graph: { nodes: [], edges: [] } });
      await expect(repository.get("workflows", "alice", first.slice(0, 12))).rejects.toMatchObject({ code: "AMBIGUOUS_RESOURCE_ID" });
      expect(await repository.get("workflows", "alice", first)).toMatchObject({ id: first });
      await repository.put("workflows", "alice", { id: "personal:alice", graph: { nodes: [], edges: [] } });
      expect(await repository.get("workflows", "alice", "personal:alice")).toMatchObject({ id: "personal:alice" });
    } finally { repository.close(); }
  });

  it("upgrades historical execution tables without creating optional feature tables", async () => {
    const directory = mkdtempSync(join(tmpdir(), "lean-legacy-db-"));
    const path = join(directory, "db.sqlite");
    const legacy = new DatabaseSync(path);
    legacy.exec(`CREATE TABLE nodetool_assets (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, metadata TEXT, created_at TEXT NOT NULL);
      INSERT INTO nodetool_assets VALUES ('legacy-asset', 'alice', '{"sketchDocumentId":"legacy-sketch"}', 'historical-time');`);
    legacy.close();
    const repository = createSqliteRepository(path);
    try {
      expect(await repository.get("assets", "alice", "legacy-asset")).toMatchObject({
        metadata: { sketchDocumentId: "legacy-sketch" }, sketch_document_id: "legacy-sketch", updated_at: "historical-time", project_id: "default", favorite: false, workspace_path: null,
        content_hash: null, revision: 0
      });
      const native = new DatabaseSync(path);
      expect(native.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all()).toEqual([
        { name: "_nodetool_core_migrations" }, { name: "nodetool_assets" }, { name: "nodetool_jobs" }, { name: "nodetool_secrets" }, { name: "nodetool_workflows" }
      ]);
      expect(native.prepare("SELECT COUNT(*) AS count FROM _nodetool_core_migrations").get()).toEqual({ count: 12 });
      native.close();
    } finally { repository.close(); rmSync(directory, { recursive: true, force: true }); }
  });

  it("rolls back historical repairs when an existing identity constraint is invalid", () => {
    const directory = mkdtempSync(join(tmpdir(), "lean-invalid-db-"));
    const path = join(directory, "db.sqlite");
    const legacy = new DatabaseSync(path);
    legacy.exec(`CREATE TABLE nodetool_secrets (id TEXT PRIMARY KEY, user_id TEXT, key TEXT, encrypted_value TEXT);
      INSERT INTO nodetool_secrets VALUES ('first', 'alice', 'DUPLICATE', 'first-ciphertext');
      INSERT INTO nodetool_secrets VALUES ('second', 'alice', 'DUPLICATE', 'second-ciphertext');`);
    legacy.close();
    try {
      expect(() => createSqliteRepository(path)).toThrow("migration failed");
      const inspect = new DatabaseSync(path);
      try {
        expect(inspect.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()).toEqual([{ name: "nodetool_secrets" }]);
        expect(inspect.prepare("SELECT encrypted_value FROM nodetool_secrets ORDER BY id").all()).toEqual([{ encrypted_value: "first-ciphertext" }, { encrypted_value: "second-ciphertext" }]);
      } finally { inspect.close(); }
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });

  it("round trips binary asset metadata, encrypted secrets, and job state", async () => {
    const repository = createSqliteRepository(":memory:");
    try {
      const asset = await repository.put("assets", "alice", { name: "binary.bin", content_type: "application/octet-stream", size: 4, metadata: { decoder: null } });
      expect(await repository.get("assets", "alice", asset.id)).toMatchObject({ size: 4, metadata: { decoder: null }, workspace_path: null, content_hash: null });
      const file = await repository.put("assets", "alice", { name: "fox in snow", project_id: "film", workspace_path: "Generated/fox-in-snow.png", content_hash: "a".repeat(64) });
      expect(await repository.get("assets", "alice", file.id)).toMatchObject({ project_id: "film", workspace_path: "Generated/fox-in-snow.png", content_hash: "a".repeat(64) });
      const secret = await repository.put("secrets", "alice", { key: "OPENAI_API_KEY", encrypted_value: "encrypted-ciphertext" });
      expect(await repository.get("secrets", "bob", secret.id)).toBeNull();
      const job = await repository.put("jobs", "alice", { workflow_id: "workflow", status: "running" });
      expect(await repository.put("jobs", "alice", { id: job.id, status: "cancelled" })).toMatchObject({ workflow_id: "workflow", status: "cancelled" });
    } finally { repository.close(); }
  });

  it("invokes beforeDriverOp immediately before INSERT/DELETE after get() awaits in put() and delete() (A1R6-8)", async () => {
    const directory = mkdtempSync(join(tmpdir(), "lean-guard-db-"));
    const path = join(directory, "db.sqlite");
    let failOnCall = Number.POSITIVE_INFINITY;
    let callCount = 0;
    const repository = createSqliteRepository(path, {
      beforeDriverOp: () => {
        callCount += 1;
        if (callCount >= failOnCall) {
          throw new Error("Writer lock lost before driver statement");
        }
      }
    });
    try {
      const created = await repository.put("secrets", "alice", {
        key: "API_KEY",
        description: "initial",
        encrypted_value: "v1"
      });

      // Simulate lock loss right after `get()` inside `put(existingId)`:
      // call 1 = get() SELECT, call 2 = INSERT/UPDATE (must abort BEFORE writing!)
      callCount = 0;
      failOnCall = 2;
      await expect(
        repository.put("secrets", "alice", {
          id: created.id,
          key: "API_KEY",
          description: "mutated",
          encrypted_value: "v2"
        })
      ).rejects.toThrow(/Writer lock lost before driver statement/);

      // Verify the row was NOT modified on disk
      failOnCall = Number.POSITIVE_INFINITY;
      expect(await repository.get("secrets", "alice", created.id)).toMatchObject({
        description: "initial",
        encrypted_value: "v1"
      });

      // Simulate lock loss right after `get()` inside `delete(existingId)`:
      // call 1 = get() SELECT, call 2 = DELETE (must abort BEFORE deleting!)
      callCount = 0;
      failOnCall = 2;
      await expect(
        repository.delete("secrets", "alice", created.id)
      ).rejects.toThrow(/Writer lock lost before driver statement/);

      // Verify the row is STILL intact on disk
      failOnCall = Number.POSITIVE_INFINITY;
      expect(await repository.get("secrets", "alice", created.id)).toMatchObject({
        id: created.id,
        encrypted_value: "v1"
      });
    } finally {
      repository.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("executes SQLite driver statements synchronously after beforeDriverOp with zero intervening microtasks for list, get, put, and delete (A1R7-11)", async () => {
    const events: string[] = [];
    let tracing = false;

    const origPrepare = DatabaseSync.prototype.prepare;
    const prepareSpy = vi.spyOn(DatabaseSync.prototype, "prepare").mockImplementation(function (
      this: DatabaseSync,
      source: string
    ) {
      const stmt = origPrepare.call(this, source);
      if (!tracing) {
        return stmt;
      }
      const origAll = stmt.all.bind(stmt);
      const origRun = stmt.run.bind(stmt);
      const origGet = stmt.get.bind(stmt);
      stmt.all = ((...args: SQLInputValue[]) => {
        events.push("sql:all");
        return origAll(...args);
      }) as typeof stmt.all;
      stmt.run = ((...args: SQLInputValue[]) => {
        events.push("sql:run");
        return origRun(...args);
      }) as typeof stmt.run;
      stmt.get = ((...args: SQLInputValue[]) => {
        events.push("sql:get");
        return origGet(...args);
      }) as typeof stmt.get;
      return stmt;
    });

    const repository = createSqliteRepository(":memory:", {
      beforeDriverOp: () => {
        if (!tracing) return;
        events.push("guard");
        queueMicrotask(() => {
          events.push("microtask");
        });
      }
    });

    const assertNoMicrotaskBetweenGuardAndSql = (opEvents: string[]) => {
      let guardCount = 0;
      for (let i = 0; i < opEvents.length; i += 1) {
        if (opEvents[i] === "guard") {
          guardCount += 1;
          expect(opEvents[i + 1]).toMatch(/^sql:(all|run|get)$/);
        }
      }
      expect(guardCount).toBeGreaterThan(0);
    };

    try {
      tracing = true;

      // 1. put() (create)
      events.length = 0;
      const created = await repository.put("secrets", "alice", {
        key: "TRACE_KEY",
        encrypted_value: "v1"
      });
      await Promise.resolve();
      assertNoMicrotaskBetweenGuardAndSql(events);
      expect(events.filter((e) => e.startsWith("sql:"))).toEqual(["sql:run", "sql:all"]);

      // 2. list()
      events.length = 0;
      const listed = await repository.list("secrets", "alice");
      await Promise.resolve();
      expect(listed).toHaveLength(1);
      assertNoMicrotaskBetweenGuardAndSql(events);
      expect(events).toEqual(["guard", "sql:all", "microtask"]);

      // 3. get() (full id)
      events.length = 0;
      const fetched = await repository.get("secrets", "alice", created.id);
      await Promise.resolve();
      expect(fetched?.id).toBe(created.id);
      assertNoMicrotaskBetweenGuardAndSql(events);
      expect(events).toEqual(["guard", "sql:all", "microtask"]);

      // 4. delete()
      events.length = 0;
      const deleted = await repository.delete("secrets", "alice", created.id);
      await Promise.resolve();
      expect(deleted).toBe(true);
      assertNoMicrotaskBetweenGuardAndSql(events);
      expect(events.filter((e) => e.startsWith("sql:"))).toEqual(["sql:all", "sql:run"]);
    } finally {
      tracing = false;
      prepareSpy.mockRestore();
      repository.close();
    }
  });

  it("filters 12-char prefix lookups to exact or lowercase 32-hex matches without LIMIT 2 collisions", async () => {
    const repository = createSqliteRepository(":memory:");
    try {
      const prefix = "abcdef123456";
      const validFirst = `${prefix}00000000000000000000`;
      const validSecond = `${prefix}11111111111111111111`;

      // Uppercase and non-32-hex IDs sort ahead of lowercase 32-hex IDs under LIKE.
      await repository.put("workflows", "alice", { id: "ABCDEF12345600000000000000000000", graph: { nodes: [], edges: [] } });
      await repository.put("workflows", "alice", { id: `${prefix}-custom-a`, graph: { nodes: [], edges: [] } });
      await repository.put("workflows", "alice", { id: `${prefix}-custom-b`, graph: { nodes: [], edges: [] } });
      await repository.put("workflows", "alice", { id: validFirst, graph: { nodes: [], edges: [] } });

      // Must not return false null when two non-matching LIKE rows sort ahead of the sole valid match.
      expect(await repository.get("workflows", "alice", prefix)).toMatchObject({ id: validFirst });

      // Adding a second valid 32-hex match must trigger AMBIGUOUS_RESOURCE_ID instead of being hidden by non-hex rows.
      await repository.put("workflows", "alice", { id: validSecond, graph: { nodes: [], edges: [] } });
      await expect(repository.get("workflows", "alice", prefix)).rejects.toMatchObject({ code: "AMBIGUOUS_RESOURCE_ID" });

      // An exact 12-char legacy ID stored after >= 2 valid 32-hex matches must still resolve to the exact row.
      const directory = mkdtempSync(join(tmpdir(), "lean-prefix-db-"));
      const dbPath = join(directory, "db.sqlite");
      const exactRepo = createSqliteRepository(dbPath);
      try {
        await exactRepo.put("workflows", "alice", { id: validFirst, graph: { nodes: [], edges: [] } });
        await exactRepo.put("workflows", "alice", { id: validSecond, graph: { nodes: [], edges: [] } });
        const raw = new DatabaseSync(dbPath);
        try {
          const now = new Date().toISOString();
          raw
            .prepare("INSERT INTO nodetool_workflows (id, user_id, graph, created_at, updated_at) VALUES (?, ?, ?, ?, ?)")
            .run(prefix, "alice", JSON.stringify({ nodes: [], edges: [] }), now, now);
        } finally {
          raw.close();
        }
        expect(await exactRepo.get("workflows", "alice", prefix)).toMatchObject({ id: prefix });
      } finally {
        exactRepo.close();
        rmSync(directory, { recursive: true, force: true });
      }

      // 32-char IDs with non-hex or uppercase characters must not match a 12-char prefix.
      await repository.put("workflows", "bob", { id: "123456abcdefgggggggggggggggggggg", graph: { nodes: [], edges: [] } });
      await repository.put("workflows", "bob", { id: "123456abcdef0000000000000000000G", graph: { nodes: [], edges: [] } });
      expect(await repository.get("workflows", "bob", "123456abcdef")).toBeNull();
    } finally {
      repository.close();
    }
  });

  it("sets busy_timeout before journal_mode = WAL and closes the handle if initialization PRAGMAs fail", () => {
    const executed: string[] = [];
    const origExec = DatabaseSync.prototype.exec;
    const execSpy = vi.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (
      this: DatabaseSync,
      source: string
    ) {
      executed.push(source);
      return origExec.call(this, source);
    });
    try {
      const repository = createSqliteRepository(":memory:");
      repository.close();
      const busyIndex = executed.indexOf("PRAGMA busy_timeout = 5000");
      const walIndex = executed.indexOf("PRAGMA journal_mode = WAL");
      expect(busyIndex).toBeGreaterThanOrEqual(0);
      expect(walIndex).toBeGreaterThan(busyIndex);
    } finally {
      execSpy.mockRestore();
    }

    const origExecForFailure = DatabaseSync.prototype.exec;
    const failExecSpy = vi.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (
      this: DatabaseSync,
      source: string
    ) {
      if (source === "PRAGMA journal_mode = WAL") {
        throw new Error("SQLITE_BUSY");
      }
      return origExecForFailure.call(this, source);
    });
    try {
      expect(() => createSqliteRepository(":memory:")).toThrow("SQLite execution database migration failed");
      const openedClient = failExecSpy.mock.contexts[0] as DatabaseSync | undefined;
      expect(openedClient).toBeDefined();
      expect(openedClient?.isOpen).toBe(false);
    } finally {
      failExecSpy.mockRestore();
    }

    // If beforeDriverOp closes the client before throwing, catch must not fail with a secondary close error.
    const origExecCapture = DatabaseSync.prototype.exec;
    const captureSpy = vi.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (
      this: DatabaseSync,
      source: string
    ) {
      return origExecCapture.call(this, source);
    });
    let guardCalls = 0;
    try {
      expect(() =>
        createSqliteRepository(":memory:", {
          beforeDriverOp: () => {
            guardCalls += 1;
            if (guardCalls === 2) {
              const client = captureSpy.mock.contexts[0] as DatabaseSync | undefined;
              client?.close();
              throw new Error("Lock lost during init");
            }
          }
        })
      ).toThrow("SQLite execution database migration failed");
    } finally {
      captureSpy.mockRestore();
    }
  });

  it("runs migrateSqliteCore inside a BEGIN IMMEDIATE transaction", () => {
    const executed: string[] = [];
    const sqlite = new DatabaseSync(":memory:");
    const origExec = sqlite.exec.bind(sqlite);
    const execSpy = vi.spyOn(sqlite, "exec").mockImplementation((source: string) => {
      executed.push(source);
      return origExec(source);
    });
    try {
      migrateSqliteCore(sqlite);
      expect(executed).toContain("BEGIN IMMEDIATE");
      expect(executed).not.toContain("BEGIN DEFERRED");
    } finally {
      execSpy.mockRestore();
      sqlite.close();
    }
  });

  it("serializes concurrent put() updates without lost fields and returns true only once on concurrent delete()", async () => {
    const repository = createSqliteRepository(":memory:");
    try {
      const created = await repository.put("workflows", "alice", {
        name: "initial",
        description: "initial-desc",
        graph: { nodes: [], edges: [] }
      });

      await Promise.all([
        repository.put("workflows", "alice", { id: created.id, name: "renamed" }),
        repository.put("workflows", "alice", { id: created.id, description: "updated-desc" })
      ]);

      expect(await repository.get("workflows", "alice", created.id)).toMatchObject({
        id: created.id,
        name: "renamed",
        description: "updated-desc"
      });

      const deleteResults = await Promise.all([
        repository.delete("workflows", "alice", created.id),
        repository.delete("workflows", "alice", created.id)
      ]);
      expect(deleteResults).toEqual([true, false]);

      // Verify delete() checks result.changes rather than unconditionally returning true.
      const recreated = await repository.put("workflows", "alice", {
        name: "changes-check",
        graph: { nodes: [], edges: [] }
      });
      const origPrepare = DatabaseSync.prototype.prepare;
      const prepareSpy = vi.spyOn(DatabaseSync.prototype, "prepare").mockImplementation(function (
        this: DatabaseSync,
        source: string
      ) {
        const stmt = origPrepare.call(this, source);
        if (/^delete\s+from\b/i.test(source.trim())) {
          stmt.run = (() => ({ changes: 0, lastInsertRowid: 0 })) as typeof stmt.run;
        }
        return stmt;
      });
      try {
        expect(await repository.delete("workflows", "alice", recreated.id)).toBe(false);
      } finally {
        prepareSpy.mockRestore();
      }
    } finally {
      repository.close();
    }
  });

  it("ignores undefined properties and generates a 32-hex id when document.id is empty", async () => {
    const repository = createSqliteRepository(":memory:");
    try {
      const created = await repository.put("workflows", "alice", {
        id: "",
        name: "empty-id",
        description: "kept-description",
        file_error: "initial-error",
        project_id: undefined,
        schema_version: undefined,
        graph: { nodes: [], edges: [] }
      });
      expect(created.id).toMatch(/^[0-9a-f]{32}$/);
      expect(created).toMatchObject({
        name: "empty-id",
        description: "kept-description",
        file_error: "initial-error",
        project_id: "default",
        schema_version: 1
      });

      const second = await repository.put("workflows", "alice", {
        id: "",
        name: "second-empty-id",
        graph: { nodes: [], edges: [] }
      });
      expect(second.id).toMatch(/^[0-9a-f]{32}$/);
      expect(second.id).not.toBe(created.id);

      // Undefined fields on update must preserve existing values; explicit null must clear nullable columns.
      const updated = await repository.put("workflows", "alice", {
        id: created.id,
        name: "renamed",
        description: undefined,
        file_error: undefined
      });
      expect(updated).toMatchObject({
        id: created.id,
        name: "renamed",
        description: "kept-description",
        file_error: "initial-error"
      });

      const cleared = await repository.put("workflows", "alice", {
        id: created.id,
        file_error: null
      });
      expect(cleared).toMatchObject({
        id: created.id,
        name: "renamed",
        description: "kept-description",
        file_error: null
      });
    } finally {
      repository.close();
    }
  });
});
