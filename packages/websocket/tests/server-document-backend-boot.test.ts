/**
 * Regression test for daemon-backed server startup (`packages/websocket/src/server.ts`):
 *
 * Verifies that `startServer()` calls `connectServerDocumentBackend(...)` and
 * `installServerDocumentBackendResolver(...)` in daemon-backed local mode so
 * `getServerDocumentBackend("1")` resolves to `DaemonDocumentBackend` (routing
 * `documents.live.applyOp` over the dedicated `nodetool-server-documents` RPC
 * connection) instead of falling back to `WorkspaceDocumentBackend` (which
 * queries `document_mutations` through `DaemonSqliteDriver` and fails with
 * `access to document_mutations.id is prohibited`).
 *
 * Also verifies clean shutdown disposal (`nodetool-server-documents` closed
 * and resolver cleared) and non-daemon SQLite fallback (`WorkspaceDocumentBackend`).
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DAEMON_ASSET_BACKEND_CAPABILITIES
} from "@nodetool-ai/asset-services/backend";
import { DOCUMENT_LIVE_REQUIRED_CAPABILITIES } from "@nodetool-ai/protocol";

interface RecordedDaemonConnection {
  readonly identityName: string;
  readonly start?: boolean;
  readonly close: ReturnType<typeof vi.fn>;
  readonly calls: Array<{ method: string; params?: Record<string, unknown> }>;
}

let mockDaemonBinaryPath: string | null = "/fake/nodetool-daemon";
const recordedConnections: RecordedDaemonConnection[] = [];

const ALL_DAEMON_CAPABILITIES = Array.from(
  new Set<string>([
    ...DOCUMENT_LIVE_REQUIRED_CAPABILITIES,
    ...DAEMON_ASSET_BACKEND_CAPABILITIES,
    "sql.v1",
    "secrets.v1",
    "triggers.v1"
  ])
);

function makeFakeDaemonClient(identityName: string, start?: boolean) {
  const calls: Array<{ method: string; params?: Record<string, unknown> }> = [];
  const close = vi.fn(async () => undefined);
  recordedConnections.push({ identityName, start, close, calls });

  const capabilities = new Set<string>(ALL_DAEMON_CAPABILITIES);
  return {
    capabilities,
    welcome: {
      protocol: 1,
      daemon: {
        version: "0.8.21",
        pid: 424242,
        startedAt: "2026-01-01T00:00:00.000Z"
      },
      database: {
        path: "/tmp/test.sqlite3",
        schemaVersion: 99,
        vectorDbPath: "/tmp/vectorstore.sqlite3"
      },
      capabilities: ALL_DAEMON_CAPABILITIES,
      limits: { maxFrameBytes: 32 * 1024 * 1024 }
    },
    call: vi.fn(async (method: string, params?: Record<string, unknown>) => {
      calls.push({ method, params });
      if (method === "sql.exec" || method === "sql.batch") {
        const sqlText = JSON.stringify(params ?? {});
        if (sqlText.includes("document_mutations")) {
          throw new Error(
            "DaemonError: access to document_mutations.id is prohibited"
          );
        }
        return {
          body: { rows: [], changes: 0, lastInsertRowid: 0 },
          payload: new Uint8Array()
        };
      }
      if (method === "rows.read") {
        return {
          body: { rows: [], hasMore: false, nextCursor: null },
          payload: new Uint8Array()
        };
      }
      if (method === "documents.applyOp") {
        return {
          result: {
            revision: 1,
            baseRevision: 0,
            changed: true,
            replayed: false,
            updatedAt: "2026-01-01T00:00:01.000Z",
            delta: {
              kind: "workflow",
              nodes: {
                removed: [],
                upserted: [
                  {
                    id: "node-1",
                    type: "nodetool.text.Text",
                    ui_properties: { position: { x: 10, y: 20 } },
                    data: {}
                  }
                ]
              }
            },
            idMap: { node: "node-1" },
            history: {
              canUndo: true,
              canRedo: false,
              undoCount: 1,
              redoCount: 0,
              lastActorUserId: "1"
            }
          },
          payload: new Uint8Array()
        };
      }
      if (method === "secrets.list") {
        return { result: { keys: [] }, payload: new Uint8Array() };
      }
      return { result: {}, payload: new Uint8Array() };
    }),
    sqlQuery: vi.fn(async (sql: string) => {
      calls.push({ method: "sql.query", params: { sql } });
      if (sql.includes("document_mutations")) {
        throw new Error(
          "DaemonError: access to document_mutations.id is prohibited"
        );
      }
      return { columns: [], rows: [] };
    }),
    sqlExec: vi.fn(async (sql: string) => {
      calls.push({ method: "sql.exec", params: { sql } });
      if (sql.includes("document_mutations")) {
        throw new Error(
          "DaemonError: access to document_mutations.id is prohibited"
        );
      }
      return { changes: 0, lastInsertRowid: 0, columns: [], rows: [] };
    }),
    sqlBatch: vi.fn(async () => ({ results: [] })),
    sqlBegin: vi.fn(async () => ({ txId: "tx-1" })),
    sqlCommit: vi.fn(async () => undefined),
    sqlRollback: vi.fn(async () => undefined),
    subscribe: vi.fn(async () => ({
      unsubscribe: vi.fn(async () => undefined),
      [Symbol.asyncIterator]: async function* () {
        // idle change stream
      }
    })),
    retire: vi.fn(async () => undefined),
    close
  };
}

vi.mock("@nodetool-ai/daemon-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@nodetool-ai/daemon-client")>();
  return {
    ...actual,
    daemonBinary: () => mockDaemonBinaryPath,
    DaemonClient: {
      ...actual.DaemonClient,
      connect: vi.fn(async (opts: { identity?: { name?: string }; start?: boolean }) =>
        makeFakeDaemonClient(opts.identity?.name ?? "unknown", opts.start)
      )
    }
  };
});

vi.mock("../src/seeds/index.js", () => ({
  runSeeds: vi.fn(async () => undefined)
}));

vi.mock("../src/search-indexer.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/search-indexer.js")>();
  return {
    ...actual,
    superviseSearchIndexer: () => ({
      stop: async () => undefined,
      cancelPendingRestart: () => undefined
    })
  };
});

const EMPTY_PACK_SOURCE = {
  register: () => undefined,
  setEnabled: () => undefined,
  unavailableReason: () => undefined,
  registerProviders: () => undefined
};

const savedEnv = new Map<string, string | undefined>();
function setEnv(key: string, value: string | undefined): void {
  if (!savedEnv.has(key)) {
    savedEnv.set(key, process.env[key]);
  }
  if (value === undefined) {
    delete process.env[key];
  } else {
    process.env[key] = value;
  }
}

function restoreEnv(): void {
  for (const [key, value] of savedEnv.entries()) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  savedEnv.clear();
}

describe("server.ts DocumentBackend boot wiring", () => {
  const tempDirs: string[] = [];
  let app: FastifyInstance | null = null;

  afterEach(async () => {
    if (app) {
      await app.close().catch(() => undefined);
      app = null;
    }
    recordedConnections.length = 0;
    mockDaemonBinaryPath = "/fake/nodetool-daemon";
    restoreEnv();
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
    vi.resetModules();
  });

  it("installs DaemonDocumentBackend on daemon-backed startup and routes addNode over nodetool-server-documents without touching document_mutations SQL", async () => {
    const baseDir = mkdtempSync(join(tmpdir(), "nodetool-server-doc-boot-"));
    tempDirs.push(baseDir);
    const dbPath = join(baseDir, "nodetool.sqlite3");
    const xdgDir = join(baseDir, "xdg");

    setEnv("DB_PATH", dbPath);
    setEnv("DATABASE_URL", undefined);
    setEnv("XDG_DATA_HOME", xdgDir);
    setEnv("NODETOOL_ENV", "development");
    setEnv("NODETOOL_STORAGE_BACKEND", "file");
    setEnv("PORT", "0");
    setEnv("HOST", "127.0.0.1");
    setEnv("NODETOOL_DISABLE_TRIGGERS", "1");
    setEnv("NODETOOL_PYTHON_ON_DEMAND", "true");
    setEnv("NODETOOL_DAEMON", "1");

    const { startServer } = await import("../src/server.js");
    const { getServerDocumentBackend } = await import("../src/lib/document-backend.js");
    const {
      DaemonDocumentBackend,
      WorkspaceDocumentBackend,
      hasDocumentBackendResolver
    } = await import("@nodetool-ai/document-services/backend");

    app = await startServer({ packSource: EMPTY_PACK_SOURCE });

    // Dedicated nodetool-server-documents connection was established with start: true.
    const docConn = recordedConnections.find(
      (c) => c.identityName === "nodetool-server-documents"
    );
    expect(docConn).toBeDefined();
    expect(docConn?.start).toBe(true);

    // Resolver is installed and routes owner "1" to DaemonDocumentBackend,
    // while non-owner tenants route to WorkspaceDocumentBackend (R8).
    expect(hasDocumentBackendResolver()).toBe(true);
    const localBackend = getServerDocumentBackend("1");
    expect(localBackend).toBeInstanceOf(DaemonDocumentBackend);
    expect(getServerDocumentBackend("other-user")).toBeInstanceOf(
      WorkspaceDocumentBackend
    );

    // Applying addNode routes through DaemonDocumentBackend -> documents.applyOp RPC,
    // never hitting SQL on document_mutations ("access to document_mutations.id is prohibited").
    const outcome = await localBackend.applyOp({
      userId: "1",
      kind: "workflow",
      id: "wf-test-1",
      op: {
        op: "addNode",
        node: {
          type: "nodetool.text.Text",
          ui_properties: { position: { x: 10, y: 20 } },
          data: {}
        }
      },
      expectedRevision: 0,
      mutationId: "11111111-1111-4111-8111-111111111111"
    });
    expect(outcome.revision).toBe(1);
    expect(outcome.changed).toBe(true);
    expect(docConn?.calls.some((c) => c.method === "documents.applyOp")).toBe(true);

    // Shutdown cleanly closes the dedicated nodetool-server-documents client
    // and clears the resolver.
    await app.close();
    app = null;

    expect(docConn?.close).toHaveBeenCalledTimes(1);
    expect(hasDocumentBackendResolver()).toBe(false);
  });

  it("installs WorkspaceDocumentBackend in non-daemon SQLite mode and clears resolver on shutdown", async () => {
    const baseDir = mkdtempSync(join(tmpdir(), "nodetool-server-doc-sqlite-"));
    tempDirs.push(baseDir);
    const dbPath = join(baseDir, "nodetool.sqlite3");
    const xdgDir = join(baseDir, "xdg");

    mockDaemonBinaryPath = null;
    setEnv("DB_PATH", dbPath);
    setEnv("DATABASE_URL", undefined);
    setEnv("XDG_DATA_HOME", xdgDir);
    setEnv("NODETOOL_ENV", "development");
    setEnv("NODETOOL_STORAGE_BACKEND", "file");
    setEnv("PORT", "0");
    setEnv("HOST", "127.0.0.1");
    setEnv("NODETOOL_DISABLE_TRIGGERS", "1");
    setEnv("NODETOOL_PYTHON_ON_DEMAND", "true");
    setEnv("NODETOOL_DAEMON", "0");

    const { startServer } = await import("../src/server.js");
    const { getServerDocumentBackend } = await import("../src/lib/document-backend.js");
    const { WorkspaceDocumentBackend, hasDocumentBackendResolver } = await import(
      "@nodetool-ai/document-services/backend"
    );

    app = await startServer({ packSource: EMPTY_PACK_SOURCE });

    expect(
      recordedConnections.find((c) => c.identityName === "nodetool-server-documents")
    ).toBeUndefined();
    expect(hasDocumentBackendResolver()).toBe(true);
    expect(getServerDocumentBackend("1")).toBeInstanceOf(WorkspaceDocumentBackend);

    await app.close();
    app = null;

    expect(hasDocumentBackendResolver()).toBe(false);
  });
});
