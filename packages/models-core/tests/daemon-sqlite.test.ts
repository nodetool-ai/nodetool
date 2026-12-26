import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { eq, sql } from "drizzle-orm";
import { blob, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { describe, expect, it } from "vitest";

import {
  ASSET_CONTENT_HASH_DDL,
  ASSET_FAVORITE_DDL,
  ASSET_REVISION_DDL,
  ASSET_WORKSPACE_PATH_DDL,
  AmbiguousResourceIdError,
  JOB_TRACE_MARKER_DDL,
  SQLITE_CORE_BASELINE_SQL,
  WORKFLOW_FILE_ERROR_DDL,
  WORKFLOW_FILE_HASH_DDL,
  WORKFLOW_FILE_PATH_DDL,
  WORKFLOW_LAST_WRITER_DDL,
  WORKFLOW_REVISION_DDL,
  WORKFLOW_SCHEMA_VERSION_DDL
} from "../src/index.js";
import {
  DaemonSqliteError,
  createDaemonRepository,
  drizzleDaemon,
  isDaemonTransactionClosedError,
  type DaemonRepositoryClient,
  type DaemonSqlDatabase,
  type DaemonSqlExecResult,
  type DaemonSqlQueryResult,
  type DaemonSqlSavepointAction,
  type DaemonSqlTxLease,
  type DaemonSqlValue
} from "../src/daemon-sqlite.js";
import { isSqliteBusyError, isSqliteUniqueError } from "../src/node-sqlite.js";

class FakeDaemonError extends Error {
  readonly code: string;
  readonly details?: unknown;
  readonly retryable: boolean;

  constructor(code: string, message: string, details?: unknown, retryable = false) {
    super(message);
    this.name = "DaemonError";
    this.code = code;
    this.details = details;
    this.retryable = retryable;
  }
}

interface FakeClientHandle {
  client: DaemonRepositoryClient;
  sqlite: DatabaseSync;
  calls: Array<{
    method: string;
    sql?: string;
    txId?: string;
    database?: DaemonSqlDatabase;
    action?: string;
    name?: string;
    events?: readonly Record<string, unknown>[];
  }>;
  secrets: Map<string, string>;
  closed: boolean;
  forceError: (() => Error | null) | null;
}

function createFakeDaemonSqlClient(withSecretsRpc = true): FakeClientHandle {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(SQLITE_CORE_BASELINE_SQL);
  sqlite.exec(JOB_TRACE_MARKER_DDL);
  sqlite.exec(ASSET_FAVORITE_DDL);
  sqlite.exec(ASSET_WORKSPACE_PATH_DDL);
  sqlite.exec(ASSET_CONTENT_HASH_DDL);
  sqlite.exec(ASSET_REVISION_DDL);
  sqlite.exec(WORKFLOW_FILE_PATH_DDL);
  sqlite.exec(WORKFLOW_FILE_HASH_DDL);
  sqlite.exec(WORKFLOW_FILE_ERROR_DDL);
  sqlite.exec(WORKFLOW_LAST_WRITER_DDL);
  sqlite.exec(WORKFLOW_SCHEMA_VERSION_DDL);
  sqlite.exec(WORKFLOW_REVISION_DDL);

  const calls: FakeClientHandle["calls"] = [];
  const secretsMap = new Map<string, string>();
  let activeTxId: string | null = null;
  let nextTx = 1;

  const handle: FakeClientHandle = {
    client: null as unknown as DaemonRepositoryClient,
    sqlite,
    calls,
    secrets: secretsMap,
    closed: false,
    forceError: null
  };

  function toSqliteParams(params?: readonly DaemonSqlValue[]): SQLInputValue[] {
    return (params ?? []).map((v) => (typeof v === "boolean" ? (v ? 1 : 0) : v));
  }

  function mapSqliteThrown(error: unknown, hadTx: boolean): never {
    const rec = error as { code?: string; errcode?: number; message?: string };
    if (rec.code === "ERR_SQLITE_ERROR") {
      const extended = typeof rec.errcode === "number" ? rec.errcode : 1;
      const primary = extended & 0xff;
      const closedBySqlite = hadTx && !sqlite.isTransaction;
      throw new FakeDaemonError("sql_error", rec.message ?? "SQLite error", {
        errcode: primary,
        extendedErrcode: extended,
        message: rec.message ?? "SQLite error",
        ...(closedBySqlite ? { transactionClosed: true } : {})
      });
    }
    throw error;
  }

  function assertNotSecretsTable(sqlText: string): void {
    if (withSecretsRpc && /\bnodetool_secrets\b/i.test(sqlText)) {
      throw new FakeDaemonError("sql_error", "not authorized", {
        errcode: 23,
        extendedErrcode: 23,
        message: "not authorized"
      });
    }
  }

  const client: DaemonRepositoryClient = {
    async sqlQuery(
      sqlText: string,
      params?: readonly DaemonSqlValue[],
      options?: { txId?: string; database?: DaemonSqlDatabase }
    ): Promise<DaemonSqlQueryResult> {
      calls.push({ method: "sql.query", sql: sqlText, txId: options?.txId, database: options?.database });
      const forced = handle.forceError?.();
      if (forced) {
        throw forced;
      }
      assertNotSecretsTable(sqlText);
      if (options?.txId && options.txId !== activeTxId) {
        throw new FakeDaemonError("validation", "unknown txId");
      }
      try {
        const stmt = sqlite.prepare(sqlText);
        const columns = stmt.columns().map((c) => c.name);
        stmt.setReturnArrays(true);
        const rows = stmt.all(...toSqliteParams(params)) as DaemonSqlValue[][];
        return { columns, rows };
      } catch (error) {
        mapSqliteThrown(error, Boolean(options?.txId));
      }
    },

    async sqlExec(
      sqlText: string,
      params?: readonly DaemonSqlValue[],
      options?: { txId?: string; database?: DaemonSqlDatabase; events?: readonly Record<string, unknown>[] }
    ): Promise<DaemonSqlExecResult> {
      calls.push({
        method: "sql.exec",
        sql: sqlText,
        txId: options?.txId,
        database: options?.database,
        ...(options?.events ? { events: options.events } : {})
      });
      const forced = handle.forceError?.();
      if (forced) {
        throw forced;
      }
      assertNotSecretsTable(sqlText);
      if (options?.txId && options.txId !== activeTxId) {
        throw new FakeDaemonError("validation", "unknown txId");
      }
      try {
        const stmt = sqlite.prepare(sqlText);
        const cols = stmt.columns().map((c) => c.name);
        if (cols.length > 0) {
          stmt.setReturnArrays(true);
          const rows = stmt.all(...toSqliteParams(params)) as DaemonSqlValue[][];
          return {
            changes: rows.length,
            lastInsertRowid: 0,
            columns: cols,
            rows
          };
        }
        const info = stmt.run(...toSqliteParams(params));
        return {
          changes: Number(info.changes),
          lastInsertRowid: Number(info.lastInsertRowid)
        };
      } catch (error) {
        mapSqliteThrown(error, Boolean(options?.txId));
      }
    },

    async sqlTxBegin(options?: { database?: DaemonSqlDatabase }): Promise<DaemonSqlTxLease> {
      calls.push({ method: "sql.tx.begin", database: options?.database });
      sqlite.exec("BEGIN IMMEDIATE");
      activeTxId = `tx-${nextTx++}`;
      return { txId: activeTxId, idleTimeoutMs: 5000, maxDurationMs: 30000 };
    },

    async sqlTxSavepoint(txId: string, action: DaemonSqlSavepointAction, name: string): Promise<void> {
      calls.push({ method: "sql.tx.savepoint", txId, action, name });
      if (txId !== activeTxId) {
        throw new FakeDaemonError("validation", "unknown txId");
      }
      if (action === "create") {
        sqlite.exec(`SAVEPOINT ${name}`);
      } else if (action === "release") {
        sqlite.exec(`RELEASE SAVEPOINT ${name}`);
      } else {
        sqlite.exec(`ROLLBACK TO SAVEPOINT ${name}`);
      }
    },

    async sqlTxCommit(
      txId: string,
      options?: { events?: readonly Record<string, unknown>[] }
    ): Promise<void> {
      calls.push({
        method: "sql.tx.commit",
        txId,
        ...(options?.events ? { events: options.events } : {})
      });
      if (txId !== activeTxId) {
        throw new FakeDaemonError("validation", "unknown txId");
      }
      sqlite.exec("COMMIT");
      activeTxId = null;
    },

    async sqlTxRollback(txId: string): Promise<void> {
      calls.push({ method: "sql.tx.rollback", txId });
      if (txId !== activeTxId) {
        throw new FakeDaemonError("validation", "unknown txId");
      }
      if (sqlite.isTransaction) {
        sqlite.exec("ROLLBACK");
      }
      activeTxId = null;
    },

    ...(withSecretsRpc
      ? {
          async call(method: string, params?: unknown): Promise<{ result: unknown }> {
            calls.push({ method });
            const p = (params ?? {}) as Record<string, unknown>;
            if (method === "secrets.list") {
              const entries = [...secretsMap.keys()].sort().map((name) => ({ name, configured: true }));
              return { result: { secrets: entries } };
            }
            if (method === "secrets.get") {
              const name = String(p.name ?? "");
              return { result: { value: secretsMap.has(name) ? secretsMap.get(name)! : null } };
            }
            if (method === "secrets.set") {
              secretsMap.set(String(p.name ?? ""), String(p.value ?? ""));
              return { result: {} };
            }
            if (method === "secrets.remove") {
              const name = String(p.name ?? "");
              if (!secretsMap.delete(name)) {
                throw new FakeDaemonError("not_found", `no secret is stored for ${name}`);
              }
              return { result: {} };
            }
            throw new FakeDaemonError("unsupported", `unknown method ${method}`);
          }
        }
      : {}),

    close(): void {
      handle.closed = true;
      if (sqlite.isOpen) {
        sqlite.close();
      }
    }
  };

  handle.client = client;
  return handle;
}

const items = sqliteTable("test_items", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  note: text("note"),
  active: integer("active", { mode: "boolean" }).notNull().default(true),
  raw: blob("raw", { mode: "buffer" })
});

