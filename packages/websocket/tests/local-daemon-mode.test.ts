import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DaemonCapability,
  type ChangeEvent,
  type SqlBatchOptions,
  type SqlBatchResult,
  type SqlStatement,
  type SubscribeOptions,
  type Subscription,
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
  ImageDocument,
  ModelChangeEvent,
  ModelObserver,
  Setting,
  TimelineSequence,
  TriggerRegistration,
  Workflow,
  closeDb,
  initDaemonDb,
  initTestDb,
  withHeldEffects,
  withSavepoint,
  withTransaction,
  type DaemonCloseableSqlClient,
  type DaemonWriteEvent
} from "@nodetool-ai/models";
import { ResourceChangeBus, type ResourceBusSignal } from "../src/lib/resource-change-bus.js";
import { appRouter } from "../src/trpc/router.js";
import { createCallerFactory } from "../src/trpc/index.js";
import type { Context } from "../src/trpc/context.js";
import { startTriggerServices } from "../src/triggers/boot.js";
import {
  DAEMON_SUBSCRIBE_KINDS,
  daemonChangeEventToResourceBusSignal,
  enforceDaemonSingleUserOwner,
  flushHeldNotificationsToDaemon,
  getDaemonTriggersClient,
  modelChangeToDaemonWriteEvent,
  resolveDaemonClientInstanceId,
  resolveDaemonTriggerOwnership,
  selectServerDatabaseBackend,
  setDaemonTriggersClient,
  shouldUseDaemonVectorStore,
  startDaemonChangeFeedBridge,
  startDaemonModelFlushBridge,
  type DaemonChangeFeedClient,
  type DaemonEventFlushClient,
  type ServerDatabaseBackendInput
} from "../src/lib/local-daemon-mode.js";

function baseBackendInput(
  overrides: Partial<ServerDatabaseBackendInput> = {}
): ServerDatabaseBackendInput {
  return {
    postgresDatabaseUrl: null,
    sqliteTransient: false,
    supabaseMode: false,
    oidcMode: false,
    enforceAuth: false,
    apiUserIds: [],
    daemonEnv: undefined,
    hasDaemonBinary: true,
    ...overrides
  };
}

