import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  DaemonClient,
  SqlBatchOptions,
  SqlBatchResult,
  SqlStatement,
  WriteEvent
} from "@nodetool-ai/daemon-client";
import {
  DBModel,
  ModelChangeEvent,
  ModelObserver,
  closeDb,
  consumeCommittedDaemonTxEvent,
  enqueueDaemonTxEvent,
  initDaemonDb,
  isDaemonDb,
  modelChangeToDaemonWriteEvent,
  type DaemonWriteEvent,
  type ModelChangeMeta
} from "@nodetool-ai/models";

const state = vi.hoisted(() => ({
  dbPath: "/fixture/local.sqlite3",
  daemonConnect: vi.fn(),
  enqueueDaemonTxEvent: vi.fn(),
  consumeCommittedDaemonTxEvent: vi.fn(),
  isDaemonDbOverride: null as boolean | null
}));

vi.mock("@nodetool-ai/daemon-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@nodetool-ai/daemon-client")>();
  return {
    ...actual,
    DaemonClient: Object.assign(actual.DaemonClient, {
      connect: state.daemonConnect
    })
  };
});

vi.mock("@nodetool-ai/models", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@nodetool-ai/models")>();
  return {
    ...actual,
    isDaemonDb: () =>
      state.isDaemonDbOverride !== null
        ? state.isDaemonDbOverride
        : actual.isDaemonDb(),
    enqueueDaemonTxEvent: (event: DaemonWriteEvent) =>
      state.enqueueDaemonTxEvent(event) || actual.enqueueDaemonTxEvent(event),
    consumeCommittedDaemonTxEvent: (event: DaemonWriteEvent) =>
      state.consumeCommittedDaemonTxEvent(event) ||
      actual.consumeCommittedDaemonTxEvent(event)
  };
});

vi.mock("@nodetool-ai/security", () => ({
  initMasterKey: vi.fn(async () => undefined),
  isKeychainBackendMissing: () => false
}));

vi.mock("@nodetool-ai/config", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@nodetool-ai/config")>();
  return {
    ...actual,
    getDefaultDbPath: () => state.dbPath
  };
});

vi.mock("@nodetool-ai/config/writer-lock", () => ({
  WriterLockBusyError: class extends Error {},
  classifySqliteTarget: (p: string) =>
    p === "" || p === ":memory:"
      ? { transient: true as const, sqlitePath: p }
      : { transient: false as const, rawDiskPath: p },
  resolveCanonicalDbLocation: async (p: string) => ({ dbDir: "/fixture", dbPath: p }),
  tryAcquireWriterLockDetailed: vi.fn()
}));

class TimelineSequence extends DBModel {
  id: string;
  project_id: string | null;
  updated_at: string;
  schema_version: number;

  constructor(row: {
    id: string;
    project_id?: string | null;
    updated_at: string;
    schema_version?: number;
  }) {
    super();
    this.id = row.id;
    this.project_id = row.project_id ?? null;
    this.updated_at = row.updated_at;
    this.schema_version = row.schema_version ?? 1;
  }

  override partitionValue(): string {
    return this.id;
  }
}