describe("drizzleDaemon", () => {
  it("supports select, insert, update, delete, returning, undefined params, blobs, and raw queries", async () => {
    const fake = createFakeDaemonSqlClient();
    fake.sqlite.exec(`
      CREATE TABLE test_items (
        id TEXT PRIMARY KEY NOT NULL,
        name TEXT NOT NULL,
        note TEXT,
        active INTEGER NOT NULL DEFAULT 1,
        raw BLOB
      )
    `);
    const db = drizzleDaemon(fake.client, { schema: { items } });

    const payload = Buffer.from([1, 2, 3, 254, 255]);
    const inserted = await db
      .insert(items)
      .values({ id: "i1", name: "first", note: undefined, active: true, raw: payload })
      .returning()
      .get();
    expect(inserted).toEqual({
      id: "i1",
      name: "first",
      note: null,
      active: true,
      raw: expect.any(Uint8Array)
    });
    expect([...(inserted!.raw as Uint8Array)]).toEqual([1, 2, 3, 254, 255]);
    // Insert with RETURNING routed through sql.exec (not sql.query)
    expect(fake.calls.at(-1)?.method).toBe("sql.exec");

    const updated = await db
      .update(items)
      .set({ name: "renamed", active: false })
      .where(eq(items.id, "i1"))
      .returning()
      .all();
    expect(updated).toHaveLength(1);
    expect(updated[0]?.name).toBe("renamed");
    expect(updated[0]?.active).toBe(false);
    expect(fake.calls.at(-1)?.method).toBe("sql.exec");

    const selected = await db.select().from(items).where(eq(items.id, "i1")).get();
    expect(selected?.name).toBe("renamed");
    expect(fake.calls.at(-1)?.method).toBe("sql.query");

    // Raw SQL object rows and raw UPDATE ... RETURNING routing
    const rawRows = await db.all<{ id: string; name: string }>(sql`SELECT id, name FROM test_items`);
    expect(rawRows).toEqual([{ id: "i1", name: "renamed" }]);
    expect(fake.calls.at(-1)?.method).toBe("sql.query");

    const rawUpdated = await db.all<{ id: string; name: string }>(
      sql`UPDATE test_items SET name = ${"raw-name"} WHERE id = ${"i1"} RETURNING id, name`
    );
    expect(rawUpdated).toEqual([{ id: "i1", name: "raw-name" }]);
    expect(fake.calls.at(-1)?.method).toBe("sql.exec");

    const deleted = await db.delete(items).where(eq(items.id, "i1")).returning().all();
    expect(deleted).toHaveLength(1);
    expect(await db.select().from(items).all()).toEqual([]);
    fake.sqlite.close();
  });

  it("supports transactions, nested savepoints, rollback, and transactionClosed handling", async () => {
    const fake = createFakeDaemonSqlClient();
    fake.sqlite.exec("CREATE TABLE test_items (id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, note TEXT, active INTEGER NOT NULL DEFAULT 1, raw BLOB)");
    const db = drizzleDaemon(fake.client);

    // 1. Commit with nested savepoint rollback (outer keeps its write, inner rolls back)
    await db.transaction(async (tx) => {
      await tx.insert(items).values({ id: "outer", name: "kept" }).run();
      await expect(
        tx.transaction(async (inner) => {
          await inner.insert(items).values({ id: "inner", name: "reverted" }).run();
          throw new Error("rollback inner");
        })
      ).rejects.toThrow("rollback inner");
      await tx.insert(items).values({ id: "after", name: "also kept" }).run();
    });

    const afterNested = await db.select({ id: items.id }).from(items).all();
    expect(afterNested.map((r) => r.id).sort()).toEqual(["after", "outer"]);
    const spCalls = fake.calls.filter((c) => c.method === "sql.tx.savepoint");
    expect(spCalls.map((c) => `${c.action}:${c.name}`)).toEqual(["create:sp0", "rollback:sp0", "release:sp0"]);

    // 2. Outer rollback reverts all writes in the transaction
    fake.calls.length = 0;
    await expect(
      db.transaction(async (tx) => {
        await tx.insert(items).values({ id: "rolled-back", name: "nope" }).run();
        throw new Error("abort outer");
      })
    ).rejects.toThrow("abort outer");
    expect(fake.calls.map((c) => c.method)).toEqual(["sql.tx.begin", "sql.exec", "sql.tx.rollback"]);
    expect(await db.select().from(items).where(eq(items.id, "rolled-back")).get()).toBeUndefined();

    // 3. transactionClosed: true skips redundant sql.tx.rollback (real SQLite INSERT OR ROLLBACK)
    fake.calls.length = 0;
    let caught: unknown;
    try {
      await db.transaction(async (tx) => {
        await tx.run(sql`INSERT OR ROLLBACK INTO test_items (id, name) VALUES ('outer', 'dup')`);
      });
    } catch (error) {
      caught = error;
    }
    expect(isDaemonTransactionClosedError(caught)).toBe(true);
    expect(isSqliteUniqueError(caught)).toBe(true);
    expect(fake.calls.map((c) => c.method)).toEqual(["sql.tx.begin", "sql.exec"]);

    // 4. TSA2: Callback writes a row, catches a later INSERT OR ROLLBACK (transactionClosed: true)
    //    error, and returns normally -> outer transaction MUST reject with the retained error,
    //    skip commit/rollback, and the first write must not appear committed.
    fake.calls.length = 0;
    let swallowedCaught: unknown;
    try {
      await db.transaction(async (tx) => {
        await tx.insert(items).values({ id: "lost-write", name: "gone" }).run();
        try {
          await tx.run(sql`INSERT OR ROLLBACK INTO test_items (id, name) VALUES ('outer', 'dup2')`);
        } catch {
          // Swallowed by callback
        }
        return "falsely-ok";
      });
    } catch (error) {
      swallowedCaught = error;
    }
    expect(isDaemonTransactionClosedError(swallowedCaught)).toBe(true);
    expect(isSqliteUniqueError(swallowedCaught)).toBe(true);
    expect(fake.calls.map((c) => c.method)).toEqual(["sql.tx.begin", "sql.exec", "sql.exec"]);
    expect(await db.select().from(items).where(eq(items.id, "lost-write")).get()).toBeUndefined();
    fake.sqlite.close();
  });

  it("maps sql_error and busy to DaemonSqliteError compatible with isSqliteUniqueError and isSqliteBusyError", async () => {
    const fake = createFakeDaemonSqlClient();
    fake.sqlite.exec("CREATE TABLE test_items (id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, note TEXT, active INTEGER NOT NULL DEFAULT 1, raw BLOB)");
    const db = drizzleDaemon(fake.client);

    await db.insert(items).values({ id: "dup", name: "one" }).run();
    let uniqueErr: unknown;
    try {
      await db.insert(items).values({ id: "dup", name: "two" }).run();
    } catch (error) {
      uniqueErr = error;
    }
    expect(isSqliteUniqueError(uniqueErr)).toBe(true);

    // SQLITE_BUSY via sql_error
    fake.forceError = () =>
      new FakeDaemonError("sql_error", "database is locked", {
        errcode: 5,
        extendedErrcode: 5,
        message: "database is locked"
      });
    let busyErr: unknown;
    try {
      await db.select().from(items).all();
    } catch (error) {
      busyErr = error;
    }
    expect(isSqliteBusyError(busyErr)).toBe(true);

    // Daemon wire "busy" error (both direct .all() and QueryPromise await)
    fake.forceError = () => new FakeDaemonError("busy", "write queue busy", undefined, true);
    let wireBusyErr: unknown;
    try {
      await db.select().from(items).all();
    } catch (error) {
      wireBusyErr = error;
    }
    expect(wireBusyErr).toBeInstanceOf(DaemonSqliteError);
    expect(isSqliteBusyError(wireBusyErr)).toBe(true);

    let wrappedBusyErr: unknown;
    try {
      await db.select().from(items);
    } catch (error) {
      wrappedBusyErr = error;
    }
    expect(isSqliteBusyError(wrappedBusyErr)).toBe(true);
    fake.sqlite.close();
  });

  it("forwards database selection (vectors) to sqlQuery, sqlExec and sqlTxBegin", async () => {
    const fake = createFakeDaemonSqlClient();
    const db = drizzleDaemon(fake.client, { database: "vectors" });
    await db.all(sql`SELECT 1 AS n`);
    await db.transaction(async () => undefined);
    expect(fake.calls.find((c) => c.method === "sql.query")?.database).toBe("vectors");
    expect(fake.calls.find((c) => c.method === "sql.tx.begin")?.database).toBe("vectors");
    fake.sqlite.close();
  });
});