describe("selectServerDatabaseBackend", () => {
  it("selects daemon for single-user local SQLite when daemon binary is present or NODETOOL_DAEMON=1", () => {
    expect(selectServerDatabaseBackend(baseBackendInput())).toEqual({
      backend: "daemon",
      reason: "daemon_binary_available"
    });

    expect(
      selectServerDatabaseBackend(
        baseBackendInput({
          hasDaemonBinary: false,
          daemonEnv: "1"
        })
      )
    ).toEqual({
      backend: "daemon",
      reason: "daemon_enabled_by_env"
    });

    // An API users file that only ever authenticates local owner "1" remains single-user
    expect(
      selectServerDatabaseBackend(
        baseBackendInput({
          apiUserIds: ["1"]
        })
      )
    ).toEqual({
      backend: "daemon",
      reason: "daemon_binary_available"
    });

    // Without binary and without explicit NODETOOL_DAEMON=1, falls back to direct sqlite
    expect(
      selectServerDatabaseBackend(
        baseBackendInput({
          hasDaemonBinary: false,
          daemonEnv: undefined
        })
      )
    ).toEqual({
      backend: "sqlite",
      reason: "daemon_binary_unavailable"
    });
  });

  it("never selects daemon for SQLite with OIDC or Supabase auth (R8)", () => {
    expect(
      selectServerDatabaseBackend(
        baseBackendInput({
          oidcMode: true,
          enforceAuth: true,
          daemonEnv: "1",
          hasDaemonBinary: true
        })
      )
    ).toEqual({
      backend: "sqlite",
      reason: "multi_tenant_oidc"
    });

    expect(
      selectServerDatabaseBackend(
        baseBackendInput({
          supabaseMode: true,
          enforceAuth: true,
          daemonEnv: "1",
          hasDaemonBinary: true
        })
      )
    ).toEqual({
      backend: "sqlite",
      reason: "multi_tenant_supabase"
    });

    expect(
      selectServerDatabaseBackend(
        baseBackendInput({
          enforceAuth: true,
          daemonEnv: "1",
          hasDaemonBinary: true
        })
      )
    ).toEqual({
      backend: "sqlite",
      reason: "multi_tenant_auth_enforced"
    });
  });

  it("never selects daemon for SQLite with multiple or non-local API users (R8)", () => {
    expect(
      selectServerDatabaseBackend(
        baseBackendInput({
          apiUserIds: ["user_alice_1111", "user_bob_2222"],
          daemonEnv: "1",
          hasDaemonBinary: true
        })
      )
    ).toEqual({
      backend: "sqlite",
      reason: "multi_tenant_api_users"
    });

    // Even a single configured API user whose ID is not "1" is multi-owner (user "1" + API user)
    expect(
      selectServerDatabaseBackend(
        baseBackendInput({
          apiUserIds: ["user_alice_1111"],
          daemonEnv: "1",
          hasDaemonBinary: true
        })
      )
    ).toEqual({
      backend: "sqlite",
      reason: "multi_tenant_api_users"
    });
  });

  it("selects postgres when DATABASE_URL is configured and never starts daemon", () => {
    expect(
      selectServerDatabaseBackend(
        baseBackendInput({
          postgresDatabaseUrl: "postgres://user:pass@localhost:5432/nodetool",
          daemonEnv: "1",
          hasDaemonBinary: true
        })
      )
    ).toEqual({
      backend: "postgres",
      reason: "postgres_configured"
    });
  });

  it("returns sqlite when NODETOOL_DAEMON=0 or target SQLite is transient (:memory: / '')", () => {
    expect(
      selectServerDatabaseBackend(
        baseBackendInput({
          daemonEnv: "0",
          hasDaemonBinary: true
        })
      )
    ).toEqual({
      backend: "sqlite",
      reason: "daemon_disabled_by_env"
    });

    expect(
      selectServerDatabaseBackend(
        baseBackendInput({
          sqliteTransient: true,
          daemonEnv: "1",
          hasDaemonBinary: true
        })
      )
    ).toEqual({
      backend: "sqlite",
      reason: "transient_sqlite"
    });
  });

  it("OPUS-3: evaluates lazy hasDaemonBinary only when single-user persistent SQLite needs discovery and propagates invalid-override errors", () => {
    const throwingProbe = vi.fn(() => {
      throw new Error("invalid nodetool-daemon installation");
    });

    // Skipped for postgres, transient SQLite, multi-tenant auth, NODETOOL_DAEMON=0, and NODETOOL_DAEMON=1.
    expect(
      selectServerDatabaseBackend(
        baseBackendInput({ postgresDatabaseUrl: "postgres://localhost/db", hasDaemonBinary: throwingProbe })
      )
    ).toEqual({ backend: "postgres", reason: "postgres_configured" });
    expect(
      selectServerDatabaseBackend(
        baseBackendInput({ sqliteTransient: true, hasDaemonBinary: throwingProbe })
      )
    ).toEqual({ backend: "sqlite", reason: "transient_sqlite" });
    expect(
      selectServerDatabaseBackend(
        baseBackendInput({ oidcMode: true, hasDaemonBinary: throwingProbe })
      )
    ).toEqual({ backend: "sqlite", reason: "multi_tenant_oidc" });
    expect(
      selectServerDatabaseBackend(
        baseBackendInput({ daemonEnv: "0", hasDaemonBinary: throwingProbe })
      )
    ).toEqual({ backend: "sqlite", reason: "daemon_disabled_by_env" });
    expect(
      selectServerDatabaseBackend(
        baseBackendInput({ daemonEnv: "1", hasDaemonBinary: throwingProbe })
      )
    ).toEqual({ backend: "daemon", reason: "daemon_enabled_by_env" });
    expect(throwingProbe).not.toHaveBeenCalled();

    // Invoked and propagates failure when single-user persistent SQLite has unset NODETOOL_DAEMON.
    expect(() =>
      selectServerDatabaseBackend(baseBackendInput({ hasDaemonBinary: throwingProbe }))
    ).toThrow("invalid nodetool-daemon installation");
    expect(throwingProbe).toHaveBeenCalledTimes(1);
  });
});

