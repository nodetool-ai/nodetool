import { afterEach, describe, expect, it } from "vitest";

import {
  ClientErrorCode,
  DaemonCapability,
  DaemonClient,
  DaemonError,
  decodeSqlRows,
  decodeSqlValue,
  encodeSqlParams,
  encodeSqlValue,
  isSqlTransactionClosedError,
  type ConnectOptions
} from "../src/index.js";
import { parseWireError } from "../src/messages.js";
import { startFakeDaemon, type FakeDaemon, type FakeOptions } from "./fake-daemon.js";

const fakes: FakeDaemon[] = [];
const clients: DaemonClient[] = [];

afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
  await Promise.all(fakes.splice(0).map((fake) => fake.close()));
});

async function fake(options: FakeOptions = {}): Promise<FakeDaemon> {
  const daemon = await startFakeDaemon({
    capabilities: [DaemonCapability.rowsRead, DaemonCapability.storeGeneric, DaemonCapability.sql],
    ...options
  });
  fakes.push(daemon);
  return daemon;
}

async function connect(daemon: FakeDaemon, options: Partial<ConnectOptions> = {}): Promise<DaemonClient> {
  const client = await DaemonClient.connect({
    dataDir: daemon.dataDir,
    identity: { kind: "trusted", name: "sql-test" },
    start: false,
    ...options
  });
  clients.push(client);
  return client;
}

async function failure(promise: Promise<unknown>): Promise<DaemonError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(DaemonError);
    return error as DaemonError;
  }
  throw new Error("expected promise to reject");
}

describe("wire capabilities and error codes", () => {
  it("exposes store.generic.v1 and sql.v1 capability names", () => {
    expect(DaemonCapability.storeGeneric).toBe("store.generic.v1");
    expect(DaemonCapability.sql).toBe("sql.v1");
  });

  it("recognizes file_changed and sql_error as non-retryable known wire codes", () => {
    expect(parseWireError({ code: "file_changed", message: "edited on disk", data: { path: "a.json", actualHash: "abc" } })).toEqual({
      code: "file_changed",
      message: "edited on disk",
      retryable: false,
      data: { path: "a.json", actualHash: "abc" }
    });
    expect(parseWireError({ code: "sql_error", message: "UNIQUE constraint failed", data: { errcode: 19, extendedErrcode: 2067 } })).toEqual({
      code: "sql_error",
      message: "UNIQUE constraint failed",
      retryable: false,
      data: { errcode: 19, extendedErrcode: 2067 }
    });
  });
});

