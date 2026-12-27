// The process interface of contract D with a fake daemon: the token rule,
// the health answers, set_mode, an unknown command, lookup_generations,
// SIGTERM and the end of stdin.
import { EventEmitter } from "node:events";
import { createConnection } from "node:net";
import { PassThrough } from "node:stream";

import { pack, unpack } from "msgpackr";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket, type RawData } from "ws";

import type { GenerationRecord } from "@nodetool-ai/runtime";

import { startSidecar, type Sidecar } from "../src/composition.js";
import { MIN_TOKEN_LENGTH, readConfig } from "../src/config.js";
import { NEEDS_SERVER_MESSAGE } from "../src/commands.js";
import { DaemonLink, type DaemonLinkClient } from "../src/daemon-link.js";
import { hasToken } from "../src/host.js";
import { main, STOP_DEADLINE_MS, type ProcessLike } from "../src/main.js";
import { Redactor, REDACTED } from "../src/redact.js";
import { FakeDaemon, fakeStore, freePort, healthStatus, TOKEN, waitFor } from "./fake-daemon.js";

const running: Sidecar[] = [];
const sockets: WebSocket[] = [];

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.terminate();
  await Promise.all(running.splice(0).map((sidecar) => sidecar.stop()));
});

const FAST_LINK = { probeIntervalMs: 20, probeTimeoutMs: 20, retryMs: 20, giveUpAfterMs: 60_000 };

async function start(
  options: { daemon?: FakeDaemon; connect?: () => Promise<FakeDaemon>; rows?: GenerationRecord[]; exit?: (status: number) => void; giveUpAfterMs?: number } = {}
): Promise<{ sidecar: Sidecar; daemon: FakeDaemon }> {
  const daemon = options.daemon ?? new FakeDaemon();
  const sidecar = await startSidecar({
    config: { dataDir: "/tmp/data", port: await freePort(), token: TOKEN },
    connectDaemon: options.connect ?? (async () => daemon),
    storeOf: () => fakeStore(options.rows),
    exit: options.exit ?? (() => undefined),
    link: { ...FAST_LINK, ...(options.giveUpAfterMs !== undefined && { giveUpAfterMs: options.giveUpAfterMs }) },
    recoveryIntervalMs: 60_000
  });
  running.push(sidecar);
  return { sidecar, daemon };
}

/** A WebSocket client of `/ws` that collects every frame it receives. */
class Client {
  readonly frames: Array<{ binary: boolean; value: Record<string, unknown> }> = [];

  private constructor(readonly socket: WebSocket) {
    socket.on("message", (raw: RawData, isBinary: boolean) => {
      const bytes = Buffer.isBuffer(raw) ? raw : Buffer.from(raw as ArrayBuffer);
      const value = (isBinary ? unpack(bytes) : JSON.parse(bytes.toString("utf8"))) as Record<string, unknown>;
      this.frames.push({ binary: isBinary, value });
    });
  }

  static open(port: number, headers: Record<string, string>): Promise<Client> {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers });
    sockets.push(socket);
    return new Promise((resolve, reject) => {
      socket.once("open", () => resolve(new Client(socket)));
      socket.once("unexpected-response", (_request, response) => reject(new Error(`HTTP ${response.statusCode}`)));
      socket.once("error", reject);
    });
  }

  sendBinary(value: unknown): void {
    this.socket.send(pack(value));
  }

  sendText(value: unknown): void {
    this.socket.send(JSON.stringify(value));
  }

  async next(match: (value: Record<string, unknown>) => boolean): Promise<{ binary: boolean; value: Record<string, unknown> }> {
    let found: { binary: boolean; value: Record<string, unknown> } | undefined;
    await waitFor(() => {
      found = this.frames.find((frame) => match(frame.value));
      return found !== undefined;
    });
    // SAFETY: waitFor resolves only once `found` is set.
    return found as { binary: boolean; value: Record<string, unknown> };
  }
}