describe("daemon change-feed bridge", () => {
  it("forwards external ChangeEvents to ResourceChangeBus and suppresses echoes from our own instanceId", async () => {
    const bus = new ResourceChangeBus("test-origin");
    const received: ResourceBusSignal[] = [];
    bus.subscribe((signal) => received.push(signal));

    let capturedOptions: SubscribeOptions | null = null;
    const unsubscribe = vi.fn(async () => undefined);
    const client: DaemonChangeFeedClient = {
      instanceId: "server-instance-aaa",
      subscribe: vi.fn(async (options: SubscribeOptions): Promise<Subscription> => {
        capturedOptions = options;
        return {
          unsubscribe,
          cursor: { epoch: "ep-1", seq: 0 }
        };
      })
    };

    const bridge = await startDaemonChangeFeedBridge(client, { bus });
    expect(capturedOptions).not.toBeNull();
    expect(capturedOptions!.kinds).toEqual([...DAEMON_SUBSCRIBE_KINDS]);

    // 1. External timeline edit from a native app is forwarded and mapped to timelinesequence
    const externalTimelineEvent: ChangeEvent = {
      kind: "timeline",
      id: "tl_1",
      projectId: "proj_1",
      change: "updated",
      revision: { updatedAt: "2026-12-10T14:00:00.000Z", schemaVersion: 2 },
      writerInstance: "native-timeline-bbb",
      ownerId: "1",
      ops: [{ op: "move_clip", clipId: "c1" }]
    };
    capturedOptions!.onEvent(externalTimelineEvent);

    // 2. External image_document edit maps to imagedocument
    capturedOptions!.onEvent({
      kind: "image_document",
      id: "img_1",
      projectId: "proj_1",
      change: "created",
      revision: { updatedAt: "2026-12-10T14:00:01.000Z", schemaVersion: 1 },
      writerInstance: "native-sketch-ccc",
      ownerId: "1"
    });

    // 3. Echo from our own client.instanceId MUST be suppressed
    capturedOptions!.onEvent({
      kind: "workflow",
      id: "wf_echo",
      projectId: "proj_1",
      change: "updated",
      revision: { updatedAt: "2026-12-10T14:00:02.000Z" },
      writerInstance: "server-instance-aaa",
      ownerId: "1"
    });

    // 4. Resync event triggers resource_resync on the bus
    capturedOptions!.onEvent({
      kind: "workflow",
      id: "",
      projectId: null,
      change: "resync",
      revision: null,
      writerInstance: "",
      ownerId: ""
    });

    expect(received).toEqual([
      {
        resource_type: "timelinesequence",
        event: "updated",
        resource: {
          id: "tl_1",
          project_id: "proj_1",
          updated_at: "2026-12-10T14:00:00.000Z"
        },
        owner_user_id: "1",
        writer_instance: "native-timeline-bbb",
        ops: [{ op: "move_clip", clipId: "c1" }],
        schema_version: 2
      },
      {
        resource_type: "imagedocument",
        event: "created",
        resource: {
          id: "img_1",
          project_id: "proj_1",
          updated_at: "2026-12-10T14:00:01.000Z"
        },
        owner_user_id: "1",
        writer_instance: "native-sketch-ccc",
        schema_version: 1
      },
      { type: "resource_resync" }
    ]);

    // 5. stop() unsubscribes and ignores late events
    await bridge.stop();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    capturedOptions!.onEvent({
      kind: "workflow",
      id: "wf_after_stop",
      projectId: "proj_1",
      change: "created",
      revision: null,
      writerInstance: "native-app-ddd",
      ownerId: "1"
    });
    expect(received).toHaveLength(3);
  });

  it("extracts client hello.instance from DaemonClient internal input when instanceId getter is absent", () => {
    const simulatedDaemonClient = {
      input: {
        hello: {
          instance: "0123456789abcdef0123456789abcdef"
        }
      }
    };
    const instanceId = resolveDaemonClientInstanceId(simulatedDaemonClient);
    expect(instanceId).toBe("0123456789abcdef0123456789abcdef");

    // Self-echo suppressed using extracted instance ID
    expect(
      daemonChangeEventToResourceBusSignal(
        {
          kind: "workflow",
          id: "wf_1",
          projectId: "p1",
          change: "updated",
          revision: null,
          writerInstance: "0123456789abcdef0123456789abcdef",
          ownerId: "1"
        },
        instanceId
      )
    ).toBeNull();
  });

  it("forwards documents.live.v1 revision, base_revision, mutation_id, delta, history, ui_hint and normalizes sketch -> image_document", () => {
    const deltaSignal = daemonChangeEventToResourceBusSignal(
      {
        kind: "sketch",
        id: "sk_1",
        projectId: "proj_1",
        change: "updated",
        revision: {
          updatedAt: "2026-12-26T12:00:00.000Z",
          schemaVersion: 1,
          rev: 12
        },
        writerInstance: "native-sketch",
        ownerId: "1",
        baseRev: 11,
        mutationId: "a".repeat(32),
        deltaJson: JSON.stringify({ kind: "sketch", layers: ["l1"] }),
        deltaOmitted: false,
        history: {
          canUndo: true,
          canRedo: false,
          undoLabel: "Paint",
          redoLabel: "",
          undoDepth: 4,
          redoDepth: 0
        }
      },
      "server-self"
    );

    expect(deltaSignal).toEqual({
      resource_type: "imagedocument",
      event: "updated",
      resource: {
        id: "sk_1",
        project_id: "proj_1",
        updated_at: "2026-12-26T12:00:00.000Z"
      },
      owner_user_id: "1",
      writer_instance: "native-sketch",
      schema_version: 1,
      revision: 12,
      base_revision: 11,
      mutation_id: "a".repeat(32),
      delta: { kind: "image_document", layers: ["l1"] },
      delta_omitted: false,
      history: {
        canUndo: true,
        canRedo: false,
        undoLabel: "Paint",
        redoLabel: "",
        undoDepth: 4,
        redoDepth: 0
      }
    });

    const uiHintSignal = daemonChangeEventToResourceBusSignal(
      {
        kind: "workflow",
        id: "wf_1",
        projectId: "proj_1",
        change: "ui_hint",
        revision: null,
        writerInstance: "mcp-agent",
        ownerId: "1",
        uiHint: {
          hintType: "focus_nodes",
          payload: { nodeIds: ["n1"] }
        }
      },
      "server-self"
    );

    expect(uiHintSignal).toEqual({
      resource_type: "workflow",
      event: "ui_hint",
      resource: { id: "wf_1", project_id: "proj_1" },
      owner_user_id: "1",
      writer_instance: "mcp-agent",
      ui_hint: {
        hintType: "focus_nodes",
        payload: { nodeIds: ["n1"] }
      }
    });
  });

  it("TSB11: coalesces a synchronous 13-kind resync burst into one resource_resync bus notification", async () => {
    const bus = new ResourceChangeBus("test-origin");
    const received: ResourceBusSignal[] = [];
    bus.subscribe((signal) => received.push(signal));

    let capturedOptions: SubscribeOptions | null = null;
    const client: DaemonChangeFeedClient = {
      instanceId: "server-instance-resync",
      subscribe: vi.fn(async (options: SubscribeOptions): Promise<Subscription> => {
        capturedOptions = options;
        return {
          unsubscribe: vi.fn(async () => undefined),
          cursor: { epoch: "ep-1", seq: 0 }
        };
      })
    };

    const bridge = await startDaemonChangeFeedBridge(client, { bus });
    expect(capturedOptions).not.toBeNull();

    // Deliver a synchronous multi-kind resync burst across all 13 subscribed kinds.
    for (const kind of DAEMON_SUBSCRIBE_KINDS) {
      capturedOptions!.onEvent({
        kind,
        id: "",
        projectId: null,
        change: "resync",
        revision: null,
        writerInstance: "",
        ownerId: ""
      });
    }
    expect(received).toEqual([{ type: "resource_resync" }]);

    // After the turn completes, a subsequent resync burst emits one more notification.
    await Promise.resolve();
    for (const kind of DAEMON_SUBSCRIBE_KINDS) {
      capturedOptions!.onEvent({
        kind,
        id: "",
        projectId: null,
        change: "resync",
        revision: null,
        writerInstance: "",
        ownerId: ""
      });
    }
    expect(received).toEqual([
      { type: "resource_resync" },
      { type: "resource_resync" }
    ]);

    await bridge.stop();
  });
});

