import { readFileSync } from "node:fs";
import { chmod, rm, writeFile } from "node:fs/promises";
import type { Socket } from "node:net";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { afterEach, describe, expect, it, vi } from "vitest";

import { DaemonClient, DaemonError, type ConnectOptions, type Priority } from "../src/index.js";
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
    const daemon = await fake({ welcome: { protocol: 2 } });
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
});

describe("DaemonClient start on demand", () => {
  async function fakeBinary(script: string): Promise<{ dataDir: string; binary: string }> {
    const dataDir = await makeDataDir("daemon-client-launch");
    dirs.push(dataDir);
    const binary = join(dataDir, "fake-daemon.sh");
    await writeFile(binary, `#!/bin/sh\n${script}\n`);
    await chmod(binary, 0o755);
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
});