const bearer = { Authorization: `Bearer ${TOKEN}` };

function fakeProcess(
  argv: string[],
  env: Record<string, string>,
  stdin?: PassThrough
): ProcessLike & { exits: number[]; emit(signal: string): void } {
  const events = new EventEmitter();
  const exits: number[] = [];
  return {
    argv,
    env,
    exits,
    ...(stdin && { stdin: () => stdin }),
    on: (signal, handler) => events.on(signal, handler),
    exit: (status) => {
      exits.push(status);
    },
    emit: (signal) => {
      events.emit(signal);
    }
  };
}

describe("the token rule", () => {
  it("refuses a missing or short token and accepts one of 32 characters", () => {
    const argv = ["--data-dir", "/tmp/data"];
    expect(readConfig(argv, { PORT: "4000" }).ok).toBe(false);
    expect(readConfig(argv, { PORT: "4000", NODETOOL_SIDECAR_TOKEN: "x".repeat(MIN_TOKEN_LENGTH - 1) }).ok).toBe(false);
    expect(readConfig(argv, { PORT: "4000", NODETOOL_SIDECAR_TOKEN: "x".repeat(MIN_TOKEN_LENGTH) })).toEqual({
      ok: true,
      config: { dataDir: "/tmp/data", port: 4000, token: "x".repeat(MIN_TOKEN_LENGTH) }
    });
    expect(readConfig(["--data-dir", "relative"], { PORT: "4000", NODETOOL_SIDECAR_TOKEN: TOKEN }).ok).toBe(false);
    expect(readConfig(argv, { PORT: "port", NODETOOL_SIDECAR_TOKEN: TOKEN }).ok).toBe(false);
  });

  it("reads --exit-on-stdin-close", () => {
    const env = { PORT: "4000", NODETOOL_SIDECAR_TOKEN: TOKEN };
    expect(readConfig(["--data-dir", "/tmp/data", "--exit-on-stdin-close"], env)).toEqual({
      ok: true,
      config: { dataDir: "/tmp/data", port: 4000, token: TOKEN, exitOnStdinClose: true }
    });
  });

  it("exits with status 2 before it listens when the token is too short", async () => {
    const port = await freePort();
    const proc = fakeProcess(["--data-dir", "/tmp/data"], { PORT: String(port), NODETOOL_SIDECAR_TOKEN: "short" });
    expect(await main(proc, { connectDaemon: async () => new FakeDaemon() })).toBeNull();
    expect(proc.exits).toEqual([2]);
    await expect(healthStatus(port)).rejects.toThrow();
  });

  it("accepts a test fal origin only as an http origin on a loopback address", () => {
    const argv = ["--data-dir", "/tmp/data"];
    const env = { PORT: "4000", NODETOOL_SIDECAR_TOKEN: TOKEN };
    const falOrigin = (value: string) => {
      const parsed = readConfig(argv, { ...env, NODETOOL_SIDECAR_FAL_ORIGIN: value });
      return parsed.ok ? (parsed.config.falOrigin ?? null) : "refused";
    };
    expect(falOrigin("http://127.0.0.1:8123")).toBe("http://127.0.0.1:8123");
    expect(falOrigin("http://127.0.0.1:8123/")).toBe("http://127.0.0.1:8123");
    expect(falOrigin("http://[::1]:8123")).toBe("http://[::1]:8123");
    expect(falOrigin("")).toBeNull();
    for (const value of [
      "https://127.0.0.1:8123",
      "http://localhost:8123",
      "http://10.0.0.1:8123",
      "http://queue.fal.run",
      "http://127.0.0.1:8123/queue",
      "http://user@127.0.0.1:8123",
      "http://0x7f.0.0.1:8123",
      "127.0.0.1:8123"
    ]) {
      expect(falOrigin(value)).toBe("refused");
    }
  });

  it("exits with status 2 before it listens when the fal origin is not on loopback", async () => {
    const port = await freePort();
    const proc = fakeProcess(["--data-dir", "/tmp/data"], {
      PORT: String(port),
      NODETOOL_SIDECAR_TOKEN: TOKEN,
      NODETOOL_SIDECAR_FAL_ORIGIN: "https://queue.fal.run"
    });
    expect(await main(proc, { connectDaemon: async () => new FakeDaemon() })).toBeNull();
    expect(proc.exits).toEqual([2]);
    await expect(healthStatus(port)).rejects.toThrow();
  });

  it("compares the bearer token exactly", () => {
    expect(hasToken(`Bearer ${TOKEN}`, TOKEN)).toBe(true);
    expect(hasToken(`bearer ${TOKEN}`, TOKEN)).toBe(true);
    expect(hasToken(`Bearer ${TOKEN}x`, TOKEN)).toBe(false);
    expect(hasToken(TOKEN, TOKEN)).toBe(false);
    expect(hasToken(undefined, TOKEN)).toBe(false);
  });

  it("answers 401 to a /ws upgrade without the token or with another one, and upgrades with it", async () => {
    const { sidecar } = await start();
    await waitFor(async () => (await healthStatus(sidecar.port)) === 200);
    await expect(Client.open(sidecar.port, {})).rejects.toThrow("HTTP 401");
    await expect(Client.open(sidecar.port, { Authorization: `Bearer ${"u".repeat(40)}` })).rejects.toThrow("HTTP 401");
    const client = await Client.open(sidecar.port, bearer);
    expect(client.socket.readyState).toBe(WebSocket.OPEN);
    const other = await fetch(`http://127.0.0.1:${sidecar.port}/api/workflows`);
    expect(other.status).toBe(401);
  });
});

