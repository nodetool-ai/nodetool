// Connect errors that the fake daemon cannot produce, through a node:net
// whose createConnection fails a set number of times.

import { chmod, rm, unlink, writeFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { discover, handshake } from "../src/discovery.js";
import { endpointFor } from "../src/endpoint.js";
import { ClientErrorCode, DaemonClient, DaemonError } from "../src/index.js";
import { WIRE_VERSION } from "../src/messages.js";
import { makeDataDir, startFakeDaemon, type FakeDaemon } from "./fake-daemon.js";

const failures = vi.hoisted(() => ({ code: "", left: 0, redirectFrom: "", redirectTo: "" }));

vi.mock("node:net", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:net")>();
  return {
    ...actual,
    createConnection: (...args: Parameters<typeof actual.createConnection>) => {
      if (failures.left > 0) {
        failures.left -= 1;
        const socket = new actual.Socket();
        const error = Object.assign(new Error(`connect ${failures.code}`), { code: failures.code });
        process.nextTick(() => socket.emit("error", error));
        return socket;
      }
      if (
        failures.redirectFrom &&
        typeof args[0] === "object" &&
        args[0] !== null &&
        "path" in args[0] &&
        args[0].path === failures.redirectFrom
      ) {
        return actual.createConnection({ path: failures.redirectTo });
      }
      return actual.createConnection(...args);
    }
  };
});

const fakes: FakeDaemon[] = [];
const dirs: string[] = [];

afterEach(async () => {
  failures.left = 0;
  failures.redirectFrom = "";
  failures.redirectTo = "";
  await Promise.all(fakes.splice(0).map((fake) => fake.close()));
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("discovery", () => {
  // Linux answers a connect to a Unix socket whose listen backlog is full with EAGAIN.
  it("waits and connects again when the daemon's listen backlog is full", async () => {
    const daemon = await startFakeDaemon();
    fakes.push(daemon);
    failures.code = "EAGAIN";
    failures.left = 3;
    const client = await DaemonClient.connect({ dataDir: daemon.dataDir, identity: { kind: "trusted", name: "sidecar" }, start: false });
    expect(failures.left).toBe(0);
    expect((await client.call("daemon.status")).result).toEqual({ echo: "daemon.status" });
    await client.close();
  });

  // The wait for a draining holder counts toward neither limit, so it does not use up the start deadline.
  it("launches again after a drain wait that outlasted the start deadline", async () => {
    const root = await makeDataDir("daemon-client-drain");
    dirs.push(root);
    const dataDir = join(root, "data");
    const binary = join(root, "fake-daemon.sh");
    // The first launch finds a draining holder, the second a busy folder.
    await writeFile(
      binary,
      `#!/bin/sh\nif [ -e "$(dirname "$0")/launched" ]; then\n  printf '%s\\n' '{"result":"busy","holder":"other","pid":7}' >&3\nelse\n  touch "$(dirname "$0")/launched"\n  printf '%s\\n' '{"result":"lost_race","draining":true,"instanceId":"holder-1"}' >&3\nfi\n`
    );
    await chmod(binary, 0o755);
    const endpoint = await endpointFor(dataDir);
    const lock = join(endpoint.dbDir, "writer.lock");
    await writeFile(lock, JSON.stringify({ pid: process.pid, instanceId: "holder-1" }));
    // The holder leaves after 600 ms, past the start deadline of 300 ms.
    setTimeout(() => void unlink(lock), 600);
    const hello = {
      protocol: { min: WIRE_VERSION, max: WIRE_VERSION },
      client: { name: "sidecar", version: "", pid: process.pid, daemonVersion: "" },
      database: endpoint.database,
      instance: "0".repeat(32),
      userId: "1",
      app: { kind: "trusted" as const, name: "sidecar" },
      want: []
    };
    let error: unknown;
    try {
      await discover({ endpoint, hello, start: true, daemonPath: binary, daemonArgs: [], startTimeoutMs: 300, maxLaunches: 5 });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(DaemonError);
    expect((error as DaemonError).code).toBe("writer_locked");
  });

  it("TSA1: handshake routes Windows named pipes strictly through the single-handle connector before sending hello", async () => {
    const daemon = await startFakeDaemon();
    fakes.push(daemon);
    const base = await endpointFor(daemon.dataDir);
    const pipePath = "\\\\.\\pipe\\nodetool-daemon-0123456789abcdef";
    const pipeEndpoint = {
      ...base,
      socketDir: base.socketDir,
      socket: pipePath
    };
    const hello = {
      protocol: { min: WIRE_VERSION, max: WIRE_VERSION },
      client: { name: "sidecar", version: "", pid: process.pid, daemonVersion: "" },
      database: base.database,
      instance: "0".repeat(32),
      userId: "1",
      app: { kind: "trusted" as const, name: "sidecar" },
      want: []
    };
    failures.redirectFrom = pipePath;
    failures.redirectTo = base.socket;
    // Fails closed when no single-handle pipe connector is injected on non-win32
    await expect(handshake(pipeEndpoint, hello)).rejects.toMatchObject({
      code: "endpoint_dir",
      details: { subject: "pipe_owner" }
    });
    // Fails closed when the single-handle connector rejects ownership before returning a socket
    await expect(
      handshake(pipeEndpoint, hello, undefined, async () => {
        throw new DaemonError(ClientErrorCode.endpointDir, "pipe owned by another user", { subject: "pipe_owner" });
      })
    ).rejects.toMatchObject({
      code: "endpoint_dir",
      details: { subject: "pipe_owner" }
    });
    // Neither failed attempt opened a connection or wrote `hello` onto the wire
    expect(daemon.connections).toHaveLength(0);
    // Succeeds when the single-handle connector returns a verified connected transport
    const connected = await handshake(pipeEndpoint, hello, undefined, async (requestedPipe) => {
      expect(requestedPipe).toBe(pipePath);
      return await new Promise((resolvePromise, rejectPromise) => {
        const sock = createConnection({ path: base.socket });
        sock.once("connect", () => resolvePromise(sock));
        sock.once("error", rejectPromise);
      });
    });
    expect(connected.welcome.protocol).toBe(WIRE_VERSION);
    expect(daemon.connections.at(-1)?.socket.bytesRead).toBeGreaterThan(0);
    connected.socket.destroy();
  });
});
