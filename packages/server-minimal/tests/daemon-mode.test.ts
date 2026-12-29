import { createServer } from "node:net";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DaemonCapability, DaemonClient, DaemonError, type SqlValue } from "@nodetool-ai/daemon-client";
import { createSqliteRepository } from "@nodetool-ai/database-sqlite";
import {
  ASSET_CONTENT_HASH_DDL,
  ASSET_FAVORITE_DDL,
  ASSET_REVISION_DDL,
  ASSET_WORKSPACE_PATH_DDL,
  JOB_TRACE_MARKER_DDL,
  SQLITE_CORE_BASELINE_SQL,
  WORKFLOW_FILE_ERROR_DDL,
  WORKFLOW_FILE_HASH_DDL,
  WORKFLOW_FILE_PATH_DDL,
  WORKFLOW_LAST_WRITER_DDL,
  WORKFLOW_REVISION_DDL,
  WORKFLOW_SCHEMA_VERSION_DDL
} from "@nodetool-ai/models-core";
import { createMinimalServer, isSingleUserLocalTokens, resolveMinimalServerBackend, type MinimalFeatureHost } from "../src/index.js";
import { startMinimalServerMain } from "../src/main.js";

const tokenOne = "fixture-token-1-00000000000000000000000000";
const tokenTwo = "fixture-token-2-00000000000000000000000000";
const masterKey = "fixture-key-00000000000000000000000000000";

interface InMemoryDaemonClient {
  readonly client: DaemonClient;
  readonly secrets: Map<string, string>;
  readonly rpcCalls: Array<{ method: string; params: unknown }>;
  readonly closeCount: () => number;
  readonly dispose: () => void;
}

function toNodeParam(value: SqlValue): SQLInputValue {
  if (typeof value === "boolean") {
    return value ? 1 : 0;
  }
  return value;
}

function createInMemoryDaemonClient(initialSecrets: Record<string, string> = {}): InMemoryDaemonClient {
  const db = new DatabaseSync(":memory:");
  db.exec(SQLITE_CORE_BASELINE_SQL);
  for (const ddl of [
    JOB_TRACE_MARKER_DDL,
    ASSET_FAVORITE_DDL,
    ASSET_WORKSPACE_PATH_DDL,
    ASSET_CONTENT_HASH_DDL,
    ASSET_REVISION_DDL,
    WORKFLOW_FILE_PATH_DDL,
    WORKFLOW_FILE_HASH_DDL,
    WORKFLOW_FILE_ERROR_DDL,
    WORKFLOW_LAST_WRITER_DDL,
    WORKFLOW_SCHEMA_VERSION_DDL,
    WORKFLOW_REVISION_DDL
  ]) {
    db.exec(ddl);
  }
  const secrets = new Map<string, string>(Object.entries(initialSecrets));
  const rpcCalls: Array<{ method: string; params: unknown }> = [];
  let closes = 0;
  let closed = false;

  const assertOpen = (): void => {
    if (closed) {
      throw new DaemonError("offline", "daemon client already closed");
    }
  };

  const client = {
    async sqlQuery(statement: string, params: readonly SqlValue[] = []) {
      assertOpen();
      const prepared = db.prepare(statement);
      const rawRows = prepared.all(...params.map(toNodeParam)) as Array<Record<string, unknown>>;
      const columns = rawRows.length > 0 ? Object.keys(rawRows[0]!) : [];
      const rows = rawRows.map((row) => columns.map((col) => (row[col] ?? null) as SqlValue));
      return { columns, rows };
    },
    async sqlExec(statement: string, params: readonly SqlValue[] = []) {
      assertOpen();
      const prepared = db.prepare(statement);
      const res = prepared.run(...params.map(toNodeParam));
      return {
        changes: Number(res.changes),
        lastInsertRowid: Number(res.lastInsertRowid)
      };
    },
    async sqlTxBegin() {
      assertOpen();
      db.exec("BEGIN IMMEDIATE");
      return { txId: "tx-1", idleTimeoutMs: 5000, maxDurationMs: 30000 };
    },
    async sqlTxSavepoint(_txId: string, action: "create" | "release" | "rollback", name: string) {
      assertOpen();
      if (action === "create") {
        db.exec(`SAVEPOINT "${name}"`);
      } else if (action === "release") {
        db.exec(`RELEASE SAVEPOINT "${name}"`);
      } else {
        db.exec(`ROLLBACK TO SAVEPOINT "${name}"`);
      }
    },
    async sqlTxCommit() {
      assertOpen();
      db.exec("COMMIT");
    },
    async sqlTxRollback() {
      assertOpen();
      db.exec("ROLLBACK");
    },
    async call(method: string, params: unknown = {}) {
      assertOpen();
      rpcCalls.push({ method, params });
      const body = (params ?? {}) as Record<string, unknown>;
      if (method === "secrets.list") {
        return {
          result: {
            secrets: [...secrets.keys()].sort().map((name) => ({ name, configured: true }))
          }
        };
      }
      if (method === "secrets.get") {
        const name = String(body.name ?? "");
        if (!secrets.has(name)) {
          throw new DaemonError("not_found", `secret ${name} not found`);
        }
        return { result: { value: secrets.get(name)! } };
      }
      if (method === "secrets.set") {
        secrets.set(String(body.name ?? ""), String(body.value ?? ""));
        return { result: {} };
      }
      if (method === "secrets.remove") {
        const name = String(body.name ?? "");
        if (!secrets.delete(name)) {
          throw new DaemonError("not_found", `secret ${name} not found`);
        }
        return { result: {} };
      }
      throw new DaemonError("unsupported", `unexpected method ${method}`);
    },
    async close() {
      closed = true;
      closes += 1;
    }
  };

  return {
    client: client as unknown as DaemonClient,
    secrets,
    rpcCalls,
    closeCount: () => closes,
    dispose: () => db.close()
  };
}