describe("the health answers", () => {
  it("answers 503 before the daemon connection serves and 200 after", async () => {
    let release!: (daemon: FakeDaemon) => void;
    const pending = new Promise<FakeDaemon>((resolve) => {
      release = resolve;
    });
    const { sidecar } = await start({ connect: () => pending });
    expect(await healthStatus(sidecar.port)).toBe(503);
    release(new FakeDaemon());
    await waitFor(async () => (await healthStatus(sidecar.port)) === 200);
    const response = await fetch(`http://127.0.0.1:${sidecar.port}/health`);
    expect(await response.json()).toEqual({ ok: true, service: "nodetool-sidecar" });
  });

  it("answers 503 while the daemon is unreachable and 200 once it answers again", async () => {
    const { sidecar, daemon } = await start();
    await waitFor(async () => (await healthStatus(sidecar.port)) === 200);
    daemon.up = false;
    await waitFor(async () => (await healthStatus(sidecar.port)) === 503);
    daemon.up = true;
    await waitFor(async () => (await healthStatus(sidecar.port)) === 200);
  });

  it("exits when the daemon connection is not restored in time", async () => {
    const exits: number[] = [];
    const { daemon } = await start({ exit: (status) => exits.push(status), giveUpAfterMs: 200 });
    await waitFor(() => daemon.calls.length > 0);
    daemon.up = false;
    await waitFor(() => exits.length > 0);
    expect(exits).toEqual([1]);
    expect(daemon.closed).toBe(true);
  });
});

