import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DaemonSqliteError,
  isDaemonTransactionClosedError,
  type DaemonSqlDatabase,
  type DaemonSqlExecResult,
  type DaemonSqlQueryResult,
  type DaemonSqlSavepointAction,
  type DaemonSqlTxLease,
  type DaemonSqlValue
} from "@nodetool-ai/models-core/daemon-sqlite";
import { isSqliteUniqueError } from "@nodetool-ai/models-core/node-sqlite";

const initMasterKeySpy = vi.fn<() => Promise<string>>();

vi.mock("@nodetool-ai/security", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@nodetool-ai/security")>();
  return {
    ...actual,
    initMasterKey: async (...args: Parameters<typeof actual.initMasterKey>) => {
      initMasterKeySpy();
      return actual.initMasterKey(...args);
    }
  };
});

import {
  Asset,
  CloudLocalStore,
  DocumentMutations,
  Game,
  McpOauthClient,
  McpOauthGrant,
  McpOauthToken,
  ModelChangeEvent,
  ModelObserver,
  Project,
  RunEvent,
  Secret,
  Setting,
  Storyboard,
  Thread,
  Message,
  Workflow,
  Application,
  clearAllSecretCache,
  consumeCommittedDaemonTxEvent,
  credentialSource,
  enqueueDaemonTxEvent,
  getSecret,
  getSecrets,
  hasSecret,
  isHeldNotificationCommittedOnDaemon,
  modelChangeToDaemonWriteEvent,
  publishApplication,
  releaseApplicationVersion,
  reserveInvocation,
  setApplicationBudget,
  closeDb,
  commitFinishedStoryboard,
  compactStorage,
  emptyStoryboardDocument,
  executeRaw,
  executeRawQuery,
  executeRawWrite,
  findFinishResourceIds,
  getDbType,
  getPortableDb,
  getRawDb,
  getStorageStatus,
  initDaemonDb,
  initDb,
  inTransaction,
  isDaemonDb,
  pingDb,
  withHeldEffects,
  withSavepoint,
  withTransaction,
  DEFAULT_STORAGE_RETENTION_POLICY,
  restoreDeletedDocument,
  setDocumentRetentionDays,
  searchItems,
  workflows,
  type DaemonCloseableSqlClient,
  type DaemonWriteEvent
} from "../src/index.js";
import { applySqliteBaseline } from "../src/migrations/sqlite-baseline.js";
import { POST_BASELINE_TABLE_DDL } from "../src/migrations/versions.js";
import { eq } from "drizzle-orm";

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

interface RecordedCall {
  method: string;
  sql?: string;
  txId?: string;
  database?: DaemonSqlDatabase;
  action?: DaemonSqlSavepointAction;
  name?: string;
  params?: Record<string, unknown>;
  events?: readonly DaemonWriteEvent[];
}

interface FakeDaemonHandle {
  client: DaemonCloseableSqlClient;
  sqlite: DatabaseSync;
  calls: RecordedCall[];
  secrets: Map<string, string>;
  closed: boolean;
  interceptExec: ((sql: string, txId?: string) => Error | null) | null;
  interceptQuery: ((sql: string, txId?: string) => Error | null) | null;
}

