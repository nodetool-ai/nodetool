import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { describe, expect, it, vi } from "vitest";
import { createPostgresRepositoryFromDatabase } from "../src/index.js";

describe("PostgreSQL repository on the real embedded PostgreSQL engine", () => {
  it("persists unavailable nodes, respects owner scopes, and supports encrypted secrets and integer booleans", async () => {
    const directory = mkdtempSync(join(tmpdir(), "lean-pg-"));
    let engine = new PGlite(directory);
    let repository = await createPostgresRepositoryFromDatabase(drizzle(engine), () => engine.close());
    const graph = { nodes: [{ id: "node", type: "optional.Missing", properties: { preserve: [false, 0] } }], edges: [] };
    try {
      const workflow = await repository.put("workflows", "alice", { graph, name: "stored", receive_clipboard: false });
      expect(workflow.id).toMatch(/^[0-9a-f]{32}$/);
      await repository.close();
      engine = new PGlite(directory);
      repository = await createPostgresRepositoryFromDatabase(drizzle(engine), () => engine.close());
      expect(await repository.get("workflows", "alice", workflow.id.slice(0, 12))).toMatchObject({ id: workflow.id, graph, receive_clipboard: false });
      expect(await repository.get("workflows", "bob", workflow.id)).toBeNull();
      await expect(repository.put("workflows", "bob", { id: workflow.id, graph: { nodes: [], edges: [] } })).rejects.toThrow("already owned");
      expect(await repository.delete("workflows", "bob", workflow.id)).toBe(false);
      expect(await repository.get("workflows", "alice", workflow.id)).toMatchObject({ graph, file_path: null, file_hash: null, file_error: null, last_writer_instance: null, schema_version: 1 });
      const filed = await repository.put("workflows", "alice", { name: "on disk", graph, project_id: "film", file_path: "Workflows/on disk.workflow.json", file_hash: "b".repeat(64) });
      expect(await repository.get("workflows", "alice", filed.id)).toMatchObject({ file_path: "Workflows/on disk.workflow.json", file_hash: "b".repeat(64) });
      const asset = await repository.put("assets", "alice", { name: "binary", metadata: { binary: true }, favorite: true });
      expect(await repository.get("assets", "alice", asset.id)).toMatchObject({ metadata: { binary: true }, favorite: true, workspace_path: null, content_hash: null });
      const file = await repository.put("assets", "alice", { name: "fox in snow", project_id: "film", workspace_path: "Generated/fox-in-snow.png", content_hash: "a".repeat(64) });
      expect(await repository.get("assets", "alice", file.id)).toMatchObject({ project_id: "film", workspace_path: "Generated/fox-in-snow.png", content_hash: "a".repeat(64) });
      const secret = await repository.put("secrets", "alice", { key: "OPENAI_API_KEY", encrypted_value: "ciphertext" });
      expect(await repository.get("secrets", "bob", secret.id)).toBeNull();
      const job = await repository.put("jobs", "alice", { workflow_id: workflow.id, status: "running" });
      expect(await repository.put("jobs", "alice", { id: job.id, status: "cancelled" })).toMatchObject({ workflow_id: workflow.id, status: "cancelled" });
    } finally { await repository.close(); rmSync(directory, { recursive: true, force: true }); }
  }, 30_000);

  it("repairs historical tables and rejects ambiguous compact IDs", async () => {
    const engine = new PGlite();
    await engine.exec(`CREATE TABLE nodetool_assets (id TEXT PRIMARY KEY, user_id TEXT, metadata TEXT, created_at TEXT);
      INSERT INTO nodetool_assets VALUES ('legacy', 'alice', '{"sketchDocumentId":"sketch"}', 'created');`);
    const repository = await createPostgresRepositoryFromDatabase(drizzle(engine), () => engine.close());
    try {
      expect(await repository.get("assets", "alice", "legacy")).toMatchObject({ updated_at: "created", sketch_document_id: "sketch", favorite: false, project_id: "default", workspace_path: null, content_hash: null });
      for (const id of ["abcdef12345600000000000000000000", "abcdef12345611111111111111111111"]) {
        await repository.put("workflows", "alice", { id, graph: { nodes: [], edges: [] } });
      }
      await expect(repository.get("workflows", "alice", "abcdef123456")).rejects.toMatchObject({ code: "AMBIGUOUS_RESOURCE_ID" });
      const tables = await engine.query<{ table_name: string }>("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name");
      expect(tables.rows.map(row => row.table_name)).toEqual(["_nodetool_core_migrations", "nodetool_assets", "nodetool_jobs", "nodetool_secrets", "nodetool_workflows"]);
    } finally { await repository.close(); }
  }, 30_000);
  it("backfills job trace provenance only from the same owner", async () => {
    const engine = new PGlite();
    await engine.exec(`CREATE TABLE nodetool_jobs (id TEXT PRIMARY KEY, user_id TEXT, workflow_id TEXT, created_at TEXT, updated_at TEXT);
      INSERT INTO nodetool_jobs VALUES ('owned-job', 'alice', 'workflow', 'created', 'updated'), ('other-trace-job', 'alice', 'workflow', 'created', 'updated');
      CREATE TABLE nodetool_run_traces (kind TEXT, source_id TEXT, user_id TEXT);
      INSERT INTO nodetool_run_traces VALUES ('workflow', 'owned-job', 'alice'), ('workflow', 'other-trace-job', 'bob');`);
    const repository = await createPostgresRepositoryFromDatabase(drizzle(engine), () => engine.close());
    try {
      expect(await repository.get("jobs", "alice", "owned-job")).toMatchObject({ has_run_trace: 1 });
      expect(await repository.get("jobs", "alice", "other-trace-job")).toMatchObject({ has_run_trace: 0 });
    } finally { await repository.close(); }
  }, 30_000);

  it("prefers exact matches and filters 12-hex prefix lookups to 32-hex IDs", async () => {
    const engine = new PGlite();
    const repository = await createPostgresRepositoryFromDatabase(drizzle(engine), () => engine.close());
    const graph = { nodes: [], edges: [] };
    try {
      // Non-32-hex IDs sharing a 12-hex prefix must not shadow a unique 32-hex ID.
      await repository.put("workflows", "alice", { id: "fedcba654321-draft", name: "draft", graph });
      await repository.put("workflows", "alice", { id: "fedcba654321-final", name: "final", graph });
      await repository.put("workflows", "alice", { id: "fedcba65432100000000000000000000", name: "canonical", graph });
      expect(await repository.get("workflows", "alice", "fedcba654321")).toMatchObject({
        id: "fedcba65432100000000000000000000",
        name: "canonical"
      });

      // Non-32-hex IDs must not mask ambiguity between two 32-hex IDs.
      await repository.put("workflows", "alice", { id: "112233445566-custom", name: "custom", graph });
      await repository.put("workflows", "alice", { id: "11223344556600000000000000000000", name: "first", graph });
      await repository.put("workflows", "alice", { id: "11223344556611111111111111111111", name: "second", graph });
      await expect(repository.get("workflows", "alice", "112233445566")).rejects.toMatchObject({
        code: "AMBIGUOUS_RESOURCE_ID"
      });
      await expect(repository.delete("workflows", "alice", "112233445566")).rejects.toMatchObject({
        code: "AMBIGUOUS_RESOURCE_ID"
      });

      // Exact 12-hex match takes precedence even when two 32-hex IDs precede it in heap order.
      await repository.put("workflows", "alice", { id: "abcdef12345600000000000000000000", name: "hex-a", graph });
      await repository.put("workflows", "alice", { id: "abcdef12345611111111111111111111", name: "hex-b", graph });
      await engine.exec(`INSERT INTO nodetool_workflows (id, user_id, name, graph, created_at, updated_at)
        VALUES ('abcdef123456', 'alice', 'exact', '{"nodes":[],"edges":[]}', 't0', 't0')`);
      expect(await repository.get("workflows", "alice", "abcdef123456")).toMatchObject({
        id: "abcdef123456",
        name: "exact"
      });

      // Non-32-hex IDs alone are never matched by a 12-hex prefix lookup.
      await repository.put("workflows", "alice", { id: "998877665544-only", name: "only", graph });
      expect(await repository.get("workflows", "alice", "998877665544")).toBeNull();
    } finally { await repository.close(); }
  }, 30_000);

  it("skips invalid, empty, and non-object historical asset metadata during baseline migration", async () => {
    const engine = new PGlite();
    await engine.exec(`CREATE TABLE nodetool_assets (id TEXT PRIMARY KEY, user_id TEXT, metadata TEXT, created_at TEXT);
      INSERT INTO nodetool_assets VALUES
        ('valid', 'alice', '{"sketchDocumentId":"sketch-1"}', 't0'),
        ('empty', 'alice', '', 't0'),
        ('malformed', 'alice', '{bad json', 't0'),
        ('array', 'alice', '["sketch-2"]', 't0'),
        ('primitive', 'alice', '123', 't0'),
        ('non-string-field', 'alice', '{"sketchDocumentId":42}', 't0');`);
    const repository = await createPostgresRepositoryFromDatabase(drizzle(engine), () => engine.close());
    try {
      expect(await repository.get("assets", "alice", "valid")).toMatchObject({ sketch_document_id: "sketch-1" });
      const rows = await engine.query<{ id: string; sketch_document_id: string | null }>(
        "SELECT id, sketch_document_id FROM nodetool_assets ORDER BY id"
      );
      expect(rows.rows).toEqual([
        { id: "array", sketch_document_id: null },
        { id: "empty", sketch_document_id: null },
        { id: "malformed", sketch_document_id: null },
        { id: "non-string-field", sketch_document_id: null },
        { id: "primitive", sketch_document_id: null },
        { id: "valid", sketch_document_id: "sketch-1" }
      ]);
    } finally { await repository.close(); }
  }, 30_000);

  it("ignores undefined fields in put, preserves explicit null, and generates an ID for empty string", async () => {
    const engine = new PGlite();
    const repository = await createPostgresRepositoryFromDatabase(drizzle(engine), () => engine.close());
    const graph = { nodes: [{ id: "n1" }], edges: [] };
    try {
      const created = await repository.put("workflows", "alice", {
        id: "",
        graph,
        name: undefined,
        description: "keep me",
        access: undefined,
        schema_version: undefined,
        file_path: "Workflows/keep.workflow.json"
      });
      expect(created.id).toMatch(/^[0-9a-f]{32}$/);
      expect(created).toMatchObject({
        name: "",
        description: "keep me",
        access: "private",
        schema_version: 1,
        file_path: "Workflows/keep.workflow.json"
      });

      const updated = await repository.put("workflows", "alice", {
        id: created.id,
        name: "renamed",
        description: undefined,
        graph: undefined,
        file_path: null
      });
      expect(updated).toMatchObject({
        id: created.id,
        name: "renamed",
        description: "keep me",
        graph,
        file_path: null
      });
    } finally { await repository.close(); }
  }, 30_000);

  it("runs put transactionally with FOR UPDATE and delete atomically with RETURNING", async () => {
    const engine = new PGlite();
    const queries: string[] = [];
    const db = drizzle(engine, { logger: { logQuery(query) { queries.push(query.toLowerCase()); } } });
    const repository = await createPostgresRepositoryFromDatabase(db, () => engine.close());
    const txSpy = vi.spyOn(db, "transaction");
    const graph = { nodes: [], edges: [] };
    try {
      const created = await repository.put("workflows", "alice", { name: "initial", description: "desc", graph });
      expect(txSpy).toHaveBeenCalledTimes(1);
      queries.length = 0;

      const updated = await repository.put("workflows", "alice", { id: created.id.slice(0, 12), name: "updated" });
      expect(txSpy).toHaveBeenCalledTimes(2);
      expect(updated).toMatchObject({ id: created.id, name: "updated", description: "desc", created_at: created.created_at });
      expect(queries.some(q => q.includes("for update"))).toBe(true);
      const insertIndex = queries.findIndex(q => q.includes("insert into"));
      const readBackIndex = queries.findIndex((q, idx) => idx > insertIndex && q.startsWith("select "));
      expect(insertIndex).toBeGreaterThan(-1);
      expect(readBackIndex).toBeGreaterThan(insertIndex);

      // Delete by compact 12-hex ID and confirm second delete returns false.
      queries.length = 0;
      expect(await repository.delete("workflows", "alice", created.id.slice(0, 12))).toBe(true);
      expect(queries.some(q => q.includes("delete from") && q.includes("returning"))).toBe(true);
      expect(await repository.delete("workflows", "alice", created.id)).toBe(false);

      // Simulate a delete race where 0 rows are actually removed despite prior existence.
      const raced = await repository.put("workflows", "alice", { name: "raced", graph });
      await engine.exec(`CREATE FUNCTION skip_raced_delete() RETURNS trigger AS $$
        BEGIN IF OLD.id = '${raced.id}' THEN RETURN NULL; END IF; RETURN OLD; END;
        $$ LANGUAGE plpgsql;
        CREATE TRIGGER trg_skip_raced_delete BEFORE DELETE ON nodetool_workflows
        FOR EACH ROW EXECUTE FUNCTION skip_raced_delete();`);
      expect(await repository.delete("workflows", "alice", raced.id)).toBe(false);
      expect(await repository.delete("workflows", "alice", raced.id.slice(0, 12))).toBe(false);
    } finally { await repository.close(); }
  }, 30_000);

});