describe("sql.v1 codecs", () => {
  it("round-trips null, boolean, number, string, and Uint8Array blobs", () => {
    const allBytes = new Uint8Array(Array.from({ length: 256 }, (_, i) => i));
    const emptyBytes = new Uint8Array(0);
    const params = [null, true, false, 0, -42, 3.14159, "hello 日本", allBytes, emptyBytes];
    const encoded = encodeSqlParams(params);
    expect(encoded[7]).toEqual({ $blob: Buffer.from(allBytes).toString("base64") });
    expect(encoded[8]).toEqual({ $blob: "" });
    const decoded = decodeSqlRows([encoded])[0];
    expect(decoded.slice(0, 7)).toEqual(params.slice(0, 7));
    expect(decoded[7]).toBeInstanceOf(Uint8Array);
    expect([...(decoded[7] as Uint8Array)]).toEqual([...allBytes]);
    expect(decoded[8]).toBeInstanceOf(Uint8Array);
    expect((decoded[8] as Uint8Array).length).toBe(0);
  });

  it("rejects non-finite numbers on encode and malformed cell objects on decode", () => {
    expect(() => encodeSqlValue(Number.NaN)).toThrow(DaemonError);
    expect(() => encodeSqlValue(Number.POSITIVE_INFINITY)).toThrow(DaemonError);
    expect(() => decodeSqlValue({ unexpected: 1 })).toThrow(DaemonError);
    expect(() => decodeSqlValue({ $blob: "abc", extra: 1 })).toThrow(DaemonError);
  });

  it("TSA9: preserves out-of-range int64 values losslessly as bigint on decode and encode", async () => {
    const int64Pos = 9007199254740993n;
    const int64Neg = -9007199254740993n;
    const int64Max = 9223372036854775807n;
    const int64Min = -9223372036854775808n;

    // Exceeding signed int64 bounds must reject with validation error
    expect(() => encodeSqlValue(int64Max + 1n)).toThrow(DaemonError);
    expect(() => encodeSqlValue(int64Min - 1n)).toThrow(DaemonError);

    let seenRawHeader = "";
    const daemon = await fake({
      onRequest: (request, connection) => {
        seenRawHeader = JSON.stringify(request.params, (_k, v) => (typeof v === "bigint" ? `${v.toString()}n` : v));
        // Emit exact signed int64 literals in JSON payload bytes (as native sql_store.cpp does)
        const payload = Buffer.from(
          `[[9007199254740993,-9007199254740993,9223372036854775807,-9223372036854775808,9007199254740991,-9007199254740991,3.5,"9007199254740993"]]`,
          "utf8"
        );
        connection.respond(request.id, { columns: ["a", "b", "c", "d", "e", "f", "g", "h"] }, payload);
      }
    });
    const client = await connect(daemon, { want: [DaemonCapability.sql] });
    const res = await client.sqlQuery("SELECT ?", [int64Pos, int64Neg, int64Max, int64Min]);
    expect(res.rows[0]).toEqual([
      int64Pos,
      int64Neg,
      int64Max,
      int64Min,
      9007199254740991,
      -9007199254740991,
      3.5,
      "9007199254740993"
    ]);
    expect(seenRawHeader).toContain("9007199254740993n");
    expect(seenRawHeader).toContain("-9223372036854775808n");
  });

  it("TSA9: preserves out-of-range int64 lastInsertRowid losslessly on sqlExec and sqlBatch", async () => {
    const bigRowId = 9007199254740993n;
    const minRowId = -9223372036854775808n;
    const daemon = await fake({
      onRequest: (request, connection) => {
        if (request.method === "sql.exec") {
          // Send raw JSON header with exact int64 lastInsertRowid (as native sql_store.cpp emits)
          const rawHeader = `{"id":${request.id},"ok":true,"result":{"changes":1,"lastInsertRowid":9007199254740993}}`;
          const headerLen = Buffer.byteLength(rawHeader, "utf8");
          const frame = Buffer.alloc(12 + headerLen);
          frame.writeUInt32LE(8 + headerLen, 0);
          frame.writeUInt8(4 /* FrameType.response */, 4);
          frame.writeUInt8(0, 5);
          frame.writeUInt16LE(0, 6);
          frame.writeUInt32LE(headerLen, 8);
          frame.write(rawHeader, 12, "utf8");
          connection.socket.write(frame);
          return;
        }
        if (request.method === "sql.batch") {
          const rawHeader = `{"id":${request.id},"ok":true,"result":{"results":[{"changes":1,"lastInsertRowid":9007199254740993},{"changes":1,"lastInsertRowid":-9223372036854775808}]}}`;
          const headerLen = Buffer.byteLength(rawHeader, "utf8");
          const frame = Buffer.alloc(12 + headerLen);
          frame.writeUInt32LE(8 + headerLen, 0);
          frame.writeUInt8(4 /* FrameType.response */, 4);
          frame.writeUInt8(0, 5);
          frame.writeUInt16LE(0, 6);
          frame.writeUInt32LE(headerLen, 8);
          frame.write(rawHeader, 12, "utf8");
          connection.socket.write(frame);
        }
      }
    });
    const client = await connect(daemon, { want: [DaemonCapability.sql] });

    const execRes = await client.sqlExec("INSERT INTO t (rowid, v) VALUES (?, ?)", [bigRowId, "a"]);
    expect(execRes.changes).toBe(1);
    expect(execRes.lastInsertRowid).toBe(bigRowId);

    const batchRes = await client.sqlBatch([
      { sql: "INSERT INTO t (rowid, v) VALUES (?, ?)", params: [bigRowId, "a"] },
      { sql: "INSERT INTO t (rowid, v) VALUES (?, ?)", params: [minRowId, "b"] }
    ]);
    expect(batchRes.results[0]?.lastInsertRowid).toBe(bigRowId);
    expect(batchRes.results[1]?.lastInsertRowid).toBe(minRowId);
  });
});

