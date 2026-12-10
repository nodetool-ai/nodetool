import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import { createSqliteRepository } from "../src/index.js";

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
        content_hash: null
      });
      const native = new DatabaseSync(path);
      expect(native.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all()).toEqual([
        { name: "_nodetool_core_migrations" }, { name: "nodetool_assets" }, { name: "nodetool_jobs" }, { name: "nodetool_secrets" }, { name: "nodetool_workflows" }
      ]);
      expect(native.prepare("SELECT COUNT(*) AS count FROM _nodetool_core_migrations").get()).toEqual({ count: 10 });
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
});
