/**
 * End-to-end daemon-mode document save tests covering:
 * - TSB9: `saveDocument` attaches its document event atomically to `sql.tx.commit`
 *   with zero post-commit `sql.batch`, keeps local `ModelObserver` delivery after
 *   commit, and emits nothing on rollback or replay.
 * - NEW1: `workflows.autosave` with `mutation_id` (and replay) works in daemon
 *   mode through guarded `mutations.*` RPCs with zero raw SQL against
 *   `document_mutations` (enforcing N16's SQL authorizer deny rule).
 */

import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DaemonError,
  type SqlBatchOptions,
  type SqlBatchResult,
  type SqlStatement,
  type WriteEvent
} from "@nodetool-ai/daemon-client";
import type {
  DaemonSqlDatabase,
  DaemonSqlExecResult,
  DaemonSqlQueryResult,
  DaemonSqlSavepointAction,
  DaemonSqlTxLease,
  DaemonSqlValue
} from "@nodetool-ai/models-core/daemon-sqlite";
import {
  MigrationRunner,
  ModelChangeEvent,
  ModelObserver,
  Project,
  SQLiteMigrationAdapter,
  Workflow,
  closeDb,
  initDaemonDb,
  type DaemonCloseableSqlClient,
  type DaemonWriteEvent
} from "@nodetool-ai/models";
import { saveDocument } from "@nodetool-ai/document-services/save";
import {
  startDaemonModelFlushBridge,
  type DaemonEventFlushClient
} from "../src/lib/local-daemon-mode.js";
import type { Context } from "../src/trpc/context.js";
import { createCallerFactory } from "../src/trpc/index.js";
import { appRouter } from "../src/trpc/router.js";
import { useProjectFolders, type ProjectFolderFixture } from "./project-folder-fixture.js";

const LOCAL_USER = "1";
const MUTATION_ID = "b".repeat(32);

interface FakeDaemonHarness {
  readonly sqlite: DatabaseSync;
  readonly client: DaemonCloseableSqlClient & DaemonEventFlushClient;
  readonly committedEvents: DaemonWriteEvent[][];
  readonly standaloneFlushes: WriteEvent[][];
  readonly mutationRpcCalls: Array<{ method: string; params: Record<string, unknown> }>;
  readonly sqlStatements: string[];
}