describe("the /ws protocol", () => {
  it("acknowledges set_mode text in text and answers in text after it", async () => {
    const { sidecar } = await start();
    await waitFor(async () => (await healthStatus(sidecar.port)) === 200);
    const client = await Client.open(sidecar.port, bearer);
    client.sendText({ command: "set_mode", data: { mode: "text" } });
    const ack = await client.next((value) => value.message === "Mode set to text");
    expect(ack.binary).toBe(false);
    client.sendText({ command: "lookup_generations", request_id: "r1", data: { request_ids: ["unknown"] } });
    const reply = await client.next((value) => value.request_id === "r1");
    expect(reply).toEqual({
      binary: false,
      value: { type: "rpc_response", request_id: "r1", command: "lookup_generations", result: { generations: [] } }
    });
  });

  it("answers in MsgPack before set_mode", async () => {
    const { sidecar } = await start({
      rows: [
        {
          id: "g1",
          request_id: "known",
          status: "completed",
          asset_ids: ["a1"],
          error: null,
          lifecycle_owner: "legacy"
        } as unknown as GenerationRecord
      ]
    });
    await waitFor(async () => (await healthStatus(sidecar.port)) === 200);
    const client = await Client.open(sidecar.port, bearer);
    client.sendBinary({ command: "lookup_generations", request_id: "r2", data: { request_ids: ["known"] } });
    const reply = await client.next((value) => value.request_id === "r2");
    expect(reply.binary).toBe(true);
    expect(reply.value.result).toEqual({
      generations: [{ request_id: "known", generation_id: "g1", status: "completed", asset_ids: ["a1"], error: null }]
    });
  });

  it("answers an unknown command that it needs a server and keeps the socket open", async () => {
    const { sidecar } = await start();
    await waitFor(async () => (await healthStatus(sidecar.port)) === 200);
    const client = await Client.open(sidecar.port, bearer);
    client.sendText({ command: "set_mode", data: { mode: "text" } });
    await client.next((value) => value.message === "Mode set to text");
    client.sendText({ command: "chat_message", data: { content: "hello" } });
    expect((await client.next((value) => "error" in value)).value).toEqual({ error: NEEDS_SERVER_MESSAGE });
    client.sendText({ command: "list_assets", request_id: "r3", data: {} });
    const rpc = await client.next((value) => value.request_id === "r3");
    expect(rpc.value).toMatchObject({
      type: "rpc_response",
      command: "list_assets",
      error: { code: "NOT_IMPLEMENTED", message: NEEDS_SERVER_MESSAGE, retryable: false }
    });
    expect(client.socket.readyState).toBe(WebSocket.OPEN);
    client.sendText({ type: "ping" });
    await client.next((value) => value.type === "pong");
  });
});

describe("SIGTERM", () => {
  it("stops listening and exits with status 0 within the deadline", async () => {
    const port = await freePort();
    const proc = fakeProcess(["--data-dir", "/tmp/data"], { PORT: String(port), NODETOOL_SIDECAR_TOKEN: TOKEN });
    const sidecar = await main(proc, { connectDaemon: async () => new FakeDaemon(), link: FAST_LINK });
    expect(sidecar).not.toBeNull();
    await waitFor(async () => (await healthStatus(port)) === 200);
    const client = await Client.open(port, bearer);
    const closed = new Promise<void>((resolve) => client.socket.once("close", () => resolve()));
    const started = Date.now();
    proc.emit("SIGTERM");
    await waitFor(() => proc.exits.length > 0, STOP_DEADLINE_MS + 500);
    expect(proc.exits).toEqual([0]);
    expect(Date.now() - started).toBeLessThan(5_000);
    await closed;
    await expect(healthStatus(port)).rejects.toThrow();
  });
});