describe("TSB1: enforceDaemonSingleUserOwner auth boundary", () => {
  afterEach(async () => {
    await closeDb();
  });

  it("allows owner 1 and rejects non-1 owners (API user or DB-backed token) with 403 in daemon mode", async () => {
    const stubClient = {
      sqlQuery: vi.fn(async () => ({ columns: [], rows: [] })),
      sqlExec: vi.fn(async () => ({ changes: 0, lastInsertRowid: 0 })),
      sqlTxBegin: vi.fn(async () => ({ txId: "tx-1", idleTimeoutMs: 5000, maxDurationMs: 30000 })),
      sqlTxSavepoint: vi.fn(async () => undefined),
      sqlTxCommit: vi.fn(async () => undefined),
      sqlTxRollback: vi.fn(async () => undefined)
    } as unknown as DaemonCloseableSqlClient;
    initDaemonDb(stubClient);

    const app = Fastify({ logger: false });
    app.decorateRequest("userId", null);
    app.decorateRequest("authKind", null);
    app.decorateRequest("authToken", null);
    app.addHook("onRequest", async (req) => {
      const simulatedUser = req.headers["x-test-user"];
      if (typeof simulatedUser === "string") {
        req.userId = simulatedUser;
        req.authKind =
          simulatedUser === "1"
            ? "local"
            : simulatedUser === "guest_ana"
              ? "guest"
              : "api_user";
        req.authToken = "tok";
      }
    });
    app.addHook("onRequest", enforceDaemonSingleUserOwner);
    app.get("/api/ping", async (req) => ({ userId: req.userId }));
    await app.ready();

    try {
      const ok = await app.inject({ method: "GET", url: "/api/ping", headers: { "x-test-user": "1" } });
      expect(ok.statusCode).toBe(200);
      expect(ok.json()).toEqual({ userId: "1" });

      const deniedApiUser = await app.inject({
        method: "GET",
        url: "/api/ping",
        headers: { "x-test-user": "user_bob_1234" }
      });
      expect(deniedApiUser.statusCode).toBe(403);
      expect(deniedApiUser.json()).toMatchObject({ error: "daemon_single_user_only" });

      // A guest owns nothing here: they reach documents of owner 1 by grant.
      const guest = await app.inject({
        method: "GET",
        url: "/api/ping",
        headers: { "x-test-user": "guest_ana" }
      });
      expect(guest.statusCode).toBe(200);
      expect(guest.json()).toEqual({ userId: "guest_ana" });

      // Outside daemon mode, other owners pass through this guard.
      await closeDb();
      const directMode = await app.inject({
        method: "GET",
        url: "/api/ping",
        headers: { "x-test-user": "user_bob_1234" }
      });
      expect(directMode.statusCode).toBe(200);
      expect(directMode.json()).toEqual({ userId: "user_bob_1234" });
    } finally {
      await app.close();
    }
  });
});