async function createAuthorizerGuardedDaemonHarness(): Promise<FakeDaemonHarness> {
  const sqlite = new DatabaseSync(":memory:");
  const runner = new MigrationRunner(new SQLiteMigrationAdapter(sqlite));
  await runner.migrate();

  const committedEvents: DaemonWriteEvent[][] = [];
  const standaloneFlushes: WriteEvent[][] = [];
  const mutationRpcCalls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const sqlStatements: string[] = [];
  let activeTxId: string | null = null;
  let nextTx = 1;

  const toParams = (params?: readonly DaemonSqlValue[]): SQLInputValue[] =>
    (params ?? []).map((v) => (typeof v === "boolean" ? (v ? 1 : 0) : v));

  const assertAuthorizerAllows = (sqlText: string): void => {
    if (/\b(?:document_mutations|recovery_copies)\b/i.test(sqlText)) {
      throw new DaemonError(
        "forbidden",
        `sql authorizer denied access to internal table: ${sqlText}`
      );
    }
  };

  const client: DaemonCloseableSqlClient & DaemonEventFlushClient = {
    async sqlQuery(
      sqlText: string,
      params?: readonly DaemonSqlValue[],
      _options?: { txId?: string; database?: DaemonSqlDatabase }
    ): Promise<DaemonSqlQueryResult> {
      sqlStatements.push(sqlText);
      assertAuthorizerAllows(sqlText);
      const stmt = sqlite.prepare(sqlText);
      const columns = stmt.columns().map((c) => c.name);
      stmt.setReturnArrays(true);
      const rows = stmt.all(...toParams(params)) as DaemonSqlValue[][];
      return { columns, rows };
    },
    async sqlExec(
      sqlText: string,
      params?: readonly DaemonSqlValue[],
      _options?: { txId?: string; database?: DaemonSqlDatabase }
    ): Promise<DaemonSqlExecResult> {
      sqlStatements.push(sqlText);
      assertAuthorizerAllows(sqlText);
      const stmt = sqlite.prepare(sqlText);
      const cols = stmt.columns().map((c) => c.name);
      if (cols.length > 0) {
        stmt.setReturnArrays(true);
        const rows = stmt.all(...toParams(params)) as DaemonSqlValue[][];
        return { changes: rows.length, lastInsertRowid: 0, columns: cols, rows };
      }
      const info = stmt.run(...toParams(params));
      return { changes: Number(info.changes), lastInsertRowid: Number(info.lastInsertRowid) };
    },
    async sqlTxBegin(): Promise<DaemonSqlTxLease> {
      sqlite.exec("BEGIN IMMEDIATE");
      activeTxId = `tx-${nextTx++}`;
      return { txId: activeTxId, idleTimeoutMs: 5000, maxDurationMs: 30000 };
    },
    async sqlTxSavepoint(
      txId: string,
      action: DaemonSqlSavepointAction,
      name: string
    ): Promise<void> {
      if (txId !== activeTxId) throw new Error("unknown txId");
      if (action === "create") sqlite.exec(`SAVEPOINT ${name}`);
      else if (action === "release") sqlite.exec(`RELEASE SAVEPOINT ${name}`);
      else sqlite.exec(`ROLLBACK TO SAVEPOINT ${name}`);
    },
    async sqlTxCommit(
      txId: string,
      options?: { events?: readonly DaemonWriteEvent[] }
    ): Promise<void> {
      if (txId !== activeTxId) throw new Error("unknown txId");
      sqlite.exec("COMMIT");
      activeTxId = null;
      if (options?.events && options.events.length > 0) {
        committedEvents.push([...options.events]);
      }
    },
    async sqlTxRollback(txId: string): Promise<void> {
      if (txId !== activeTxId) throw new Error("unknown txId");
      if (sqlite.isTransaction) sqlite.exec("ROLLBACK");
      activeTxId = null;
    },
    async sqlBatch(
      _statements: readonly SqlStatement[],
      options?: SqlBatchOptions
    ): Promise<SqlBatchResult> {
      if (options?.events && options.events.length > 0) {
        standaloneFlushes.push([...options.events]);
      }
      return { results: [] };
    },
    async call(method: string, params: Record<string, unknown> = {}) {
      if (method.startsWith("mutations.")) {
        mutationRpcCalls.push({ method, params });
        const kind = String(params.kind ?? "");
        const documentId = String(params.documentId ?? "");
        if (!kind || kind.startsWith("__") || !documentId) {
          throw new DaemonError("validation", "invalid mutation kind or documentId");
        }
        if (params.txId !== undefined && params.txId !== activeTxId) {
          throw new DaemonError("invalid", "txId does not match active lease");
        }
        if (method === "mutations.find") {
          const mutationId = String(params.mutationId ?? "");
          const row = sqlite
            .prepare(
              "SELECT result_updated_at, schema_version, left_file_json FROM document_mutations WHERE kind = ? AND document_id = ? AND mutation_id = ? LIMIT 1"
            )
            .get(kind, documentId, mutationId) as
            | { result_updated_at: string; schema_version: number; left_file_json: string | null }
            | undefined;
          if (!row) {
            return { result: { found: false } };
          }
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
          const mutationId = String(params.mutationId ?? "");
          const updatedAt = String(params.updatedAt ?? "");
          const schemaVersion = typeof params.schemaVersion === "number" ? params.schemaVersion : 0;
          const leftFile = params.leftFile ? JSON.stringify(params.leftFile) : null;
          const createdAt =
            typeof params.createdAt === "string" ? params.createdAt : new Date().toISOString();
          const rowId = `${kind}:${documentId}:${mutationId}`;
          sqlite
            .prepare(
              "INSERT INTO document_mutations (id, kind, document_id, mutation_id, result_updated_at, schema_version, stripped_json, left_file_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
            )
            .run(rowId, kind, documentId, mutationId, updatedAt, schemaVersion, "[]", leftFile, createdAt);
          return { result: {} };
        }
        if (method === "mutations.removeDocument") {
          const info = sqlite
            .prepare("DELETE FROM document_mutations WHERE kind = ? AND document_id = ?")
            .run(kind, documentId);
          return { result: { deleted: Number(info.changes) } };
        }
        if (method === "mutations.prune") {
          const beforeIso = String(params.beforeIso ?? params.before ?? "");
          const limit =
            typeof params.limit === "number"
              ? params.limit
              : typeof params.keep === "number"
                ? params.keep
                : 32;
          let deleted = 0;
          if (beforeIso) {
            const info1 = sqlite
              .prepare(
                "DELETE FROM document_mutations WHERE kind NOT LIKE '__%' AND created_at < ?"
              )
              .run(beforeIso);
            deleted += Number(info1.changes);
          }
          const info2 = sqlite
            .prepare(
              `DELETE FROM document_mutations
               WHERE kind = ? AND document_id = ? AND rowid NOT IN (
                 SELECT rowid FROM document_mutations
                 WHERE kind = ? AND document_id = ?
                 ORDER BY created_at DESC, rowid DESC
                 LIMIT ?
               )`
            )
            .run(kind, documentId, kind, documentId, limit);
          deleted += Number(info2.changes);
          return { result: { deleted } };
        }
      }
      throw new DaemonError("unsupported", `unexpected daemon method ${method}`);
    }
  };

  return {
    sqlite,
    client,
    committedEvents,
    standaloneFlushes,
    mutationRpcCalls,
    sqlStatements
  };
}