describe("the end of stdin", () => {
  const portAndEnv = async (): Promise<{ port: number; env: Record<string, string> }> => {
    const port = await freePort();
    return { port, env: { PORT: String(port), NODETOOL_SIDECAR_TOKEN: TOKEN } };
  };

  it("stops listening and exits with status 0 within the deadline with --exit-on-stdin-close", async () => {
    const { port, env } = await portAndEnv();
    const stdin = new PassThrough();
    const proc = fakeProcess(["--data-dir", "/tmp/data", "--exit-on-stdin-close"], env, stdin);
    expect(await main(proc, { connectDaemon: async () => new FakeDaemon(), link: FAST_LINK })).not.toBeNull();
    await waitFor(async () => (await healthStatus(port)) === 200);
    const started = Date.now();
    // The app's end of the pipe closes when the app exits, whatever the cause.
    stdin.end();
    await waitFor(() => proc.exits.length > 0, STOP_DEADLINE_MS + 500);
    expect(proc.exits).toEqual([0]);
    expect(Date.now() - started).toBeLessThan(5_000);
    await expect(healthStatus(port)).rejects.toThrow();
  });

  it("keeps serving after the end of stdin without --exit-on-stdin-close", async () => {
    const { port, env } = await portAndEnv();
    const stdin = new PassThrough();
    const proc = fakeProcess(["--data-dir", "/tmp/data"], env, stdin);
    expect(await main(proc, { connectDaemon: async () => new FakeDaemon(), link: FAST_LINK })).not.toBeNull();
    await waitFor(async () => (await healthStatus(port)) === 200);
    stdin.end();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(proc.exits).toEqual([]);
    expect(await healthStatus(port)).toBe(200);
    proc.emit("SIGTERM");
    await waitFor(() => proc.exits.length > 0, STOP_DEADLINE_MS + 500);
  });
});

describe("the redactor", () => {
  it("hides the token and each added secret in every written line", () => {
    const redactor = new Redactor();
    redactor.add(TOKEN);
    redactor.add("sk-secret-value");
    redactor.add("abc");
    expect(redactor.redact(`token ${TOKEN} key sk-secret-value short abc`)).toBe(`token ${REDACTED} key ${REDACTED} short abc`);
    const written: unknown[] = [];
    const stream = { write: (chunk: unknown) => written.push(chunk) > 0 } as unknown as NodeJS.WriteStream;
    const restore = redactor.install(stream);
    stream.write(`Authorization: Bearer ${TOKEN}\n`);
    stream.write(Buffer.from("sk-secret-value\n"));
    restore();
    expect(written).toEqual([`Authorization: Bearer ${REDACTED}\n`, `${REDACTED}\n`]);
  });
});

function rawHttpExchange(port: number, payload: Buffer | string): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    const socket = createConnection({ host: "127.0.0.1", port }, () => {
      socket.write(payload);
    });
    socket.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    socket.once("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    socket.once("close", () => resolve(Buffer.concat(chunks).toString("utf8")));
    socket.once("error", reject);
  });
}

describe("host error and malformed request hardening", () => {
  it("handles WebSocket protocol errors on /ws without crashing the sidecar", async () => {
    const { sidecar } = await start();
    await waitFor(async () => (await healthStatus(sidecar.port)) === 200);

    // Upgrade via raw TCP and then send an unmasked client WebSocket frame (RFC 6455 violation),
    // which causes ws to emit an 'error' event on the server-side WebSocket.
    await new Promise<void>((resolve, reject) => {
      const socket = createConnection({ host: "127.0.0.1", port: sidecar.port }, () => {
        socket.write(
          "GET /ws HTTP/1.1\r\n" +
            `Host: 127.0.0.1:${sidecar.port}\r\n` +
            `Authorization: Bearer ${TOKEN}\r\n` +
            "Upgrade: websocket\r\n" +
            "Connection: Upgrade\r\n" +
            "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n" +
            "Sec-WebSocket-Version: 13\r\n\r\n"
        );
      });
      let upgraded = false;
      socket.on("data", (chunk) => {
        if (!upgraded && chunk.toString("utf8").includes("101 Switching Protocols")) {
          upgraded = true;
          // Unmasked text frame (FIN=1, opcode=1, MASK=0, len=2, "hi") triggers WS_ERR_EXPECTED_MASK.
          socket.write(Buffer.from([0x81, 0x02, 0x68, 0x69]));
        }
      });
      socket.once("close", () => resolve());
      socket.once("error", (err) => {
        if (upgraded) resolve();
        else reject(err);
      });
    });

    // Sidecar remains healthy and accepts subsequent /ws connections.
    expect(await healthStatus(sidecar.port)).toBe(200);
    const client = await Client.open(sidecar.port, bearer);
    client.sendText({ type: "ping" });
    await client.next((value) => value.type === "pong");
  });

  it("answers 400 to malformed HTTP and WebSocket upgrade URLs without crashing", async () => {
    const { sidecar } = await start();
    await waitFor(async () => (await healthStatus(sidecar.port)) === 200);

    const httpResponse = await rawHttpExchange(
      sidecar.port,
      `GET //[ HTTP/1.1\r\nHost: 127.0.0.1:${sidecar.port}\r\nConnection: close\r\n\r\n`
    );
    expect(httpResponse).toMatch(/^HTTP\/1\.1 400 /);

    const upgradeResponse = await rawHttpExchange(
      sidecar.port,
      "GET //[ HTTP/1.1\r\n" +
        `Host: 127.0.0.1:${sidecar.port}\r\n` +
        `Authorization: Bearer ${TOKEN}\r\n` +
        "Upgrade: websocket\r\n" +
        "Connection: Upgrade\r\n" +
        "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n" +
        "Sec-WebSocket-Version: 13\r\n\r\n"
    );
    expect(upgradeResponse).toMatch(/^HTTP\/1\.1 400 /);
    expect(await healthStatus(sidecar.port)).toBe(200);
  });
});

