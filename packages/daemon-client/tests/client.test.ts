import fs, { existsSync, readFileSync } from "node:fs";
import { chmod, mkdir, rm, writeFile } from "node:fs/promises";
import type { Socket } from "node:net";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { afterEach, describe, expect, it, vi } from "vitest";

import { ClientErrorCode, DaemonCapability, DaemonClient, DaemonError, type ConnectOptions, type Priority } from "../src/index.js";
import { boundsAfterWelcome, encodeFrame, FrameType, MAX_PAYLOAD_BYTES_LIMIT } from "../src/frame.js";
import { makeDataDir, startFakeDaemon, type FakeDaemon, type FakeOptions, type FakeRequest } from "./fake-daemon.js";

const fakes: FakeDaemon[] = [];
const clients: DaemonClient[] = [];
const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
  await Promise.all(fakes.splice(0).map((fake) => fake.close()));
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function fake(options: FakeOptions = {}): Promise<FakeDaemon> {
  const daemon = await startFakeDaemon(options);
  fakes.push(daemon);
  return daemon;
}

async function connect(daemon: FakeDaemon, options: Partial<ConnectOptions> = {}): Promise<DaemonClient> {
  const client = await DaemonClient.connect({ dataDir: daemon.dataDir, identity: { kind: "trusted", name: "sidecar" }, start: false, ...options });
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
  throw new Error("the promise resolved");
}

async function until(check: () => boolean, ms = 2000): Promise<void> {
  const end = performance.now() + ms;
  while (!check()) {
    if (performance.now() > end) {
      throw new Error("condition not reached");
    }
    await sleep(5);
  }
}

// The lines of a file that a fake daemon binary appends to. Zero when it does not exist yet.
function lineCount(path: string): number {
  try {
    return readFileSync(path, "utf8").trim().split("\n").filter(Boolean).length;
  } catch {
    return 0;
  }
}

