/**
 * Q6 daemon-backed vectorstore (`sql.vectors.v1`, `database: "vectors"`) tests.
 *
 * Verifies:
 * - Upgrade handoff from a populated local `SqliteVecStore` at both the default
 *   `<dataDir>/vectorstore.db` path and an explicit `VECTORSTORE_DB_PATH`.
 * - Collection metadata, document IDs, embeddings, vector similarity search,
 *   partitioned search, `whereDocument`, keyword/URI search, upsert, delete,
 *   modify, and restart persistence survive the handoff through `database: "vectors"`.
 * - Every SQL call specifies `database: "vectors"`.
 * - `getDefaultStore()` routes to the daemon only when `sql.vectors.v1` is advertised.
 */
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import * as sqliteVec from "sqlite-vec";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  PARTITION_KEY_METADATA_KEY,
  SQL_VECTORS_CAPABILITY,
  SqliteVecStore,
  getDefaultStore,
  resetDefaultStore,
  setDefaultVectorDaemonClient,
  type VectorDaemonClient,
  type VectorDaemonTx,
  type VectorSqlValue
} from "../src/sqlite-vec-store.js";
import {
  getDefaultVectorProvider,
  resetDefaultVectorProvider
} from "../src/provider-factory.js";
import { SqliteVecProvider } from "../src/sqlite-vec-provider.js";

function toSqliteValues(params?: readonly VectorSqlValue[]): SQLInputValue[] {
  return (params ?? []).map((v) => (typeof v === "boolean" ? (v ? 1 : 0) : v));
}

function createFakeVectorDaemon(
  vectorDbPath: string,
  options: { capabilities?: ReadonlySet<string> } = {}
): {
  client: VectorDaemonClient;
  close(): void;
  reopen(): void;
  readonly seenDatabases: Array<string | undefined>;
} {
  const seenDatabases: Array<string | undefined> = [];
  let db: DatabaseSync;

  const open = () => {
    db = new DatabaseSync(vectorDbPath, { allowExtension: true, timeout: 5000 });
    db.exec("PRAGMA journal_mode = WAL");
    sqliteVec.load(db);
  };
  open();

  const runQuery = (
    sql: string,
    params?: readonly VectorSqlValue[]
  ): { columns: string[]; rows: VectorSqlValue[][] } => {
    const stmt = db.prepare(sql);
    const objects = stmt.all(...toSqliteValues(params)) as Array<
      Record<string, VectorSqlValue>
    >;
    if (objects.length === 0) {
      return { columns: [], rows: [] };
    }
    const columns = Object.keys(objects[0]!);
    const rows = objects.map((obj) => columns.map((c) => obj[c] ?? null));
    return { columns, rows };
  };

  const runExec = (
    sql: string,
    params?: readonly VectorSqlValue[]
  ): { changes: number; lastInsertRowid: number } => {
    const info = db.prepare(sql).run(...toSqliteValues(params));
    return {
      changes: Number(info.changes),
      lastInsertRowid: Number(info.lastInsertRowid)
    };
  };

  const assertVectorsDb = (database: string | undefined) => {
    seenDatabases.push(database);
    if (database !== "vectors") {
      throw new Error(`Expected database: "vectors", got ${String(database)}`);
    }
  };

  const client: VectorDaemonClient = {
    capabilities:
      options.capabilities ?? new Set<string>([SQL_VECTORS_CAPABILITY]),
    async sqlQuery(sql, params, opts) {
      assertVectorsDb(opts?.database);
      return runQuery(sql, params);
    },
    async sqlExec(sql, params, opts) {
      assertVectorsDb(opts?.database);
      return runExec(sql, params);
    },
    async withSqlTransaction(fn, opts) {
      assertVectorsDb(opts?.database);
      db.exec("BEGIN");
      const tx: VectorDaemonTx = {
        async query(sql, params) {
          return runQuery(sql, params);
        },
        async exec(sql, params) {
          return runExec(sql, params);
        }
      };
      try {
        const result = await fn(tx);
        db.exec("COMMIT");
        return result;
      } catch (err) {
        try {
          db.exec("ROLLBACK");
        } catch {
          // ignore
        }
        throw err;
      }
    }
  };

  return {
    client,
    seenDatabases,
    close() {
      if (db.isOpen) db.close();
    },
    reopen() {
      if (db.isOpen) db.close();
      open();
    }
  };
}