describe("daemon-mode document save (TSB9 & NEW1)", () => {
  let harness: FakeDaemonHarness | null = null;
  let folders: ProjectFolderFixture | null = null;

  afterEach(async () => {
    vi.restoreAllMocks();
    ModelObserver.clear();
    await closeDb();
    if (harness?.sqlite.isOpen) {
      harness.sqlite.close();
    }
    harness = null;
    if (folders) {
      await folders.cleanup();
      folders = null;
    }
  });

  it("TSB9: saveDocument attaches document event to sql.tx.commit with zero post-commit sql.batch and emits nothing on rollback", async () => {
    harness = await createAuthorizerGuardedDaemonHarness();
    initDaemonDb(harness.client);
    folders = await useProjectFolders([LOCAL_USER]);
    const project = await Project.insertNew({ user_id: LOCAL_USER, name: "Daemon Project" });
    const otherProject = await Project.insertNew({ user_id: LOCAL_USER, name: "Other Project" });

    const wf = await Workflow.create<Workflow>({
      user_id: LOCAL_USER,
      project_id: project!.id,
      name: "Initial Flow",
      graph: { nodes: [], edges: [] }
    });

    const bridge = startDaemonModelFlushBridge(harness.client);
    await bridge.flush();
    harness.committedEvents.length = 0;
    harness.standaloneFlushes.length = 0;

    const localObserverEvents: Array<{ id: string; event: ModelChangeEvent }> = [];
    const listener = (instance: { partitionValue(): unknown }, event: ModelChangeEvent) => {
      localObserverEvents.push({ id: String(instance.partitionValue()), event });
    };
    ModelObserver.subscribe(listener);

    try {
      const saved = await saveDocument({
        kind: "workflow",
        id: wf.id,
        userId: LOCAL_USER,
        baseUpdatedAt: wf.updated_at,
        body: {
          name: "Saved Flow",
          graph: { nodes: [], edges: [] }
        }
      });

      await bridge.flush();

      // 1. Document event rode sql.tx.commit atomically; zero post-commit sql.batch.
      expect(harness.committedEvents).toHaveLength(1);
      expect(harness.committedEvents[0]).toEqual([
        expect.objectContaining({
          kind: "workflow",
          id: wf.id,
          change: "updated",
          revision: expect.objectContaining({ updatedAt: saved.revision.updatedAt })
        })
      ]);
      expect(harness.standaloneFlushes).toEqual([]);
      // Local observer still received the notification after commit.
      expect(localObserverEvents).toEqual([
        { id: wf.id, event: ModelChangeEvent.UPDATED }
      ]);

      // 2. Rolled-back saveDocument (e.g. moving outside allowed scope) emits nothing.
      harness.committedEvents.length = 0;
      harness.standaloneFlushes.length = 0;
      localObserverEvents.length = 0;

      await expect(
        saveDocument({
          kind: "workflow",
          id: wf.id,
          userId: LOCAL_USER,
          baseUpdatedAt: saved.revision.updatedAt,
          scope: { kind: "project", userId: LOCAL_USER, projectId: project!.id },
          body: {
            project_id: otherProject!.id,
            graph: { nodes: [], edges: [] }
          }
        })
      ).rejects.toThrow();

      await bridge.flush();
      expect(harness.committedEvents).toEqual([]);
      expect(harness.standaloneFlushes).toEqual([]);
      expect(localObserverEvents).toEqual([]);
    } finally {
      ModelObserver.unsubscribe(listener);
      bridge.stop();
    }
  });

  it("NEW1: workflows.autosave with mutation_id succeeds and replays in daemon mode with zero SQL against document_mutations", async () => {
    harness = await createAuthorizerGuardedDaemonHarness();
    initDaemonDb(harness.client);
    folders = await useProjectFolders([LOCAL_USER]);
    const project = await Project.insertNew({ user_id: LOCAL_USER, name: "Autosave Project" });

    const caller = createCallerFactory(appRouter)({
      userId: LOCAL_USER,
      registry: {} as never,
      apiOptions: { metadataRoots: [], registry: {} as never } as never,
      pythonBridge: {} as never,
      getPythonBridgeReady: () => false
    } as Context);

    const created = await caller.workflows.create({
      name: "Autosave Flow",
      project_id: project!.id,
      access: "private",
      graph: { nodes: [], edges: [] }
    });

    const bridge = startDaemonModelFlushBridge(harness.client);
    await bridge.flush();
    harness.committedEvents.length = 0;
    harness.standaloneFlushes.length = 0;
    harness.mutationRpcCalls.length = 0;

    try {
      const first = await caller.workflows.autosave({
        id: created.id,
        name: "Autosave Flow v2",
        graph: { nodes: [], edges: [] },
        expected_updated_at: created.updated_at,
        mutation_id: MUTATION_ID
      });

      await bridge.flush();

      expect(first.skipped).toBe(false);
      expect(first.replayed).toBeUndefined();
      expect(first.updated_at).toBeTruthy();

      // Guarded mutations.* RPCs handled find, record (inside tx), and prune — zero SQL on document_mutations.
      expect(harness.mutationRpcCalls.map((c) => c.method)).toEqual(
        expect.arrayContaining(["mutations.find", "mutations.record", "mutations.prune"])
      );
      expect(
        harness.mutationRpcCalls.some(
          (c) => c.method === "mutations.record" && typeof c.params.txId === "string"
        )
      ).toBe(true);
      expect(
        harness.sqlStatements.some((s) => /\bdocument_mutations\b/i.test(s))
      ).toBe(false);

      // Event rode sql.tx.commit atomically with zero post-commit sql.batch.
      expect(harness.committedEvents).toHaveLength(1);
      expect(harness.committedEvents[0]).toEqual([
        expect.objectContaining({
          kind: "workflow",
          id: created.id,
          change: "updated",
          revision: expect.objectContaining({ updatedAt: first.updated_at })
        })
      ]);
      expect(harness.standaloneFlushes).toEqual([]);

      // Replay with the same mutation_id succeeds cleanly and emits NO new events.
      harness.committedEvents.length = 0;
      harness.standaloneFlushes.length = 0;

      const replayed = await caller.workflows.autosave({
        id: created.id,
        name: "Autosave Flow v2",
        graph: { nodes: [], edges: [] },
        expected_updated_at: created.updated_at,
        mutation_id: MUTATION_ID
      });

      await bridge.flush();

      expect(replayed.skipped).toBe(false);
      expect(replayed.replayed).toBe(true);
      expect(replayed.updated_at).toBe(first.updated_at);
      expect(harness.committedEvents).toEqual([]);
      expect(harness.standaloneFlushes).toEqual([]);
      expect(
        harness.sqlStatements.some((s) => /\bdocument_mutations\b/i.test(s))
      ).toBe(false);
    } finally {
      bridge.stop();
    }
  });
});