describe("DaemonClient against a fake daemon", () => {
  it("sends hello, then requests with payloads, and returns result and payload", async () => {
    const daemon = await fake();
    const client = await connect(daemon, { want: ["rows.read.v1"] });
    expect(client.capabilities.has("rows.read.v1")).toBe(true);
    const reply = await client.call("rows.list", { kind: "timeline" }, new Uint8Array([1, 2, 3]));
    expect(reply.result).toEqual({ echo: "rows.list" });
    expect([...(reply.payload ?? [])]).toEqual([1, 2, 3]);
    const empty = await client.call("daemon.status");
    expect(empty.payload).toBeUndefined();
    const [first, second] = daemon.frames();
    expect(first.header).toEqual({ id: 1, method: "rows.list", priority: 1, params: { kind: "timeline" } });
    expect(second.header).toEqual({ id: 2, method: "daemon.status", priority: 1, params: {} });
  });

  it("rejects a daemon error answer with its code and details", async () => {
    const daemon = await fake({
      onRequest: (request, connection) => connection.refuse(request.id, "conflict", "stale", { current: { lease_version: 3 } })
    });
    const client = await connect(daemon);
    const error = await failure(client.call("rows.patch", { kind: "prediction" }));
    expect(error.code).toBe("conflict");
    expect(error.message).toBe("stale");
    expect(error.details).toEqual({ current: { lease_version: 3 } });
    expect(error.retryable).toBe(false);
  });

  it("sends cancel for an aborted call and keeps the connection", async () => {
    const held: number[] = [];
    const daemon = await fake({
      onRequest: (request, connection) => {
        if (request.method === "slow") {
          held.push(request.id);
        } else {
          connection.respond(request.id, { ok: request.method });
        }
      }
    });
    const client = await connect(daemon);
    const controller = new AbortController();
    const slow = client.call("slow", {}, undefined, { signal: controller.signal });
    await until(() => held.length === 1);
    controller.abort();
    expect((await failure(slow)).code).toBe("cancelled");
    await until(() => daemon.frames().some((f) => f.type === FrameType.cancel));
    expect(daemon.frames().find((f) => f.type === FrameType.cancel)?.header).toEqual({ id: held[0] });
    // The late answer to the cancelled id is dropped, and the next call works.
    daemon.connections[0].refuse(held[0], "cancelled", "cancelled before it started");
    expect((await client.call("next")).result).toEqual({ ok: "next" });
    expect((await failure(client.call("x", {}, undefined, { signal: AbortSignal.abort() }))).code).toBe("cancelled");
  });

  it("ends a call at its deadline with timeout and sends cancel", async () => {
    const daemon = await fake({ onRequest: () => undefined });
    const client = await connect(daemon);
    expect((await failure(client.call("rows.get", { kind: "workflow", id: "x" }, undefined, { timeoutMs: 50 }))).code).toBe("timeout");
    await until(() => daemon.frames().some((f) => f.type === FrameType.cancel));
  });

  it("refuses a payload above maxPayloadBytes before it sends it", async () => {
    const daemon = await fake({ limits: { maxPayloadBytes: 16 } });
    const client = await connect(daemon);
    const error = await failure(client.call("assets.writeText", {}, new Uint8Array(17)));
    expect(error.code).toBe("too_large");
    expect(error.details).toEqual({ limit: 16 });
    expect(daemon.frames()).toHaveLength(0);
    await client.call("ok", {}, new Uint8Array(16));
  });

  it("refuses params that are not a JSON object", async () => {
    const client = await connect(await fake());
    expect((await failure(client.call("x", [1, 2]))).code).toBe("validation");
    expect((await failure(client.call("x", { name: "\ud800" }))).code).toBe("validation");
  });

  it("refuses a priority other than 0, 1 or 2 and a payload that is not a Uint8Array", async () => {
    const daemon = await fake();
    const client = await connect(daemon);
    expect((await failure(client.call("x", {}, undefined, { priority: 3 as Priority }))).code).toBe("validation");
    expect((await failure(client.call("x", {}, undefined, { priority: "1" as unknown as Priority }))).code).toBe("validation");
    expect((await failure(client.call("x", {}, "abc" as unknown as Uint8Array))).code).toBe("validation");
    expect((await failure(client.call("x", {}, { length: 3 } as unknown as Uint8Array))).code).toBe("validation");
    expect(daemon.frames()).toHaveLength(0);
    // The connection still serves: no bad frame reached the daemon.
    const reply = await client.call("ok", {}, Buffer.from("abc"), { priority: 0 });
    expect(reply.result).toEqual({ echo: "ok" });
    expect(daemon.frames()[0].header).toMatchObject({ id: 1, priority: 0 });
  });

  it("uses the default deadline for timeoutMs 0, as the C++ client does", async () => {
    const daemon = await fake({ onRequest: (request, connection) => setTimeout(() => connection.respond(request.id, "late"), 50) });
    const client = await connect(daemon);
    expect((await client.call("slow", {}, undefined, { timeoutMs: 0 })).result).toBe("late");
    expect((await client.call("slow", {}, undefined, { timeoutMs: -1 })).result).toBe("late");
  });

  it("sends the payload bytes of the call when the caller reuses its buffer", async () => {
    const seen: FakeRequest[] = [];
    const daemon = await fake({ limits: { maxRequests: 1 }, onRequest: (request) => seen.push(request) });
    const client = await connect(daemon);
    const first = client.call("one");
    const buffer = new Uint8Array([1, 2, 3]);
    // The second call waits for request credit, so it is sent after the buffer changed.
    const second = client.call("two", {}, buffer);
    buffer.fill(9);
    await until(() => seen.length === 1);
    daemon.connections[0].respond(1, "a");
    await until(() => seen.length === 2);
    expect([...seen[1].payload]).toEqual([1, 2, 3]);
    daemon.connections[0].respond(2, "b");
    expect((await first).result).toBe("a");
    expect((await second).result).toBe("b");
  });

  it("fails waiting calls with missing_capability when the replacement daemon lacks a want", async () => {
    let dropped = false;
    const options: FakeOptions = {
      capabilities: ["rows.read.v1", "rows.generic.v1"],
      onRequest: (request, connection) => {
        if (!dropped) {
          dropped = true;
          connection.socket.destroy();
          return;
        }
        connection.respond(request.id, "served");
      }
    };
    const daemon = await fake(options);
    const client = await connect(daemon, { want: ["rows.generic.v1"] });
    options.capabilities = ["rows.read.v1"];
    const error = await failure(client.call("rows.get", { kind: "prediction", id: "x" }));
    expect(error.code).toBe("missing_capability");
    expect(error.details).toEqual({ capability: "rows.generic.v1" });
    expect(daemon.connections[1]?.frames.filter((f) => f.type === FrameType.request) ?? []).toHaveLength(0);
  });

  it.each([
    ["a frame below the length minimum", (socket: Socket) => socket.write(Buffer.from([4, 0, 0, 0, 0, 0, 0, 0]))],
    [
      "an end of stream inside a frame",
      (socket: Socket, id: number) => {
        const frame = encodeFrame({ type: FrameType.response, header: { id, ok: true, result: "late" }, payload: new Uint8Array() }, boundsAfterWelcome());
        socket.end(frame.subarray(0, frame.length - 3));
      }
    ]
  ])("fails an in-flight read without a repeat after %s", async (_name, breakFrame) => {
    const daemon = await fake({
      onRequest: (request, connection) => {
        if (daemon.connections.length === 1) {
          breakFrame(connection.socket, request.id);
        } else {
          connection.respond(request.id, "fine");
        }
      }
    });
    const client = await connect(daemon);
    const error = await failure(client.call("documents.load", { id: "d" }, undefined, { timeoutMs: 2000 }));
    expect(error.code).toBe("protocol");
    expect(daemon.frames().filter((f) => f.type === FrameType.request)).toHaveLength(1);
    // The next call gets a new connection.
    expect((await client.call("documents.load", { id: "d" })).result).toBe("fine");
  });

  it("fails the call of a response that breaks the protocol and frees its request credit", async () => {
    const daemon = await fake({
      limits: { maxRequests: 1 },
      onRequest: (request, connection) => {
        if (request.method === "broken") {
          connection.reply({ id: request.id, ok: false });
        } else {
          connection.respond(request.id, "fine");
        }
      }
    });
    const client = await connect(daemon);
    const error = await failure(client.call("broken", {}, undefined, { timeoutMs: 1000 }));
    expect(error.code).toBe("protocol");
    expect((await client.call("next", {}, undefined, { timeoutMs: 1000 })).result).toBe("fine");
    // The broken call is not sent again on the new connection.
    expect(daemon.frames().filter((f) => f.type === FrameType.request && f.header.method === "broken")).toHaveLength(1);
  });

  it("refuses a welcome whose protocol is outside the range of hello", async () => {
    const daemon = await fake({ welcome: { protocol: 1 } });
    const error = await failure(connect(daemon));
    expect(error.code).toBe("protocol");
  });

  it("checks a waiting payload against the limit of the connection that sends it", async () => {
    let dropped = false;
    const options: FakeOptions = {
      onRequest: (request, connection) => {
        if (!dropped) {
          dropped = true;
          connection.socket.destroy();
          return;
        }
        connection.respond(request.id, "stored");
      }
    };
    const daemon = await fake(options);
    const client = await connect(daemon);
    options.welcome = {
      limits: { maxPayloadBytes: 16, maxRequests: 64, maxInboundBytes: 1024, maxOutboundBytes: 1024, eventQueue: 1024 }
    };
    const error = await failure(client.call("documents.save", { kind: "timeline" }, new Uint8Array(32)));
    expect(error.code).toBe("too_large");
    expect(error.details).toEqual({ limit: 16 });
    expect(daemon.connections[1].frames.filter((f) => f.type === FrameType.request)).toHaveLength(0);
  });

  it("handles a goodbye that arrives in the same read as the welcome", async () => {
    const daemon = await fake({
      welcomeTail: [{ type: FrameType.goodbye, header: { code: "shutting_down", message: "draining", retryable: true } }]
    });
    const client = await connect(daemon);
    expect((await client.call("daemon.status")).result).toEqual({ echo: "daemon.status" });
    expect(daemon.connections).toHaveLength(2);
  });

  it("sends a call that waited behind a removed call for byte credit", async () => {
    const seen: string[] = [];
    const daemon = await fake({
      limits: { maxPayloadBytes: 16, maxInboundBytes: 16 },
      onRequest: (request) => seen.push(request.method)
    });
    const client = await connect(daemon);
    const held = client.call("held", {}, new Uint8Array(10));
    await until(() => seen.length === 1);
    const controller = new AbortController();
    // Too large for the byte credit while `held` is open, and first by priority.
    const big = client.call("big", {}, new Uint8Array(10), { priority: 0, signal: controller.signal });
    const small = client.call("small", {}, new Uint8Array(2), { priority: 2 });
    await sleep(30);
    expect(seen).toEqual(["held"]);
    controller.abort();
    expect((await failure(big)).code).toBe("cancelled");
    await until(() => seen.includes("small"));
    daemon.connections[0].respond(1, "a");
    daemon.connections[0].respond(2, "b");
    expect((await held).result).toBe("a");
    expect((await small).result).toBe("b");
  });

  it("refuses params whose toJSON does not give an object", async () => {
    const daemon = await fake();
    const client = await connect(daemon);
    expect((await failure(client.call("x", { toJSON: () => "text" }))).code).toBe("validation");
    expect((await failure(client.call("x", new Date(0)))).code).toBe("validation");
    expect((await failure(client.call("x", { toJSON: () => [1] }))).code).toBe("validation");
    expect(daemon.frames()).toHaveLength(0);
  });

  it("starts a new call at once after the waiting calls of a failed reconnect ended", async () => {
    const first = await startFakeDaemon();
    const dataDir = first.dataDir;
    const client = await DaemonClient.connect({ dataDir, identity: { kind: "trusted", name: "sidecar" }, start: false });
    clients.push(client);
    // Keep the data folder: the second fake serves it.
    await first.stop();
    // No daemon: the reconnect fails again and again, and its backoff grows.
    expect((await failure(client.call("daemon.status", {}, undefined, { timeoutMs: 1550 }))).code).toBe("timeout");
    const second = await fake({ dataDir });
    const started = performance.now();
    expect((await client.call("daemon.status")).result).toEqual({ echo: "daemon.status" });
    expect(performance.now() - started).toBeLessThan(800);
    expect(second.connections).toHaveLength(1);
  });

  it("rejects every connect failure with a DaemonError", async () => {
    const daemon = await fake();
    const file = join(daemon.dataDir, "a-file");
    await writeFile(file, "");
    expect((await failure(DaemonClient.connect({ dataDir: file, identity: { kind: "trusted", name: "sidecar" }, start: false }))).code).toBe(
      "validation"
    );
    expect((await failure(connect(daemon, { identity: { kind: "trusted", name: "\ud800" } }))).code).toBe("validation");
    expect((await failure(connect(daemon, { identity: { kind: "trusted", name: "n".repeat(70_000) } }))).code).toBe("validation");
  });

  it("refuses a welcome with relative paths", async () => {
    const daemon = await fake({ welcome: { database: "nodetool.sqlite3", dataDir: "." } });
    const cwd = process.cwd();
    process.chdir(daemon.endpoint.dbDir);
    try {
      expect((await failure(connect(daemon))).code).toBe("protocol");
    } finally {
      process.chdir(cwd);
    }
  });

  it("refuses a welcome whose maxPayloadBytes is above the u32 frame bound", async () => {
    const daemon = await fake({ limits: { maxPayloadBytes: MAX_PAYLOAD_BYTES_LIMIT + 1, maxInboundBytes: 2 ** 33 } });
    const error = await failure(connect(daemon));
    expect(error.code).toBe("protocol");
    expect(error.message).toMatch(/maxPayloadBytes/);
  });

  it("holds requests above the request credit until a response frees one", async () => {
    const seen: number[] = [];
    const daemon = await fake({ limits: { maxRequests: 1 }, onRequest: (request) => seen.push(request.id) });
    const client = await connect(daemon);
    const first = client.call("one");
    const second = client.call("two");
    await until(() => seen.length === 1);
    await sleep(30);
    expect(seen).toEqual([1]);
    daemon.connections[0].respond(1, "a");
    await until(() => seen.length === 2);
    daemon.connections[0].respond(2, "b");
    expect((await first).result).toBe("a");
    expect((await second).result).toBe("b");
  });

  // Requests that wait in the daemon, such as secrets.get while the master key
  // loads behind a keychain prompt, must not hold every request credit: the
  // sidecar's liveness probe would never leave the client.
  it("keeps the last request credit for a priority 0 request", async () => {
    const seen: string[] = [];
    const daemon = await fake({
      limits: { maxRequests: 4 },
      onRequest: (request, connection) => {
        seen.push(request.method);
        if (request.method === "daemon.status") connection.respond(request.id, "up");
      }
    });
    const client = await connect(daemon);
    for (let index = 0; index < 6; index += 1) {
      client.call("secrets.get", { name: `KEY_${index}` }).catch(() => undefined);
    }
    await until(() => seen.length >= 3);
    expect((await client.call("daemon.status", {}, undefined, { priority: 0, timeoutMs: 1000 })).result).toBe("up");
    // The requests of default priority use the other credits and wait for a response to free one.
    expect(seen.filter((method) => method === "secrets.get")).toHaveLength(3);
  });

  it("uses every request credit for any priority when the daemon allows one request", async () => {
    const seen: number[] = [];
    const daemon = await fake({ limits: { maxRequests: 1 }, onRequest: (request) => seen.push(request.priority) });
    const client = await connect(daemon);
    const background = client.call("one", {}, undefined, { priority: 2 });
    await until(() => seen.length === 1);
    daemon.connections[0].respond(1, "a");
    expect((await background).result).toBe("a");
    expect(seen).toEqual([2]);
  });

  it("rejects connect with missing_capability when the daemon refuses a want", async () => {
    const daemon = await fake({
      goodbye: { code: "unsupported", message: "this daemon lacks rows.generic.v1", retryable: false, data: { capability: "rows.generic.v1" } }
    });
    const error = await failure(connect(daemon, { want: ["rows.generic.v1"] }));
    expect(error.code).toBe("missing_capability");
    expect(error.details).toEqual({ capability: "rows.generic.v1" });
  });

  it("checks the welcome capabilities itself before any request", async () => {
    const daemon = await fake({ capabilities: ["rows.read.v1"] });
    const error = await failure(connect(daemon, { want: ["rows.read.v1", "rows.generic.v1"] }));
    expect(error.code).toBe("missing_capability");
    expect(daemon.frames()).toHaveLength(0);
  });

  it("reports wrong_database and a welcome of another folder as other_database", async () => {
    const refused = await fake({ goodbye: { code: "wrong_database", message: "another", retryable: false, data: { database: "/x/other.sqlite3" } } });
    const error = await failure(connect(refused));
    expect(error.code).toBe("other_database");
    expect(error.details).toEqual({ database: "/x/other.sqlite3" });
    const elsewhere = await fake({ welcome: { dataDir: "/" } });
    expect((await failure(connect(elsewhere))).code).toBe("other_database");
  });

  it("answers no_daemon when nothing listens and start is false", async () => {
    const dataDir = await makeDataDir("daemon-client-none");
    dirs.push(dataDir);
    const error = await failure(DaemonClient.connect({ dataDir, identity: { kind: "trusted", name: "sidecar" }, start: false }));
    expect(error.code).toBe("no_daemon");
  });

  it("ASTRA2-16: DaemonClient.connect({ start: false }) never calls mkdirSync or creates missing directories (including after deletion)", async () => {
    const root = await makeDataDir("daemon-client-readonly-nocreate");
    dirs.push(root);
    const missingParent = join(root, "never-created-parent");
    const missingDataDir = join(missingParent, "data");
    const mkdirSyncSpy = vi.spyOn(fs, "mkdirSync");
    try {
      const error = await failure(
        DaemonClient.connect({
          dataDir: missingDataDir,
          identity: { kind: "trusted", name: "diagnostics" },
          start: false
        })
      );
      expect(error.code).toBe("no_daemon");
      expect(mkdirSyncSpy).not.toHaveBeenCalled();
      expect(existsSync(missingParent)).toBe(false);
      expect(existsSync(missingDataDir)).toBe(false);

      // TOCTOU race: directory exists during a preliminary check, then disappears before connect({ start: false }).
      const vanishedDir = join(root, "vanished-data");
      await mkdir(vanishedDir, { recursive: true });
      expect(existsSync(vanishedDir)).toBe(true);
      await rm(vanishedDir, { recursive: true, force: true });
      expect(existsSync(vanishedDir)).toBe(false);

      const raceError = await failure(
        DaemonClient.connect({
          dataDir: vanishedDir,
          identity: { kind: "trusted", name: "diagnostics" },
          start: false
        })
      );
      expect(raceError.code).toBe("no_daemon");
      expect(mkdirSyncSpy).not.toHaveBeenCalled();
      expect(existsSync(vanishedDir)).toBe(false);
    } finally {
      mkdirSyncSpy.mockRestore();
    }
  });

  it("repeats a read after a lost connection and fails a write with outcome_unknown", async () => {
    let dropped = false;
    const daemon = await fake({
      onRequest: (request, connection) => {
        if (!dropped && request.method === "rows.put") {
          return;
        }
        if (!dropped) {
          dropped = true;
          connection.socket.destroy();
          return;
        }
        connection.respond(request.id, { again: request.method });
      }
    });
    const client = await connect(daemon);
    const write = client.call("rows.put", { kind: "prediction", row: {} });
    const read = client.call("rows.get", { kind: "prediction", id: "x" });
    const lost = await failure(write);
    expect(lost.code).toBe("offline");
    expect(lost.details).toEqual({ subject: "outcome_unknown" });
    expect((await read).result).toEqual({ again: "rows.get" });
    expect(daemon.connections).toHaveLength(2);
    expect(daemon.connections[1].frames[0].header).toMatchObject({ id: 1, method: "rows.get" });
  });

  it("sends goodbye at close and refuses later calls", async () => {
    const daemon = await fake();
    const client = await connect(daemon);
    await client.call("daemon.status");
    await client.close();
    await until(() => daemon.frames().some((f) => f.type === FrameType.goodbye));
    expect(daemon.frames().at(-1)?.header).toEqual({ reason: "client_exit" });
    expect((await failure(client.call("daemon.status"))).code).toBe("closed");
    await client.close();
  });

  it("TSB2: unrefs the socket while idle and refs it while requests are active when unrefWhenIdle is true", async () => {
    const daemon = await fake();
    const client = await connect(daemon, { unrefWhenIdle: true });
    const socket = (client as unknown as { socket: import("node:net").Socket }).socket;
    const refSpy = vi.spyOn(socket, "ref");
    const unrefSpy = vi.spyOn(socket, "unref");

    const reply = await client.call("daemon.status");
    expect(reply.result).toEqual({ echo: "daemon.status" });
    expect(refSpy).toHaveBeenCalled();
    expect(unrefSpy).toHaveBeenCalled();
    await client.close();
  });

  it("unrefs the socket after local rejections in pump() and failed subscribe responses when unrefWhenIdle is true", async () => {
    let subscribeMode: "error" | "malformed" = "error";
    const daemon = await fake({
      onRequest: (req, conn) => {
        if (req.method === "changes.subscribe") {
          if (subscribeMode === "error") {
            conn.refuse(req.id, "unsupported", "change feed disabled");
          } else {
            conn.respond(req.id, { bad: true });
          }
          return;
        }
        conn.respond(req.id, { echo: req.method });
      }
    });
    const client = await connect(daemon, { unrefWhenIdle: true });
    const socket = (client as unknown as { socket: import("node:net").Socket }).socket;
    let isRefd = false;
    vi.spyOn(socket, "ref").mockImplementation(() => {
      isRefd = true;
      return socket;
    });
    vi.spyOn(socket, "unref").mockImplementation(() => {
      isRefd = false;
      return socket;
    });

    // 1. Local reject via requireCapabilities in pump()
    const missingCapErr = await failure(
      client.call("daemon.status", {}, undefined, { requireCapabilities: ["nonexistent.v1"] })
    );
    expect(missingCapErr.code).toBe("missing_capability");
    expect(isRefd).toBe(false);

    // 2. Local reject via assertWelcome in pump()
    const assertErr = await failure(
      client.call("daemon.status", {}, undefined, {
        assertWelcome: () => {
          throw new DaemonError(ClientErrorCode.validation, "welcome mismatch");
        }
      })
    );
    expect(assertErr.code).toBe("validation");
    expect(isRefd).toBe(false);

    // 3. Subscribe rejected by daemon error
    subscribeMode = "error";
    const subErr = await failure(
      client.subscribe({
        kinds: ["workflow"],
        onEvent: () => undefined
      })
    );
    expect(subErr.code).toBe("unsupported");
    expect(isRefd).toBe(false);

    // 4. Subscribe rejected due to malformed daemon subscribe answer
    subscribeMode = "malformed";
    const badSubErr = await failure(
      client.subscribe({
        kinds: ["workflow"],
        onEvent: () => undefined
      })
    );
    expect(badSubErr.code).toBe("protocol");
    expect(isRefd).toBe(false);

    await client.close();
  });

  it("TSB7: requireCapabilities on ConnectOptions and CallOptions fails closed across reconnect downgrades", async () => {
    // 1. ConnectOptions.requireCapabilities rejects initial connect when capability is absent
    const oldDaemon = await startFakeDaemon({ capabilities: ["secrets.v1"] });
    fakes.push(oldDaemon);
    const initialErr = await failure(
      DaemonClient.connect({
        dataDir: oldDaemon.dataDir,
        identity: { kind: "trusted", name: "cli" },
        start: false,
        requireCapabilities: ["secrets.v1", "secrets.if_absent.v1"]
      })
    );
    expect(initialErr.code).toBe("missing_capability");
    expect(initialErr.details).toEqual({ capability: "secrets.if_absent.v1" });

    // 2. ConnectOptions.requireCapabilities rejects after a mid-session reconnect to an older daemon
    const dir = await makeDataDir("daemon-client-tsb7-connect");
    dirs.push(dir);
    const v2 = await startFakeDaemon({
      dataDir: dir,
      capabilities: ["secrets.v1", "secrets.if_absent.v1"]
    });
    fakes.push(v2);
    const pinnedClient = await DaemonClient.connect({
      dataDir: dir,
      identity: { kind: "trusted", name: "cli" },
      start: false,
      requireCapabilities: ["secrets.v1", "secrets.if_absent.v1"]
    });
    clients.push(pinnedClient);
    expect((await pinnedClient.call("secrets.set", { name: "K1", value: "v1", ifAbsent: true })).result).toEqual({
      echo: "secrets.set"
    });
    await v2.stop();
    const downgradedCalls: string[] = [];
    const v1 = await startFakeDaemon({
      dataDir: dir,
      capabilities: ["secrets.v1"],
      onRequest: (req, conn) => {
        downgradedCalls.push(req.method);
        conn.respond(req.id, { echo: req.method });
      }
    });
    fakes.push(v1);
    const reconnectErr = await failure(pinnedClient.call("secrets.set", { name: "K2", value: "v2", ifAbsent: true }));
    expect(reconnectErr.code).toBe("missing_capability");
    expect(reconnectErr.details).toEqual({ capability: "secrets.if_absent.v1" });
    expect(downgradedCalls).toEqual([]);
    await pinnedClient.close();

    // 3. CallOptions.requireCapabilities on a shared client rejects without writing after a reconnect downgrade
    const sharedDir = await makeDataDir("daemon-client-tsb7-call");
    dirs.push(sharedDir);
    const sharedV2 = await startFakeDaemon({
      dataDir: sharedDir,
      capabilities: ["secrets.v1", "secrets.if_absent.v1"]
    });
    fakes.push(sharedV2);
    const sharedClient = await DaemonClient.connect({
      dataDir: sharedDir,
      identity: { kind: "trusted", name: "cli" },
      start: false,
      want: ["secrets.v1"]
    });
    clients.push(sharedClient);
    await sharedV2.stop();
    const sharedV1Calls: string[] = [];
    const sharedV1 = await startFakeDaemon({
      dataDir: sharedDir,
      capabilities: ["secrets.v1"],
      onRequest: (req, conn) => {
        sharedV1Calls.push(req.method);
        conn.respond(req.id, { echo: req.method });
      }
    });
    fakes.push(sharedV1);
    const guardedErr = await failure(
      sharedClient.call("secrets.set", { name: "K3", value: "v3", ifAbsent: true }, undefined, {
        requireCapabilities: ["secrets.if_absent.v1"]
      })
    );
    expect(guardedErr.code).toBe("missing_capability");
    expect(guardedErr.details).toEqual({ capability: "secrets.if_absent.v1" });
    expect(sharedV1Calls).toEqual([]);
    // Un-guarded reads still succeed on the older daemon
    expect((await sharedClient.call("secrets.get", { name: "K3" })).result).toEqual({ echo: "secrets.get" });
    await sharedClient.close();
  });

  it("W2-1: rejects an already-transmitted rows.write with offline (outcome_unknown) instead of missing_capability when reconnect downgrades", async () => {
    const dir = await makeDataDir("daemon-client-w2-1");
    dirs.push(dir);
    let dropped = false;
    let firstSawWrite = false;
    const v2 = await startFakeDaemon({
      dataDir: dir,
      capabilities: ["store.generic.v1", "rows.replace_refs.v1"],
      onRequest: (req, conn) => {
        if (req.method === "rows.write" && !dropped) {
          firstSawWrite = true;
          dropped = true;
          // Simulate daemon crashing/restarting AFTER receiving the rows.write frame but before replying.
          conn.socket.destroy();
          void v2.stop();
        }
      }
    });
    fakes.push(v2);

    const client = await DaemonClient.connect({
      dataDir: dir,
      identity: { kind: "trusted", name: "cli" },
      start: false
    });
    clients.push(client);

    const writePromise = client.call(
      "rows.write",
      { mutationId: "m-w2-1" },
      new TextEncoder().encode(JSON.stringify({ mutationId: "m-w2-1", ops: [{ patch: "script", id: "s1", set: { name: "A" } }] })),
      { requireCapabilities: ["store.generic.v1", "rows.replace_refs.v1"] }
    );

    await until(() => firstSawWrite, 3000);
    await sleep(30);

    // Replacement daemon lacks rows.replace_refs.v1.
    const downgradedCalls: string[] = [];
    const v1 = await startFakeDaemon({
      dataDir: dir,
      capabilities: ["store.generic.v1"],
      onRequest: (req, conn) => {
        downgradedCalls.push(req.method);
        conn.respond(req.id, { echo: req.method });
      }
    });
    fakes.push(v1);

    const err = await failure(writePromise);
    expect(err.code).toBe("offline");
    expect(err.details).toMatchObject({ subject: "outcome_unknown", capability: "rows.replace_refs.v1" });
    expect(downgradedCalls).toEqual([]);
  });

  it("W2-15: parses optional vectorDatabase from welcome and updates it across reconnects", async () => {
    const dir = await makeDataDir("daemon-client-w2-15");
    dirs.push(dir);
    const first = await startFakeDaemon({
      dataDir: dir,
      capabilities: ["sql.v1", "sql.vectors.v1"],
      welcome: { vectorDatabase: "/tmp/canonical/vectorstore.db" }
    });
    fakes.push(first);

    const client = await DaemonClient.connect({
      dataDir: dir,
      identity: { kind: "trusted", name: "cli" },
      start: false
    });
    clients.push(client);
    expect(client.vectorDatabase).toBe("/tmp/canonical/vectorstore.db");
    expect(client.welcome.vectorDatabase).toBe("/tmp/canonical/vectorstore.db");
    expect(client.instance).toMatch(/^[0-9a-f]{32}$/);

    await first.stop();
    const second = await startFakeDaemon({
      dataDir: dir,
      capabilities: ["sql.v1"]
    });
    fakes.push(second);
    await client.call("rows.get", { kind: "workflow", id: "w1" });
    expect(client.vectorDatabase).toBeUndefined();
  });

  it("W2-15: assertWelcome on CallOptions rejects queued/retried calls on reconnect mismatch without writing on the wire", async () => {
    const dir = await makeDataDir("daemon-client-w2-15-assert");
    dirs.push(dir);
    let dropped = false;
    let firstSawQuery = false;
    const first = await startFakeDaemon({
      dataDir: dir,
      capabilities: ["sql.v1", "sql.vectors.v1"],
      welcome: { vectorDatabase: "/tmp/expected/vectorstore.db" },
      onRequest: (req, conn) => {
        if (req.method === "sql.query" && !dropped) {
          firstSawQuery = true;
          dropped = true;
          conn.socket.destroy();
          void first.stop();
        }
      }
    });
    fakes.push(first);

    const client = await DaemonClient.connect({
      dataDir: dir,
      identity: { kind: "trusted", name: "cli" },
      start: false
    });
    clients.push(client);

    const queryPromise = client.sqlQuery("SELECT 1", undefined, {
      database: "vectors",
      assertWelcome: (welcome) => {
        if (welcome.vectorDatabase !== "/tmp/expected/vectorstore.db") {
          throw new Error(`vector DB mismatch: ${String(welcome.vectorDatabase)}`);
        }
      }
    });

    await until(() => firstSawQuery, 3000);
    await sleep(30);

    const secondCalls: string[] = [];
    const second = await startFakeDaemon({
      dataDir: dir,
      capabilities: ["sql.v1", "sql.vectors.v1"],
      welcome: { vectorDatabase: "/tmp/other/vectorstore.db" },
      onRequest: (req, conn) => {
        secondCalls.push(req.method);
        conn.respond(req.id, { columns: ["1"], rows: [[1]] });
      }
    });
    fakes.push(second);

    const err = await failure(queryPromise);
    expect(err.code).toBe("offline");
    expect(err.message).toContain("vector DB mismatch");
    expect(secondCalls).toEqual([]);
  });

  it("threads assertWelcome onto tx.query, tx.exec, tx.savepoint, sqlTxCommit, and sqlTxRollback in withSqlTransaction", async () => {
    const dir = await makeDataDir("daemon-client-tx-assert-welcome");
    dirs.push(dir);
    const seenMethods: string[] = [];
    const daemon = await startFakeDaemon({
      dataDir: dir,
      capabilities: ["sql.v1", "sql.vectors.v1"],
      welcome: { vectorDatabase: "/tmp/expected/vectorstore.db" },
      onRequest: (req, conn) => {
        seenMethods.push(req.method);
        if (req.method === "sql.tx.begin") {
          conn.respond(req.id, { txId: "tx-1", idleTimeoutMs: 5000, maxDurationMs: 30000 });
        } else if (req.method === "sql.query") {
          conn.respond(req.id, { columns: ["1"], rows: [[1]] });
        } else if (req.method === "sql.exec") {
          conn.respond(req.id, { changes: 1, lastInsertRowid: 1 });
        } else {
          conn.respond(req.id, {});
        }
      }
    });
    fakes.push(daemon);

    const client = await DaemonClient.connect({
      dataDir: dir,
      identity: { kind: "trusted", name: "cli" },
      start: false
    });
    clients.push(client);

    let checks = 0;
    let failOnCommit = false;
    const assertWelcome = (welcome: { vectorDatabase?: string }) => {
      checks += 1;
      if (welcome.vectorDatabase !== "/tmp/expected/vectorstore.db") {
        throw new Error("unexpected vectorDatabase");
      }
      if (failOnCommit) {
        throw new Error("welcome changed before commit");
      }
    };

    const commitErr = await failure(
      client.withSqlTransaction(
        async (tx) => {
          await tx.query("SELECT 1");
          await tx.savepoint("create", "sp1");
          await tx.exec("INSERT INTO t VALUES (1)");
          await tx.savepoint("release", "sp1");
          failOnCommit = true;
        },
        { database: "vectors", assertWelcome }
      )
    );
    expect(commitErr.code).toBe("offline");
    expect(commitErr.message).toContain("welcome changed before commit");
    // begin + query + savepoint(create) + exec + savepoint(release) all ran;
    // commit and the fallback rollback were both blocked by assertWelcome before hitting the wire.
    expect(seenMethods).toEqual(["sql.tx.begin", "sql.query", "sql.tx.savepoint", "sql.exec", "sql.tx.savepoint"]);
    expect(checks).toBe(7);

    seenMethods.length = 0;
    checks = 0;
    failOnCommit = false;
    await expect(
      client.withSqlTransaction(
        async (tx) => {
          await tx.query("SELECT 1");
          failOnCommit = true;
          throw new Error("body failed");
        },
        { database: "vectors", assertWelcome }
      )
    ).rejects.toThrow("body failed");
    // Rollback was also blocked by assertWelcome so sql.tx.rollback never hit the wire.
    expect(seenMethods).toEqual(["sql.tx.begin", "sql.query"]);
    expect(checks).toBe(3);
  });
});