function createFakeDaemonClient(): FakeDaemonHandle {
  const sqlite = new DatabaseSync(":memory:");
  applySqliteBaseline(sqlite);
  for (const statement of POST_BASELINE_TABLE_DDL) {
    sqlite.exec(statement);
  }

  const calls: RecordedCall[] = [];
  const secretsStore = new Map<string, string>();
  let activeTxId: string | null = null;
  let nextTx = 1;

  const handle: FakeDaemonHandle = {
    client: null as unknown as DaemonCloseableSqlClient,
    sqlite,
    calls,
    secrets: secretsStore,
    closed: false,
    interceptExec: null,
    interceptQuery: null
  };

  function toSqliteParams(params?: readonly DaemonSqlValue[]): SQLInputValue[] {
    return (params ?? []).map((v) => (typeof v === "boolean" ? (v ? 1 : 0) : v));
  }

  function assertAuthorized(sqlText: string): void {
    const trimmed = sqlText.trimStart();
    if (
      /^(PRAGMA|VACUUM|ATTACH|DETACH|BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE)\b/i.test(trimmed) ||
      /\b(nodetool_secrets|document_mutations|recovery_copies)\b/i.test(trimmed)
    ) {
      throw new FakeDaemonError("sql_error", "not authorized", {
        errcode: 23,
        extendedErrcode: 23,
        message: "not authorized"
      });
    }
  }

  function mapSqliteThrown(error: unknown, hadTx: boolean): never {
    const rec = error as { code?: string; errcode?: number; message?: string };
    if (rec.code === "ERR_SQLITE_ERROR") {
      const extended = typeof rec.errcode === "number" ? rec.errcode : 1;
      const primary = extended & 0xff;
      const closedBySqlite = hadTx && !sqlite.isTransaction;
      const errData: Record<string, unknown> = {
        errcode: primary,
        extendedErrcode: extended,
        message: rec.message ?? "SQLite error"
      };
      if (closedBySqlite) {
        errData.transactionClosed = true;
      }
      throw new FakeDaemonError("sql_error", rec.message ?? "SQLite error", errData);
    }
    throw error;
  }

  const client: DaemonCloseableSqlClient = {
    async sqlQuery(
      sqlText: string,
      params?: readonly DaemonSqlValue[],
      options?: { txId?: string; database?: DaemonSqlDatabase }
    ): Promise<DaemonSqlQueryResult> {
      calls.push({
        method: "sql.query",
        sql: sqlText,
        txId: options?.txId,
        database: options?.database
      });
      const forced = handle.interceptQuery?.(sqlText, options?.txId);
      if (forced) throw forced;
      assertAuthorized(sqlText);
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
      options?: { txId?: string; database?: DaemonSqlDatabase }
    ): Promise<DaemonSqlExecResult> {
      calls.push({
        method: "sql.exec",
        sql: sqlText,
        txId: options?.txId,
        database: options?.database
      });
      const forced = handle.interceptExec?.(sqlText, options?.txId);
      if (forced) throw forced;
      assertAuthorized(sqlText);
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

    async sqlTxSavepoint(
      txId: string,
      action: DaemonSqlSavepointAction,
      name: string
    ): Promise<void> {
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
      options?: { events?: readonly DaemonWriteEvent[] }
    ): Promise<void> {
      const commitCall: (typeof calls)[number] = {
        method: "sql.tx.commit",
        txId
      };
      if (options?.events) {
        commitCall.events = [...options.events];
      }
      calls.push(commitCall);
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

    async call(
      method: string,
      params?: Record<string, unknown>
    ): Promise<{ result: unknown; payload?: Uint8Array }> {
      const rpcCall: (typeof calls)[number] = { method };
      if (params) {
        rpcCall.params = { ...params };
      }
      calls.push(rpcCall);
      if (method === "secrets.list") {
        const list = [...secretsStore.keys()]
          .sort()
          .map((name) => ({ name, configured: true }));
        return { result: { secrets: list } };
      }
      if (method === "secrets.get") {
        const name = typeof params?.name === "string" ? params.name : "";
        if (!name) {
          throw new FakeDaemonError("validation", "secrets.get needs a name");
        }
        return { result: { value: secretsStore.has(name) ? secretsStore.get(name)! : null } };
      }
      if (method === "secrets.set") {
        const name = typeof params?.name === "string" ? params.name : "";
        const value = typeof params?.value === "string" ? params.value.trim() : "";
        if (!name) {
          throw new FakeDaemonError("validation", "secrets.set needs a name");
        }
        if (!value) {
          throw new FakeDaemonError("validation", "secrets.set needs a value that is not empty after the trim");
        }
        secretsStore.set(name, value);
        return { result: {} };
      }
      if (method === "secrets.remove") {
        const name = typeof params?.name === "string" ? params.name : "";
        if (!name) {
          throw new FakeDaemonError("validation", "secrets.remove needs a name");
        }
        if (!secretsStore.delete(name)) {
          throw new FakeDaemonError("not_found", `no secret is stored for ${name}`);
        }
        return { result: {} };
      }
      if (method.startsWith("mutations.")) {
        const kind = typeof params?.kind === "string" ? params.kind : "";
        const documentId = typeof params?.documentId === "string" ? params.documentId : "";
        const txId = typeof params?.txId === "string" ? params.txId : undefined;
        if (txId !== undefined && txId !== activeTxId) {
          throw new FakeDaemonError("not_found", "SQL transaction is not active");
        }
        if (!kind || kind.startsWith("__") || !documentId) {
          throw new FakeDaemonError("validation", "invalid mutations.* kind or documentId");
        }
        if (method === "mutations.find") {
          const mutationId = typeof params?.mutationId === "string" ? params.mutationId : "";
          if (!mutationId) throw new FakeDaemonError("validation", "mutationId required");
          const row = sqlite
            .prepare(
              "SELECT result_updated_at, schema_version, left_file_json FROM document_mutations WHERE kind = ? AND document_id = ? AND mutation_id = ? LIMIT 1"
            )
            .get(kind, documentId, mutationId) as
            | { result_updated_at: string; schema_version: number; left_file_json: string | null }
            | undefined;
          if (!row) return { result: { found: false } };
          return {
            result: {
              found: true,
              updatedAt: row.result_updated_at,
              schemaVersion: row.schema_version,
              leftFile: row.left_file_json ? JSON.parse(row.left_file_json) : null
            }
          };
        }
        if (method === "mutations.record") {
          const mutationId = typeof params?.mutationId === "string" ? params.mutationId : "";
          const updatedAt = typeof params?.updatedAt === "string" ? params.updatedAt : "";
          const schemaVersion = typeof params?.schemaVersion === "number" ? params.schemaVersion : 0;
          const leftFile = params?.leftFile ?? null;
          const createdAt = typeof params?.createdAt === "string" ? params.createdAt : new Date().toISOString();
          try {
            sqlite
              .prepare(
                "INSERT INTO document_mutations (id, kind, document_id, mutation_id, result_updated_at, schema_version, stripped_json, left_file_json, created_at) VALUES (?, ?, ?, ?, ?, ?, '[]', ?, ?)"
              )
              .run(
                `${kind}:${documentId}:${mutationId}`,
                kind,
                documentId,
                mutationId,
                updatedAt,
                schemaVersion,
                leftFile ? JSON.stringify(leftFile) : null,
                createdAt
              );
          } catch (error) {
            mapSqliteThrown(error, Boolean(txId));
          }
          return { result: {} };
        }
        if (method === "mutations.removeDocument") {
          const info = sqlite
            .prepare("DELETE FROM document_mutations WHERE kind = ? AND document_id = ?")
            .run(kind, documentId);
          return { result: { deleted: Number(info.changes) } };
        }
        if (method === "mutations.prune") {
          const beforeIso = typeof params?.beforeIso === "string" ? params.beforeIso : "";
          const limit = typeof params?.limit === "number" ? params.limit : 32;
          let deleted = 0;
          if (beforeIso) {
            const exp = sqlite
              .prepare("DELETE FROM document_mutations WHERE kind NOT LIKE '__%' AND created_at < ?")
              .run(beforeIso);
            deleted += Number(exp.changes);
          }
          const rows = sqlite
            .prepare(
              "SELECT id FROM document_mutations WHERE kind = ? AND document_id = ? ORDER BY created_at DESC, id DESC"
            )
            .all(kind, documentId) as Array<{ id: string }>;
          for (const extra of rows.slice(limit)) {
            sqlite.prepare("DELETE FROM document_mutations WHERE id = ?").run(extra.id);
            deleted += 1;
          }
          return { result: { deleted } };
        }
      }
      throw new FakeDaemonError("unsupported", `unknown method ${method}`);
    },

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

describe("initDaemonDb", () => {
  let fake: FakeDaemonHandle | null = null;

  afterEach(async () => {
    ModelObserver.clear();
    clearAllSecretCache();
    initMasterKeySpy.mockClear();
    setDocumentRetentionDays(null);
    await closeDb();
    if (fake && fake.sqlite.isOpen) {
      fake.sqlite.close();
    }
    fake = null;
  });

  it("initializes daemon SQLite mode, pings via sql.query, guards raw access, and respects ownsClient", async () => {
    fake = createFakeDaemonClient();
    initDaemonDb(fake.client);

    expect(getDbType()).toBe("sqlite");
    expect(isDaemonDb()).toBe(true);
    expect(() => getRawDb()).toThrow(/SQLite database not initialized/);
    expect(() => initDb(":memory:")).toThrow(/daemon SQLite connection is already active/);

    await pingDb();
    expect(fake.calls.at(-1)).toMatchObject({ method: "sql.query", sql: "select 1" });

    const status = await getStorageStatus("u1", DEFAULT_STORAGE_RETENTION_POLICY);
    expect(status.dialect).toBe("sqlite");
    expect(status.databaseBytes).toBeNull();
    expect(status.unusedBytes).toBeNull();
    await expect(compactStorage()).rejects.toThrow(/daemon SQLite connection/);

    // Unowned client stays open on closeDb()
    await closeDb();
    expect(isDaemonDb()).toBe(false);
    expect(fake.closed).toBe(false);

    // Owned client closes on closeDb()
    initDaemonDb(fake.client, { ownsClient: true });
    await closeDb();
    expect(fake.closed).toBe(true);
  });

  it("supports withTransaction commit, rollback, nested join, and transactionClosed handling", async () => {
    fake = createFakeDaemonClient();
    initDaemonDb(fake.client);

    const saved = await withTransaction(async () => {
      expect(inTransaction()).toBe(true);
      await withTransaction(async () => {
        await Setting.create<Setting>({ user_id: "u1", key: "theme", value: "dark" });
      });
      await Setting.create<Setting>({ user_id: "u1", key: "lang", value: "en" });
      return "ok";
    });
    expect(saved).toBe("ok");
    expect(inTransaction()).toBe(false);
    expect((await Setting.find("u1", "theme"))?.value).toBe("dark");
    expect((await Setting.find("u1", "lang"))?.value).toBe("en");

    // Only one sql.tx.begin/commit for the nested transaction
    const txMethods = fake.calls
      .filter((c) => c.method.startsWith("sql.tx."))
      .map((c) => c.method);
    expect(txMethods).toEqual(["sql.tx.begin", "sql.tx.commit"]);

    // Rollback on throw reverts all writes
    fake.calls.length = 0;
    await expect(
      withTransaction(async () => {
        await Setting.create<Setting>({ user_id: "u1", key: "rolled_back", value: "yes" });
        throw new Error("abort tx");
      })
    ).rejects.toThrow("abort tx");
    expect(fake.calls.map((c) => c.method)).toEqual([
      "sql.tx.begin",
      "sql.exec",
      "sql.tx.rollback"
    ]);
    expect(await Setting.find("u1", "rolled_back")).toBeNull();

    // transactionClosed: true skips redundant sql.tx.rollback
    fake.calls.length = 0;
    fake.interceptExec = () =>
      new FakeDaemonError("sql_error", "UNIQUE constraint failed", {
        errcode: 19,
        extendedErrcode: 2067,
        message: "UNIQUE constraint failed: app_settings.id",
        transactionClosed: true
      });
    let caught: unknown;
    try {
      await withTransaction(async () => {
        await Setting.create<Setting>({ user_id: "u1", key: "closed_tx", value: "x" });
      });
    } catch (error) {
      caught = error;
    }
    fake.interceptExec = null;
    expect(caught).toBeInstanceOf(DaemonSqliteError);
    expect(isDaemonTransactionClosedError(caught)).toBe(true);
    expect(isSqliteUniqueError(caught)).toBe(true);
    expect(fake.calls.map((c) => c.method)).toEqual(["sql.tx.begin", "sql.exec"]);
  });

  it("supports withSavepoint rollback while outer transaction continues", async () => {
    fake = createFakeDaemonClient();
    initDaemonDb(fake.client);

    await withTransaction(async () => {
      await Setting.create<Setting>({ user_id: "u1", key: "outer_before", value: "1" });
      await expect(
        withSavepoint(async () => {
          await Setting.create<Setting>({ user_id: "u1", key: "inner_fail", value: "bad" });
          await expect(
            withSavepoint(async () => {
              await Setting.create<Setting>({ user_id: "u1", key: "nested_inner", value: "also_bad" });
              throw new Error("nested boom");
            })
          ).rejects.toThrow("nested boom");
          throw new Error("inner boom");
        })
      ).rejects.toThrow("inner boom");
      await Setting.create<Setting>({ user_id: "u1", key: "outer_after", value: "2" });
    });

    expect((await Setting.find("u1", "outer_before"))?.value).toBe("1");
    expect(await Setting.find("u1", "inner_fail")).toBeNull();
    expect(await Setting.find("u1", "nested_inner")).toBeNull();
    expect((await Setting.find("u1", "outer_after"))?.value).toBe("2");

    const spCalls = fake.calls.filter((c) => c.method === "sql.tx.savepoint");
    expect(spCalls.map((c) => `${c.action}:${c.name}`)).toEqual([
      "create:nt_sp_1",
      "create:nt_sp_2",
      "rollback:nt_sp_2",
      "release:nt_sp_2",
      "rollback:nt_sp_1",
      "release:nt_sp_1"
    ]);
  });

  it("captures notifications in withHeldEffects and discards rolled-back savepoint notifications", async () => {
    fake = createFakeDaemonClient();
    initDaemonDb(fake.client);

    const liveEvents: string[] = [];
    ModelObserver.subscribe((instance, event) => {
      liveEvents.push(`${event}:${String(instance.partitionValue())}`);
    });

    const { result, held } = await withHeldEffects(async () => {
      const kept = await Setting.create<Setting>({ user_id: "u1", key: "kept", value: "yes" });
      await expect(
        withSavepoint(async () => {
          await Setting.create<Setting>({ user_id: "u1", key: "reverted", value: "no" });
          throw new Error("undo savepoint");
        })
      ).rejects.toThrow("undo savepoint");
      const alsoKept = await Setting.create<Setting>({ user_id: "u1", key: "also_kept", value: "yes" });
      return { keptId: kept.id, alsoKeptId: alsoKept.id };
    });

    expect(liveEvents).toEqual([]);
    expect(held.map((n) => `${n.event}:${String(n.instance.partitionValue())}`)).toEqual([
      `${ModelChangeEvent.CREATED}:${result.keptId}`,
      `${ModelChangeEvent.CREATED}:${result.alsoKeptId}`
    ]);
    expect(await Setting.find("u1", "reverted")).toBeNull();
    expect((await Setting.find("u1", "kept"))?.value).toBe("yes");
    expect((await Setting.find("u1", "also_kept"))?.value).toBe("yes");
  });

  it("routes executeRawQuery and executeRawWrite with txId forwarding inside transactions", async () => {
    fake = createFakeDaemonClient();
    initDaemonDb(fake.client);

    await Setting.create<Setting>({ user_id: "u1", key: "raw_key", value: "v1" });
    fake.calls.length = 0;

    // Outside transaction: txId is undefined
    const readOut = await executeRawQuery(
      "SELECT key, value FROM nodetool_settings WHERE user_id = ?",
      ["u1"]
    );
    expect(readOut.rows).toEqual([{ key: "raw_key", value: "v1" }]);
    expect(fake.calls.at(-1)).toMatchObject({ method: "sql.query", txId: undefined });

    const writeOut = await executeRawWrite(
      "UPDATE nodetool_settings SET value = ? WHERE user_id = ? AND key = ? RETURNING id, value",
      ["v2", "u1", "raw_key"]
    );
    expect(writeOut.changes).toBe(1);
    expect(writeOut.rows).toHaveLength(1);
    expect(writeOut.rows[0]?.value).toBe("v2");
    expect(fake.calls.at(-1)).toMatchObject({ method: "sql.exec", txId: undefined });

    // Inside transaction: txId is forwarded on both query and write
    fake.calls.length = 0;
    await withTransaction(async () => {
      const readIn = await executeRawQuery(
        "SELECT value FROM nodetool_settings WHERE user_id = ? AND key = ?",
        ["u1", "raw_key"]
      );
      expect(readIn.rows).toEqual([{ value: "v2" }]);

      const writeIn = await executeRawWrite(
        "UPDATE nodetool_settings SET value = ? WHERE user_id = ? AND key = ? RETURNING value",
        ["v3", "u1", "raw_key"]
      );
      expect(writeIn.rows).toEqual([{ value: "v3" }]);

      // Backward-compatible executeRaw also forwards txId and classifies read vs write
      const compatRead = await executeRaw(
        "SELECT value FROM nodetool_settings WHERE user_id = 'u1' AND key = 'raw_key'"
      );
      expect(compatRead.rows).toEqual([{ value: "v3" }]);
    });

    const queryCalls = fake.calls.filter((c) => c.method === "sql.query");
    const execCalls = fake.calls.filter((c) => c.method === "sql.exec");
    expect(queryCalls).toHaveLength(2);
    expect(execCalls).toHaveLength(1);
    const txId = queryCalls[0]?.txId;
    expect(txId).toMatch(/^tx-\d+$/);
    expect(queryCalls[1]?.txId).toBe(txId);
    expect(execCalls[0]?.txId).toBe(txId);
  });

  it("runs Personal-project migration and rolls back Project.deleteOwned after a raw write failure", async () => {
    fake = createFakeDaemonClient();
    initDaemonDb(fake.client);

    // Seed loose legacy rows under "default" + a search index row + a dangling project_id row
    const looseWf = await Workflow.create<Workflow>({
      user_id: "u1",
      project_id: "default",
      name: "Loose WF",
      description: "",
      tags: [],
      access: "private",
      graph: { nodes: [], edges: [] },
      run_mode: "workflow"
    });
    const looseAsset = await Asset.create<Asset>({
      user_id: "u1",
      project_id: "default",
      name: "loose.png",
      content_type: "image/png"
    });
    const looseBoard = await Storyboard.create<Storyboard>({
      user_id: "u1",
      project_id: "default",
      name: "Loose Board",
      document: JSON.stringify(emptyStoryboardDocument())
    });
    const now = new Date().toISOString();
    await getPortableDb().insert(searchItems).values({
      id: "si_loose_1",
      user_id: "u1",
      project_id: "default",
      resource_type: "workflow",
      resource_id: looseWf.id,
      kind: "workflow",
      title: "Loose WF",
      created_at: now,
      updated_at: now
    });
    // Dangling row referencing a non-existent project (inserted via raw SQL to bypass model guard)
    await executeRawWrite(
      `INSERT INTO nodetool_workflows (id, user_id, project_id, name, description, tags, access, graph, run_mode, created_at, updated_at)
       VALUES ('wf_dangling_1', 'u1', 'missing_proj_id', 'Dangling', '', '[]', 'private', '{"nodes":[],"edges":[]}', 'workflow', '${now}', '${now}')`
    );

    fake.calls.length = 0;
    const report = await Project.migrateToPersonal("u1");
    expect(report.project.id).toBe("personal:u1");
    expect(report.migrated).toBe(3);
    expect(report.dangling).toBe(1);

    // Every loose row and its search item moved to personal:u1
    expect((await Workflow.get<Workflow>(looseWf.id))?.project_id).toBe("personal:u1");
    expect((await Asset.get<Asset>(looseAsset.id))?.project_id).toBe("personal:u1");
    expect((await Storyboard.get<Storyboard>(looseBoard.id))?.project_id).toBe("personal:u1");
    const [siRow] = await getPortableDb()
      .select({ project_id: searchItems.project_id })
      .from(searchItems)
      .where(eq(searchItems.id, "si_loose_1"));
    expect(siRow?.project_id).toBe("personal:u1");

    // Verify UPDATE ... RETURNING id went via sql.exec and SELECT COUNT(*) via sql.query
    const migrationExecs = fake.calls.filter(
      (c) => c.method === "sql.exec" && c.sql?.includes("RETURNING id")
    );
    const migrationReads = fake.calls.filter(
      (c) => c.method === "sql.query" && c.sql?.includes("SELECT COUNT(*)")
    );
    expect(migrationExecs.length).toBeGreaterThanOrEqual(14);
    expect(migrationReads).toHaveLength(12);

    // Now create a dedicated project with owned rows and force a raw write failure mid-deletion
    const proj = await Project.create<Project>({
      user_id: "u1",
      name: "Doomed Project"
    });
    const projThread = await Thread.create<Thread>({
      user_id: "u1",
      project_id: proj.id,
      title: "Project Thread"
    });
    const projMsg = await Message.create<Message>({
      user_id: "u1",
      thread_id: projThread.id,
      role: "user",
      content: "hello"
    });
    const projWf = await Workflow.create<Workflow>({
      user_id: "u1",
      project_id: proj.id,
      name: "Proj WF",
      description: "",
      tags: [],
      access: "private",
      graph: { nodes: [], edges: [] },
      run_mode: "workflow"
    });

    // Fail AFTER DELETE FROM nodetool_messages (a raw write) has already run inside deleteOwned
    fake.calls.length = 0;
    let sawMessagesDelete = false;
    fake.interceptExec = (sqlText) => {
      if (sqlText.startsWith("DELETE FROM nodetool_messages")) {
        sawMessagesDelete = true;
        return null;
      }
      if (sqlText.startsWith("DELETE FROM nodetool_workflows")) {
        return new FakeDaemonError("sql_error", "simulated failure after raw write", {
          errcode: 1,
          extendedErrcode: 1,
          message: "simulated failure after raw write"
        });
      }
      return null;
    };

    await expect(Project.deleteOwned("u1", proj.id)).rejects.toThrow(
      /simulated failure after raw write/
    );
    fake.interceptExec = null;

    expect(sawMessagesDelete).toBe(true);
    expect(fake.calls.some((c) => c.method === "sql.tx.rollback")).toBe(true);

    // Entire deletion rolled back: project is NOT tombstoned and messages + workflow still exist
    const survivingProject = await Project.findOwned("u1", proj.id);
    expect(survivingProject).not.toBeNull();
    expect(survivingProject?.deleted_at).toBeNull();
    expect(await Message.get<Message>(projMsg.id)).not.toBeNull();
    expect(await Workflow.get<Workflow>(projWf.id)).not.toBeNull();

    // Without the forced failure, deletion commits cleanly
    expect(await Project.deleteOwned("u1", proj.id)).toBe(true);
    expect(await Project.findOwned("u1", proj.id)).toBeNull();
    expect(await Message.get<Message>(projMsg.id)).toBeNull();
    expect(await Workflow.get<Workflow>(projWf.id)).toBeNull();
  });

  it("runs converted models cleanly over initDaemonDb", async () => {
    fake = createFakeDaemonClient();
    initDaemonDb(fake.client);

    // 1. Setting.upsertManyIf
    expect(
      await Setting.upsertManyIf("u1", { key: "k1", expected: null }, [
        { key: "k1", value: "v1" },
        { key: "k2", value: "v2" }
      ])
    ).toBe(true);
    expect(
      await Setting.upsertManyIf("u1", { key: "k1", expected: "wrong" }, [
        { key: "k1", value: "v3" }
      ])
    ).toBe(false);
    expect((await Setting.find("u1", "k1"))?.value).toBe("v1");
    expect((await Setting.find("u1", "k2"))?.value).toBe("v2");

    // 2. Asset.applyBatch (commit + rollback on missing id)
    const a1 = await Asset.create<Asset>({
      user_id: "u1",
      name: "one.png",
      content_type: "image/png"
    });
    const a2 = await Asset.create<Asset>({
      user_id: "u1",
      name: "two.png",
      content_type: "image/png"
    });
    await expect(
      Asset.applyBatch("u1", {
        updates: [{ id: a1.id, workspace_path: "should/rollback.png" }],
        deleteIds: ["missing_asset_id"]
      })
    ).rejects.toThrow(/was not found/);
    expect((await Asset.find("u1", a1.id))?.workspace_path).toBeNull();

    const batchRes = await Asset.applyBatch("u1", {
      updates: [{ id: a1.id, workspace_path: "moved/one.png", size: 123 }],
      deleteIds: [a2.id]
    });
    expect(batchRes.updated[0]?.workspace_path).toBe("moved/one.png");
    expect(batchRes.updated[0]?.size).toBe(123);
    expect(batchRes.deleted[0]?.id).toBe(a2.id);
    expect(await Asset.find("u1", a2.id)).toBeNull();

    // 3. McpOauthClient / Grant / Token (mintPair, rotateRefresh, revokeGrantTokens)
    const oauthClient = await McpOauthClient.create({
      client_name: "Daemon Test Client",
      redirect_uris: ["http://127.0.0.1:9999/cb"]
    });
    const grant = await McpOauthGrant.create({
      client_id: oauthClient.id,
      client_name: "Daemon Test Client",
      user_id: "u1",
      resource: "http://127.0.0.1:8000/mcp",
      scope: "mcp:tools"
    });
    const pair = await McpOauthToken.mintPair(grant.id);
    const verified = await McpOauthToken.verifyAccess(pair.accessToken);
    expect(verified?.userId).toBe("u1");
    const rotated = await McpOauthToken.rotateRefresh(pair.refreshToken);
    expect(rotated && "accessToken" in rotated).toBe(true);
    await McpOauthToken.revokeGrantTokens(grant.id);
    expect(await McpOauthToken.verifyAccess(pair.accessToken)).toBeNull();

    // 4. FinishStoryboard (commitFinishedStoryboard + findFinishResourceIds)
    const board = await Storyboard.create<Storyboard>({
      user_id: "u1",
      name: "Cut 1",
      document: JSON.stringify(emptyStoryboardDocument())
    });
    const finished = await commitFinishedStoryboard({
      board,
      document: { tracks: [], clips: [], markers: [] },
      width: 1920,
      height: 1080,
      durationMs: 5000
    });
    expect(finished.board.timeline_id).toBe(finished.timeline.id);
    expect(
      await findFinishResourceIds("storyboard", board.id.slice(0, 12), "u1")
    ).toEqual([board.id]);

    // 5. Game + RunEvent
    const game = await Game.insertNew({
      id: "0123456789abcdef0123456789abcdef",
      userId: "u1",
      projectId: "default",
      workspaceId: "ws-1",
      name: "Arcade",
      revision: "rev-0"
    });
    expect(game).not.toBeNull();
    const published = await Game.publish(
      "u1",
      game!.id,
      game!.current_revision,
      "rev-1",
      game!.draft_updated_at,
      undefined,
      "initial release"
    );
    expect(published?.current_revision).toBe("rev-1");

    const ev0 = await RunEvent.appendEvent("run_1", "RunCreated", { ok: true });
    const ev1 = await RunEvent.appendEvent("run_1", "RunCompleted", { ok: true });
    expect([ev0.seq, ev1.seq]).toEqual([0, 1]);

    // 6. DeletedDocument (runDocumentTransaction) + saveKeepingRevision
    const wf = await Workflow.create<Workflow>({
      user_id: "u1",
      name: "Versioned WF",
      description: "",
      tags: [],
      access: "private",
      graph: { nodes: [], edges: [] },
      run_mode: "workflow"
    });
    const keptWf = await Workflow.updateFieldsIfUnchanged(
      wf.id,
      wf.updated_at,
      { name: "Versioned WF v2" },
      undefined,
      { name: "v1 backup", saveType: "manual" }
    );
    expect(keptWf?.name).toBe("Versioned WF v2");

    setDocumentRetentionDays(7);
    expect(await Workflow.deleteOwned("u1", wf.id)).toBe(true);
    expect(await Workflow.get<Workflow>(wf.id)).toBeNull();
    const restored = await restoreDeletedDocument("u1", "workflow", wf.id);
    expect(restored).toEqual({ outcome: "restored" });
    expect((await Workflow.get<Workflow>(wf.id))?.name).toBe("Versioned WF v2");

    // 7. CloudLocalStore works without issuing any PRAGMA statements
    const scope = {
      userId: "u1",
      serverKey: "a1b2c3d4e5f60718",
      accountId: "acc-1"
    };
    const docRef = { kind: "workflow", documentId: wf.id };
    const base = { updatedAt: "2026-12-10T10:00:00.000Z", contentHash: "h0" };
    const draftId = await CloudLocalStore.putDraft(scope, docRef, base, '{"v":1}');
    const outcome = await CloudLocalStore.acceptSave(
      scope,
      docRef,
      draftId,
      base,
      { updatedAt: "2026-12-10T10:01:00.000Z", contentHash: "h1" },
      { role: "editor", options: { allow_history: false, allow_download: false, allow_duplicate: false } }
    );
    expect(outcome).toBe("deleted");
    expect(fake.calls.some((c) => c.sql && /\bPRAGMA\b/i.test(c.sql))).toBe(false);

    // 8. Application publish, release, and budget reservation
    const app = await Application.create<Application>({
      user_id: "u1",
      name: "Mini App",
      definition: {
        id: "mini-app",
        name: "Mini App",
        version: 1,
        variables: [],
        resources: [],
        operations: [],
        widgets: []
      }
    });
    const rel1 = await publishApplication(app, { changelog: "v1" });
    const rel2 = await publishApplication(app, { changelog: "v2" });
    expect(rel1.version).toBe(1);
    expect(rel2.version).toBe(2);
    const promoted = await releaseApplicationVersion(app.id, 1, "u1");
    expect(promoted?.version).toBe(1);
    expect(promoted?.released).toBe(true);

    await setApplicationBudget(app.id, {
      period: "day",
      maxUsd: 10,
      maxInvocations: 5
    });
    const reservation = await reserveInvocation({
      applicationId: app.id,
      version: 1,
      invocationId: "inv_1",
      operationId: "op_1",
      userId: "u1",
      estimatedUsd: 1
    });
    expect(reservation.allowed).toBe(true);

    // Verify workflows table readable through portable Drizzle query
    const wfRows = await getPortableDb()
      .select({ id: workflows.id })
      .from(workflows)
      .where(eq(workflows.id, wf.id));
    expect(wfRows).toEqual([{ id: wf.id }]);
  });

  it("routes Secret model and getSecret through daemon secrets.* RPCs without SQL or keytar", async () => {
    fake = createFakeDaemonClient();
    initDaemonDb(fake.client);

    // Upsert stores plaintext via secrets.set without touching initMasterKey or nodetool_secrets SQL
    const created = await Secret.upsert({
      userId: "1",
      key: "DAEMON_TEST_SECRET_A",
      value: "sk-daemon-123",
      description: "Test key A"
    });
    expect(created.user_id).toBe("1");
    expect(created.key).toBe("DAEMON_TEST_SECRET_A");
    expect(fake.secrets.get("DAEMON_TEST_SECRET_A")).toBe("sk-daemon-123");

    await Secret.upsert({
      userId: "1",
      key: "DAEMON_TEST_SECRET_B",
      value: "fal-daemon-456"
    });

    // Secret.find + getDecryptedValue
    const found = await Secret.find("1", "DAEMON_TEST_SECRET_A");
    expect(found).not.toBeNull();
    expect(found?.key).toBe("DAEMON_TEST_SECRET_A");
    expect(await found!.getDecryptedValue()).toBe("sk-daemon-123");
    expect(await Secret.find("1", "MISSING_KEY")).toBeNull();

    // Secret.findByKeys
    const batch = await Secret.findByKeys("1", ["DAEMON_TEST_SECRET_A", "DAEMON_TEST_SECRET_B", "UNKNOWN"]);
    expect(batch.map((s) => s.key).sort()).toEqual(["DAEMON_TEST_SECRET_A", "DAEMON_TEST_SECRET_B"]);

    // Secret.listForUser + Secret.listAll
    const [listed, cursor] = await Secret.listForUser("1", 10);
    expect(cursor).toBe("");
    expect(listed.map((s) => s.key)).toEqual(["DAEMON_TEST_SECRET_A", "DAEMON_TEST_SECRET_B"]);
    const [page1, page1Cursor] = await Secret.listForUser("1", 1);
    expect(page1.map((s) => s.key)).toEqual(["DAEMON_TEST_SECRET_A"]);
    expect(page1Cursor).toBe("DAEMON_TEST_SECRET_A");
    const allSecrets = await Secret.listAll(10);
    expect(allSecrets.map((s) => s.key)).toEqual(["DAEMON_TEST_SECRET_A", "DAEMON_TEST_SECRET_B"]);

    // getSecret / getSecrets / hasSecret / credentialSource
    expect(await getSecret("DAEMON_TEST_SECRET_A", "1")).toBe("sk-daemon-123");
    const resolvedMap = await getSecrets(["DAEMON_TEST_SECRET_A", "DAEMON_TEST_SECRET_B", "ABSENT"], "1");
    expect(resolvedMap.get("DAEMON_TEST_SECRET_A")).toBe("sk-daemon-123");
    expect(resolvedMap.get("DAEMON_TEST_SECRET_B")).toBe("fal-daemon-456");
    expect(resolvedMap.get("ABSENT")).toBeNull();
    expect(await hasSecret("DAEMON_TEST_SECRET_B", "1")).toBe(true);
    expect(await hasSecret("ABSENT", "1")).toBe(false);
    expect(await credentialSource("DAEMON_TEST_SECRET_A", "1")).toBe("user");

    // Non-local owner enforcement (only owner "1" is served by the local daemon)
    expect(await Secret.find("user-2", "DAEMON_TEST_SECRET_A")).toBeNull();
    expect(await Secret.findByKeys("user-2", ["DAEMON_TEST_SECRET_A"])).toEqual([]);
    expect(await Secret.listForUser("user-2")).toEqual([[], ""]);
    expect(await Secret.deleteSecret("user-2", "DAEMON_TEST_SECRET_A")).toBe(false);
    expect(await getSecret("DAEMON_TEST_SECRET_A", "user-2")).toBeNull();
    await expect(
      Secret.upsert({ userId: "user-2", key: "DAEMON_TEST_SECRET_A", value: "nope" })
    ).rejects.toThrow(/local owner "1"/);
    await expect(
      Secret.upsertEncrypted({ userId: "1", key: "X", encryptedValue: "cipher" })
    ).rejects.toThrow(/Secret\.upsert/);

    // Secret.deleteSecret + instance secret.delete()
    expect(await Secret.deleteSecret("1", "DAEMON_TEST_SECRET_A")).toBe(true);
    expect(await Secret.deleteSecret("1", "DAEMON_TEST_SECRET_A")).toBe(false);
    clearAllSecretCache();
    expect(await Secret.find("1", "DAEMON_TEST_SECRET_A")).toBeNull();
    expect(await getSecret("DAEMON_TEST_SECRET_A", "1")).toBeNull();

    const secretB = await Secret.find("1", "DAEMON_TEST_SECRET_B");
    expect(secretB).not.toBeNull();
    await secretB!.delete();
    expect(await Secret.find("1", "DAEMON_TEST_SECRET_B")).toBeNull();

    // Never touched nodetool_secrets via SQL and never invoked initMasterKey/keytar
    expect(initMasterKeySpy).not.toHaveBeenCalled();
    expect(
      fake.calls.some((c) => c.sql && /\bnodetool_secrets\b/i.test(c.sql))
    ).toBe(false);
    const secretRpcs = fake.calls
      .filter((c) => c.method.startsWith("secrets."))
      .map((c) => c.method);
    expect(secretRpcs).toContain("secrets.set");
    expect(secretRpcs).toContain("secrets.list");
    expect(secretRpcs).toContain("secrets.get");
    expect(secretRpcs).toContain("secrets.remove");
  });

  it("attaches queued daemon transaction events to sql.tx.commit and drops rolled-back savepoint events", async () => {
    fake = createFakeDaemonClient();
    initDaemonDb(fake.client);

    // Outside a transaction, enqueueDaemonTxEvent returns false
    expect(
      enqueueDaemonTxEvent({ kind: "setting", id: "outside", change: "created" })
    ).toBe(false);

    await withTransaction(async () => {
      const kept = await Setting.create<Setting>({ user_id: "1", key: "k_keep", value: "1" });
      expect(
        enqueueDaemonTxEvent({ kind: "setting", id: kept.id, change: "created" })
      ).toBe(true);

      await expect(
        withSavepoint(async () => {
          const reverted = await Setting.create<Setting>({
            user_id: "1",
            key: "k_drop",
            value: "0"
          });
          expect(
            enqueueDaemonTxEvent({ kind: "setting", id: reverted.id, change: "created" })
          ).toBe(true);
          throw new Error("rollback savepoint");
        })
      ).rejects.toThrow("rollback savepoint");
    });

    const commitCall = fake.calls.find((c) => c.method === "sql.tx.commit");
    expect(commitCall?.events).toHaveLength(1);
    expect(commitCall?.events?.[0]?.kind).toBe("setting");
    expect(commitCall?.events?.[0]?.change).toBe("created");
  });

  it("TSA10: guards all inherited DBModel methods on Secret so zero SQL ever touches nodetool_secrets", async () => {
    fake = createFakeDaemonClient();
    initDaemonDb(fake.client);

    await Secret.upsert({ userId: "1", key: "GUARDED_KEY", value: "v1" });
    await Secret.upsert({ userId: "1", key: "GUARDED_KEY_2", value: "v2" });

    // Inherited get / getForUser / getMany route through secrets.* with owner checks
    const byGet = await Secret.get<Secret>("GUARDED_KEY");
    expect(byGet?.key).toBe("GUARDED_KEY");
    expect(await Secret.get<Secret>("MISSING_KEY")).toBeNull();

    const byForUser = await Secret.getForUser<Secret>("1", "GUARDED_KEY");
    expect(byForUser?.key).toBe("GUARDED_KEY");
    expect(await Secret.getForUser<Secret>("user-2", "GUARDED_KEY")).toBeNull();
    expect(await Secret.getForUser<Secret>("1", "MISSING_KEY")).toBeNull();

    const many = await Secret.getMany<Secret>(["GUARDED_KEY", "GUARDED_KEY_2", "MISSING"]);
    expect(many.map((s) => s.key).sort()).toEqual(["GUARDED_KEY", "GUARDED_KEY_2"]);

    // Inherited reload() routes through secrets.* without SQL
    const found = await Secret.find("1", "GUARDED_KEY");
    expect(found).not.toBeNull();
    await expect(found!.reload()).resolves.toBe(found);

    // Reload throws when deleted
    await Secret.deleteSecret("1", "GUARDED_KEY");
    await expect(found!.reload()).rejects.toThrow(/Item not found/);

    // Inherited write methods reject before touching SQL
    await expect(
      Secret.create<Secret>({ user_id: "1", key: "NO_SQL", encrypted_value: "x" })
    ).rejects.toThrow(/Secret\.upsert/);
    const inst = new Secret({ user_id: "1", key: "NO_SQL", encrypted_value: "x" });
    await expect(inst.save()).rejects.toThrow(/Secret\.upsert/);
    await expect(inst.insertIfAbsent()).rejects.toThrow(/Secret\.upsert/);
    await expect(inst.update({ description: "nope" })).rejects.toThrow(/Secret\.upsert/);

    // Zero SQL queries touched nodetool_secrets
    expect(fake.calls.some((c) => c.sql && /\bnodetool_secrets\b/i.test(c.sql))).toBe(false);
  });

  it("TSB9: withHeldEffects attaches held notifications to sql.tx.commit atomically while keeping local observer delivery after commit", async () => {
    fake = createFakeDaemonClient();
    initDaemonDb(fake.client);

    const localObserved: Array<{ id: string; event: ModelChangeEvent }> = [];
    ModelObserver.subscribe((instance, event) => {
      localObserved.push({ id: String(instance.partitionValue()), event });
    });

    // 1. Committed withHeldEffects attaches held events to sql.tx.commit, skips rolled-back savepoint,
    //    and withholds local ModelObserver delivery until caller replays after commit.
    const { result: wf, held } = await withHeldEffects(async () => {
      const created = await Workflow.create<Workflow>({
        user_id: "1",
        name: "Atomic Flow",
        project_id: "default",
        graph: { nodes: [], edges: [] }
      });

      await expect(
        withSavepoint(async () => {
          await Setting.create<Setting>({ user_id: "1", key: "sp_dropped", value: "0" });
          throw new Error("rollback inner");
        })
      ).rejects.toThrow("rollback inner");

      // Local observer must still NOT have fired before commit
      expect(localObserved).toHaveLength(0);
      return created;
    });

    // Local observer still withheld until caller replays after commit
    expect(localObserved).toHaveLength(0);
    expect(held).toHaveLength(1);
    expect(held[0]?.instance).toBe(wf);

    // Daemon sql.tx.commit carried the Workflow event atomically (and NOT the rolled-back Setting)
    const commits = fake.calls.filter((c) => c.method === "sql.tx.commit");
    expect(commits).toHaveLength(1);
    expect(commits[0]?.events).toEqual([
      expect.objectContaining({
        kind: "workflow",
        id: wf.id,
        change: "created"
      })
    ]);

    // Dedup helpers confirm held notification was committed on sql.tx.commit (once-only consume)
    expect(isHeldNotificationCommittedOnDaemon(held[0]!)).toBe(true);
    const mapped = modelChangeToDaemonWriteEvent(held[0]!.instance, held[0]!.event, held[0]!.meta);
    expect(mapped).not.toBeNull();
    expect(consumeCommittedDaemonTxEvent(mapped!)).toBe(true);
    expect(consumeCommittedDaemonTxEvent(mapped!)).toBe(false);

    // 2. Failed withHeldEffects publishes zero daemon events and zero local notifications
    fake.calls.length = 0;
    await expect(
      withHeldEffects(async () => {
        await Workflow.create<Workflow>({
          user_id: "1",
          name: "Rolled Back Flow",
          project_id: "default",
          graph: { nodes: [], edges: [] }
        });
        throw new Error("abort outer");
      })
    ).rejects.toThrow("abort outer");
    expect(fake.calls.filter((c) => c.method === "sql.tx.commit")).toHaveLength(0);
    expect(fake.calls.filter((c) => c.method === "sql.tx.rollback")).toHaveLength(1);
    expect(localObserved).toHaveLength(0);
  });

  it("NEW1: routes DocumentMutations through guarded mutations.* RPCs with active txId forwarding and zero SQL on document_mutations", async () => {
    fake = createFakeDaemonClient();
    initDaemonDb(fake.client);

    const mutA = "a".repeat(32);
    const mutB = "b".repeat(32);
    const docId = "wf-mut-1";

    // Standalone find -> null
    expect(await DocumentMutations.find("workflow", docId, mutA)).toBeNull();

    // Inside withHeldEffects: record + find run with active txId, rolled-back savepoint does not persist
    await withHeldEffects(async () => {
      await DocumentMutations.record("workflow", docId, mutA, {
        updatedAt: "2026-12-10T10:00:00.000Z",
        schemaVersion: 2,
        leftFile: { project_id: "p1", file_path: "Workflows/a.workflow.json", file_hash: "h1" }
      });
      const inTx = await DocumentMutations.find("workflow", docId, mutA);
      expect(inTx).toEqual({
        updatedAt: "2026-12-10T10:00:00.000Z",
        schemaVersion: 2,
        leftFile: { project_id: "p1", file_path: "Workflows/a.workflow.json", file_hash: "h1" }
      });

      await expect(
        withSavepoint(async () => {
          await DocumentMutations.record("workflow", docId, mutB, {
            updatedAt: "2026-12-10T10:01:00.000Z",
            schemaVersion: 2
          });
          throw new Error("rollback mutB");
        })
      ).rejects.toThrow("rollback mutB");
    });

    // mutA committed, mutB rolled back with savepoint
    expect(await DocumentMutations.find("workflow", docId, mutA)).toEqual({
      updatedAt: "2026-12-10T10:00:00.000Z",
      schemaVersion: 2,
      leftFile: { project_id: "p1", file_path: "Workflows/a.workflow.json", file_hash: "h1" }
    });
    expect(await DocumentMutations.find("workflow", docId, mutB)).toBeNull();

    // Verify txId was forwarded on in-transaction mutations.* calls
    const recordCall = fake.calls.find((c) => c.method === "mutations.record");
    expect(typeof recordCall?.params?.txId).toBe("string");

    // Prune and removeDocument route through RPCs
    await DocumentMutations.prune("workflow", docId, new Date("2026-12-10T12:00:00.000Z"));
    expect(await DocumentMutations.find("workflow", docId, mutA)).not.toBeNull();

    await DocumentMutations.removeDocument("workflow", docId);
    expect(await DocumentMutations.find("workflow", docId, mutA)).toBeNull();

    // Zero SQL ever touched document_mutations
    expect(fake.calls.some((c) => c.sql && /\bdocument_mutations\b/i.test(c.sql))).toBe(false);
    expect(fake.calls.some((c) => c.method === "mutations.prune")).toBe(true);
    expect(fake.calls.some((c) => c.method === "mutations.removeDocument")).toBe(true);
  });

  it("F7: modelChangeToDaemonWriteEvent emits a game WriteEvent for Game notifications", () => {
    const updatedAt = "2026-12-27T17:40:00.000Z";
    const game = new Game({
      id: "g".repeat(32),
      user_id: "1",
      project_id: "p".repeat(32),
      workspace_id: "w".repeat(32),
      name: "Quest",
      current_revision: "rev1",
      draft_updated_at: updatedAt,
      updated_at: updatedAt
    });

    const updated = modelChangeToDaemonWriteEvent(game, ModelChangeEvent.UPDATED, {
      ops: [{ tool: "add_entity", input: { op: "add_entity" } }]
    });
    expect(updated).toEqual({
      kind: "game",
      id: game.id,
      change: ModelChangeEvent.UPDATED,
      projectId: game.project_id,
      revision: { updatedAt },
      ops: [{ tool: "add_entity", input: { op: "add_entity" } }]
    });

    const deleted = modelChangeToDaemonWriteEvent(game, ModelChangeEvent.DELETED);
    expect(deleted).toEqual({
      kind: "game",
      id: game.id,
      change: ModelChangeEvent.DELETED,
      projectId: game.project_id
    });
  });
});