describe("DaemonLink stop guards", () => {
  it("ignores in-flight connect failure after stop() instead of calling onGiveUp", async () => {
    let rejectConnect!: (error: Error) => void;
    let now = 0;
    const giveUps: string[] = [];
    const link = new DaemonLink({
      connect: () =>
        new Promise<DaemonLinkClient>((_resolve, reject) => {
          rejectConnect = reject;
        }),
      onConnected: () => undefined,
      onGiveUp: (reason) => giveUps.push(reason),
      giveUpAfterMs: 100,
      now: () => now
    });

    link.start();
    now = 500;
    await link.stop();
    rejectConnect(new Error("connect failed after stop"));
    await Promise.resolve();
    await Promise.resolve();

    expect(giveUps).toEqual([]);
    expect(link.healthy).toBe(false);
  });

  it("ignores in-flight probe resolution and failure after stop()", async () => {
    let resolveProbe!: (value: { result: unknown }) => void;
    let rejectProbe!: (error: Error) => void;
    let now = 0;
    const giveUps: string[] = [];

    const makeClient = (mode: "resolve" | "reject"): DaemonLinkClient => ({
      call: () =>
        new Promise<{ result: unknown }>((resolve, reject) => {
          if (mode === "resolve") resolveProbe = resolve;
          else rejectProbe = reject;
        }),
      close: async () => undefined
    });

    // 1. In-flight probe resolves after stop(): healthy must stay false.
    const link1 = new DaemonLink({
      connect: async () => makeClient("resolve"),
      onConnected: () => undefined,
      onGiveUp: (reason) => giveUps.push(reason),
      probeIntervalMs: 5,
      giveUpAfterMs: 100,
      now: () => now
    });
    link1.start();
    await waitFor(() => resolveProbe !== undefined);
    await link1.stop();
    expect(link1.healthy).toBe(false);
    resolveProbe({ result: { ok: true } });
    await Promise.resolve();
    await Promise.resolve();
    expect(link1.healthy).toBe(false);

    // 2. In-flight probe rejects after stop() past giveUpAfterMs: onGiveUp must not fire.
    const link2 = new DaemonLink({
      connect: async () => makeClient("reject"),
      onConnected: () => undefined,
      onGiveUp: (reason) => giveUps.push(reason),
      probeIntervalMs: 5,
      giveUpAfterMs: 100,
      now: () => now
    });
    link2.start();
    await waitFor(() => rejectProbe !== undefined);
    now = 500;
    await link2.stop();
    rejectProbe(new Error("closed during stop"));
    await Promise.resolve();
    await Promise.resolve();
    expect(giveUps).toEqual([]);
    expect(link2.healthy).toBe(false);
  });
});