describe("SqliteVecStore daemon delegation (Q6 sql.vectors.v1)", () => {
  const dirs: string[] = [];
  const savedVectorPath = process.env["VECTORSTORE_DB_PATH"];

  afterEach(() => {
    resetDefaultVectorProvider();
    setDefaultVectorDaemonClient(null);
    resetDefaultStore();
    if (savedVectorPath === undefined) {
      delete process.env["VECTORSTORE_DB_PATH"];
    } else {
      process.env["VECTORSTORE_DB_PATH"] = savedVectorPath;
    }
    while (dirs.length > 0) {
      rmSync(dirs.pop()!, { recursive: true, force: true });
    }
  });

  function makeTempDir(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    dirs.push(dir);
    return dir;
  }

  it.each([
    { label: "default <dataDir>/vectorstore.db path", useEnvOverride: false },
    { label: "explicit VECTORSTORE_DB_PATH", useEnvOverride: true }
  ])(
    "preserves collections, metadata, IDs, and search results across upgrade handoff and restart ($label)",
    async ({ useEnvOverride }) => {
      const dir = makeTempDir("nodetool-vec-q6-");
      const dbPath = useEnvOverride
        ? join(dir, "custom", "my-vectors.db")
        : join(dir, "vectorstore.db");
      if (useEnvOverride) {
        process.env["VECTORSTORE_DB_PATH"] = dbPath;
      }

      // 1. Populate with legacy local sqlite-vec store before upgrade
      const legacy = new SqliteVecStore(dbPath);
      const legacyCol = await legacy.createCollection({
        name: "docs",
        metadata: {
          owner: "1",
          [PARTITION_KEY_METADATA_KEY]: "project"
        }
      });
      await legacyCol.add({
        ids: ["d1", "d2", "d3"],
        documents: ["golden retriever puppy", "alpine mountain peak", "retriever training guide"],
        embeddings: [
          [1, 0, 0, 0],
          [0, 1, 0, 0],
          [0.9, 0.1, 0, 0]
        ],
        uris: ["file:///a.txt", "file:///b.txt", "file:///c.txt"],
        metadatas: [
          { project: "p1", tag: "pets" },
          { project: "p2", tag: "nature" },
          { project: "p1", tag: "pets" }
        ]
      });
      legacy.close();

      // 2. Open through daemon delegation (`database: "vectors"`)
      const daemon = createFakeVectorDaemon(dbPath);
      try {
        const daemonStore = new SqliteVecStore(undefined, {
          daemonClient: daemon.client
        });
        expect(daemonStore.isDaemonBacked).toBe(true);
        expect(() => daemonStore.db).toThrow(/unavailable on a daemon-backed/i);

        const listed = await daemonStore.listCollections();
        expect(listed.map((c) => c.name)).toEqual(["docs"]);
        expect(listed[0]!.metadata).toMatchObject({
          owner: "1",
          [PARTITION_KEY_METADATA_KEY]: "project",
          dimension: 4
        });

        const col = await daemonStore.getCollection({ name: "docs" });
        expect(await col.count()).toBe(3);

        const fetched = await col.get({
          ids: ["d1", "d2"],
          includeEmbeddings: true
        });
        expect(fetched.ids).toEqual(["d1", "d2"]);
        expect(fetched.embeddings?.[0]).toEqual([1, 0, 0, 0]);

        const nearest = await col.query({
          queryEmbeddings: [[1, 0, 0, 0]],
          nResults: 2,
          partition: "p1"
        });
        expect(nearest.ids[0]).toEqual(["d1", "d3"]);

        const filtered = await col.query({
          queryEmbeddings: [[1, 0, 0, 0]],
          nResults: 2,
          whereDocument: { $contains: "training" }
        });
        expect(filtered.ids[0]).toEqual(["d3"]);

        const keyword = await col.query({ queryTexts: ["alpine"], nResults: 2 });
        expect(keyword.ids[0]).toEqual(["d2"]);

        const byUri = await col.query({ queryURIs: ["b.txt"], nResults: 2 });
        expect(byUri.ids[0]).toEqual(["d2"]);

        // Mutate through daemon: upsert + delete + modify
        await col.upsert({
          ids: ["d2", "d4"],
          documents: ["updated alpine peak", "coral reef"],
          embeddings: [
            [0, 0.95, 0.05, 0],
            [0, 0, 1, 0]
          ],
          metadatas: [
            { project: "p2", tag: "nature" },
            { project: "p2", tag: "ocean" }
          ]
        });
        await col.delete({ ids: ["d3"] });
        await col.modify({ metadata: { ...col.metadata, note: "migrated" } });

        // 3. Simulate daemon restart and verify everything persisted
        daemon.reopen();
        const afterRestart = new SqliteVecStore(undefined, {
          daemonClient: daemon.client
        });
        const reloaded = await afterRestart.getCollection({ name: "docs" });
        expect(reloaded.metadata.note).toBe("migrated");
        expect(await reloaded.count()).toBe(3);
        const ocean = await reloaded.query({
          queryEmbeddings: [[0, 0, 1, 0]],
          nResults: 1,
          partition: "p2"
        });
        expect(ocean.ids[0]).toEqual(["d4"]);

        // Every single SQL call used `database: "vectors"`
        expect(daemon.seenDatabases.length).toBeGreaterThan(0);
        expect(daemon.seenDatabases.every((dbName) => dbName === "vectors")).toBe(
          true
        );

        await afterRestart.deleteCollection({ name: "docs" });
        expect(await afterRestart.listCollections()).toEqual([]);
      } finally {
        daemon.close();
      }
    }
  );

  it("gates getDefaultStore() on sql.vectors.v1 capability", async () => {
    const dir = makeTempDir("nodetool-vec-cap-");
    const dbPath = join(dir, "vectorstore.db");
    process.env["VECTORSTORE_DB_PATH"] = dbPath;

    const withoutCap = createFakeVectorDaemon(dbPath, {
      capabilities: new Set(["sql.v1"])
    });
    const withCap = createFakeVectorDaemon(dbPath, {
      capabilities: new Set(["sql.v1", SQL_VECTORS_CAPABILITY])
    });

    try {
      setDefaultVectorDaemonClient(withoutCap.client);
      const localStore = getDefaultStore();
      expect(localStore.isDaemonBacked).toBe(false);
      resetDefaultStore();

      setDefaultVectorDaemonClient(withCap.client);
      const daemonStore = getDefaultStore();
      expect(daemonStore.isDaemonBacked).toBe(true);
      await daemonStore.getOrCreateCollection({ name: "cap-check" });
      expect(withCap.seenDatabases.every((d) => d === "vectors")).toBe(true);
    } finally {
      setDefaultVectorDaemonClient(null);
      resetDefaultStore();
      withoutCap.close();
      withCap.close();
    }
  });

  it("revalidates daemon vector DB match dynamically across reconnects (W2-15)", async () => {
    const dir = makeTempDir("nodetool-vec-revalidate-");
    const dbPath = join(dir, "vectorstore.db");
    process.env["VECTORSTORE_DB_PATH"] = dbPath;

    const daemon = createFakeVectorDaemon(dbPath, {
      capabilities: new Set(["sql.v1", SQL_VECTORS_CAPABILITY])
    });
    let daemonMatchesExpected = true;

    try {
      setDefaultVectorDaemonClient(daemon.client, {
        validateDaemon: () => daemonMatchesExpected
      });
      const daemonStore = getDefaultStore();
      expect(daemonStore.isDaemonBacked).toBe(true);
      await daemonStore.getOrCreateCollection({ name: "before-reconnect" });
      const callsBeforeMismatch = daemon.seenDatabases.length;
      expect(callsBeforeMismatch).toBeGreaterThan(0);

      // Simulate reconnect to a daemon serving a different vectorstore.db:
      // 1) Existing daemon-backed store refuses further SQL before touching the daemon.
      daemonMatchesExpected = false;
      await expect(daemonStore.listCollections()).rejects.toThrow(
        /no longer matches expected VECTORSTORE_DB_PATH/i
      );
      expect(daemon.seenDatabases.length).toBe(callsBeforeMismatch);

      // 2) getDefaultStore() discards the stale daemon singleton and falls back to local SQLite.
      const fallbackStore = getDefaultStore();
      expect(fallbackStore.isDaemonBacked).toBe(false);
      expect((await fallbackStore.listCollections()).map((c) => c.name)).toContain(
        "before-reconnect"
      );
    } finally {
      setDefaultVectorDaemonClient(null);
      resetDefaultStore();
      daemon.close();
    }
  });

  it("getDefaultVectorProvider tracks daemon registration, W2-15 failover, and resetDefaultStore without holding a closed store", async () => {
    const dir = makeTempDir("nodetool-vec-provider-cache-");
    const dbPath = join(dir, "vectorstore.db");
    process.env["VECTORSTORE_DB_PATH"] = dbPath;

    const daemon = createFakeVectorDaemon(dbPath, {
      capabilities: new Set(["sql.v1", SQL_VECTORS_CAPABILITY])
    });
    let daemonMatchesExpected = true;

    try {
      // 1) Initial local provider before daemon attaches.
      const provider = getDefaultVectorProvider();
      expect(provider).toBeInstanceOf(SqliteVecProvider);
      await provider.createCollection({ name: "initial-local" });

      // 2) resetDefaultStore() closes the local DB; provider must not stay pinned to closed store.
      resetDefaultStore();
      expect(
        (await getDefaultVectorProvider().listCollections()).map((c) => c.name)
      ).toContain("initial-local");

      // 3) Attaching daemon closes local store and routes provider calls to daemon.
      setDefaultVectorDaemonClient(daemon.client, {
        validateDaemon: () => daemonMatchesExpected
      });
      const daemonCallsBefore = daemon.seenDatabases.length;
      await getDefaultVectorProvider().createCollection({ name: "via-daemon" });
      expect(daemon.seenDatabases.length).toBeGreaterThan(daemonCallsBefore);
      expect((provider as SqliteVecProvider).rawStore.isDaemonBacked).toBe(true);

      // 4) W2-15 mismatch invalidates daemon; provider falls back to local SQLite seamlessly.
      daemonMatchesExpected = false;
      const afterMismatch = await getDefaultVectorProvider().listCollections();
      expect((provider as SqliteVecProvider).rawStore.isDaemonBacked).toBe(false);
      expect(afterMismatch.map((c) => c.name)).toEqual(
        expect.arrayContaining(["initial-local", "via-daemon"])
      );

      // 5) Detaching daemon + resetting default store keeps provider operational.
      setDefaultVectorDaemonClient(null);
      resetDefaultStore();
      expect((await provider.listCollections()).map((c) => c.name)).toEqual(
        expect.arrayContaining(["initial-local", "via-daemon"])
      );
    } finally {
      resetDefaultVectorProvider();
      setDefaultVectorDaemonClient(null);
      resetDefaultStore();
      daemon.close();
    }
  });

  it("threads assertWelcome into sqlQuery, sqlExec, and withSqlTransaction so queued/retried calls abort on reconnect mismatch (W2-15)", async () => {
    const dir = makeTempDir("nodetool-vec-send-guard-");
    const expectedDbPath = join(dir, "vectorstore.db");
    const mismatchedDbPath = join(dir, "other", "vectorstore.db");
    const executedOnSocket: string[] = [];

    // Simulate a DaemonClient that queues calls while reconnecting and invokes
    // options.assertWelcome(reconnectedWelcome) inside pump() right before writing to the socket.
    let releaseReconnect!: () => void;
    let reconnectGate = new Promise<void>((resolve) => {
      releaseReconnect = resolve;
    });
    let currentWelcome: { capabilities: string[]; vectorDatabase: string } = {
      capabilities: ["sql.v1", SQL_VECTORS_CAPABILITY],
      vectorDatabase: expectedDbPath
    };

    const reconnectingClient: VectorDaemonClient = {
      capabilities: new Set(["sql.v1", SQL_VECTORS_CAPABILITY]),
      vectorDatabase: expectedDbPath,
      welcome: currentWelcome,
      async sqlQuery(sql, _params, options) {
        await reconnectGate;
        options?.assertWelcome?.(currentWelcome);
        executedOnSocket.push(`query:${sql}`);
        return { columns: ["id", "name", "metadata"], rows: [] };
      },
      async sqlExec(sql, _params, options) {
        await reconnectGate;
        options?.assertWelcome?.(currentWelcome);
        executedOnSocket.push(`exec:${sql}`);
        return { changes: 0, lastInsertRowid: 0 };
      },
      async withSqlTransaction(fn, options) {
        await reconnectGate;
        options?.assertWelcome?.(currentWelcome);
        executedOnSocket.push("tx.begin");
        return fn({
          query: async (sql, _params, txOpts) => {
            txOpts?.assertWelcome?.(currentWelcome);
            executedOnSocket.push(`tx.query:${sql}`);
            return { columns: [], rows: [] };
          },
          exec: async (sql, _params, txOpts) => {
            txOpts?.assertWelcome?.(currentWelcome);
            executedOnSocket.push(`tx.exec:${sql}`);
            return { changes: 0, lastInsertRowid: 0 };
          }
        });
      }
    };

    const store = new SqliteVecStore(undefined, {
      daemonClient: reconnectingClient,
      validateDaemon: (c) => c.vectorDatabase === expectedDbPath
    });

    // Queue an initial operation (ensureSchema -> sqlExec) while reconnectingClient still
    // reports the expected vectorDatabase at call time, then simulate reconnect landing on
    // a daemon serving a DIFFERENT vectorstore.db before pump() writes the frame!
    const queuedExec = store.listCollections();
    currentWelcome = {
      capabilities: ["sql.v1", SQL_VECTORS_CAPABILITY],
      vectorDatabase: mismatchedDbPath
    };
    releaseReconnect();

    await expect(queuedExec).rejects.toThrow(
      /no longer matches expected VECTORSTORE_DB_PATH/i
    );
    expect(executedOnSocket).toEqual([]);

    // Also verify withSqlTransaction receives assertWelcome when schema is already initialized.
    currentWelcome = {
      capabilities: ["sql.v1", SQL_VECTORS_CAPABILITY],
      vectorDatabase: expectedDbPath
    };
    await expect(store.listCollections()).resolves.toEqual([]);
    const callsAfterInit = executedOnSocket.length;
    expect(callsAfterInit).toBeGreaterThan(0);

    reconnectGate = new Promise<void>((resolve) => {
      releaseReconnect = resolve;
    });
    const queuedTx = store._runTransaction(async (tx) => {
      await tx.exec("SELECT 1");
    });
    currentWelcome = {
      capabilities: ["sql.v1", SQL_VECTORS_CAPABILITY],
      vectorDatabase: mismatchedDbPath
    };
    releaseReconnect();

    await expect(queuedTx).rejects.toThrow(
      /no longer matches expected VECTORSTORE_DB_PATH/i
    );
    expect(executedOnSocket.length).toBe(callsAfterInit);
  });
});
