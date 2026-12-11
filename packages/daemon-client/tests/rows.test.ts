import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  ClientErrorCode,
  DaemonCapability,
  DaemonClient,
  DaemonError,
  parseRowsWriteResult,
  type ConnectOptions,
  type RowsWriteParams
} from "../src/index.js";
import { startFakeDaemon, type FakeDaemon, type FakeOptions } from "./fake-daemon.js";

const fakes: FakeDaemon[] = [];
const clients: DaemonClient[] = [];

afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
  await Promise.all(fakes.splice(0).map((fake) => fake.close()));
});

async function fake(options: FakeOptions = {}): Promise<FakeDaemon> {
  const daemon = await startFakeDaemon({
    capabilities: [DaemonCapability.rowsRead, DaemonCapability.storeGeneric],
    ...options
  });
  fakes.push(daemon);
  return daemon;
}

async function connect(daemon: FakeDaemon, options: Partial<ConnectOptions> = {}): Promise<DaemonClient> {
  const client = await DaemonClient.connect({
    dataDir: daemon.dataDir,
    identity: { kind: "trusted", name: "rows-test" },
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

describe("DaemonClient rows.write helper", () => {
  it("sends ops, files, events, mutationId and writerId and decodes payload results", async () => {
    const seen: unknown[] = [];
    const daemon = await fake({
      onRequest: (request, connection) => {
        expect(request.method).toBe("rows.write");
        seen.push(request.params);
        const payload = Buffer.from(
          JSON.stringify({
            results: [
              { id: "s1", name: "Intro" },
              { id: "s1", name: "Intro v2" },
              { id: "s1", name: "Intro v2" },
              { deleted: 1, ids: ["old1"] }
            ]
          }),
          "utf8"
        );
        connection.respond(request.id, { replayed: false }, payload);
      }
    });
    const client = await connect(daemon, { want: [DaemonCapability.storeGeneric] });
    const params: RowsWriteParams = {
      mutationId: "mut-1",
      writerId: "cli-writer",
      ops: [
        { put: "script", values: { id: "s1", name: "Intro" } },
        {
          patch: "script",
          id: "s1",
          expect: { updated_at: "2026-01-01T00:00:00Z" },
          set: { name: "Intro v2" },
          keepPrevious: "other_writer"
        },
        { check: "script", id: "s1", expect: { name: "Intro v2" } },
        { delete: "script", where: [{ column: "id", op: "=", value: "old1" }] }
      ],
      files: [
        { publish: "/proj/script.json", staged: "handle-1", expectHash: null },
        { move: "/proj/a.json", to: "/proj/b.json" },
        { remove: "/proj/old.json", expectHash: "0".repeat(64) }
      ],
      events: [
        { kind: "script", id: "s1", projectId: "p1", change: "updated", revision: { updatedAt: "2026-01-01T00:00:01Z" } }
      ]
    };

    const reply = await client.rowsWrite(params);
    expect(reply).toEqual({
      replayed: false,
      results: [
        { id: "s1", name: "Intro" },
        { id: "s1", name: "Intro v2" },
        { id: "s1", name: "Intro v2" },
        { deleted: 1, ids: ["old1"] }
      ]
    });
    expect(seen).toEqual([params]);
  });

  it("retries rows.write on reconnect when mutationId is present", async () => {
    let attempts = 0;
    const daemon = await fake({
      onRequest: (request, connection) => {
        attempts += 1;
        if (attempts === 1) {
          connection.socket.destroy();
          return;
        }
        connection.respond(
          request.id,
          { replayed: true },
          Buffer.from(JSON.stringify({ results: [{ id: "row-1" }] }), "utf8")
        );
      }
    });
    const client = await connect(daemon);

    const reply = await client.rowsWrite({
      mutationId: "retry-safe-id",
      ops: [{ put: "script", values: { id: "row-1" } }]
    });
    expect(reply).toEqual({ replayed: true, results: [{ id: "row-1" }] });
    expect(attempts).toBe(2);
  });

  it("does NOT retry rows.write without mutationId and rejects with offline/outcome_unknown", async () => {
    let attempts = 0;
    const daemon = await fake({
      onRequest: (_request, connection) => {
        attempts += 1;
        connection.socket.destroy();
      }
    });
    const client = await connect(daemon);

    const err = await failure(
      client.rowsWrite({
        ops: [{ put: "script", values: { id: "row-no-mut" } }]
      })
    );
    expect(err.code).toBe(ClientErrorCode.offline);
    expect(err.details).toEqual({ subject: "outcome_unknown" });
    expect(attempts).toBe(1);
  });

  it("supports file-only rows.write and inline results when payload is absent", async () => {
    const daemon = await fake({
      onRequest: (request, connection) => {
        connection.respond(request.id, { replayed: false, results: [] });
      }
    });
    const client = await connect(daemon);
    const reply = await client.rowsWrite({
      files: [{ remove: "/proj/temp.txt" }]
    });
    expect(reply).toEqual({ replayed: false, results: [] });
  });

  it("rejects invalid rows.write params locally without sending a frame", async () => {
    const daemon = await fake();
    const client = await connect(daemon);

    expect((await failure(client.rowsWrite({}))).code).toBe(ClientErrorCode.validation);
    expect((await failure(client.rowsWrite({ ops: [], files: [] }))).code).toBe(ClientErrorCode.validation);
    expect(
      (await failure(client.rowsWrite({ mutationId: "", ops: [{ put: "script", values: { id: "1" } }] }))).code
    ).toBe(ClientErrorCode.validation);
    expect(
      (await failure(client.rowsWrite({ writerId: "", ops: [{ put: "script", values: { id: "1" } }] }))).code
    ).toBe(ClientErrorCode.validation);
    expect(daemon.frames()).toHaveLength(0);
  });

  it("rejects malformed rows.write responses with protocol error", () => {
    expect(() => parseRowsWriteResult(null, undefined)).toThrow(DaemonError);
    expect(() => parseRowsWriteResult({ replayed: "yes" }, undefined)).toThrow(DaemonError);
    expect(() => parseRowsWriteResult({ replayed: false }, undefined)).toThrow(DaemonError);
    expect(() => parseRowsWriteResult({ replayed: false }, Buffer.from("not-json", "utf8"))).toThrow(DaemonError);
    expect(() => parseRowsWriteResult({ replayed: false }, Buffer.from("{}", "utf8"))).toThrow(DaemonError);
  });

  it("connects via ConnectOptions.database deriving dataDir and fileName", async () => {
    const daemon = await fake({
      onRequest: (request, connection) => {
        connection.respond(request.id, { replayed: false, results: [] });
      }
    });
    const client = await DaemonClient.connect({
      database: join(daemon.dataDir, "nodetool.sqlite3"),
      identity: { kind: "trusted", name: "db-path-test" },
      start: false
    });
    clients.push(client);
    const res = await client.rowsWrite({ files: [{ remove: "/proj/x.txt" }] });
    expect(res).toEqual({ replayed: false, results: [] });
  });

  it("TSA4: derives rows.write retryability from effective payload body and rejects mismatched mutationId", async () => {
    let attempts = 0;
    const daemon = await fake({
      onRequest: (request, connection) => {
        attempts += 1;
        if (attempts === 1) {
          connection.socket.destroy();
          return;
        }
        connection.respond(
          request.id,
          { replayed: true },
          Buffer.from(JSON.stringify({ results: [{ id: "row-1" }] }), "utf8")
        );
      }
    });
    const client = await connect(daemon);

    // 1. Header has mutationId, payload omits mutationId -> daemon executes payload without dedup,
    //    so client must NOT retry on disconnect (rejects with offline/outcome_unknown).
    const payloadWithoutMut = Buffer.from(
      JSON.stringify({ ops: [{ put: "script", values: { id: "row-1" } }] }),
      "utf8"
    );
    const err = await failure(client.call("rows.write", { mutationId: "hdr-only" }, payloadWithoutMut));
    expect(err.code).toBe(ClientErrorCode.offline);
    expect(err.details).toEqual({ subject: "outcome_unknown" });
    expect(attempts).toBe(1);

    // 2. Header mutationId disagrees with payload mutationId -> rejected locally with validation
    const mismatchedPayload = Buffer.from(
      JSON.stringify({ mutationId: "payload-mut", ops: [{ put: "script", values: { id: "row-1" } }] }),
      "utf8"
    );
    const mismatchErr = await failure(client.call("rows.write", { mutationId: "header-mut" }, mismatchedPayload));
    expect(mismatchErr.code).toBe(ClientErrorCode.validation);
    expect(attempts).toBe(1);

    // 3. Payload carries mutationId (header omits it) -> effective body has mutationId -> retryable!
    attempts = 0;
    const payloadWithMut = Buffer.from(
      JSON.stringify({ mutationId: "payload-only-mut", ops: [{ put: "script", values: { id: "row-1" } }] }),
      "utf8"
    );
    const ok = await client.call("rows.write", {}, payloadWithMut);
    expect(ok.result).toEqual({ replayed: true });
    expect(attempts).toBe(2);
  });

  it("W3P2-5: forwards expectDestHash on rows.write move file ops", async () => {
    let seenParams: Record<string, unknown> | null = null;
    const daemon = await fake({
      onRequest: (request, connection) => {
        seenParams = request.payload && request.payload.byteLength > 0
          ? (JSON.parse(request.payload.toString("utf8")) as Record<string, unknown>)
          : (request.params as Record<string, unknown>);
        connection.respond(request.id, { replayed: false }, Buffer.from(JSON.stringify({ results: [] }), "utf8"));
      }
    });
    const client = await connect(daemon);

    const res = await client.rowsWrite({
      files: [{ move: "/proj/Imported/a.png", to: "/proj/Imported/b.png", expectDestHash: null }]
    });
    expect(res).toEqual({ replayed: false, results: [] });
    expect(seenParams).toMatchObject({
      files: [{ move: "/proj/Imported/a.png", to: "/proj/Imported/b.png", expectDestHash: null }]
    });
  });
});
