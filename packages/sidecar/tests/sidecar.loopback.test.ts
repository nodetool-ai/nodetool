// dist/sidecar.mjs against a real nodetool-daemon in a temporary data folder
// (contract D of step T6). Run `npm run bundle`, then `npm run test:loopback`.
// The daemon binary is NODETOOL_DAEMON_PATH, else the build of
// native/daemon/build.
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocket, type RawData } from "ws";

import { DaemonClient } from "@nodetool-ai/daemon-client";

const PACKAGE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = resolve(PACKAGE_DIR, "../..");
const BUNDLE = join(PACKAGE_DIR, "dist", "sidecar.mjs");
const DAEMON =
  process.env.NODETOOL_DAEMON_PATH ||
  [join(REPO, "native/daemon/build/server/nodetool-daemon"), join(REPO, "native/daemon/build/nodetool-daemon")].find((path) =>
    existsSync(path)
  ) ||
  "";
const TOKEN = randomBytes(32).toString("hex");

let dataDir = "";
let port = 0;
let sidecar: ChildProcess | null = null;
let exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }> | null = null;
let logs = "";
let starter: DaemonClient | null = null;

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  const value = typeof address === "object" && address !== null ? address.port : 0;
  await new Promise<void>((done) => server.close(() => done()));
  return value;
}

async function health(): Promise<number> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/health`);
    await response.arrayBuffer();
    return response.status;
  } catch {
    return 0;
  }
}

function upgradeStatus(headers: Record<string, string>): Promise<number> {
  return new Promise((done, fail) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers });
    socket.once("unexpected-response", (_request, response) => {
      done(response.statusCode ?? 0);
      socket.terminate();
    });
    socket.once("open", () => {
      done(101);
      socket.terminate();
    });
    socket.once("error", fail);
  });
}

beforeAll(async () => {
  if (!existsSync(DAEMON)) {
    throw new Error("No nodetool-daemon binary. Build native/daemon/build or set NODETOOL_DAEMON_PATH.");
  }
  if (!existsSync(BUNDLE)) {
    throw new Error("No dist/sidecar.mjs. Run `npm run bundle --workspace=packages/sidecar` first.");
  }
  dataDir = await mkdtemp(join(tmpdir(), "sidecar-loopback-"));
  // Start the daemon here with a short idle timeout, so it exits soon after
  // the sidecar stops. The sidecar finds it through the endpoint of the folder.
  starter = await DaemonClient.connect({
    dataDir,
    identity: { kind: "trusted", name: "sidecar-loopback" },
    daemonPath: DAEMON,
    daemonArgs: ["--idle-timeout-ms", "300"]
  });
  port = await freePort();
  const child = spawn(process.execPath, [BUNDLE, "--data-dir", dataDir], {
    env: { ...process.env, PORT: String(port), NODETOOL_SIDECAR_TOKEN: TOKEN, NODETOOL_DAEMON_PATH: DAEMON },
    stdio: ["ignore", "pipe", "pipe"]
  });
  sidecar = child;
  child.stdout?.on("data", (chunk: Buffer) => {
    logs += chunk.toString("utf8");
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    logs += chunk.toString("utf8");
  });
  exited = new Promise((done) => child.once("exit", (code, signal) => done({ code, signal })));
  const end = Date.now() + 30_000;
  while ((await health()) !== 200) {
    if (Date.now() > end || child.exitCode !== null) {
      throw new Error(`The sidecar did not become healthy. Its log:\n${logs}`);
    }
    await sleep(100);
  }
  await starter.close();
  starter = null;
});

afterAll(async () => {
  if (sidecar && sidecar.exitCode === null) {
    sidecar.kill("SIGKILL");
  }
  await starter?.close();
  if (!dataDir) return;
  // The daemon deletes daemon.json when its idle exit starts (daemon.md 6.3).
  const end = Date.now() + 15_000;
  while (existsSync(join(dataDir, "daemon.json")) && Date.now() < end) {
    await sleep(50);
  }
  await sleep(200);
  await rm(dataDir, { recursive: true, force: true });
});

describe("dist/sidecar.mjs against nodetool-daemon", () => {
  it("answers health without a token once it is connected", async () => {
    const response = await fetch(`http://127.0.0.1:${port}/health`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, service: "nodetool-sidecar" });
  });

  it("answers 401 to a /ws upgrade without the token or with another one", async () => {
    expect(await upgradeStatus({})).toBe(401);
    expect(await upgradeStatus({ Authorization: `Bearer ${randomBytes(32).toString("hex")}` })).toBe(401);
    expect(await upgradeStatus({ Authorization: `Bearer ${TOKEN}` })).toBe(101);
  });

  it("answers lookup_generations for an unknown request id from the daemon's records", async () => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { Authorization: `Bearer ${TOKEN}` } });
    const frames: Array<Record<string, unknown>> = [];
    socket.on("message", (raw: RawData, isBinary: boolean) => {
      if (!isBinary) frames.push(JSON.parse(raw.toString()) as Record<string, unknown>);
    });
    await new Promise<void>((done, fail) => {
      socket.once("open", () => done());
      socket.once("error", fail);
    });
    const next = async (match: (frame: Record<string, unknown>) => boolean): Promise<Record<string, unknown>> => {
      const end = Date.now() + 10_000;
      for (;;) {
        const found = frames.find(match);
        if (found) return found;
        if (Date.now() > end) throw new Error(`No matching frame in ${JSON.stringify(frames)}`);
        await sleep(20);
      }
    };
    // The first frame of the native GenerationTransport.
    socket.send(JSON.stringify({ command: "set_mode", data: { mode: "text" } }));
    await next((frame) => frame.message === "Mode set to text");
    const requestId = randomBytes(16).toString("hex");
    socket.send(JSON.stringify({ command: "lookup_generations", request_id: requestId, data: { request_ids: [requestId] } }));
    expect(await next((frame) => frame.request_id === requestId)).toEqual({
      type: "rpc_response",
      request_id: requestId,
      command: "lookup_generations",
      result: { generations: [] }
    });
    socket.terminate();
  });

  it("writes no token into its log", () => {
    expect(logs).toContain("Connected to the daemon");
    expect(logs).not.toContain(TOKEN);
  });

  it("ends within 5 s of SIGTERM", async () => {
    const started = Date.now();
    sidecar?.kill("SIGTERM");
    const result = await exited;
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(result).toEqual({ code: 0, signal: null });
    expect(await health()).toBe(0);
  });
});