function makeFakeDaemonClient(options?: {
  onSqlBatch?: (
    statements: readonly SqlStatement[],
    batchOptions?: SqlBatchOptions
  ) => Promise<SqlBatchResult>;
}) {
  const order: string[] = [];
  const batches: Array<{
    statements: readonly SqlStatement[];
    events: readonly WriteEvent[];
  }> = [];

  const sqlBatch = vi.fn(
    async (
      statements: readonly SqlStatement[],
      batchOptions?: SqlBatchOptions
    ): Promise<SqlBatchResult> => {
      order.push("sqlBatch");
      batches.push({
        statements,
        events: batchOptions?.events ?? []
      });
      if (options?.onSqlBatch) {
        return options.onSqlBatch(statements, batchOptions);
      }
      return { results: [] };
    }
  );
  const close = vi.fn(async () => {
    order.push("close");
  });

  const client = {
    sqlQuery: vi.fn(async () => ({ columns: [], rows: [] })),
    sqlExec: vi.fn(async () => ({ changes: 0, lastInsertRowid: 0 })),
    sqlBatch,
    sqlTxBegin: vi.fn(),
    sqlTxQuery: vi.fn(),
    sqlTxExec: vi.fn(),
    sqlTxSavepoint: vi.fn(),
    sqlTxCommit: vi.fn(),
    sqlTxRollback: vi.fn(),
    call: vi.fn(async () => ({ result: {} })),
    close
  };

  return {
    client: client as unknown as DaemonClient,
    sqlBatch,
    close,
    batches,
    order
  };
}

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  state.dbPath = "/fixture/local.sqlite3";
  state.isDaemonDbOverride = null;
  state.enqueueDaemonTxEvent.mockReturnValue(false);
  state.consumeCommittedDaemonTxEvent.mockReturnValue(false);
});