describe("createDaemonRepository", () => {
  it("supports CRUD, JSON codecs, owner scoping, and 12-char prefix resolution for workflows, assets and jobs", async () => {
    const fake = createFakeDaemonSqlClient();
    const repo = createDaemonRepository(fake.client);

    const wfId1 = "abcdef01234500000000000000000001";
    const wfId2 = "abcdef01234500000000000000000002";
    const created = await repo.put("workflows", "alice", {
      id: wfId1,
      name: "Flow 1",
      tags: ["a", "b"],
      graph: { nodes: [{ id: "n1" }], edges: [] }
    });
    expect(created.id).toBe(wfId1);
    expect(created.tags).toEqual(["a", "b"]);
    expect(created.graph).toEqual({ nodes: [{ id: "n1" }], edges: [] });

    // Owner scoping
    expect(await repo.get("workflows", "bob", wfId1)).toBeNull();
    await expect(
      repo.put("workflows", "bob", { id: wfId1, name: "Hijack", graph: { nodes: [], edges: [] } })
    ).rejects.toThrow("Resource ID is already owned by another user");

    // 12-char prefix resolution when unique
    const byPrefix = await repo.get("workflows", "alice", wfId1.slice(0, 12));
    expect(byPrefix?.id).toBe(wfId1);

    // Update preserves created_at and updates fields
    const updated = await repo.put("workflows", "alice", {
      id: wfId1.slice(0, 12),
      name: "Flow 1 Updated"
    });
    expect(updated.id).toBe(wfId1);
    expect(updated.created_at).toBe(created.created_at);
    expect(updated.name).toBe("Flow 1 Updated");
    expect(updated.graph).toEqual({ nodes: [{ id: "n1" }], edges: [] });

    // Ambiguous 12-char prefix throws AmbiguousResourceIdError
    await repo.put("workflows", "alice", {
      id: wfId2,
      name: "Flow 2",
      graph: { nodes: [], edges: [] }
    });
    await expect(repo.get("workflows", "alice", wfId1.slice(0, 12))).rejects.toBeInstanceOf(AmbiguousResourceIdError);

    // Asset & job codecs
    const asset = await repo.put("assets", "alice", {
      name: "image.png",
      content_type: "image/png",
      metadata: { width: 512 },
      favorite: true
    });
    expect(asset.metadata).toEqual({ width: 512 });
    expect(asset.favorite).toBe(true);

    const job = await repo.put("jobs", "alice", {
      workflow_id: wfId1,
      status: "running",
      params: { prompt: "hi" },
      logs: [{ level: "info" }]
    });
    expect(job.params).toEqual({ prompt: "hi" });
    expect(job.logs).toEqual([{ level: "info" }]);

    // Delete returns true then false
    expect(await repo.delete("workflows", "alice", wfId2)).toBe(true);
    expect(await repo.delete("workflows", "alice", wfId2)).toBe(false);

    // close() does not close unowned client by default
    await repo.close();
    expect(fake.closed).toBe(false);

    const ownedRepo = createDaemonRepository(fake.client, { ownsClient: true });
    await ownedRepo.close();
    expect(fake.closed).toBe(true);
  });

  it("routes secrets through secrets.* RPCs without querying nodetool_secrets via SQL", async () => {
    const fake = createFakeDaemonSqlClient(true);
    const repo = createDaemonRepository(fake.client);

    const saved = await repo.put("secrets", "1", { key: "OPENAI_API_KEY", value: "sk-test-123" });
    expect(saved.key).toBe("OPENAI_API_KEY");
    expect(saved.value).toBe("sk-test-123");

    const listed = await repo.list("secrets", "1");
    expect(listed.map((s) => s.key)).toEqual(["OPENAI_API_KEY"]);
    expect(await repo.list("secrets", "other-user")).toEqual([]);

    const fetched = await repo.get("secrets", "1", "OPENAI_API_KEY");
    expect(fetched?.value).toBe("sk-test-123");
    expect(await repo.get("secrets", "other-user", "OPENAI_API_KEY")).toBeNull();
    expect(await repo.get("secrets", "1", "MISSING")).toBeNull();

    expect(await repo.delete("secrets", "1", "OPENAI_API_KEY")).toBe(true);
    expect(await repo.delete("secrets", "1", "OPENAI_API_KEY")).toBe(false);

    // Zero SQL queries touched nodetool_secrets
    expect(fake.calls.filter((c) => c.method.startsWith("sql."))).toHaveLength(0);
    expect(fake.calls.map((c) => c.method)).toEqual([
      "secrets.set",
      "secrets.list",
      "secrets.get",
      "secrets.get",
      "secrets.remove",
      "secrets.remove"
    ]);
    fake.sqlite.close();
  });

  it("TSA11: requires call() on createDaemonRepository so secrets can never fall through to SQL", () => {
    const fake = createFakeDaemonSqlClient(false);
    expect(() => createDaemonRepository(fake.client as unknown as DaemonRepositoryClient)).toThrow(/call/);
    fake.sqlite.close();
  });

  it("TSA13: uses generic rows.get, rows.list, and rows.write with events for workflows, assets, and job reads when supported", async () => {
    const fake = createFakeDaemonSqlClient(true);
    const rpcCalls: Array<{ method: string; params: Record<string, unknown> }> = [];
    const storeRows = new Map<string, Map<string, Record<string, unknown>>>([
      ["workflow", new Map()],
      ["asset", new Map()],
      ["job", new Map()]
    ]);

    const genericClient: DaemonRepositoryClient = {
      ...fake.client,
      capabilities: new Set(["rows.read.v1", "store.generic.v1", "sql.v1"]),
      async call(method: string, params?: unknown): Promise<{ result: unknown; payload?: Uint8Array }> {
        const p = (params ?? {}) as Record<string, unknown>;
        rpcCalls.push({ method, params: p });
        if (method === "rows.get") {
          const kind = String(p.kind ?? "");
          const id = String(p.id ?? "");
          const found = storeRows.get(kind)?.get(id) ?? null;
          return {
            result: {},
            payload: Buffer.from(JSON.stringify(found), "utf8")
          };
        }
        if (method === "rows.list") {
          const kind = String(p.kind ?? "");
          const rows = [...(storeRows.get(kind)?.values() ?? [])];
          return {
            result: {},
            payload: Buffer.from(JSON.stringify({ rows, next: null }), "utf8")
          };
        }
        if (method === "rows.write") {
          const ops = Array.isArray(p.ops) ? (p.ops as Record<string, unknown>[]) : [];
          const results: unknown[] = [];
          for (const op of ops) {
            if (typeof op.put === "string") {
              const table = storeRows.get(op.put)!;
              const vals = { ...(op.values as Record<string, unknown>) };
              const id = String(vals.id);
              table.set(id, vals);
              results.push(vals);
            } else if (typeof op.patch === "string") {
              const table = storeRows.get(op.patch)!;
              const id = String(op.id);
              const prev = table.get(id);
              if (!prev) throw new FakeDaemonError("not_found", "not found");
              const next = { ...prev, ...(op.set as Record<string, unknown>) };
              table.set(id, next);
              results.push(next);
            } else if (typeof op.delete === "string") {
              const table = storeRows.get(op.delete)!;
              const id = String(op.id);
              const existed = table.delete(id);
              if (!existed) throw new FakeDaemonError("not_found", "not found");
              results.push({ deleted: 1, ids: [id] });
            }
          }
          return {
            result: { replayed: false },
            payload: Buffer.from(JSON.stringify({ results }), "utf8")
          };
        }
        return fake.client.call(method, params);
      }
    };

    const repo = createDaemonRepository(genericClient);
    const wfId = "11112222333300000000000000000001";
    const createdWf = await repo.put("workflows", "1", {
      id: wfId,
      name: "Generic Flow",
      project_id: "proj-1",
      graph: { nodes: [], edges: [] }
    });
    expect(createdWf.id).toBe(wfId);
    expect(createdWf.name).toBe("Generic Flow");

    // Update workflow emits patch + updated event
    const updatedWf = await repo.put("workflows", "1", {
      id: wfId,
      name: "Generic Flow v2"
    });
    expect(updatedWf.name).toBe("Generic Flow v2");

    // Get + 12-char prefix + list use rows.get / rows.list
    expect((await repo.get("workflows", "1", wfId))?.name).toBe("Generic Flow v2");
    expect((await repo.get("workflows", "1", wfId.slice(0, 12)))?.id).toBe(wfId);
    expect((await repo.list("workflows", "1")).map((r) => r.id)).toEqual([wfId]);

    // Asset CRUD uses rows.write with events
    const createdAsset = await repo.put("assets", "1", {
      name: "pic.png",
      content_type: "image/png",
      metadata: { w: 10 },
      favorite: true
    });
    expect(createdAsset.favorite).toBe(true);
    expect(await repo.delete("assets", "1", createdAsset.id)).toBe(true);
    expect(await repo.delete("workflows", "1", wfId)).toBe(true);

    // Zero SQL queries ran for workflows & assets!
    expect(fake.calls.filter((c) => c.method.startsWith("sql."))).toHaveLength(0);

    // Verify events were attached to rows.write calls
    const writeCalls = rpcCalls.filter((c) => c.method === "rows.write");
    expect(writeCalls).toHaveLength(5);
    expect(writeCalls[0]!.params.events).toEqual([
      expect.objectContaining({ kind: "workflow", id: wfId, projectId: "proj-1", change: "created" })
    ]);
    expect(writeCalls[1]!.params.events).toEqual([
      expect.objectContaining({ kind: "workflow", id: wfId, projectId: "proj-1", change: "updated" })
    ]);
    expect(writeCalls[2]!.params.events).toEqual([
      expect.objectContaining({ kind: "asset", id: createdAsset.id, change: "created" })
    ]);
    expect(writeCalls[3]!.params.events).toEqual([
      expect.objectContaining({ kind: "asset", id: createdAsset.id, change: "deleted" })
    ]);
    expect(writeCalls[4]!.params.events).toEqual([
      expect.objectContaining({ kind: "workflow", id: wfId, projectId: "proj-1", change: "deleted" })
    ]);

    // Jobs: reads use rows.get / rows.list while writes fall back to SQL
    storeRows.get("job")!.set("job-1", {
      id: "job-1",
      user_id: "1",
      workflow_id: wfId,
      status: "completed"
    });
    expect((await repo.get("jobs", "1", "job-1"))?.status).toBe("completed");
    expect((await repo.list("jobs", "1")).map((r) => r.id)).toEqual(["job-1"]);
    expect(rpcCalls.some((c) => c.method === "rows.get" && c.params.kind === "job")).toBe(true);
    expect(rpcCalls.some((c) => c.method === "rows.list" && c.params.kind === "job")).toBe(true);
    fake.sqlite.close();
  });

  it("NEW2: sends expect.updated_at and strictly advancing updated_at on revisioned workflow patch/delete and preserves revision conflicts", async () => {
    const fake = createFakeDaemonSqlClient(true);
    const workflowsById = new Map<string, Record<string, unknown>>();
    const seenOps: Array<Record<string, unknown>> = [];

    const revisionEnforcingClient: DaemonRepositoryClient = {
      ...fake.client,
      capabilities: new Set(["rows.read.v1", "store.generic.v1", "sql.v1"]),
      async call(method: string, params?: unknown): Promise<{ result: unknown; payload?: Uint8Array }> {
        const p = (params ?? {}) as Record<string, unknown>;
        if (method === "rows.get" && p.kind === "workflow") {
          const found = workflowsById.get(String(p.id ?? "")) ?? null;
          return { result: {}, payload: Buffer.from(JSON.stringify(found), "utf8") };
        }
        if (method === "rows.write") {
          const ops = Array.isArray(p.ops) ? (p.ops as Record<string, unknown>[]) : [];
          const results: unknown[] = [];
          for (const op of ops) {
            seenOps.push(op);
            if (op.put === "workflow") {
              const vals = { ...(op.values as Record<string, unknown>) };
              workflowsById.set(String(vals.id), vals);
              results.push(vals);
            } else if (op.patch === "workflow") {
              const id = String(op.id);
              const prev = workflowsById.get(id);
              if (!prev) throw new FakeDaemonError("not_found", "not found");
              const expectMap = (op.expect ?? {}) as Record<string, unknown>;
              if (typeof expectMap.updated_at !== "string") {
                throw new FakeDaemonError("validation", "revisioned patch requires expect.updated_at");
              }
              if (prev.updated_at !== expectMap.updated_at) {
                throw new FakeDaemonError("conflict", "workflow revision mismatch", { current: { updated_at: prev.updated_at } });
              }
              const setMap = (op.set ?? {}) as Record<string, unknown>;
              if (typeof setMap.updated_at !== "string" || setMap.updated_at <= String(prev.updated_at)) {
                throw new FakeDaemonError("validation", "revisioned patch must strictly advance updated_at");
              }
              const next = { ...prev, ...setMap };
              workflowsById.set(id, next);
              results.push(next);
            } else if (op.delete === "workflow") {
              const id = String(op.id);
              const prev = workflowsById.get(id);
              if (!prev) throw new FakeDaemonError("not_found", "not found");
              const expectMap = (op.expect ?? {}) as Record<string, unknown>;
              if (typeof expectMap.updated_at !== "string") {
                throw new FakeDaemonError("validation", "revisioned delete requires expect.updated_at");
              }
              if (prev.updated_at !== expectMap.updated_at) {
                throw new FakeDaemonError("conflict", "workflow revision mismatch", { current: { updated_at: prev.updated_at } });
              }
              workflowsById.delete(id);
              results.push({ deleted: 1, ids: [id] });
            }
          }
          return { result: { replayed: false }, payload: Buffer.from(JSON.stringify({ results }), "utf8") };
        }
        return fake.client.call(method, params);
      }
    };

    const repo = createDaemonRepository(revisionEnforcingClient);
    const wfId = "aaaa1111bbbb2222cccc3333dddd4444";
    const created = await repo.put("workflows", "1", {
      id: wfId,
      name: "Rev 1",
      graph: { nodes: [], edges: [] }
    });
    // Immediate back-to-back update in the same millisecond must still strictly advance updated_at
    const updated = await repo.put("workflows", "1", {
      id: wfId,
      name: "Rev 2"
    });
    expect(String(updated.updated_at) > String(created.updated_at)).toBe(true);
    expect(seenOps[1]).toMatchObject({
      patch: "workflow",
      id: wfId,
      expect: { updated_at: created.updated_at }
    });

    // Simulate concurrent modification between get() and rows.write() -> preserve revision conflict
    const origGet = workflowsById.get.bind(workflowsById);
    let bumpedOnce = false;
    workflowsById.get = (key: string) => {
      const val = origGet(key);
      if (val && !bumpedOnce) {
        bumpedOnce = true;
        // Return stale snapshot to caller while mutating stored revision
        const stale = { ...val };
        workflowsById.set(key, { ...val, updated_at: "2099-01-01T00:00:00.000Z" });
        return stale;
      }
      return val;
    };
    await expect(repo.put("workflows", "1", { id: wfId, name: "Stale Update" })).rejects.toMatchObject({
      statusCode: 409,
      code: "CONFLICT",
      message: "workflow revision mismatch",
      data: { current: { updated_at: "2099-01-01T00:00:00.000Z" } }
    });
    workflowsById.get = origGet;

    // P2-NEW3: Caller-supplied snapshot updated_at binds expect.updated_at even after a concurrent edit
    const snapshotA = await repo.get("workflows", "1", wfId);
    expect(snapshotA).not.toBeNull();
    // Concurrent Request B advances the workflow graph and revision
    const afterB = await repo.put("workflows", "1", {
      id: wfId,
      name: "Request B",
      graph: { nodes: [{ id: "from-B" }], edges: [] },
      updated_at: snapshotA!.updated_at
    });
    expect(afterB.updated_at).not.toBe(snapshotA!.updated_at);
    // Stale Request A submits its snapshot with snapshotA.updated_at -> must conflict (409) instead of overwriting B
    await expect(
      repo.put("workflows", "1", {
        ...snapshotA!,
        name: "Request A",
        graph: { nodes: [{ id: "from-A" }], edges: [] },
        updated_at: snapshotA!.updated_at
      })
    ).rejects.toMatchObject({
      statusCode: 409,
      code: "CONFLICT",
      data: { current: { updated_at: afterB.updated_at } }
    });
    expect(seenOps.at(-1)).toMatchObject({
      patch: "workflow",
      id: wfId,
      expect: { updated_at: snapshotA!.updated_at }
    });
    // Request B's graph is intact
    expect((await repo.get("workflows", "1", wfId))?.graph).toEqual({ nodes: [{ id: "from-B" }], edges: [] });

    // Monotonicity on future timestamp without fractional seconds (2035-01-01T00:00:00Z)
    workflowsById.set(wfId, { ...workflowsById.get(wfId)!, updated_at: "2035-01-01T00:00:00Z" });
    const afterFuture = await repo.put("workflows", "1", {
      id: wfId,
      name: "Future Monotonic",
      updated_at: "2035-01-01T00:00:00Z"
    });
    expect(String(afterFuture.updated_at) > "2035-01-01T00:00:00Z").toBe(true);

    // NEW2: Delete hitting a concurrent modification maps daemon conflict to 409 CONFLICT with details
    let bumpDeleteOnce = false;
    workflowsById.get = (key: string) => {
      const val = origGet(key);
      if (val && !bumpDeleteOnce) {
        bumpDeleteOnce = true;
        const stale = { ...val };
        workflowsById.set(key, { ...val, updated_at: "2099-12-31T23:59:59.000Z" });
        return stale;
      }
      return val;
    };
    await expect(repo.delete("workflows", "1", wfId)).rejects.toMatchObject({
      statusCode: 409,
      code: "CONFLICT",
      data: { current: { updated_at: "2099-12-31T23:59:59.000Z" } }
    });
    workflowsById.get = origGet;

    // Delete sends expect.updated_at matching current revision
    const deleted = await repo.delete("workflows", "1", wfId);
    expect(deleted).toBe(true);
    expect(seenOps.at(-1)).toMatchObject({
      delete: "workflow",
      id: wfId,
      expect: { updated_at: "2099-12-31T23:59:59.000Z" }
    });
    fake.sqlite.close();
  });

  it("TSA13: job create, update, and delete attach change-feed events to sql.tx.commit", async () => {
    const fake = createFakeDaemonSqlClient(true);
    const repo = createDaemonRepository(fake.client);

    const createdJob = await repo.put("jobs", "1", {
      workflow_id: "wf-1",
      project_id: "proj-1",
      status: "running",
      params: { x: 1 }
    });
    const updatedJob = await repo.put("jobs", "1", {
      id: createdJob.id,
      status: "completed"
    });
    expect(updatedJob.status).toBe("completed");
    expect(await repo.delete("jobs", "1", createdJob.id)).toBe(true);

    const commitCallsWithEvents = fake.calls.filter(
      (c) => c.method === "sql.tx.commit" && Array.isArray(c.events)
    );
    expect(commitCallsWithEvents).toHaveLength(3);
    expect(commitCallsWithEvents[0]?.events).toEqual([
      expect.objectContaining({ kind: "job", id: createdJob.id, projectId: "proj-1", change: "created" })
    ]);
    expect(commitCallsWithEvents[1]?.events).toEqual([
      expect.objectContaining({ kind: "job", id: createdJob.id, projectId: "proj-1", change: "updated" })
    ]);
    expect(commitCallsWithEvents[2]?.events).toEqual([
      expect.objectContaining({ kind: "job", id: createdJob.id, projectId: "proj-1", change: "deleted" })
    ]);
    fake.sqlite.close();
  });

  it("TSA9: drizzleDaemon preserves out-of-range int64 lastInsertRowid from sql.exec", async () => {
    const fake = createFakeDaemonSqlClient(true);
    const bigRowId = 9007199254740993n;
    const clientWithBigRowId: DaemonRepositoryClient = {
      ...fake.client,
      async sqlExec() {
        return { changes: 1, lastInsertRowid: bigRowId };
      }
    };
    const db = drizzleDaemon(clientWithBigRowId);
    const res = await db.run(sql`INSERT INTO test_items (id, name) VALUES ('a', 'b')`);
    expect(res.lastInsertRowid).toBe(bigRowId);
    fake.sqlite.close();
  });

  it("P2-NEW3: SQL-only fallback (no store.generic.v1) enforces workflow updated_at CAS on put and delete", async () => {
    const fake = createFakeDaemonSqlClient(true);
    // Explicitly advertise sql.v1 + secrets.v1 WITHOUT store.generic.v1
    const sqlOnlyClient: DaemonRepositoryClient = {
      ...fake.client,
      capabilities: new Set(["sql.v1", "secrets.v1"])
    };
    const repo = createDaemonRepository(sqlOnlyClient);

    const wfId = "11112222333344445555666677778888";
    const created = await repo.put("workflows", "1", {
      id: wfId,
      name: "Initial",
      graph: { nodes: [{ id: "n1" }], edges: [] }
    });

    // Request A snapshots created.updated_at; Request B concurrently updates graph
    const afterB = await repo.put("workflows", "1", {
      id: wfId,
      name: "From B",
      graph: { nodes: [{ id: "from-B" }], edges: [] },
      updated_at: created.updated_at
    });
    expect(afterB.updated_at > created.updated_at).toBe(true);

    // 1. Stale Request A (stale snapshot already visible at get()) -> 409 CONFLICT, B's graph intact
    await expect(
      repo.put("workflows", "1", {
        ...created,
        name: "Stale A",
        graph: { nodes: [{ id: "from-A" }], edges: [] },
        updated_at: created.updated_at
      })
    ).rejects.toMatchObject({
      statusCode: 409,
      code: "CONFLICT",
      data: { current: { updated_at: afterB.updated_at } }
    });
    expect((await repo.get("workflows", "1", wfId))?.graph).toEqual({ nodes: [{ id: "from-B" }], edges: [] });

    // 2. True race between internal get() and conditional UPDATE -> UPDATE matches 0 rows -> 409 CONFLICT
    const racedRevision = "2098-05-01T00:00:00.000Z";
    const origSqlQuery = sqlOnlyClient.sqlQuery.bind(sqlOnlyClient);
    let injectedRace = false;
    sqlOnlyClient.sqlQuery = async (sqlText, params, opts) => {
      const res = await origSqlQuery(sqlText, params, opts);
      if (!injectedRace && /FROM\s+"?nodetool_workflows"?/i.test(sqlText)) {
        injectedRace = true;
        // Another writer commits right after our SELECT and before our conditional UPDATE
        fake.sqlite
          .prepare("UPDATE nodetool_workflows SET name = ?, updated_at = ? WHERE id = ?")
          .run("Concurrent Winner", racedRevision, wfId);
      }
      return res;
    };
    await expect(
      repo.put("workflows", "1", {
        id: wfId,
        name: "Raced Loser",
        updated_at: afterB.updated_at
      })
    ).rejects.toMatchObject({
      statusCode: 409,
      code: "CONFLICT",
      data: { current: { updated_at: racedRevision } }
    });
    sqlOnlyClient.sqlQuery = origSqlQuery;
    expect((await repo.get("workflows", "1", wfId))?.name).toBe("Concurrent Winner");

    // 3. Stale delete race -> 409 CONFLICT with current revision
    const deleteRacedRevision = "2098-06-01T00:00:00.000Z";
    let injectedDeleteRace = false;
    sqlOnlyClient.sqlQuery = async (sqlText, params, opts) => {
      const res = await origSqlQuery(sqlText, params, opts);
      if (!injectedDeleteRace && /FROM\s+"?nodetool_workflows"?/i.test(sqlText)) {
        injectedDeleteRace = true;
        fake.sqlite
          .prepare("UPDATE nodetool_workflows SET updated_at = ? WHERE id = ?")
          .run(deleteRacedRevision, wfId);
      }
      return res;
    };
    await expect(repo.delete("workflows", "1", wfId)).rejects.toMatchObject({
      statusCode: 409,
      code: "CONFLICT",
      data: { current: { updated_at: deleteRacedRevision } }
    });
    sqlOnlyClient.sqlQuery = origSqlQuery;
    expect(await repo.delete("workflows", "1", wfId)).toBe(true);
    fake.sqlite.close();
  });

  it("P3-NEW2: rejects non-ISO and overflowing updated_at timestamps in O(1) with 400 VALIDATION instead of looping", async () => {
    const fake = createFakeDaemonSqlClient(true);
    const repo = createDaemonRepository(fake.client);

    // Non-ISO string that sorts lexicographically after every ISO string
    await expect(
      repo.put("workflows", "1", {
        name: "Legacy Stamp",
        graph: { nodes: [], edges: [] },
        updated_at: "legacy"
      })
    ).rejects.toMatchObject({ statusCode: 400, code: "VALIDATION" });

    // Maximum representable ISO timestamp overflow
    await expect(
      repo.put("workflows", "1", {
        name: "Overflow Stamp",
        graph: { nodes: [], edges: [] },
        updated_at: "9999-12-31T23:59:59.999Z"
      })
    ).rejects.toMatchObject({ statusCode: 400, code: "VALIDATION" });

    // Non-fractional max-second ISO timestamp overflow
    await expect(
      repo.put("workflows", "1", {
        name: "Overflow Whole Second",
        graph: { nodes: [], edges: [] },
        updated_at: "9999-12-31T23:59:59Z"
      })
    ).rejects.toMatchObject({ statusCode: 400, code: "VALIDATION" });

    // Non-string updated_at
    await expect(
      repo.put("workflows", "1", {
        name: "Numeric Stamp",
        graph: { nodes: [], edges: [] },
        updated_at: 12345 as unknown as string
      })
    ).rejects.toMatchObject({ statusCode: 400, code: "VALIDATION" });

    // P4-NEW2 / F7: Impossible calendar dates must be rejected instead of silently rolling over
    for (const badDate of [
      "2024-02-30 04:05:06Z",
      "2024-02-30T04:05:06Z",
      "2023-02-29T00:00:00Z",
      "2024-04-31T12:00:00Z",
      "2024-06-03T25:00:00Z",
      "2024-06-03T04:05:06+25:00"
    ]) {
      await expect(
        repo.put("workflows", "1", {
          name: "Bad Calendar Date",
          graph: { nodes: [], edges: [] },
          updated_at: badDate
        })
      ).rejects.toMatchObject({ statusCode: 400, code: "VALIDATION" });
    }

    fake.sqlite.close();
  });

  it("P2-NEW3: explicit workflow update (with updated_at) never resurrects a concurrently deleted workflow on generic or SQL-only daemons", async () => {
    // 1. Generic daemon path (store.generic.v1)
    {
      const fake = createFakeDaemonSqlClient(true);
      const workflowsById = new Map<string, Record<string, unknown>>();
      const writeOps: Record<string, unknown>[] = [];
      let deleteDuringNextGet = false;

      const genericClient: DaemonRepositoryClient = {
        ...fake.client,
        capabilities: new Set(["rows.read.v1", "store.generic.v1", "sql.v1"]),
        async call(method: string, params?: unknown) {
          const p = (params ?? {}) as Record<string, unknown>;
          if (method === "rows.get" && p.kind === "workflow") {
            const id = String(p.id ?? "");
            const found = workflowsById.get(id) ?? null;
            if (found && deleteDuringNextGet) {
              deleteDuringNextGet = false;
              workflowsById.delete(id);
            }
            return { result: {}, payload: Buffer.from(JSON.stringify(found), "utf8") };
          }
          if (method === "rows.write") {
            const ops = Array.isArray(p.ops) ? (p.ops as Record<string, unknown>[]) : [];
            const results: unknown[] = [];
            for (const op of ops) {
              writeOps.push(op);
              if (op.put === "workflow") {
                const vals = { ...(op.values as Record<string, unknown>) };
                workflowsById.set(String(vals.id), vals);
                results.push(vals);
              } else if (op.patch === "workflow") {
                const id = String(op.id);
                const prev = workflowsById.get(id);
                if (!prev) throw new FakeDaemonError("not_found", "workflow not found");
                const next = { ...prev, ...(op.set as Record<string, unknown>) };
                workflowsById.set(id, next);
                results.push(next);
              }
            }
            return { result: { replayed: false }, payload: Buffer.from(JSON.stringify({ results }), "utf8") };
          }
          return fake.client.call(method, params);
        }
      };

      const repo = createDaemonRepository(genericClient);
      const wfId = "aaaa0000bbbb1111cccc2222dddd3333";
      const created = await repo.put("workflows", "1", {
        id: wfId,
        name: "Will Be Deleted",
        graph: { nodes: [], edges: [] }
      });

      // Case 1a: deleted before repo.put()'s get() -> 404 NOT_FOUND, no rows.write put
      workflowsById.delete(wfId);
      const opsBefore = writeOps.length;
      await expect(
        repo.put("workflows", "1", {
          ...created,
          name: "Resurrection Attempt",
          updated_at: created.updated_at
        })
      ).rejects.toMatchObject({ statusCode: 404, code: "NOT_FOUND" });
      expect(writeOps.length).toBe(opsBefore);
      expect(workflowsById.has(wfId)).toBe(false);

      // Case 1b: deleted right between get() and rows.write patch -> 404 NOT_FOUND, no resurrection
      workflowsById.set(wfId, { ...created });
      deleteDuringNextGet = true;
      await expect(
        repo.put("workflows", "1", {
          ...created,
          name: "Raced Resurrection",
          updated_at: created.updated_at
        })
      ).rejects.toMatchObject({ statusCode: 404, code: "NOT_FOUND" });
      expect(workflowsById.has(wfId)).toBe(false);
      fake.sqlite.close();
    }

    // 2. SQL-only daemon path (no store.generic.v1)
    {
      const fake = createFakeDaemonSqlClient(true);
      const sqlOnlyClient: DaemonRepositoryClient = {
        ...fake.client,
        capabilities: new Set(["sql.v1", "secrets.v1"])
      };
      const repo = createDaemonRepository(sqlOnlyClient);
      const wfId = "eeee0000ffff1111aaaa2222bbbb3333";
      const created = await repo.put("workflows", "1", {
        id: wfId,
        name: "SQL Workflow",
        graph: { nodes: [], edges: [] }
      });

      // Case 2a: deleted before repo.put()'s get() -> 404 NOT_FOUND, no resurrection
      expect(await repo.delete("workflows", "1", wfId)).toBe(true);
      await expect(
        repo.put("workflows", "1", {
          ...created,
          name: "SQL Resurrection Attempt",
          updated_at: created.updated_at
        })
      ).rejects.toMatchObject({ statusCode: 404, code: "NOT_FOUND" });
      expect(await repo.get("workflows", "1", wfId)).toBeNull();

      // Case 2b: deleted right between internal get() and conditional UPDATE -> 404 NOT_FOUND, no resurrection
      const recreated = await repo.put("workflows", "1", {
        id: wfId,
        name: "SQL Recreated",
        graph: { nodes: [], edges: [] }
      });
      const origSqlQuery = sqlOnlyClient.sqlQuery.bind(sqlOnlyClient);
      let deleteOnce = false;
      sqlOnlyClient.sqlQuery = async (sqlText, params, opts) => {
        const res = await origSqlQuery(sqlText, params, opts);
        if (!deleteOnce && /FROM\s+"?nodetool_workflows"?/i.test(sqlText)) {
          deleteOnce = true;
          fake.sqlite.prepare("DELETE FROM nodetool_workflows WHERE id = ?").run(wfId);
        }
        return res;
      };
      await expect(
        repo.put("workflows", "1", {
          ...recreated,
          name: "SQL Raced Resurrection",
          updated_at: recreated.updated_at
        })
      ).rejects.toMatchObject({ statusCode: 404, code: "NOT_FOUND" });
      sqlOnlyClient.sqlQuery = origSqlQuery;
      expect(await repo.get("workflows", "1", wfId)).toBeNull();
      fake.sqlite.close();
    }
  });

  it("P4-NEW2: accepts legacy space-separated ISO/SQLite workflow revisions verbatim for CAS and emits canonical ISO updated_at", async () => {
    const fake = createFakeDaemonSqlClient(true);
    const sqlOnlyClient: DaemonRepositoryClient = {
      ...fake.client,
      capabilities: new Set(["sql.v1", "secrets.v1"])
    };
    const repo = createDaemonRepository(sqlOnlyClient);

    for (const [idx, legacyStamp] of [
      "2024-06-03 04:05:06Z",
      "2035-06-03 04:05:06Z",
      "2024-06-03 04:05:06"
    ].entries()) {
      const wfId = `99990000aaaa1111bbbb2222cccc000${idx}`;
      await repo.put("workflows", "1", {
        id: wfId,
        name: `Legacy ${idx}`,
        graph: { nodes: [], edges: [] }
      });
      // Seed legacy revision directly in SQLite
      fake.sqlite
        .prepare("UPDATE nodetool_workflows SET updated_at = ? WHERE id = ?")
        .run(legacyStamp, wfId);

      const loaded = await repo.get("workflows", "1", wfId);
      expect(loaded?.updated_at).toBe(legacyStamp);

      const updated = await repo.put("workflows", "1", {
        ...loaded!,
        name: `Updated ${idx}`,
        updated_at: legacyStamp
      });
      expect(updated.name).toBe(`Updated ${idx}`);
      expect(updated.updated_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      expect(updated.updated_at > legacyStamp).toBe(true);
    }
    fake.sqlite.close();
  });

  it("uses descriptor rows.list/rows.get for jobs with store.generic.v1, paginates with cursor, decodes job JSON columns, and falls back to SQL without store.generic.v1", async () => {
    // 1. Modern daemon with store.generic.v1: descriptor rows.list + rows.get with columns
    {
      const fake = createFakeDaemonSqlClient(true);
      const rpcCalls: Array<{ method: string; params: Record<string, unknown> }> = [];
      const page1Job = {
        id: "job-page-1",
        user_id: "1",
        workflow_id: "wf-1",
        status: "failed",
        graph: JSON.stringify({ nodes: [{ id: "n1" }], edges: [] }),
        params: JSON.stringify({ seed: 42 }),
        logs: JSON.stringify([{ level: "error", msg: "boom" }]),
        metadata_json: JSON.stringify({ outputs: { text: "hello" } }),
        error_message: "node failed",
        created_at: "2026-01-01T00:00:00.000Z",
        updated_at: "2026-01-01T00:01:00.000Z"
      };
      const page2Job = {
        id: "job-page-2",
        user_id: "1",
        workflow_id: "wf-1",
        status: "completed",
        graph: JSON.stringify({ nodes: [], edges: [] }),
        params: JSON.stringify({ seed: 43 }),
        logs: JSON.stringify([]),
        metadata_json: JSON.stringify({ durationMs: 120 }),
        error_message: null,
        created_at: "2026-01-01T00:02:00.000Z",
        updated_at: "2026-01-01T00:03:00.000Z"
      };

      const genericClient: DaemonRepositoryClient = {
        ...fake.client,
        capabilities: new Set(["rows.read.v1", "store.generic.v1", "sql.v1"]),
        async call(method: string, params?: Record<string, unknown>) {
          const p = params ?? {};
          rpcCalls.push({ method, params: p });
          if (method === "rows.list" && p.kind === "job") {
            expect(p.where).toEqual([]);
            expect(p.query).toBeUndefined();
            if (!p.cursor) {
              // Simulate daemon.cpp setting result.nextCursor = "" when nextCursorOf("job", body)
              // doesn't match descriptor payload's `next` key.
              return {
                result: { hasMore: false, nextCursor: "" },
                payload: Buffer.from(
                  JSON.stringify({ rows: [page1Job], next: '["job-page-1"]' }),
                  "utf8"
                )
              };
            }
            expect(p.cursor).toBe('["job-page-1"]');
            return {
              result: { hasMore: false, nextCursor: "" },
              payload: Buffer.from(JSON.stringify({ rows: [page2Job], next: null }), "utf8")
            };
          }
          if (method === "rows.get" && p.kind === "job") {
            expect(Array.isArray(p.columns)).toBe(true);
            const cols = p.columns as string[];
            expect(cols).toEqual(
              expect.arrayContaining([
                "id",
                "metadata_json",
                "error_message",
                "created_at",
                "updated_at",
                "graph",
                "params",
                "logs"
              ])
            );
            return {
              result: {},
              payload: Buffer.from(JSON.stringify(page1Job), "utf8")
            };
          }
          return fake.client.call(method, params);
        }
      };

      const repo = createDaemonRepository(genericClient);
      const listed = await repo.list("jobs", "1");
      expect(listed).toHaveLength(2);
      expect(listed.map((j) => j.id)).toEqual(["job-page-1", "job-page-2"]);
      expect(listed[0]).toMatchObject({
        id: "job-page-1",
        error_message: "node failed",
        created_at: "2026-01-01T00:00:00.000Z",
        updated_at: "2026-01-01T00:01:00.000Z",
        graph: { nodes: [{ id: "n1" }], edges: [] },
        params: { seed: 42 },
        logs: [{ level: "error", msg: "boom" }],
        metadata_json: { outputs: { text: "hello" } }
      });

      const fetched = await repo.get("jobs", "1", "job-page-1");
      expect(fetched).toMatchObject({
        id: "job-page-1",
        error_message: "node failed",
        created_at: "2026-01-01T00:00:00.000Z",
        updated_at: "2026-01-01T00:01:00.000Z",
        metadata_json: { outputs: { text: "hello" } }
      });
      expect(rpcCalls.filter((c) => c.method === "rows.list")).toHaveLength(2);
      expect(rpcCalls.filter((c) => c.method === "rows.get")).toHaveLength(1);
      fake.sqlite.close();
    }

    // 2. Older daemon with rows.read.v1 + sql.v1 WITHOUT store.generic.v1: falls back to SQL
    {
      const fake = createFakeDaemonSqlClient(true);
      const rpcCalls: string[] = [];
      const legacyClient: DaemonRepositoryClient = {
        ...fake.client,
        capabilities: new Set(["rows.read.v1", "sql.v1"]),
        async call(method: string, params?: Record<string, unknown>) {
          rpcCalls.push(method);
          return fake.client.call(method, params);
        }
      };

      const repo = createDaemonRepository(legacyClient);
      const saved = await repo.put("jobs", "1", {
        workflow_id: "wf-legacy",
        status: "failed",
        error_message: "legacy err",
        metadata_json: { outputs: { count: 3 } }
      });
      const fetched = await repo.get("jobs", "1", saved.id);
      const listed = await repo.list("jobs", "1");
      expect(rpcCalls).toEqual([]);
      expect(fetched).toMatchObject({
        id: saved.id,
        error_message: "legacy err",
        metadata_json: { outputs: { count: 3 } },
        created_at: saved.created_at,
        updated_at: saved.updated_at
      });
      expect(listed).toHaveLength(1);
      expect(listed[0]?.metadata_json).toEqual({ outputs: { count: 3 } });
      fake.sqlite.close();
    }
  });

  it("does not emit spurious daemon change-feed events or return true when SQL put/delete affects 0 rows", async () => {
    const fake = createFakeDaemonSqlClient(true);
    const repo = createDaemonRepository(fake.client);

    // 1. Local SQL put() targeting an ID owned by another user -> 0 rows affected, rolls back, 0 events
    const otherJob = await repo.put("jobs", "other-user", {
      id: "job-owned-by-other",
      workflow_id: "wf-1",
      status: "running"
    });
    expect(otherJob.id).toBe("job-owned-by-other");

    fake.calls.length = 0;
    await expect(
      repo.put("jobs", "1", {
        id: "job-owned-by-other",
        workflow_id: "wf-1",
        status: "failed"
      })
    ).rejects.toThrow("Resource ID is already owned by another user");
    expect(fake.calls.some((c) => Array.isArray(c.events) && c.events.length > 0)).toBe(false);
    expect(fake.calls.some((c) => c.method === "sql.tx.rollback")).toBe(true);
    expect(fake.calls.some((c) => c.method === "sql.tx.commit")).toBe(false);

    // 2. Local SQL delete() when row disappears concurrently between get() and DELETE -> returns false, 0 events
    const localJob = await repo.put("jobs", "1", {
      workflow_id: "wf-1",
      status: "running"
    });
    const origSqlQuery = fake.client.sqlQuery.bind(fake.client);
    let deleteDuringGet = true;
    fake.client.sqlQuery = async (sqlText, params, opts) => {
      const res = await origSqlQuery(sqlText, params, opts);
      if (deleteDuringGet && /FROM\s+"?nodetool_jobs"?/i.test(sqlText)) {
        deleteDuringGet = false;
        fake.sqlite.prepare("DELETE FROM nodetool_jobs WHERE id = ?").run(localJob.id);
      }
      return res;
    };
    fake.calls.length = 0;
    expect(await repo.delete("jobs", "1", localJob.id)).toBe(false);
    expect(fake.calls.some((c) => Array.isArray(c.events) && c.events.length > 0)).toBe(false);
    expect(fake.calls.some((c) => c.method === "sql.tx.rollback")).toBe(true);
    expect(fake.calls.some((c) => c.method === "sql.tx.commit")).toBe(false);

    // 3. Non-local SQL delete() when row disappears concurrently -> returns false
    const nonLocalJob = await repo.put("jobs", "alice", {
      workflow_id: "wf-1",
      status: "running"
    });
    let deleteNonLocalDuringGet = true;
    fake.client.sqlQuery = async (sqlText, params, opts) => {
      const res = await origSqlQuery(sqlText, params, opts);
      if (deleteNonLocalDuringGet && /FROM\s+"?nodetool_jobs"?/i.test(sqlText)) {
        deleteNonLocalDuringGet = false;
        fake.sqlite.prepare("DELETE FROM nodetool_jobs WHERE id = ?").run(nonLocalJob.id);
      }
      return res;
    };
    expect(await repo.delete("jobs", "alice", nonLocalJob.id)).toBe(false);
    fake.client.sqlQuery = origSqlQuery;
    fake.sqlite.close();
  });

  it("ignores explicit undefined properties in SQL put() on both insert and update while honoring explicit null", async () => {
    const fake = createFakeDaemonSqlClient(true);
    const repo = createDaemonRepository(fake.client);

    // Insert with explicit undefined on NOT NULL DEFAULT columns uses SQLite defaults
    const createdJob = await repo.put("jobs", "1", {
      workflow_id: "wf-1",
      status: undefined,
      project_id: undefined,
      job_type: undefined,
      retry_count: undefined,
      error: "initial error",
      params: { a: 1 }
    });
    expect(createdJob.status).toBe("scheduled");
    expect(createdJob.project_id).toBe("default");
    expect(createdJob.job_type).toBe("");
    expect(createdJob.retry_count).toBe(0);
    expect(createdJob.error).toBe("initial error");
    expect(createdJob.params).toEqual({ a: 1 });

    // Update with explicit undefined preserves existing values; explicit null clears nullable column
    fake.calls.length = 0;
    const updatedJob = await repo.put("jobs", "1", {
      id: createdJob.id,
      status: "completed",
      project_id: undefined,
      params: undefined,
      error: null
    });
    expect(updatedJob.status).toBe("completed");
    expect(updatedJob.project_id).toBe("default");
    expect(updatedJob.params).toEqual({ a: 1 });
    expect(updatedJob.error).toBeNull();

    // Update on non-default project with explicit project_id: undefined preserves project_id and event.projectId
    const scopedJob = await repo.put("jobs", "1", {
      workflow_id: "wf-1",
      project_id: "proj-keep",
      status: "running",
      name: "Keep Name"
    });
    fake.calls.length = 0;
    const updatedScoped = await repo.put("jobs", "1", {
      id: scopedJob.id,
      status: "completed",
      project_id: undefined,
      name: undefined
    });
    expect(updatedScoped.project_id).toBe("proj-keep");
    expect(updatedScoped.name).toBe("Keep Name");
    const commitCall = fake.calls.find((c) => c.method === "sql.tx.commit");
    expect(commitCall?.events).toEqual([
      expect.objectContaining({ kind: "job", id: scopedJob.id, projectId: "proj-keep", change: "updated" })
    ]);
    fake.sqlite.close();
  });
});