describe("minimal server daemon mode (R8)", () => {
  const dirs: string[] = [];
  const disposers: Array<() => void> = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const dispose of disposers.splice(0)) {
      dispose();
    }
    await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  async function tempDir(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "minimal-server-daemon-"));
    dirs.push(dir);
    return dir;
  }

  it("identifies single-user local token maps strictly for owner 1", () => {
    expect(isSingleUserLocalTokens({ [tokenOne]: "1" })).toBe(true);
    expect(isSingleUserLocalTokens({ [tokenOne]: "1", [tokenTwo]: "1" })).toBe(true);
    expect(isSingleUserLocalTokens({ [tokenOne]: "alice" })).toBe(false);
    expect(isSingleUserLocalTokens({ [tokenOne]: "1", [tokenTwo]: "alice" })).toBe(false);
    expect(isSingleUserLocalTokens({})).toBe(false);
  });

  it("serves workflows and daemon-managed secrets in single-user local mode without closing caller-owned daemonClient", async () => {
    const directory = await tempDir();
    const fake = createInMemoryDaemonClient({ OPENAI_API_KEY: "sk-from-daemon" });
    disposers.push(fake.dispose);

    let capturedHost: MinimalFeatureHost | null = null;
    const app = await createMinimalServer({
      directory,
      daemonClient: fake.client,
      tokens: { [tokenOne]: "1" },
      features: [
        {
          id: "probe",
          load: async () => ({
            descriptor: { id: "probe", apiVersion: 1 },
            activate: async (host) => {
              capturedHost = host;
            }
          })
        }
      ]
    });

    const headers = { authorization: `Bearer ${tokenOne}` };
    try {
      // Workflows go through createDaemonRepository (sql.v1).
      const created = await app.inject({
        method: "POST",
        url: "/api/workflows",
        headers,
        payload: { name: "daemon-workflow", graph: { nodes: [], edges: [] } }
      });
      expect(created.statusCode).toBe(200);
      const listed = await app.inject({ method: "GET", url: "/api/workflows", headers });
      expect(listed.statusCode).toBe(200);
      expect(listed.body).toContain("daemon-workflow");

      // Secrets read via secrets.get (and return undefined on not_found) without masterKey.
      expect(capturedHost).not.toBeNull();
      expect(await capturedHost!.readSecret("1", "OPENAI_API_KEY")).toBe("sk-from-daemon");
      expect(await capturedHost!.readSecret("1", "MISSING_KEY")).toBeUndefined();
      expect(await capturedHost!.readSecret("alice", "OPENAI_API_KEY")).toBeUndefined();

      // POST /api/secrets writes plaintext via secrets.set and does not echo value.
      const stored = await app.inject({
        method: "POST",
        url: "/api/secrets",
        headers,
        payload: { key: "FAL_API_KEY", value: "fal-plaintext-secret" }
      });
      expect(stored.statusCode).toBe(200);
      expect(stored.body).not.toContain("fal-plaintext-secret");
      expect(fake.secrets.get("FAL_API_KEY")).toBe("fal-plaintext-secret");

      const secretList = await app.inject({ method: "GET", url: "/api/secrets", headers });
      expect(secretList.statusCode).toBe(200);
      expect(secretList.json()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ key: "FAL_API_KEY" }),
          expect.objectContaining({ key: "OPENAI_API_KEY" })
        ])
      );
      expect(secretList.body).not.toContain("sk-from-daemon");
    } finally {
      await app.close();
    }

    // Caller-owned daemonClient must NOT be closed by app.close().
    expect(fake.closeCount()).toBe(0);
    expect(fake.rpcCalls.map((c) => c.method)).toContain("secrets.get");
    expect(fake.rpcCalls.map((c) => c.method)).toContain("secrets.set");
    expect(fake.rpcCalls.map((c) => c.method)).toContain("secrets.list");
  });

  it("closes an internally created daemonClient on app.close() when useDaemon is true", async () => {
    const directory = await tempDir();
    const fake = createInMemoryDaemonClient();
    disposers.push(fake.dispose);

    const connectSpy = vi.spyOn(DaemonClient, "connect").mockResolvedValue(fake.client);
    const app = await createMinimalServer({
      directory,
      useDaemon: true,
      daemonPath: "/fake/nodetool-daemon",
      tokens: { [tokenOne]: "1" }
    });
    expect(connectSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        want: [DaemonCapability.sql, DaemonCapability.secrets],
        daemonPath: "/fake/nodetool-daemon"
      })
    );
    expect(fake.closeCount()).toBe(0);
    await app.close();
    expect(fake.closeCount()).toBe(1);
  });

  it("refuses daemon mode for multi-user or non-local tokens (R8) while SQLite works for multi-tenant tokens", async () => {
    const directory = await tempDir();
    const fake = createInMemoryDaemonClient();
    disposers.push(fake.dispose);
    const connectSpy = vi.spyOn(DaemonClient, "connect");

    // Multi-user tokens with daemonClient -> refused, caller client untouched.
    await expect(
      createMinimalServer({
        directory,
        daemonClient: fake.client,
        masterKey,
        tokens: { [tokenOne]: "1", [tokenTwo]: "alice" }
      })
    ).rejects.toThrow(/single-user local mode/i);
    expect(fake.closeCount()).toBe(0);

    // Single non-"1" user with useDaemon: true -> refused without connecting.
    await expect(
      createMinimalServer({
        directory,
        useDaemon: true,
        masterKey,
        tokens: { [tokenOne]: "alice" }
      })
    ).rejects.toThrow(/single-user local mode/i);
    expect(connectSpy).not.toHaveBeenCalled();

    // Same multi-user tokens without daemon mode -> succeeds on SQLite.
    const sqliteApp = await createMinimalServer({
      directory,
      masterKey,
      tokens: { [tokenOne]: "1", [tokenTwo]: "alice" }
    });
    try {
      const res = await sqliteApp.inject({
        method: "GET",
        url: "/api/workflows",
        headers: { authorization: `Bearer ${tokenTwo}` }
      });
      expect(res.statusCode).toBe(200);
    } finally {
      await sqliteApp.close();
    }
  });

  it("TSB3: resolves one canonical database path (nodetool.db) before choosing daemon vs direct SQLite", async () => {
    const directory = await tempDir();
    const expectedDbPath = resolve(join(directory, "nodetool.db"));

    // Populated existing SQLite database at <directory>/nodetool.db
    const direct = createSqliteRepository(expectedDbPath);
    try {
      await direct.put("workflows", "1", {
        name: "existing-wf",
        graph: { nodes: [], edges: [] }
      });
    } finally {
      direct.close();
    }

    const daemonSelection = resolveMinimalServerBackend({
      directory,
      tokens: { [tokenOne]: "1" },
      env: { NODETOOL_DAEMON: "1" },
      hasDaemonBinary: false
    });
    const sqliteSelection = resolveMinimalServerBackend({
      directory,
      tokens: { [tokenOne]: "1" },
      env: { NODETOOL_DAEMON: "0" },
      hasDaemonBinary: true
    });
    expect(daemonSelection.databasePath).toBe(expectedDbPath);
    expect(sqliteSelection.databasePath).toBe(expectedDbPath);
    expect(daemonSelection.useDaemon).toBe(true);
    expect(daemonSelection.requiresMasterKey).toBe(false);
    expect(sqliteSelection.useDaemon).toBe(false);
    expect(sqliteSelection.requiresMasterKey).toBe(true);

    // OPUS-3: invalid NODETOOL_DAEMON_PATH fails closed on single-user startup,
    // while NODETOOL_DAEMON=0 and multi-user tokens bypass discovery without throwing.
    expect(() =>
      resolveMinimalServerBackend({
        directory,
        tokens: { [tokenOne]: "1" },
        env: { NODETOOL_DAEMON_PATH: join(directory, "missing-nodetool-daemon") }
      })
    ).toThrow(DaemonError);

    expect(
      resolveMinimalServerBackend({
        directory,
        tokens: { [tokenOne]: "1" },
        env: {
          NODETOOL_DAEMON: "0",
          NODETOOL_DAEMON_PATH: join(directory, "missing-nodetool-daemon")
        }
      })
    ).toMatchObject({ useDaemon: false, requiresMasterKey: true });

    expect(
      resolveMinimalServerBackend({
        directory,
        tokens: { [tokenOne]: "1", [tokenTwo]: "alice" },
        env: { NODETOOL_DAEMON_PATH: join(directory, "missing-nodetool-daemon") }
      })
    ).toMatchObject({ useDaemon: false, requiresMasterKey: true });

    // Valid NODETOOL_DAEMON_PATH with companion assets selects daemon mode.
    const daemonDir = join(directory, "fake-daemon");
    const exeName = process.platform === "win32" ? "nodetool-daemon.exe" : "nodetool-daemon";
    const migrateName = process.platform === "win32" ? "nodetool-migrate.exe" : "nodetool-migrate";
    const daemonBin = join(daemonDir, exeName);
    await mkdir(join(daemonDir, "modules"), { recursive: true });
    await writeFile(daemonBin, "#!/bin/sh\nexit 0\n", "utf8");
    await writeFile(join(daemonDir, migrateName), "#!/bin/sh\nexit 0\n", "utf8");
    await writeFile(join(daemonDir, "modules", "descriptors.json"), "{}", "utf8");
    await writeFile(join(daemonDir, "modules", "migrate.bin"), "", "utf8");
    if (process.platform !== "win32") {
      await chmod(daemonBin, 0o755);
      await chmod(join(daemonDir, migrateName), 0o755);
    }
    expect(
      resolveMinimalServerBackend({
        directory,
        tokens: { [tokenOne]: "1" },
        env: { NODETOOL_DAEMON_PATH: daemonBin }
      })
    ).toMatchObject({ useDaemon: true, requiresMasterKey: false });

    const fake = createInMemoryDaemonClient();
    disposers.push(fake.dispose);
    const connectSpy = vi.spyOn(DaemonClient, "connect").mockResolvedValue(fake.client);
    const app = await createMinimalServer({
      directory,
      useDaemon: true,
      tokens: { [tokenOne]: "1" }
    });
    try {
      expect(connectSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          database: expectedDbPath
        })
      );
      expect(connectSpy.mock.calls[0]?.[0]).not.toHaveProperty("dataDir");
    } finally {
      await app.close();
    }
  });

  it("TSB4: drains active daemon-backed jobs before disposing features, repository, and owned daemon client", async () => {
    const directory = await tempDir();
    const fake = createInMemoryDaemonClient();
    disposers.push(fake.dispose);

    const order: string[] = [];
    const rawSqlExec = fake.client.sqlExec.bind(fake.client);
    fake.client.sqlExec = async (statement, params, options) => {
      if (statement.includes("nodetool_jobs") && Array.isArray(params) && params.includes("cancelled")) {
        order.push("job:persisted-cancelled");
      }
      return rawSqlExec(statement, params, options);
    };
    const rawClose = fake.client.close.bind(fake.client);
    fake.client.close = async () => {
      order.push("daemon:close");
      return rawClose();
    };

    vi.spyOn(DaemonClient, "connect").mockResolvedValue(fake.client);

    let markStarted!: () => void;
    const jobStarted = new Promise<void>((res) => {
      markStarted = res;
    });

    const app = await createMinimalServer({
      directory,
      useDaemon: true,
      tokens: { [tokenOne]: "1" },
      provider: {
        listModels: async () => [],
        stream: async function* ({ signal }) {
          markStarted();
          await new Promise<void>((_res, rej) => {
            if (signal?.aborted) {
              rej(new Error("aborted"));
              return;
            }
            signal?.addEventListener("abort", () => rej(new Error("aborted")), { once: true });
          });
          yield { text: "", done: true };
        }
      },
      features: [
        {
          id: "probe",
          load: async () => ({
            descriptor: { id: "probe", apiVersion: 1 },
            activate: async () => async () => {
              order.push("feature:dispose");
            }
          })
        }
      ]
    });

    const headers = { authorization: `Bearer ${tokenOne}` };
    const created = await app.inject({
      method: "POST",
      url: "/api/workflows",
      headers,
      payload: {
        name: "long-job",
        graph: {
          nodes: [
            { id: "llm", type: "openai.text.ChatComplete", properties: { model: "gpt-4o-mini", prompt: "hi" } },
            { id: "out", type: "nodetool.output.Output", properties: { name: "reply" } }
          ],
          edges: [{ source: "llm", sourceHandle: "output", target: "out", targetHandle: "value" }]
        }
      }
    });
    expect(created.statusCode).toBe(200);
    const workflowId = (created.json() as { id: string }).id;

    const runRes = await app.inject({
      method: "POST",
      url: `/api/workflows/${workflowId}/run`,
      headers,
      payload: {}
    });
    expect(runRes.statusCode).toBe(202);
    const jobId = (runRes.json() as { job_id: string }).job_id;
    await jobStarted;

    // Closing the app while the job is active must persist terminal status BEFORE closing features/daemon.
    await app.close();

    expect(order).toEqual(["job:persisted-cancelled", "feature:dispose", "daemon:close"]);
    expect(fake.closeCount()).toBe(1);
    // Double-closing is idempotent.
    await app.close();
    expect(fake.closeCount()).toBe(1);
    expect(jobId).toMatch(/^[0-9a-f]{32}$/);
  });

  it("TSB5: standalone main closes owned daemon client and removes signal handlers when listen fails", async () => {
    const directory = await tempDir();
    const fake = createInMemoryDaemonClient();
    disposers.push(fake.dispose);
    vi.spyOn(DaemonClient, "connect").mockResolvedValue(fake.client);

    // Occupy an ephemeral port so app.listen() fails with EADDRINUSE.
    const blocker = createServer();
    await new Promise<void>((res) => blocker.listen(0, "127.0.0.1", res));
    const address = blocker.address();
    const busyPort = typeof address === "object" && address !== null ? address.port : 0;
    disposers.push(() => {
      blocker.close();
    });

    const sigintBefore = process.listenerCount("SIGINT");
    const sigtermBefore = process.listenerCount("SIGTERM");

    await expect(
      startMinimalServerMain({
        NODETOOL_DATA_DIR: directory,
        NODETOOL_TOKENS: JSON.stringify({ [tokenOne]: "1" }),
        NODETOOL_DAEMON: "1",
        HOST: "127.0.0.1",
        PORT: String(busyPort)
      })
    ).rejects.toMatchObject({ code: "EADDRINUSE" });

    expect(fake.closeCount()).toBe(1);
    expect(process.listenerCount("SIGINT")).toBe(sigintBefore);
    expect(process.listenerCount("SIGTERM")).toBe(sigtermBefore);
  });

  it("NEW2 & P2-NEW3: concurrent workflow PUT and stale DELETE return HTTP 409 with current revision details without clobbering", async () => {
    const directory = await tempDir();
    const workflows = new Map<string, Record<string, unknown>>();
    let hookAfterGet: (() => Promise<void>) | null = null;

    const capabilities = new Set<string>([
      DaemonCapability.sql,
      DaemonCapability.secrets,
      DaemonCapability.rowsRead,
      DaemonCapability.storeGeneric
    ]);

    const revisionEnforcingClient = {
      capabilities,
      async sqlQuery() {
        return { columns: [], rows: [] };
      },
      async sqlExec() {
        return { changes: 0, lastInsertRowid: 0 };
      },
      async sqlTxBegin() {
        return { txId: "tx-1", idleTimeoutMs: 5000, maxDurationMs: 30000 };
      },
      async sqlTxSavepoint() {
        return undefined;
      },
      async sqlTxCommit() {
        return undefined;
      },
      async sqlTxRollback() {
        return undefined;
      },
      async call(method: string, params: Record<string, unknown> = {}) {
        if (method === "rows.get") {
          const id = String(params.id ?? "");
          const row = workflows.get(id) ?? null;
          if (hookAfterGet) {
            const fn = hookAfterGet;
            hookAfterGet = null;
            await fn();
          }
          if (!row) {
            throw new DaemonError("not_found", `workflow ${id} not found`);
          }
          return { result: { ...row } };
        }
        if (method === "rows.list") {
          return { result: { rows: [...workflows.values()].map((r) => ({ ...r })) } };
        }
        if (method === "rows.write") {
          const ops = Array.isArray(params.ops) ? (params.ops as Array<Record<string, unknown>>) : [];
          const results: Array<Record<string, unknown>> = [];
          for (const op of ops) {
            if ("put" in op) {
              const values = (op.values ?? {}) as Record<string, unknown>;
              const id = String(values.id ?? "");
              workflows.set(id, { ...values });
              results.push({ id });
            } else if ("patch" in op) {
              const id = String(op.id ?? "");
              const existing = workflows.get(id);
              const expectMap = (op.expect ?? {}) as Record<string, unknown>;
              const setMap = (op.set ?? {}) as Record<string, unknown>;
              if (!existing) {
                throw new DaemonError("not_found", `workflow ${id} not found`);
              }
              if (typeof expectMap.updated_at !== "string" || expectMap.updated_at !== existing.updated_at) {
                throw new DaemonError("conflict", "revision mismatch", {
                  actual: { updated_at: existing.updated_at }
                });
              }
              if (typeof setMap.updated_at !== "string" || setMap.updated_at <= String(existing.updated_at)) {
                throw new DaemonError("validation", "updated_at must strictly advance");
              }
              const updated = { ...existing, ...setMap };
              workflows.set(id, updated);
              results.push({ id, updated_at: updated.updated_at });
            } else if ("delete" in op) {
              const id = String(op.id ?? "");
              const existing = workflows.get(id);
              const expectMap = (op.expect ?? {}) as Record<string, unknown>;
              if (!existing) {
                results.push({ deleted: 0 });
                continue;
              }
              if (typeof expectMap.updated_at !== "string" || expectMap.updated_at !== existing.updated_at) {
                throw new DaemonError("conflict", "revision mismatch", {
                  actual: { updated_at: existing.updated_at }
                });
              }
              workflows.delete(id);
              results.push({ deleted: 1 });
            }
          }
          return { result: { results } };
        }
        throw new DaemonError("unsupported", `unexpected method ${method}`);
      },
      async close() {
        return undefined;
      }
    } as unknown as DaemonClient;

    const app = await createMinimalServer({
      directory,
      daemonClient: revisionEnforcingClient,
      tokens: { [tokenOne]: "1" }
    });
    const headers = { authorization: `Bearer ${tokenOne}` };

    try {
      const created = await app.inject({
        method: "POST",
        url: "/api/workflows",
        headers,
        payload: { name: "Original", graph: { nodes: [], edges: [] } }
      });
      expect(created.statusCode).toBe(200);
      const workflowId = (created.json() as { id: string }).id;

      // P2-NEW3: Simulate Request B committing a concurrent graph edit right after Request A reads the workflow.
      let winnerUpdatedAt = "";
      hookAfterGet = async () => {
        const winner = await app.inject({
          method: "PUT",
          url: `/api/workflows/${workflowId}`,
          headers,
          payload: {
            name: "Winner B",
            graph: { nodes: [{ id: "n1", type: "nodetool.constant.String", data: { value: "B" } }], edges: [] }
          }
        });
        expect(winner.statusCode).toBe(200);
        winnerUpdatedAt = (winner.json() as { updated_at: string }).updated_at;
      };

      const stalePut = await app.inject({
        method: "PUT",
        url: `/api/workflows/${workflowId}`,
        headers,
        payload: { name: "Stale A", graph: { nodes: [], edges: [] } }
      });
      expect(stalePut.statusCode).toBe(409);
      expect(stalePut.json()).toMatchObject({
        code: "CONFLICT",
        details: { actual: { updated_at: winnerUpdatedAt } }
      });

      // Winner B's graph and name must still be intact.
      const afterPut = await app.inject({ method: "GET", url: `/api/workflows/${workflowId}`, headers });
      expect(afterPut.statusCode).toBe(200);
      expect(afterPut.json()).toMatchObject({
        name: "Winner B",
        updated_at: winnerUpdatedAt
      });

      // NEW2: Stale DELETE racing against another edit returns HTTP 409 with current revision details.
      let latestUpdatedAt = "";
      hookAfterGet = async () => {
        const edit = await app.inject({
          method: "PUT",
          url: `/api/workflows/${workflowId}`,
          headers,
          payload: { name: "Edited Before Delete", graph: { nodes: [], edges: [] } }
        });
        expect(edit.statusCode).toBe(200);
        latestUpdatedAt = (edit.json() as { updated_at: string }).updated_at;
      };

      const staleDelete = await app.inject({
        method: "DELETE",
        url: `/api/workflows/${workflowId}`,
        headers
      });
      expect(staleDelete.statusCode).toBe(409);
      expect(staleDelete.json()).toMatchObject({
        code: "CONFLICT",
        details: { actual: { updated_at: latestUpdatedAt } }
      });

      // Workflow was NOT deleted.
      const stillThere = await app.inject({ method: "GET", url: `/api/workflows/${workflowId}`, headers });
      expect(stillThere.statusCode).toBe(200);
      expect(stillThere.json()).toMatchObject({
        name: "Edited Before Delete",
        updated_at: latestUpdatedAt
      });
    } finally {
      await app.close();
    }
  });

  it("P3-NEW2 & P2-NEW3: POST ignores caller updated_at ('legacy') and SQL-only daemon returns 409 on concurrent PUT", async () => {
    const directory = await tempDir();
    const fake = createInMemoryDaemonClient();
    disposers.push(fake.dispose);

    // SQL-only daemon: advertises sql.v1 + secrets.v1 WITHOUT store.generic.v1.
    const origSqlQuery = fake.client.sqlQuery.bind(fake.client);
    let hookAfterSelect: (() => Promise<void>) | null = null;
    fake.client.sqlQuery = async (statement, params, options) => {
      const res = await origSqlQuery(statement, params, options);
      if (hookAfterSelect && statement.toLowerCase().includes("nodetool_workflows")) {
        const fn = hookAfterSelect;
        hookAfterSelect = null;
        await fn();
      }
      return res;
    };

    const app = await createMinimalServer({
      directory,
      daemonClient: fake.client,
      tokens: { [tokenOne]: "1" }
    });
    const headers = { authorization: `Bearer ${tokenOne}` };

    try {
      // P3-NEW2: POST with caller-supplied non-ISO updated_at ("legacy") succeeds immediately with server-owned ISO timestamp.
      const created = await app.inject({
        method: "POST",
        url: "/api/workflows",
        headers,
        payload: {
          name: "Legacy Timestamp Attempt",
          graph: { nodes: [], edges: [] },
          updated_at: "legacy",
          created_at: "legacy"
        }
      });
      expect(created.statusCode).toBe(200);
      const createdBody = created.json() as { id: string; updated_at: string; created_at: string };
      expect(createdBody.updated_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      expect(createdBody.created_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);

      // P2-NEW3 on SQL-only daemon: concurrent PUT returns 409 with current revision details without overwriting winner.
      let winnerUpdatedAt = "";
      hookAfterSelect = async () => {
        const winner = await app.inject({
          method: "PUT",
          url: `/api/workflows/${createdBody.id}`,
          headers,
          payload: { name: "SQL Winner B", graph: { nodes: [], edges: [] } }
        });
        expect(winner.statusCode).toBe(200);
        winnerUpdatedAt = (winner.json() as { updated_at: string }).updated_at;
      };

      const stalePut = await app.inject({
        method: "PUT",
        url: `/api/workflows/${createdBody.id}`,
        headers,
        payload: { name: "SQL Stale A", graph: { nodes: [], edges: [] } }
      });
      expect(stalePut.statusCode).toBe(409);
      expect(stalePut.json()).toMatchObject({
        code: "CONFLICT",
        details: { current: { updated_at: winnerUpdatedAt } }
      });

      const current = await app.inject({ method: "GET", url: `/api/workflows/${createdBody.id}`, headers });
      expect(current.statusCode).toBe(200);
      expect(current.json()).toMatchObject({
        name: "SQL Winner B",
        updated_at: winnerUpdatedAt
      });

      // P2-NEW3 (SQL-only): concurrent DELETE between PUT's read and write returns 404 and does NOT resurrect the workflow.
      hookAfterSelect = async () => {
        const delRes = await app.inject({
          method: "DELETE",
          url: `/api/workflows/${createdBody.id}`,
          headers
        });
        expect(delRes.statusCode).toBe(204);
      };
      const putAfterDelete = await app.inject({
        method: "PUT",
        url: `/api/workflows/${createdBody.id}`,
        headers,
        payload: { name: "Zombie Workflow", graph: { nodes: [], edges: [] } }
      });
      expect(putAfterDelete.statusCode).toBe(404);
      const afterDeleteGet = await app.inject({
        method: "GET",
        url: `/api/workflows/${createdBody.id}`,
        headers
      });
      expect(afterDeleteGet.statusCode).toBe(404);

      // P4-NEW2: PUT against an existing workflow with legacy space-separated revision "2024-06-03 04:05:06Z"
      // succeeds with 200 and emits a canonical ISO updated_at.
      const legacyCreated = await app.inject({
        method: "POST",
        url: "/api/workflows",
        headers,
        payload: { name: "Legacy Space Timestamp", graph: { nodes: [], edges: [] } }
      });
      expect(legacyCreated.statusCode).toBe(200);
      const legacyId = (legacyCreated.json() as { id: string }).id;
      await fake.client.sqlExec(
        "UPDATE nodetool_workflows SET updated_at = ? WHERE id = ?",
        ["2024-06-03 04:05:06Z", legacyId]
      );
      const legacyPut = await app.inject({
        method: "PUT",
        url: `/api/workflows/${legacyId}`,
        headers,
        payload: { name: "Updated From Legacy Space Timestamp", graph: { nodes: [], edges: [] } }
      });
      expect(legacyPut.statusCode).toBe(200);
      const legacyUpdated = legacyPut.json() as { name: string; updated_at: string };
      expect(legacyUpdated.name).toBe("Updated From Legacy Space Timestamp");
      expect(legacyUpdated.updated_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      expect(legacyUpdated.updated_at > "2024-06-03 04:05:06Z").toBe(true);
    } finally {
      await app.close();
    }
  });

  it("P2-NEW3 (generic daemon): concurrent DELETE between PUT's read and write returns 404 and does not resurrect", async () => {
    const directory = await tempDir();
    const workflows = new Map<string, Record<string, unknown>>();
    let hookAfterGet: (() => Promise<void>) | null = null;
    const capabilities = new Set<string>([
      DaemonCapability.sql,
      DaemonCapability.secrets,
      DaemonCapability.rowsRead,
      DaemonCapability.storeGeneric
    ]);

    const genericClient = {
      capabilities,
      async sqlQuery() { return { columns: [], rows: [] }; },
      async sqlExec() { return { changes: 0, lastInsertRowid: 0 }; },
      async sqlTxBegin() { return { txId: "tx-1", idleTimeoutMs: 5000, maxDurationMs: 30000 }; },
      async sqlTxSavepoint() { return undefined; },
      async sqlTxCommit() { return undefined; },
      async sqlTxRollback() { return undefined; },
      async call(method: string, params: Record<string, unknown> = {}) {
        if (method === "rows.get") {
          const id = String(params.id ?? "");
          const row = workflows.get(id) ?? null;
          if (hookAfterGet) {
            const fn = hookAfterGet;
            hookAfterGet = null;
            await fn();
          }
          if (!row) {
            throw new DaemonError("not_found", `workflow ${id} not found`);
          }
          return { result: { ...row } };
        }
        if (method === "rows.list") {
          return { result: { rows: [...workflows.values()].map((r) => ({ ...r })) } };
        }
        if (method === "rows.write") {
          const ops = Array.isArray(params.ops) ? (params.ops as Array<Record<string, unknown>>) : [];
          const results: Array<Record<string, unknown>> = [];
          for (const op of ops) {
            if ("put" in op) {
              const values = (op.values ?? {}) as Record<string, unknown>;
              workflows.set(String(values.id ?? ""), { ...values });
              results.push({ id: values.id });
            } else if ("patch" in op) {
              const id = String(op.id ?? "");
              const existing = workflows.get(id);
              if (!existing) {
                throw new DaemonError("not_found", `workflow ${id} not found`);
              }
              const updated = { ...existing, ...((op.set ?? {}) as Record<string, unknown>) };
              workflows.set(id, updated);
              results.push({ id, updated_at: updated.updated_at });
            } else if ("delete" in op) {
              const id = String(op.id ?? "");
              const deleted = workflows.delete(id) ? 1 : 0;
              results.push({ deleted });
            }
          }
          return { result: { results } };
        }
        throw new DaemonError("unsupported", `unexpected method ${method}`);
      },
      async close() { return undefined; }
    } as unknown as DaemonClient;

    const app = await createMinimalServer({
      directory,
      daemonClient: genericClient,
      tokens: { [tokenOne]: "1" }
    });
    const headers = { authorization: `Bearer ${tokenOne}` };

    try {
      const created = await app.inject({
        method: "POST",
        url: "/api/workflows",
        headers,
        payload: { name: "Generic Original", graph: { nodes: [], edges: [] } }
      });
      expect(created.statusCode).toBe(200);
      const workflowId = (created.json() as { id: string }).id;

      hookAfterGet = async () => {
        const delRes = await app.inject({
          method: "DELETE",
          url: `/api/workflows/${workflowId}`,
          headers
        });
        expect(delRes.statusCode).toBe(204);
      };

      const stalePut = await app.inject({
        method: "PUT",
        url: `/api/workflows/${workflowId}`,
        headers,
        payload: { name: "Generic Zombie", graph: { nodes: [], edges: [] } }
      });
      expect(stalePut.statusCode).toBe(404);
      expect(workflows.has(workflowId)).toBe(false);
    } finally {
      await app.close();
    }
  });
});