afterEach(async () => {
  await closeDb().catch(() => undefined);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("cli-local daemon ModelObserver -> WriteEvent flush bridge", () => {
  it("flushes ModelObserver.notify(timeline, UPDATED) as a daemon WriteEvent via client.sqlBatch", async () => {
    vi.stubEnv("NODETOOL_DAEMON", "1");
    const fake = makeFakeDaemonClient();
    state.daemonConnect.mockResolvedValue(fake.client);

    const {
      setupLocalDb,
      closeLocalDb,
      flushLocalDaemonModelEvents,
      getActiveDaemonModelFlushBridge
    } = await import("../src/local-db.js");

    await setupLocalDb();
    expect(isDaemonDb()).toBe(true);
    expect(getActiveDaemonModelFlushBridge()).not.toBeNull();

    const timeline = new TimelineSequence({
      id: "261d514f1b67425692c9f1b0989ba063",
      project_id: "proj-1",
      updated_at: "2026-12-27T14:19:07.000Z",
      schema_version: 2
    });
    const meta: ModelChangeMeta = {
      ops: [{ op: "add_clip", id: "clip-1" }]
    };

    ModelObserver.notify(timeline, ModelChangeEvent.UPDATED, meta);
    await flushLocalDaemonModelEvents();

    expect(fake.sqlBatch).toHaveBeenCalledOnce();
    expect(fake.batches[0]).toEqual({
      statements: [],
      events: [
        {
          kind: "timeline",
          id: "261d514f1b67425692c9f1b0989ba063",
          projectId: "proj-1",
          change: "updated",
          revision: {
            updatedAt: "2026-12-27T14:19:07.000Z",
            schemaVersion: 2
          },
          ops: [{ op: "add_clip", id: "clip-1" }]
        }
      ]
    });

    await closeLocalDb();
    expect(getActiveDaemonModelFlushBridge()).toBeNull();
    expect(fake.close).toHaveBeenCalledOnce();
  });

  it("skips events already committed via consumeCommittedDaemonTxEvent or queued onto an active tx", async () => {
    vi.stubEnv("NODETOOL_DAEMON", "1");
    const fake = makeFakeDaemonClient();
    state.daemonConnect.mockResolvedValue(fake.client);

    const { setupLocalDb, closeLocalDb, flushLocalDaemonModelEvents } =
      await import("../src/local-db.js");

    await setupLocalDb();
    try {
      const committedTimeline = new TimelineSequence({
        id: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        updated_at: "2026-12-27T14:20:00.000Z"
      });
      const inTxTimeline = new TimelineSequence({
        id: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        updated_at: "2026-12-27T14:20:01.000Z"
      });
      const standaloneTimeline = new TimelineSequence({
        id: "cccccccccccccccccccccccccccccccc",
        updated_at: "2026-12-27T14:20:02.000Z"
      });

      state.consumeCommittedDaemonTxEvent.mockImplementation(
        (ev: DaemonWriteEvent) => ev.id === committedTimeline.id
      );
      state.enqueueDaemonTxEvent.mockImplementation(
        (ev: DaemonWriteEvent) => ev.id === inTxTimeline.id
      );

      ModelObserver.notify(committedTimeline, ModelChangeEvent.UPDATED);
      ModelObserver.notify(inTxTimeline, ModelChangeEvent.UPDATED);
      ModelObserver.notify(standaloneTimeline, ModelChangeEvent.UPDATED);
      await flushLocalDaemonModelEvents();

      expect(fake.sqlBatch).toHaveBeenCalledOnce();
      expect(fake.batches[0]?.events).toEqual([
        {
          kind: "timeline",
          id: "cccccccccccccccccccccccccccccccc",
          change: "updated",
          revision: {
            updatedAt: "2026-12-27T14:20:02.000Z",
            schemaVersion: 1
          }
        }
      ]);
      // Sanity check shared helpers remain wired.
      expect(
        modelChangeToDaemonWriteEvent(standaloneTimeline, ModelChangeEvent.UPDATED)
      ).toMatchObject({ kind: "timeline", change: "updated" });
      expect(consumeCommittedDaemonTxEvent({ kind: "timeline", id: "missing", change: "updated" })).toBe(
        false
      );
      expect(enqueueDaemonTxEvent({ kind: "timeline", id: "missing", change: "updated" })).toBe(
        false
      );
    } finally {
      await closeLocalDb();
    }
  });

  it("flushes pending WriteEvents BEFORE closing the daemon client in closeLocalDb()", async () => {
    vi.stubEnv("NODETOOL_DAEMON", "1");
    let releaseBatch!: () => void;
    const batchGate = new Promise<void>((resolve) => {
      releaseBatch = resolve;
    });
    let batchStarted!: () => void;
    const batchStartedPromise = new Promise<void>((resolve) => {
      batchStarted = resolve;
    });

    const fake = makeFakeDaemonClient({
      onSqlBatch: async () => {
        batchStarted();
        await batchGate;
        return { results: [] };
      }
    });
    state.daemonConnect.mockResolvedValue(fake.client);

    const { setupLocalDb, closeLocalDb } = await import("../src/local-db.js");

    await setupLocalDb();
    const timeline = new TimelineSequence({
      id: "dddddddddddddddddddddddddddddddd",
      updated_at: "2026-12-27T14:21:00.000Z"
    });

    // Notify and immediately call closeLocalDb() on the same turn (short-lived CLI exit).
    ModelObserver.notify(timeline, ModelChangeEvent.UPDATED);
    const closing = closeLocalDb();

    await batchStartedPromise;
    // Client MUST NOT be closed while sqlBatch is still in flight.
    expect(fake.close).not.toHaveBeenCalled();

    releaseBatch();
    await closing;

    expect(fake.order).toEqual(["sqlBatch", "close"]);
    expect(fake.batches).toHaveLength(1);
    expect(fake.batches[0]?.events).toEqual([
      {
        kind: "timeline",
        id: "dddddddddddddddddddddddddddddddd",
        change: "updated",
        revision: {
          updatedAt: "2026-12-27T14:21:00.000Z",
          schemaVersion: 1
        }
      }
    ]);

    // After closeLocalDb(), further notifications must NOT hit the closed client.
    initDaemonDb(fake.client as never);
    ModelObserver.notify(timeline, ModelChangeEvent.UPDATED);
    await Promise.resolve();
    expect(fake.sqlBatch).toHaveBeenCalledOnce();
  });

  it("ASTRA-PY-28: retains failed batches across retries in FIFO order before publishing subsequent events", async () => {
    vi.stubEnv("NODETOOL_DAEMON", "1");
    let attempts = 0;
    const publishedIds: string[] = [];
    const fake = makeFakeDaemonClient({
      onSqlBatch: async (_stmts, batchOptions) => {
        attempts += 1;
        const ids = (batchOptions?.events ?? []).map((e) => e.id);
        if (attempts === 1) {
          throw new Error("transient daemon disconnect");
        }
        publishedIds.push(...ids);
        return { results: [] };
      }
    });
    state.daemonConnect.mockResolvedValue(fake.client);

    const { setupLocalDb, closeLocalDb, flushLocalDaemonModelEvents } =
      await import("../src/local-db.js");

    await setupLocalDb();
    try {
      const first = new TimelineSequence({
        id: "11111111111111111111111111111111",
        updated_at: "2026-12-27T18:00:00.000Z"
      });
      const second = new TimelineSequence({
        id: "22222222222222222222222222222222",
        updated_at: "2026-12-27T18:00:01.000Z"
      });

      ModelObserver.notify(first, ModelChangeEvent.UPDATED);
      // Let microtask trigger attempt 1 (fails and enters retry delay).
      await Promise.resolve();
      await Promise.resolve();

      // Queue second event while first batch is awaiting retry.
      ModelObserver.notify(second, ModelChangeEvent.UPDATED);

      await flushLocalDaemonModelEvents();

      expect(attempts).toBeGreaterThanOrEqual(2);
      expect(publishedIds).toEqual([first.id, second.id]);
    } finally {
      await closeLocalDb();
    }
  });

  it("ASTRA-PY-28: surfaces exhausted publication failures through flush(), stderr logging, and closeLocalDb()", async () => {
    vi.stubEnv("NODETOOL_DAEMON", "1");
    const stderrSpy = vi
      .spyOn(process.stderr, "write")
      .mockImplementation(() => true);
    const permanentError = new Error("daemon socket closed permanently");
    const fake = makeFakeDaemonClient({
      onSqlBatch: async () => {
        throw permanentError;
      }
    });
    state.daemonConnect.mockResolvedValue(fake.client);

    const {
      setupLocalDb,
      closeLocalDb,
      flushLocalDaemonModelEvents,
      startLocalDaemonModelFlushBridge
    } = await import("../src/local-db.js");

    // 1. Direct bridge with bounded retry exhaustion rejects flush() and logs to stderr by default.
    const directBridge = startLocalDaemonModelFlushBridge(fake.client, {
      requireDaemonDb: false,
      maxAttempts: 2,
      retryDelayMs: 0
    });
    const t1 = new TimelineSequence({
      id: "33333333333333333333333333333333",
      updated_at: "2026-12-27T18:01:00.000Z"
    });
    ModelObserver.notify(t1, ModelChangeEvent.UPDATED);
    await expect(directBridge.flush()).rejects.toThrow(
      "daemon socket closed permanently"
    );
    expect(fake.sqlBatch).toHaveBeenCalledTimes(2);
    expect(stderrSpy).toHaveBeenCalledWith(
      expect.stringContaining("daemon socket closed permanently")
    );
    directBridge.stop();

    // 2. Production setupLocalDb() surfaces flush failures on flushLocalDaemonModelEvents() and closeLocalDb()
    //    while still closing the daemon client cleanly.
    fake.sqlBatch.mockClear();
    stderrSpy.mockClear();
    await setupLocalDb();

    const t2 = new TimelineSequence({
      id: "44444444444444444444444444444444",
      updated_at: "2026-12-27T18:02:00.000Z"
    });
    ModelObserver.notify(t2, ModelChangeEvent.UPDATED);
    await expect(flushLocalDaemonModelEvents()).rejects.toThrow(
      "daemon socket closed permanently"
    );
    expect(fake.sqlBatch).toHaveBeenCalledTimes(3);
    expect(stderrSpy).toHaveBeenCalledWith(
      expect.stringContaining("daemon socket closed permanently")
    );

    const t3 = new TimelineSequence({
      id: "55555555555555555555555555555555",
      updated_at: "2026-12-27T18:03:00.000Z"
    });
    ModelObserver.notify(t3, ModelChangeEvent.UPDATED);
    await expect(closeLocalDb()).rejects.toThrow(
      "daemon socket closed permanently"
    );
    expect(fake.close).toHaveBeenCalledOnce();
  });
});