describe("DaemonClient start on demand", () => {
  async function fakeBinary(script: string): Promise<{ dataDir: string; binary: string }> {
    const dataDir = await makeDataDir("daemon-client-launch");
    dirs.push(dataDir);
    const binary = join(dataDir, "fake-daemon.sh");
    await writeFile(binary, `#!/bin/sh\n${script}\n`);
    await chmod(binary, 0o755);
    const migrateExe = process.platform === "win32" ? "nodetool-migrate.exe" : "nodetool-migrate";
    await mkdir(join(dataDir, "modules"), { recursive: true });
    await writeFile(join(dataDir, "modules", "descriptors.json"), "{}");
    await writeFile(join(dataDir, "modules", "migrate.bin"), "");
    await writeFile(join(dataDir, migrateExe), "#!/bin/sh\nexit 0\n");
    if (process.platform !== "win32") {
      await chmod(join(dataDir, migrateExe), 0o755);
    }
    return { dataDir: join(dataDir, "data"), binary };
  }

  it.each([
    ["busy", `{"result":"busy","holder":"nodetool-timeline","pid":42}`, "writer_locked", { holder: "nodetool-timeline", pid: 42 }],
    ["server_owns", `{"result":"server_owns","baseUrl":"http://127.0.0.1:7777"}`, "server_owns", { baseUrl: "http://127.0.0.1:7777" }],
    ["other_database", `{"result":"other_database","database":"/d/x.sqlite3"}`, "other_database", { database: "/d/x.sqlite3" }],
    ["schema_too_new", `{"result":"schema_too_new","database":"20991231_000001","daemon":"20261211_000001"}`, "schema_too_new", { database: "20991231_000001", daemon: "20261211_000001" }],
    ["migration_failed", `{"result":"migration_failed","message":"disk full"}`, "migration_failed", { message: "disk full" }]
  ])("reports the launch result %s", async (_name, line, code, details) => {
    const { dataDir, binary } = await fakeBinary(`[ "$1" = serve ] && [ "$4" = --status ] || exit 2\nprintf '%s\\n' '${line}' >&3`);
    const error = await failure(DaemonClient.connect({ dataDir, identity: { kind: "trusted", name: "sidecar" }, daemonPath: binary }));
    expect(error.code).toBe(code);
    expect(error.details).toEqual(details);
    if (code === "schema_too_new") {
      expect(error.message).toContain(`(daemon: ${binary})`);
    }
  });

  it("gives up with start_failed after five launches that report nothing", async () => {
    const { dataDir, binary } = await fakeBinary(`echo "$$" >> "$(dirname "$0")/launches"`);
    const error = await failure(DaemonClient.connect({ dataDir, identity: { kind: "trusted", name: "sidecar" }, daemonPath: binary }));
    expect(error.code).toBe("start_failed");
    const { readFile } = await import("node:fs/promises");
    expect((await readFile(join(dataDir, "..", "launches"), "utf8")).trim().split("\n")).toHaveLength(5);
  });

  it("keeps the start deadline on a monotonic clock when the wall clock jumps", async () => {
    const { dataDir, binary } = await fakeBinary(`echo "$$" >> "$(dirname "$0")/launches"`);
    const wall = Date.now.bind(Date);
    let jumps = 0;
    // Each reading of the wall clock is one hour later than the one before.
    const spy = vi.spyOn(Date, "now").mockImplementation(() => wall() + 3_600_000 * jumps++);
    try {
      const error = await failure(DaemonClient.connect({ dataDir, identity: { kind: "trusted", name: "sidecar" }, daemonPath: binary }));
      expect(error.code).toBe("start_failed");
    } finally {
      spy.mockRestore();
    }
    expect(lineCount(join(dataDir, "..", "launches"))).toBe(5);
  });

  it("starts no daemon after close() while a reconnect runs", async () => {
    const { binary } = await fakeBinary(`echo "$$" >> "$(dirname "$0")/launches"\nsleep 0.2`);
    const launches = join(dirname(binary), "launches");
    // The fake goes away at the first request, so the client's reconnect finds no daemon and starts one.
    const daemon: FakeDaemon = await startFakeDaemon({ onRequest: () => void daemon.close() });
    const client = await DaemonClient.connect({ dataDir: daemon.dataDir, identity: { kind: "trusted", name: "sidecar" }, daemonPath: binary });
    clients.push(client);
    const read = client.call("rows.get", { kind: "workflow", id: "x" });
    await until(() => lineCount(launches) >= 1, 5000);
    await client.close();
    expect((await failure(read)).code).toBe("closed");
    const atClose = lineCount(launches);
    await sleep(1500);
    expect(lineCount(launches)).toBe(atClose);
  });

  it("answers daemon_not_found for a binary that does not exist", async () => {
    const dataDir = await makeDataDir("daemon-client-missing");
    dirs.push(dataDir);
    const error = await failure(
      DaemonClient.connect({ dataDir, identity: { kind: "trusted", name: "sidecar" }, daemonPath: join(dataDir, "no-such-daemon") })
    );
    expect(error.code).toBe("daemon_not_found");
  });

  it("T13: rejects an incompatible v1 handshake before any request is sent", async () => {
    const requests: string[] = [];
    const daemon = await startFakeDaemon({
      goodbye: {
        code: "incompatible",
        message: "daemon supports protocol 1..1, client requested 2..2",
        retryable: false
      },
      onRequest: (req) => {
        requests.push(req.method);
      }
    });
    try {
      const error = await failure(
        DaemonClient.connect({
          dataDir: daemon.dataDir,
          identity: { kind: "trusted", name: "sidecar" },
          start: false
        })
      );
      expect(error.code).toBe("incompatible");
      expect(requests).toEqual([]);
      expect(daemon.frames()).toEqual([]);
    } finally {
      await daemon.stop();
    }

    // A misbehaving v1 daemon answering welcome { protocol: 1 } is also rejected before any request.
    const staleWelcomeDaemon = await startFakeDaemon({
      welcome: { protocol: 1 },
      onRequest: (req) => {
        requests.push(req.method);
      }
    });
    try {
      const protoError = await failure(
        DaemonClient.connect({
          dataDir: staleWelcomeDaemon.dataDir,
          identity: { kind: "trusted", name: "sidecar" },
          start: false
        })
      );
      expect(protoError.code).toBe("protocol");
      expect(protoError.message).toMatch(/wire version 1/);
      expect(requests).toEqual([]);
      expect(staleWelcomeDaemon.frames()).toEqual([]);
    } finally {
      await staleWelcomeDaemon.stop();
    }
  });

  it("T13-1: retires an incompatible v1 or older compatible daemon via section 6.5 upgrade handoff and connects to the replacement", async () => {
    // 1. Incompatible v1 daemon receives `retire { reason: "upgrade", successorVersion }`, closes on drain,
    //    and discovery connects to the newly started v2 replacement daemon.
    const retireHeaders: Record<string, unknown>[] = [];
    let replacement: FakeDaemon | null = null;
    const oldV1 = await startFakeDaemon({
      goodbye: {
        code: "incompatible",
        message: "no common protocol version",
        retryable: false,
        data: { daemon: { min: 1, max: 1 }, daemonVersion: "0.1.0" }
      },
      onRetire: (header, conn) => {
        retireHeaders.push(header);
        void oldV1.stop().then(async () => {
          replacement = await startFakeDaemon({
            dataDir: oldV1.dataDir,
            welcome: { daemon: { version: "0.2.0", pid: process.pid, instanceId: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" } }
          });
          conn.socket.end();
        });
      }
    });
    const { binary } = await fakeBinary('echo \'{"result":"serving"}\' >&3');
    try {
      const upgraded = await DaemonClient.connect({
        dataDir: oldV1.dataDir,
        identity: { kind: "trusted", name: "sidecar" },
        daemonPath: binary,
        daemonVersion: "0.2.0"
      });
      clients.push(upgraded);
      expect(retireHeaders).toEqual([{ reason: "upgrade", successorVersion: "0.2.0" }]);
      expect(upgraded.welcome.daemon.version).toBe("0.2.0");
      expect(upgraded.welcome.daemon.instanceId).toBe("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");
    } finally {
      await oldV1.stop();
      if (replacement) await (replacement as FakeDaemon).close();
    }

    // 2. Running daemon is already newer than successorVersion (or omits daemonVersion):
    //    F17/SOL-13 requires a known strictly older daemonVersion before retiring, so zero
    //    `retire` frames are sent and connect rejects with `incompatible` cleanly.
    const newerRetires: Record<string, unknown>[] = [];
    const newerDaemon = await startFakeDaemon({
      goodbye: {
        code: "incompatible",
        message: "no common protocol version",
        retryable: false,
        data: { daemon: { min: 3, max: 3 }, daemonVersion: "0.3.0" }
      },
      onRetire: (header, conn) => {
        newerRetires.push(header);
        conn.reply(
          { code: "incompatible", message: "successorVersion 0.2.0 is not newer than daemon 0.3.0", retryable: false },
          undefined,
          FrameType.goodbye
        );
        conn.socket.end();
      }
    });
    try {
      const error = await failure(
        DaemonClient.connect({
          dataDir: newerDaemon.dataDir,
          identity: { kind: "trusted", name: "sidecar" },
          daemonPath: binary,
          daemonVersion: "0.2.0"
        })
      );
      expect(error.code).toBe("incompatible");
      expect(newerRetires).toHaveLength(0);
    } finally {
      await newerDaemon.close();
    }

    // 3. Compatible older daemon (0.2.0) is retired by a newer client (0.2.2), then replaced cleanly.
    const compatRetires: Record<string, unknown>[] = [];
    let compatReplacement: FakeDaemon | null = null;
    const oldCompat = await startFakeDaemon({
      welcome: { daemon: { version: "0.2.0", pid: process.pid, instanceId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" } },
      onRetire: (header, conn) => {
        compatRetires.push(header);
        void oldCompat.stop().then(async () => {
          compatReplacement = await startFakeDaemon({
            dataDir: oldCompat.dataDir,
            welcome: { daemon: { version: "0.2.2", pid: process.pid, instanceId: "cccccccccccccccccccccccccccccccc" } }
          });
          conn.socket.end();
        });
      }
    });
    try {
      const upgraded = await DaemonClient.connect({
        dataDir: oldCompat.dataDir,
        identity: { kind: "trusted", name: "sidecar" },
        daemonPath: binary
      });
      clients.push(upgraded);
      expect(compatRetires).toEqual([{ reason: "upgrade", successorVersion: "0.2.2" }]);
      expect(upgraded.welcome.daemon.version).toBe("0.2.2");
      expect(upgraded.welcome.daemon.instanceId).toBe("cccccccccccccccccccccccccccccccc");
    } finally {
      await oldCompat.stop();
      if (compatReplacement) await (compatReplacement as FakeDaemon).close();
    }
  }, 30_000);

  it("T13P2-1: routes lost_race winners through the retirement loop and enforces the 2-attempt retirement cap", async () => {
    // 1. Launch loses race to an older compatible daemon (0.1.0); lost_race retires it and connects to 0.2.0.
    const dataDir1 = await makeDataDir();
    dirs.push(dataDir1);
    const launched1 = join(dataDir1, "launched-1");
    const ready1 = join(dataDir1, "ready-1");
    const countFile1 = join(dataDir1, "launch-count-1");
    const { binary: bin1 } = await fakeBinary(
      `n=0; [ -f "${countFile1}" ] && n=$(cat "${countFile1}"); n=$((n+1)); echo "$n" > "${countFile1}"; ` +
        `if [ "$n" = "1" ]; then touch "${launched1}"; while [ ! -f "${ready1}" ]; do sleep 0.01; done; ` +
        `echo '{"result":"lost_race","instanceId":"11111111111111111111111111111111"}' >&3; else echo '{"result":"serving"}' >&3; fi`
    );

    const retired1: Record<string, unknown>[] = [];
    let olderWinner: FakeDaemon | null = null;
    let upgradedReplacement: FakeDaemon | null = null;
    const starter1 = (async () => {
      await until(() => existsSync(launched1), 3000);
      olderWinner = await startFakeDaemon({
        dataDir: dataDir1,
        welcome: { daemon: { version: "0.1.0", pid: process.pid, instanceId: "11111111111111111111111111111111" } },
        onRetire: (header, conn) => {
          retired1.push(header);
          void olderWinner!.stop().then(async () => {
            upgradedReplacement = await startFakeDaemon({
              dataDir: dataDir1,
              welcome: { daemon: { version: "0.2.0", pid: process.pid, instanceId: "22222222222222222222222222222222" } }
            });
            conn.socket.end();
          });
        }
      });
      await writeFile(ready1, "ok");
    })();

    try {
      const client = await DaemonClient.connect({
        dataDir: dataDir1,
        identity: { kind: "trusted", name: "sidecar" },
        daemonPath: bin1,
        daemonVersion: "0.2.0"
      });
      clients.push(client);
      await starter1;
      expect(retired1).toEqual([{ reason: "upgrade", successorVersion: "0.2.0" }]);
      expect(client.welcome.daemon.version).toBe("0.2.0");
      expect(client.welcome.daemon.instanceId).toBe("22222222222222222222222222222222");
    } finally {
      if (olderWinner) await (olderWinner as FakeDaemon).close();
      if (upgradedReplacement) await (upgradedReplacement as FakeDaemon).close();
    }

    // 2. Repeated lost_race to incompatible v1 winners retires at most MAX_RETIRE_ATTEMPTS (2) times, then fails with incompatible.
    const dataDir2 = await makeDataDir();
    dirs.push(dataDir2);
    const launched2 = join(dataDir2, "launched-2");
    const ready2 = join(dataDir2, "ready-2");
    const { binary: bin2 } = await fakeBinary(
      `touch "${launched2}"; while [ ! -f "${ready2}" ]; do sleep 0.01; done; ` +
        `echo '{"result":"lost_race","instanceId":"33333333333333333333333333333333"}' >&3`
    );

    const retired2: Record<string, unknown>[] = [];
    let activeV1: FakeDaemon | null = null;
    const spawnIncompat = async (): Promise<FakeDaemon> => {
      const d = await startFakeDaemon({
        dataDir: dataDir2,
        goodbye: {
          code: "incompatible",
          message: "no common protocol version",
          retryable: false,
          data: { daemon: { min: 1, max: 1 }, daemonVersion: "0.1.0" }
        },
        onRetire: (header, conn) => {
          retired2.push(header);
          void d.stop().then(async () => {
            // Another incompatible v1 immediately takes over to verify the 2-attempt cap.
            activeV1 = await spawnIncompat();
            conn.socket.end();
          });
        }
      });
      return d;
    };
    const starter2 = (async () => {
      await until(() => existsSync(launched2), 3000);
      activeV1 = await spawnIncompat();
      await writeFile(ready2, "ok");
    })();

    try {
      const err = await failure(
        DaemonClient.connect({
          dataDir: dataDir2,
          identity: { kind: "trusted", name: "sidecar" },
          daemonPath: bin2,
          daemonVersion: "0.2.0"
        })
      );
      await starter2;
      expect(err.code).toBe("incompatible");
      expect(retired2).toHaveLength(2);
    } finally {
      if (activeV1) await (activeV1 as FakeDaemon).close();
    }
  });

  it("advertises DaemonCapability.assetsUnified and classifies new unified asset RPCs", async () => {
    expect(DaemonCapability.assetsUnified).toBe("assets.unified.v1");
    expect("assetsText" in DaemonCapability).toBe(false);

    // All new unified asset write RPCs (plus assets.replaceBytes) must NOT retry on disconnect
    // (reject with offline/outcome_unknown), and copy/move/collect/rescan/replaceBytes RPCs use
    // the 60s save deadline instead of the 30s request deadline (CPP-28).
    for (const method of ["assets.createExternal", "assets.replaceBytes", "assets.copyToProject", "assets.moveToProject", "assets.collectLinked", "assets.rescan"]) {
      let dropped = false;
      const daemon = await fake({
        capabilities: [DaemonCapability.rowsRead, DaemonCapability.assetsUnified],
        onRequest: (request, connection) => {
          if (!dropped) {
            dropped = true;
            connection.socket.destroy();
            return;
          }
          connection.respond(request.id, { ok: true });
        }
      });
      const client = await connect(daemon, { want: [DaemonCapability.assetsUnified] });
      expect(client.capabilities.has(DaemonCapability.assetsUnified)).toBe(true);
      const err = await failure(client.call(method, { projectId: "p1" }));
      expect(err.code).toBe("offline");
      expect(err.details).toEqual({ subject: "outcome_unknown" });
      expect(daemon.frames().filter((f) => f.type === FrameType.request && f.header.method === method)).toHaveLength(1);
    }

    // Verify 60s deadline on assets.replaceBytes, assets.copyToProject, assets.moveToProject, assets.collectLinked (vs 30s on assets.createExternal).
    vi.useFakeTimers();
    try {
      const daemon = await fake({
        capabilities: [DaemonCapability.rowsRead, DaemonCapability.assetsUnified],
        onRequest: () => undefined
      });
      const client = await connect(daemon, { want: [DaemonCapability.assetsUnified] });
      const calls = [
        { method: "assets.createExternal", expectedMs: 30_000 },
        { method: "assets.replaceBytes", expectedMs: 60_000 },
        { method: "assets.copyToProject", expectedMs: 60_000 },
        { method: "assets.moveToProject", expectedMs: 60_000 },
        { method: "assets.collectLinked", expectedMs: 60_000 }
      ];
      const settled = new Map<string, string>();
      const promises = calls.map(({ method }) =>
        client
          .call(method, { projectId: "p1" })
          .then(() => settled.set(method, "ok"))
          .catch((error: DaemonError) => settled.set(method, error.code))
      );

      await vi.advanceTimersByTimeAsync(30_001);
      expect(settled.get("assets.createExternal")).toBe("timeout");
      expect(settled.has("assets.replaceBytes")).toBe(false);
      expect(settled.has("assets.copyToProject")).toBe(false);
      expect(settled.has("assets.moveToProject")).toBe(false);
      expect(settled.has("assets.collectLinked")).toBe(false);

      await vi.advanceTimersByTimeAsync(30_000);
      await Promise.all(promises);
      expect(settled.get("assets.replaceBytes")).toBe("timeout");
      expect(settled.get("assets.copyToProject")).toBe("timeout");
      expect(settled.get("assets.moveToProject")).toBe("timeout");
      expect(settled.get("assets.collectLinked")).toBe("timeout");
    } finally {
      vi.useRealTimers();
    }
  });

  it("TS-21: retires an older daemon lacking a requested capability via section 6.5 handoff, and fails cleanly when un-upgradeable", async () => {
    const { binary } = await fakeBinary('echo \'{"result":"serving"}\' >&3');

    // 1. Older daemon refuses hello with unsupported { capability: assets.unified.v1 } ->
    //    client sends retire { reason: "upgrade", successorVersion: "0.2.2" } and connects to upgraded replacement.
    const retireHeaders: Record<string, unknown>[] = [];
    let replacement: FakeDaemon | null = null;
    const oldMissingCap = await startFakeDaemon({
      goodbye: {
        code: "unsupported",
        message: "this daemon lacks assets.unified.v1",
        retryable: false,
        data: { capability: DaemonCapability.assetsUnified }
      },
      onRetire: (header, conn) => {
        retireHeaders.push(header);
        void oldMissingCap.stop().then(async () => {
          replacement = await startFakeDaemon({
            dataDir: oldMissingCap.dataDir,
            capabilities: [DaemonCapability.rowsRead, DaemonCapability.assetsUnified],
            welcome: { daemon: { version: "0.2.2", pid: process.pid, instanceId: "dddddddddddddddddddddddddddddddd" } }
          });
          conn.socket.end();
        });
      }
    });
    try {
      const upgraded = await DaemonClient.connect({
        dataDir: oldMissingCap.dataDir,
        identity: { kind: "trusted", name: "sidecar" },
        want: [DaemonCapability.assetsUnified],
        daemonPath: binary
      });
      clients.push(upgraded);
      expect(retireHeaders).toEqual([{ reason: "upgrade", successorVersion: "0.2.2" }]);
      expect(upgraded.capabilities.has(DaemonCapability.assetsUnified)).toBe(true);
      expect(upgraded.welcome.daemon.version).toBe("0.2.2");
    } finally {
      await oldMissingCap.stop();
      if (replacement) await (replacement as FakeDaemon).close();
    }

    // 2. Running daemon already rejects retire (e.g. same/newer version lacking capability) ->
    //    fails cleanly with missing_capability (preserving original capability error, not incompatible).
    const refusedRetires: Record<string, unknown>[] = [];
    const unupgradeable = await startFakeDaemon({
      goodbye: {
        code: "unsupported",
        message: "this daemon lacks assets.unified.v1",
        retryable: false,
        data: { capability: DaemonCapability.assetsUnified }
      },
      onRetire: (header, conn) => {
        refusedRetires.push(header);
        conn.reply(
          { code: "incompatible", message: "successorVersion 0.2.2 is not newer than daemon 0.2.2", retryable: false },
          undefined,
          FrameType.goodbye
        );
        conn.socket.end();
      }
    });
    try {
      const err = await failure(
        DaemonClient.connect({
          dataDir: unupgradeable.dataDir,
          identity: { kind: "trusted", name: "sidecar" },
          want: [DaemonCapability.assetsUnified],
          daemonPath: binary
        })
      );
      expect(err.code).toBe("missing_capability");
      expect(err.details).toEqual({ capability: DaemonCapability.assetsUnified });
      expect(refusedRetires).toHaveLength(1);
    } finally {
      await unupgradeable.close();
    }

    // 3. Installed binary itself launches a daemon that still lacks the capability ->
    //    fails cleanly with missing_capability after one retire + one launch without looping.
    const selfRetires: Record<string, unknown>[] = [];
    let staleReplacement: FakeDaemon | null = null;
    const oldToStale = await startFakeDaemon({
      goodbye: {
        code: "unsupported",
        message: "this daemon lacks assets.unified.v1",
        retryable: false,
        data: { capability: DaemonCapability.assetsUnified }
      },
      onRetire: (header, conn) => {
        selfRetires.push(header);
        void oldToStale.stop().then(() => {
          conn.socket.end();
        });
      }
    });
    const staleLaunched = join(oldToStale.dataDir, "stale-launched");
    const staleReady = join(oldToStale.dataDir, "stale-ready");
    const { binary: staleBinary } = await fakeBinary(
      `touch "${staleLaunched}"; while [ ! -f "${staleReady}" ]; do sleep 0.01; done; echo '{"result":"serving"}' >&3`
    );
    const spawnStale = (async () => {
      await until(() => existsSync(staleLaunched), 5000);
      staleReplacement = await startFakeDaemon({
        dataDir: oldToStale.dataDir,
        goodbye: {
          code: "unsupported",
          message: "this daemon lacks assets.unified.v1",
          retryable: false,
          data: { capability: DaemonCapability.assetsUnified }
        },
        onRetire: (h, c) => {
          selfRetires.push(h);
          c.socket.end();
        }
      });
      await writeFile(staleReady, "ok");
    })();
    try {
      const err = await failure(
        DaemonClient.connect({
          dataDir: oldToStale.dataDir,
          identity: { kind: "trusted", name: "sidecar" },
          want: [DaemonCapability.assetsUnified],
          daemonPath: staleBinary
        })
      );
      await spawnStale;
      expect(err.code).toBe("missing_capability");
      expect(err.details).toEqual({ capability: DaemonCapability.assetsUnified });
      expect(selfRetires).toHaveLength(1);
    } finally {
      await oldToStale.stop();
      if (staleReplacement) await (staleReplacement as FakeDaemon).close();
    }

    // 4. start: false never sends retire and fails immediately with missing_capability.
    const noStartRetires: Record<string, unknown>[] = [];
    const noStartDaemon = await startFakeDaemon({
      goodbye: {
        code: "unsupported",
        message: "this daemon lacks assets.unified.v1",
        retryable: false,
        data: { capability: DaemonCapability.assetsUnified }
      },
      onRetire: (h, c) => {
        noStartRetires.push(h);
        c.socket.end();
      }
    });
    try {
      const err = await failure(
        DaemonClient.connect({
          dataDir: noStartDaemon.dataDir,
          identity: { kind: "trusted", name: "sidecar" },
          want: [DaemonCapability.assetsUnified],
          start: false,
          daemonPath: binary
        })
      );
      expect(err.code).toBe("missing_capability");
      expect(noStartRetires).toHaveLength(0);
    } finally {
      await noStartDaemon.close();
    }
  }, 30_000);
});
