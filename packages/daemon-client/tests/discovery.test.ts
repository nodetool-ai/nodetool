// Connect errors that the fake daemon cannot produce, through a node:net
// whose createConnection fails a set number of times.

import { chmod, rm, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { discover } from "../src/discovery.js";
import { endpointFor } from "../src/endpoint.js";
import { DaemonClient, DaemonError } from "../src/index.js";
import { WIRE_VERSION } from "../src/messages.js";
import { makeDataDir, startFakeDaemon, type FakeDaemon } from "./fake-daemon.js";

const failures = vi.hoisted(() => ({ code: "", left: 0 }));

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
      return actual.createConnection(...args);
    }
  };
});

const fakes: FakeDaemon[] = [];
const dirs: string[] = [];

afterEach(async () => {
  failures.left = 0;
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
});
