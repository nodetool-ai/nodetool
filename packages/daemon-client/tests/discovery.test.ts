// Connect errors that the fake daemon cannot produce, through a node:net
// whose createConnection fails a set number of times.

import { afterEach, describe, expect, it, vi } from "vitest";

import { DaemonClient } from "../src/index.js";
import { startFakeDaemon, type FakeDaemon } from "./fake-daemon.js";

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

afterEach(async () => {
  failures.left = 0;
  await Promise.all(fakes.splice(0).map((fake) => fake.close()));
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
});