describe("DaemonClient sql.v1 wrappers", () => {
  it("runs sqlQuery with blob parameters and decodes payload rows", async () => {
    const seen: unknown[] = [];
    const blob = new Uint8Array([0, 1, 2, 255]);
    const daemon = await fake({
      onRequest: (request, connection) => {
        seen.push(request.params);
        const payload = Buffer.from(JSON.stringify([[1, "ok", { $blob: Buffer.from(blob).toString("base64") }]]), "utf8");
        connection.respond(request.id, { columns: ["id", "name", "data"] }, payload);
      }
    });
    const client = await connect(daemon, { want: [DaemonCapability.sql] });
    const result = await client.sqlQuery("SELECT id, name, data FROM items WHERE data = ?", [blob], { database: "vectors" });
    expect(seen[0]).toEqual({
      sql: "SELECT id, name, data FROM items WHERE data = ?",
      params: [{ $blob: Buffer.from(blob).toString("base64") }],
      database: "vectors"
    });
    expect(result.columns).toEqual(["id", "name", "data"]);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0][0]).toBe(1);
    expect(result.rows[0][1]).toBe("ok");
    expect([...(result.rows[0][2] as Uint8Array)]).toEqual([0, 1, 2, 255]);
  });

  it("retries sqlQuery without txId after connection loss, but never retries sqlQuery with txId", async () => {
    let attempts = 0;
    const daemon = await fake({
      onRequest: (request, connection) => {
        attempts += 1;
        if (request.method === "sql.query" && !request.params.txId) {
          if (attempts === 1) {
            connection.socket.destroy();
            return;
          }
          connection.respond(request.id, { columns: ["v"] }, Buffer.from(JSON.stringify([[42]]), "utf8"));
          return;
        }
        if (request.method === "sql.query" && request.params.txId) {
          connection.socket.destroy();
        }
      }
    });
    const client = await connect(daemon);
    const readRes = await client.sqlQuery("SELECT 42 AS v");
    expect(readRes).toEqual({ columns: ["v"], rows: [[42]] });
    expect(attempts).toBe(2);

    const beforeTxQuery = attempts;
    const txErr = await failure(client.sqlQuery("SELECT 1", undefined, { txId: "tx-1" }));
    expect(txErr.code).toBe(ClientErrorCode.offline);
    expect(txErr.details).toEqual({ subject: "outcome_unknown" });
    expect(attempts).toBe(beforeTxQuery + 1);
  });

  it("rejects sqlExec locally with validation when both txId and events are supplied", async () => {
    const daemon = await fake();
    const client = await connect(daemon);
    const err = await failure(
      client.sqlExec("INSERT INTO t VALUES (1)", undefined, {
        txId: "tx-1",
        events: [{ kind: "workflow", id: "w1", change: "created" }]
      })
    );
    expect(err.code).toBe(ClientErrorCode.validation);
    expect(daemon.frames()).toHaveLength(0);
  });

  it("runs sqlExec with RETURNING rows and events, and never retries on reconnect", async () => {
    let dropNext = false;
    const seen: unknown[] = [];
    const daemon = await fake({
      onRequest: (request, connection) => {
        seen.push(request.params);
        if (dropNext) {
          connection.socket.destroy();
          return;
        }
        const payload = Buffer.from(JSON.stringify([["id-1", { $blob: Buffer.from([7, 8]).toString("base64") }]]), "utf8");
        connection.respond(request.id, { changes: 1, lastInsertRowid: 9, columns: ["id", "raw"] }, payload);
      }
    });
    const client = await connect(daemon);
    const events = [{ kind: "workflow", id: "id-1", projectId: "p1", change: "created" as const }];
    const res = await client.sqlExec("INSERT INTO t VALUES (?, ?) RETURNING id, raw", ["id-1", new Uint8Array([7, 8])], { events });
    expect(res.changes).toBe(1);
    expect(res.lastInsertRowid).toBe(9);
    expect(res.columns).toEqual(["id", "raw"]);
    expect(res.rows?.[0][0]).toBe("id-1");
    expect([...(res.rows?.[0][1] as Uint8Array)]).toEqual([7, 8]);
    expect(seen[0]).toMatchObject({ events });

    dropNext = true;
    const err = await failure(client.sqlExec("DELETE FROM t"));
    expect(err.code).toBe(ClientErrorCode.offline);
    expect(err.details).toEqual({ subject: "outcome_unknown" });
    expect(seen).toHaveLength(2);
  });

  it("runs sqlBatch, decodes per-statement payload rows, and never retries on reconnect", async () => {
    let calls = 0;
    const daemon = await fake({
      onRequest: (request, connection) => {
        calls += 1;
        if (calls === 2) {
          connection.socket.destroy();
          return;
        }
        const payload = Buffer.from(
          JSON.stringify([null, [["w1", { $blob: Buffer.from([9]).toString("base64") }]]]),
          "utf8"
        );
        connection.respond(
          request.id,
          {
            results: [
              { changes: 1, lastInsertRowid: 1 },
              { changes: 1, lastInsertRowid: 2, columns: ["id", "bin"] }
            ]
          },
          payload
        );
      }
    });
    const client = await connect(daemon);
    const batch = await client.sqlBatch(
      [
        { sql: "INSERT INTO a VALUES (?)", params: ["x"] },
        { sql: "INSERT INTO b VALUES (?, ?) RETURNING id, bin", params: ["w1", new Uint8Array([9])] }
      ],
      { events: [{ kind: "workflow", id: "w1", change: "updated" }] }
    );
    expect(batch.results).toHaveLength(2);
    expect(batch.results[0]).toEqual({ changes: 1, lastInsertRowid: 1 });
    expect(batch.results[1].columns).toEqual(["id", "bin"]);
    expect([...(batch.results[1].rows?.[0][1] as Uint8Array)]).toEqual([9]);

    const err = await failure(client.sqlBatch([{ sql: "DELETE FROM a" }]));
    expect(err.code).toBe(ClientErrorCode.offline);
    expect(err.details).toEqual({ subject: "outcome_unknown" });
    expect(calls).toBe(2);
  });

  it("never retries any sql.tx.* call on connection loss", async () => {
    const methods: string[] = [];
    const daemon = await fake({
      onRequest: (request, connection) => {
        methods.push(request.method);
        connection.socket.destroy();
      }
    });
    const client = await connect(daemon);
    expect((await failure(client.sqlTxBegin())).code).toBe(ClientErrorCode.offline);
    expect((await failure(client.sqlTxSavepoint("tx-1", "create", "sp0"))).code).toBe(ClientErrorCode.offline);
    expect((await failure(client.sqlTxCommit("tx-1"))).code).toBe(ClientErrorCode.offline);
    expect((await failure(client.sqlTxRollback("tx-1"))).code).toBe(ClientErrorCode.offline);
    expect(methods).toEqual(["sql.tx.begin", "sql.tx.savepoint", "sql.tx.commit", "sql.tx.rollback"]);
  });

  it("withSqlTransaction commits with events, rolls back on error, and skips rollback when transactionClosed", async () => {
    const trace: Array<{ method: string; params: Record<string, unknown> }> = [];
    let forceClosedError = false;
    const daemon = await fake({
      onRequest: (request, connection) => {
        trace.push({ method: request.method, params: request.params });
        if (request.method === "sql.tx.begin") {
          connection.respond(request.id, { txId: `tx-${trace.length}`, idleTimeoutMs: 5000, maxDurationMs: 30000 });
          return;
        }
        if (request.method === "sql.exec" && forceClosedError) {
          connection.refuse(request.id, "sql_error", "constraint rollback", {
            errcode: 19,
            extendedErrcode: 2067,
            message: "UNIQUE constraint failed",
            transactionClosed: true
          });
          return;
        }
        if (request.method === "sql.exec") {
          connection.respond(request.id, { changes: 1, lastInsertRowid: 1 });
          return;
        }
        if (request.method === "sql.query") {
          connection.respond(request.id, { columns: ["n"] }, Buffer.from(JSON.stringify([[1]]), "utf8"));
          return;
        }
        connection.respond(request.id, {});
      }
    });
    const client = await connect(daemon);

    // 1. Success path with commit events
    const value = await client.withSqlTransaction(async (tx) => {
      await tx.exec("INSERT INTO t VALUES (?)", ["a"]);
      const q = await tx.query("SELECT 1 AS n");
      await tx.savepoint("create", "sp1");
      await tx.savepoint("release", "sp1");
      tx.addEvents([{ kind: "workflow", id: "w1", change: "created" }]);
      return q.rows[0][0];
    });
    expect(value).toBe(1);
    expect(trace.map((t) => t.method)).toEqual([
      "sql.tx.begin",
      "sql.exec",
      "sql.query",
      "sql.tx.savepoint",
      "sql.tx.savepoint",
      "sql.tx.commit"
    ]);
    expect(trace[5].params.events).toEqual([{ kind: "workflow", id: "w1", change: "created" }]);

    // 2. Callback throws -> sql.tx.rollback is sent
    trace.length = 0;
    await expect(
      client.withSqlTransaction(async (tx) => {
        await tx.exec("INSERT INTO t VALUES (?)", ["b"]);
        throw new Error("abort me");
      })
    ).rejects.toThrow("abort me");
    expect(trace.map((t) => t.method)).toEqual(["sql.tx.begin", "sql.exec", "sql.tx.rollback"]);

    // 3. SQLite already closed the transaction -> skip redundant rollback
    trace.length = 0;
    forceClosedError = true;
    const err = await failure(
      client.withSqlTransaction(async (tx) => {
        await tx.exec("INSERT INTO t VALUES (?)", ["dup"]);
      })
    );
    expect(err.code).toBe("sql_error");
    expect(isSqlTransactionClosedError(err)).toBe(true);
    expect(trace.map((t) => t.method)).toEqual(["sql.tx.begin", "sql.exec"]);
  });

  it("TSA2: withSqlTransaction rejects with retained transactionClosed error even if callback catches it and returns normally", async () => {
    const trace: string[] = [];
    const daemon = await fake({
      onRequest: (request, connection) => {
        trace.push(request.method);
        if (request.method === "sql.tx.begin") {
          connection.respond(request.id, { txId: "tx-closed-1", idleTimeoutMs: 5000, maxDurationMs: 30000 });
          return;
        }
        if (request.method === "sql.exec") {
          connection.refuse(request.id, "sql_error", "ON CONFLICT ROLLBACK", {
            errcode: 19,
            extendedErrcode: 2067,
            message: "UNIQUE constraint failed",
            transactionClosed: true
          });
          return;
        }
        connection.respond(request.id, {});
      }
    });
    const client = await connect(daemon);

    const err = await failure(
      client.withSqlTransaction(async (tx) => {
        try {
          await tx.exec("INSERT OR ROLLBACK INTO t VALUES (1)");
        } catch {
          // Callback swallows the error and returns normally
        }
        return "pretend-ok";
      })
    );
    expect(err.code).toBe("sql_error");
    expect(isSqlTransactionClosedError(err)).toBe(true);
    expect(trace).toEqual(["sql.tx.begin", "sql.exec"]);
  });

  it("TSA5: withSqlTransaction truncates events queued inside rolled-back savepoints and discards inner savepoints", async () => {
    const trace: Array<{ method: string; params: Record<string, unknown> }> = [];
    const daemon = await fake({
      onRequest: (request, connection) => {
        trace.push({ method: request.method, params: request.params });
        if (request.method === "sql.tx.begin") {
          connection.respond(request.id, { txId: "tx-sp-1", idleTimeoutMs: 5000, maxDurationMs: 30000 });
          return;
        }
        connection.respond(request.id, {});
      }
    });
    const client = await connect(daemon);

    await client.withSqlTransaction(async (tx) => {
      tx.addEvents([{ kind: "workflow", id: "outer-1", change: "created" }]);
      await tx.savepoint("create", "sp1");
      tx.addEvents([{ kind: "workflow", id: "sp1-1", change: "updated" }]);
      await tx.savepoint("create", "sp2");
      tx.addEvents([{ kind: "workflow", id: "sp2-1", change: "updated" }]);
      // Rollback outer sp1 discards both sp1 and inner sp2 events
      await tx.savepoint("rollback", "sp1");
      // Events added after rollback to sp1 (still inside sp1 until release)
      tx.addEvents([{ kind: "workflow", id: "after-rb", change: "updated" }]);
      await tx.savepoint("release", "sp1");
      // Nested savepoint that commits, then another that rolls back
      await tx.savepoint("create", "sp3");
      tx.addEvents([{ kind: "workflow", id: "sp3-kept", change: "updated" }]);
      await tx.savepoint("create", "sp4");
      tx.addEvents([{ kind: "workflow", id: "sp4-dropped", change: "deleted" }]);
      await tx.savepoint("rollback", "sp4");
      await tx.savepoint("release", "sp4");
      await tx.savepoint("release", "sp3");
    });

    const commit = trace.find((t) => t.method === "sql.tx.commit");
    expect(commit?.params.events).toEqual([
      { kind: "workflow", id: "outer-1", change: "created" },
      { kind: "workflow", id: "after-rb", change: "updated" },
      { kind: "workflow", id: "sp3-kept", change: "updated" }
    ]);
  });

  it("TSA14: sqlBatch and sqlTxCommit forward files option using RowsWriteFileOp shape", async () => {
    const seen: Array<{ method: string; params: Record<string, unknown> }> = [];
    const daemon = await fake({
      onRequest: (request, connection) => {
        seen.push({ method: request.method, params: request.params });
        if (request.method === "sql.batch") {
          connection.respond(request.id, { results: [{ changes: 1, lastInsertRowid: 1 }] });
          return;
        }
        connection.respond(request.id, {});
      }
    });
    const client = await connect(daemon);
    const files = [
      { publish: "/proj/Scripts/a.script.json", staged: "h1", expectHash: null },
      { move: "/proj/a.json", to: "/proj/b.json" },
      { remove: "/proj/old.json", expectHash: "0".repeat(64) }
    ];

    await client.sqlBatch([{ sql: "UPDATE scripts SET name = ?", params: ["A"] }], { files });
    await client.sqlTxCommit("tx-files-1", { files });

    expect(seen[0]).toEqual({
      method: "sql.batch",
      params: {
        statements: [{ sql: "UPDATE scripts SET name = ?", params: ["A"] }],
        files
      }
    });
    expect(seen[1]).toEqual({
      method: "sql.tx.commit",
      params: {
        txId: "tx-files-1",
        files
      }
    });
  });
});