describe("ModelObserver to daemon event flush bridge", () => {
  let sqlite: DatabaseSync | null = null;

  afterEach(async () => {
    ModelObserver.clear();
    await closeDb();
    if (sqlite && sqlite.isOpen) {
      sqlite.close();
    }
    sqlite = null;
  });

  it("maps model changes to daemon WriteEvents and flushes standalone & held writes via sql.batch", async () => {
    const flushedBatches: WriteEvent[][] = [];
    const client: DaemonEventFlushClient = {
      async sqlBatch(
        _statements: readonly SqlStatement[],
        options?: SqlBatchOptions
      ): Promise<SqlBatchResult> {
        if (options?.events) {
          flushedBatches.push([...options.events]);
        }
        return { results: [] };
      }
    };

    const bridge = startDaemonModelFlushBridge(client, { requireDaemonDb: false });

    const wf = new Workflow({
      id: "wf_1",
      user_id: "1",
      project_id: "proj_1",
      updated_at: "2026-12-10T14:05:00.000Z"
    });
    const tl = new TimelineSequence({
      id: "tl_1",
      user_id: "1",
      project_id: "proj_1",
      updated_at: "2026-12-10T14:05:01.000Z",
      schema_version: 3
    });
    const img = new ImageDocument({
      id: "img_1",
      user_id: "1",
      project_id: "proj_1",
      updated_at: "2026-12-10T14:05:02.000Z"
    });

    ModelObserver.notify(wf, ModelChangeEvent.CREATED);
    ModelObserver.notify(tl, ModelChangeEvent.UPDATED, {
      ops: [{ op: "trim" }],
      schemaVersion: 3
    });
    ModelObserver.notify(img, ModelChangeEvent.DELETED);

    await bridge.flush();
    bridge.stop();

    expect(flushedBatches).toHaveLength(1);
    expect(flushedBatches[0]).toEqual([
      {
        kind: "workflow",
        id: "wf_1",
        projectId: "proj_1",
        change: "created",
        revision: { updatedAt: "2026-12-10T14:05:00.000Z", schemaVersion: 1 }
      },
      {
        kind: "timeline",
        id: "tl_1",
        projectId: "proj_1",
        change: "updated",
        revision: { updatedAt: "2026-12-10T14:05:01.000Z", schemaVersion: 3 },
        ops: [{ op: "trim" }]
      },
      {
        kind: "image_document",
        id: "img_1",
        projectId: "proj_1",
        change: "deleted"
      }
    ]);

    // Explicit flushHeldNotificationsToDaemon helper
    flushedBatches.length = 0;
    expect(modelChangeToDaemonWriteEvent(wf, ModelChangeEvent.UPDATED)?.kind).toBe("workflow");
    await flushHeldNotificationsToDaemon(client, [
      { instance: wf, event: ModelChangeEvent.UPDATED }
    ]);
    expect(flushedBatches).toEqual([
      [
        {
          kind: "workflow",
          id: "wf_1",
          projectId: "proj_1",
          change: "updated",
          revision: { updatedAt: "2026-12-10T14:05:00.000Z", schemaVersion: 1 }
        }
      ]
    ]);
  });

  it("attaches transactional ModelObserver events to sql.tx.commit and discards rolled-back savepoints", async () => {
    sqlite = new DatabaseSync(":memory:");
    sqlite.exec(`
      CREATE TABLE nodetool_settings (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(user_id, key)
      );
    `);

    const committedEvents: DaemonWriteEvent[][] = [];
    const standaloneFlushes: WriteEvent[][] = [];
    let activeTxId: string | null = null;
    let nextTx = 1;

    const toSqliteParams = (params?: readonly DaemonSqlValue[]): SQLInputValue[] =>
      (params ?? []).map((v) => (typeof v === "boolean" ? (v ? 1 : 0) : v));

    const daemonClient: DaemonCloseableSqlClient & DaemonEventFlushClient = {
      async sqlQuery(
        sqlText: string,
        params?: readonly DaemonSqlValue[],
        _options?: { txId?: string; database?: DaemonSqlDatabase }
      ): Promise<DaemonSqlQueryResult> {
        const stmt = sqlite!.prepare(sqlText);
        const columns = stmt.columns().map((c) => c.name);
        stmt.setReturnArrays(true);
        const rows = stmt.all(...toSqliteParams(params)) as DaemonSqlValue[][];
        return { columns, rows };
      },
      async sqlExec(
        sqlText: string,
        params?: readonly DaemonSqlValue[],
        _options?: { txId?: string; database?: DaemonSqlDatabase }
      ): Promise<DaemonSqlExecResult> {
        const stmt = sqlite!.prepare(sqlText);
        const cols = stmt.columns().map((c) => c.name);
        if (cols.length > 0) {
          stmt.setReturnArrays(true);
          const rows = stmt.all(...toSqliteParams(params)) as DaemonSqlValue[][];
          return { changes: rows.length, lastInsertRowid: 0, columns: cols, rows };
        }
        const info = stmt.run(...toSqliteParams(params));
        return { changes: Number(info.changes), lastInsertRowid: Number(info.lastInsertRowid) };
      },
      async sqlTxBegin(): Promise<DaemonSqlTxLease> {
        sqlite!.exec("BEGIN IMMEDIATE");
        activeTxId = `tx-${nextTx++}`;
        return { txId: activeTxId, idleTimeoutMs: 5000, maxDurationMs: 30000 };
      },
      async sqlTxSavepoint(
        txId: string,
        action: DaemonSqlSavepointAction,
        name: string
      ): Promise<void> {
        if (txId !== activeTxId) throw new Error("unknown txId");
        if (action === "create") sqlite!.exec(`SAVEPOINT ${name}`);
        else if (action === "release") sqlite!.exec(`RELEASE SAVEPOINT ${name}`);
        else sqlite!.exec(`ROLLBACK TO SAVEPOINT ${name}`);
      },
      async sqlTxCommit(
        txId: string,
        options?: { events?: readonly DaemonWriteEvent[] }
      ): Promise<void> {
        if (txId !== activeTxId) throw new Error("unknown txId");
        sqlite!.exec("COMMIT");
        activeTxId = null;
        if (options?.events) {
          committedEvents.push([...options.events]);
        }
      },
      async sqlTxRollback(txId: string): Promise<void> {
        if (txId !== activeTxId) throw new Error("unknown txId");
        if (sqlite!.isTransaction) sqlite!.exec("ROLLBACK");
        activeTxId = null;
      },
      async sqlBatch(
        _statements: readonly SqlStatement[],
        options?: SqlBatchOptions
      ): Promise<SqlBatchResult> {
        if (options?.events) {
          standaloneFlushes.push([...options.events]);
        }
        return { results: [] };
      }
    };

    initDaemonDb(daemonClient);
    const bridge = startDaemonModelFlushBridge(daemonClient);

    let keptId = "";
    await withTransaction(async () => {
      const kept = await Setting.create<Setting>({ user_id: "1", key: "k1", value: "v1" });
      keptId = kept.id;
      await expect(
        withSavepoint(async () => {
          await Setting.create<Setting>({ user_id: "1", key: "k2", value: "v2" });
          throw new Error("rollback inner");
        })
      ).rejects.toThrow("rollback inner");
    });

    await bridge.flush();
    expect(standaloneFlushes).toEqual([]);
    expect(committedEvents).toHaveLength(1);
    expect(committedEvents[0]).toHaveLength(1);
    expect(committedEvents[0]?.[0]).toMatchObject({
      kind: "setting",
      id: keptId,
      change: "created"
    });

    // TSB9: withHeldEffects attaches held notifications to sql.tx.commit atomically
    // (dropping rolled-back savepoints and failed transactions), keeps local observer
    // delivery after commit, and does NOT send a duplicate post-commit sql.batch.
    committedEvents.length = 0;
    standaloneFlushes.length = 0;
    const localObserverSeen: string[] = [];
    const localListener = (instance: { partitionValue(): unknown }) => {
      localObserverSeen.push(String(instance.partitionValue()));
    };
    ModelObserver.subscribe(localListener);

    let heldSettingId = "";
    const { held } = await withHeldEffects(async () => {
      const created = await Setting.create<Setting>({ user_id: "1", key: "k3", value: "v3" });
      heldSettingId = created.id;
      // Local observers must not fire before commit.
      expect(localObserverSeen).toEqual([]);
      await expect(
        withSavepoint(async () => {
          await Setting.create<Setting>({ user_id: "1", key: "k3_sp", value: "rolled-back" });
          throw new Error("rollback held savepoint");
        })
      ).rejects.toThrow("rollback held savepoint");
    });

    expect(localObserverSeen).toEqual([]);
    expect(held).toHaveLength(1);
    expect(committedEvents).toHaveLength(1);
    expect(committedEvents[0]).toEqual([
      expect.objectContaining({
        kind: "setting",
        id: heldSettingId,
        change: "created"
      })
    ]);

    // Replaying held notifications after commit notifies local observers WITHOUT
    // issuing a duplicate post-commit sql.batch.
    for (const item of held) {
      ModelObserver.notify(item.instance, item.event, item.meta);
    }
    await flushHeldNotificationsToDaemon(daemonClient, held);
    await bridge.flush();
    expect(localObserverSeen).toEqual([heldSettingId]);
    expect(standaloneFlushes).toEqual([]);

    // A rolled-back withHeldEffects transaction publishes nothing to the daemon.
    committedEvents.length = 0;
    standaloneFlushes.length = 0;
    await expect(
      withHeldEffects(async () => {
        await Setting.create<Setting>({ user_id: "1", key: "k4", value: "aborted" });
        throw new Error("abort outer held tx");
      })
    ).rejects.toThrow("abort outer held tx");
    await bridge.flush();
    expect(committedEvents).toEqual([]);
    expect(standaloneFlushes).toEqual([]);

    ModelObserver.unsubscribe(localListener);
    bridge.stop();
  });
});

describe("shouldUseDaemonVectorStore (W2-15)", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("matches canonical paths across symlinks even before vectorstore.db exists", () => {
    const root = mkdtempSync(join(tmpdir(), "nodetool-w2-15-"));
    tempDirs.push(root);
    const linkDir = join(root, "data-link");
    const realDir = join(root, "data-real");
    mkdirSync(realDir);
    symlinkSync(realDir, linkDir);

    const decision = shouldUseDaemonVectorStore(
      {
        capabilities: new Set([DaemonCapability.sqlVectors]),
        vectorDatabase: join(realDir, "vectorstore.db")
      },
      join(linkDir, "vectorstore.db")
    );
    expect(decision.useDaemon).toBe(true);
    expect(decision.reason).toBe("matched");
  });

  it("compares existing files by OS file identity (dev, ino) and avoids blind POSIX case-folding", () => {
    const root = mkdtempSync(join(tmpdir(), "nodetool-w2-15-identity-"));
    tempDirs.push(root);
    const fileA = join(root, "vectorstore.db");
    const hardlinkB = join(root, "vectorstore-hardlink.db");
    writeFileSync(fileA, "");
    linkSync(fileA, hardlinkB);

    expect(
      shouldUseDaemonVectorStore(
        {
          capabilities: new Set([DaemonCapability.sqlVectors]),
          vectorDatabase: fileA
        },
        hardlinkB
      )
    ).toMatchObject({ useDaemon: true, reason: "matched" });

    // Non-existent files differing only in case must NOT be folded blindly on POSIX/macOS.
    if (process.platform !== "win32") {
      const missingLower = join(root, "nonexistent", "vectorstore.db");
      const missingUpper = join(root, "nonexistent", "VectorStore.db");
      expect(
        shouldUseDaemonVectorStore(
          {
            capabilities: new Set([DaemonCapability.sqlVectors]),
            vectorDatabase: missingUpper
          },
          missingLower
        )
      ).toMatchObject({ useDaemon: false, reason: "path_mismatch" });
    }
  });

  it("refuses delegation when custom DB_PATH points daemon at a different vectorstore.db", () => {
    const root = mkdtempSync(join(tmpdir(), "nodetool-w2-15-mismatch-"));
    tempDirs.push(root);
    const decision = shouldUseDaemonVectorStore(
      {
        capabilities: new Set([DaemonCapability.sqlVectors]),
        welcome: { vectorDatabase: join(root, "custom-db-dir", "vectorstore.db") }
      },
      join(root, "app-data-dir", "vectorstore.db")
    );
    expect(decision.useDaemon).toBe(false);
    expect(decision.reason).toBe("path_mismatch");
  });

  it("refuses delegation when sql.vectors.v1 or vectorDatabase is absent", () => {
    expect(
      shouldUseDaemonVectorStore(
        {
          capabilities: new Set([DaemonCapability.sqlVectors])
        },
        "/tmp/vectorstore.db"
      )
    ).toMatchObject({ useDaemon: false, reason: "missing_vector_database" });

    expect(
      shouldUseDaemonVectorStore(
        {
          capabilities: new Set(),
          vectorDatabase: "/tmp/vectorstore.db"
        },
        "/tmp/vectorstore.db"
      )
    ).toMatchObject({ useDaemon: false, reason: "missing_capability" });
  });
});

describe("daemon-mode trigger RPC routing (W2-11)", () => {
  const createCaller = createCallerFactory(appRouter);
  const localCtx = {
    userId: "1",
    registry: {} as never,
    apiOptions: { metadataRoots: [], registry: {} as never } as never,
    pythonBridge: {} as never,
    getPythonBridgeReady: () => false
  } as Context;

  afterEach(() => {
    setDaemonTriggersClient(null);
  });

  it("routes trigger start/stop/running/listByWorkflow/fire and job cancel through daemon triggers.* RPCs", async () => {
    const calls: Array<{ method: string; params: Record<string, unknown> | undefined }> = [];
    const baseReg = {
      id: "reg-1",
      workflow_id: "wf-1",
      node_id: "n-cron",
      kind: "schedule",
      enabled: true,
      last_fired_at: null,
      last_error: null,
      disabled_reason: null,
      consecutive_failures: 0,
      run_count: 0,
      expires_at: null,
      max_runs: null
    };

    setDaemonTriggersClient({
      call: async (method, params) => {
        calls.push({ method, params });
        switch (method) {
          case "triggers.start":
            return { result: { ...baseReg, enabled: true } };
          case "triggers.stop":
            return { result: { ...baseReg, enabled: false } };
          case "triggers.running":
            return { result: { triggers: [baseReg] } };
          case "triggers.listByWorkflow":
            return {
              result: {
                triggers: [
                  {
                    ...baseReg,
                    next_fire_at: "2026-06-01T00:00:00.000Z",
                    interval_seconds: null,
                    cron_expr: "*/5 * * * *",
                    cron_tz: "UTC",
                    webhook_token: null,
                    webhook_secret: null
                  }
                ]
              }
            };
          case "triggers.fire":
            return { result: { job_id: "job-fired-1" } };
          case "jobs.cancel":
            return {
              result: {
                job_id: "job-fired-1",
                project_id: "default",
                status: "cancelled",
                workflow_id: "wf-1",
                created_at: "2026-06-01T00:00:00.000Z",
                is_running: false,
                is_completed: true
              }
            };
          default:
            throw new Error(`Unexpected daemon call: ${method}`);
        }
      }
    });

    const caller = createCaller(localCtx);
    expect((await caller.jobs.triggerStart({ id: "reg-1" })).enabled).toBe(true);
    expect((await caller.jobs.triggerStop({ id: "reg-1" })).enabled).toBe(false);
    expect((await caller.jobs.triggersRunning()).triggers).toHaveLength(1);
    expect((await caller.triggers.listByWorkflow({ workflowId: "wf-1" })).triggers).toHaveLength(1);
    expect(
      await caller.triggers.fire({
        registrationId: "reg-1",
        payload: { hello: "world" },
        idempotencyKey: "k-1"
      })
    ).toEqual({ job_id: "job-fired-1" });
    expect((await caller.jobs.cancel({ id: "job-fired-1" })).status).toBe("cancelled");

    expect(calls).toEqual([
      { method: "triggers.start", params: { id: "reg-1" } },
      { method: "triggers.stop", params: { id: "reg-1" } },
      { method: "triggers.running", params: {} },
      { method: "triggers.listByWorkflow", params: { workflowId: "wf-1" } },
      {
        method: "triggers.fire",
        params: {
          registrationId: "reg-1",
          payload: { hello: "world" },
          idempotencyKey: "k-1"
        }
      },
      { method: "jobs.cancel", params: { id: "job-fired-1" } }
    ]);
  });

  it("translates daemon wire refusals to tRPC error codes", async () => {
    setDaemonTriggersClient({
      call: async (method) => {
        if (method === "triggers.start") {
          throw Object.assign(new Error("Invalid cron expression"), { code: "validation" });
        }
        if (method === "triggers.fire") {
          throw Object.assign(new Error("This idempotency key was already fired"), {
            code: "conflict"
          });
        }
        throw Object.assign(new Error("Trigger registration not found"), { code: "not_found" });
      }
    });

    const caller = createCaller(localCtx);
    await expect(caller.jobs.triggerStart({ id: "bad-cron" })).rejects.toMatchObject({
      code: "BAD_REQUEST"
    });
    await expect(caller.jobs.triggerStop({ id: "missing" })).rejects.toMatchObject({
      code: "NOT_FOUND"
    });
    await expect(
      caller.triggers.fire({ registrationId: "reg-1", idempotencyKey: "dup" })
    ).rejects.toMatchObject({
      code: "CONFLICT"
    });
  });

  it("T13-6: keeps Node local scheduler active and avoids daemon trigger RPCs when daemon omits triggers.v1", async () => {
    initTestDb();
    const pastIso = new Date(Date.now() - 10_000).toISOString();
    const reg = (await TriggerRegistration.create<TriggerRegistration>({
      user_id: "1",
      workflow_id: "wf-local-sched",
      node_id: "n-interval",
      kind: "schedule",
      config_json: { interval_seconds: 1 },
      enabled: 1,
      created_at: pastIso,
      updated_at: pastIso
    })) as TriggerRegistration;

    const daemonCalls: string[] = [];
    const daemonWithoutTriggers = {
      capabilities: new Set<string>([
        DaemonCapability.sql,
        DaemonCapability.rowsRead,
        DaemonCapability.secrets,
        DaemonCapability.changes,
        DaemonCapability.storeGeneric
      ]),
      call: async (method: string) => {
        daemonCalls.push(method);
        return { result: {} };
      }
    };

    const ownership = resolveDaemonTriggerOwnership(daemonWithoutTriggers);
    expect(ownership).toEqual({
      daemonOwnsLocalTriggers: false,
      triggerServiceOptions: {}
    });
    expect(getDaemonTriggersClient()).toBeNull();

    // tRPC trigger listing uses local Node storage instead of calling the daemon.
    const caller = createCaller(localCtx);
    const running = await caller.jobs.triggersRunning();
    expect(running.triggers.some((t) => t.id === reg.id)).toBe(true);
    expect(daemonCalls).toEqual([]);

    // Starting trigger services with the resolved options keeps Node's local scheduler running
    // and fires the due interval registration.
    const services = startTriggerServices({
      enabled: true,
      ...ownership.triggerServiceOptions,
      dispatcherIntervalMs: 60_000,
      schedulerIntervalMs: 20,
      fileWatchIntervalMs: 60_000,
      startJob: async () => "job-local-1"
    });
    try {
      const deadline = Date.now() + 2_000;
      let firedAt: string | null = null;
      while (Date.now() < deadline) {
        const current = (await TriggerRegistration.get(reg.id)) as TriggerRegistration | null;
        if (current?.last_fired_at) {
          firedAt = current.last_fired_at;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      expect(firedAt).not.toBeNull();
    } finally {
      await services.stop();
    }

    // Conversely, when the daemon DOES advertise triggers.v1 (native runner available),
    // ownership transfers to the daemon and Node disables its local scheduler & file-watch.
    const daemonWithTriggers = {
      capabilities: new Set<string>([
        DaemonCapability.sql,
        DaemonCapability.rowsRead,
        DaemonCapability.secrets,
        DaemonCapability.changes,
        DaemonCapability.triggers
      ]),
      call: async (method: string) => {
        daemonCalls.push(method);
        return { result: { triggers: [] } };
      }
    };
    const delegated = resolveDaemonTriggerOwnership(daemonWithTriggers);
    expect(delegated).toEqual({
      daemonOwnsLocalTriggers: true,
      triggerServiceOptions: { scheduler: false, fileWatch: false }
    });
    expect(getDaemonTriggersClient()).toBe(daemonWithTriggers);

    const reg2 = (await TriggerRegistration.create<TriggerRegistration>({
      user_id: "1",
      workflow_id: "wf-daemon-sched",
      node_id: "n-interval-2",
      kind: "schedule",
      config_json: { interval_seconds: 1 },
      enabled: 1,
      created_at: pastIso,
      updated_at: pastIso
    })) as TriggerRegistration;

    const delegatedServices = startTriggerServices({
      enabled: true,
      ...delegated.triggerServiceOptions,
      dispatcherIntervalMs: 60_000,
      schedulerIntervalMs: 20,
      fileWatchIntervalMs: 60_000,
      startJob: async () => "job-local-2"
    });
    try {
      await new Promise((resolve) => setTimeout(resolve, 100));
      const untouched = (await TriggerRegistration.get(reg2.id)) as TriggerRegistration | null;
      expect(untouched?.last_fired_at).toBeNull();
    } finally {
      await delegatedServices.stop();
      await closeDb();
    }
  });
});
