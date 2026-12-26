import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";

import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  spawn: vi.fn(),
  createServer: vi.fn(),
  existsSync: vi.fn(() => true)
}));

vi.mock("node:child_process", () => ({
  spawn: mocks.spawn
}));

vi.mock("node:net", () => ({
  createServer: mocks.createServer
}));

vi.mock("node:fs", () => ({
  existsSync: mocks.existsSync
}));

import { ClientErrorCode } from "../src/errors.js";
import { launchDaemon } from "../src/launch.js";

const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform");

function setPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, "platform", {
    value: platform,
    configurable: true
  });
}

function makeMockPipeServer(): {
  server: EventEmitter & { listen: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> };
  acceptConnection: (socket: PassThrough) => void;
} {
  let connectionHandler: ((socket: PassThrough) => void) | undefined;
  const server = Object.assign(new EventEmitter(), {
    listen: vi.fn((_path: string, cb?: () => void) => {
      process.nextTick(() => cb?.());
      return server;
    }),
    close: vi.fn()
  });
  mocks.createServer.mockImplementation((handler: (socket: PassThrough) => void) => {
    connectionHandler = handler;
    return server;
  });
  return {
    server,
    acceptConnection: (socket: PassThrough) => {
      connectionHandler?.(socket);
    }
  };
}

function makeMockChild(): EventEmitter & { unref: ReturnType<typeof vi.fn> } {
  const child = Object.assign(new EventEmitter(), {
    unref: vi.fn()
  });
  mocks.spawn.mockReturnValue(child);
  return child;
}

afterEach(() => {
  if (originalPlatform) {
    Object.defineProperty(process, "platform", originalPlatform);
  }
  mocks.spawn.mockReset();
  mocks.createServer.mockReset();
  mocks.existsSync.mockReset();
  mocks.existsSync.mockReturnValue(true);
});

describe("launchDaemon on Windows", () => {
  it("accepts a status-pipe connection that completes after child exit", async () => {
    setPlatform("win32");
    const { acceptConnection } = makeMockPipeServer();
    const child = makeMockChild();

    const promise = launchDaemon("C:\\nodetool-daemon.exe", "C:\\data\\nodetool.sqlite3", [], performance.now() + 5_000);

    // Wait until spawn has been called inside server.listen callback.
    await new Promise((resolve) => setImmediate(resolve));
    expect(mocks.spawn).toHaveBeenCalledTimes(1);

    // Child exits BEFORE libuv delivers the status-pipe connection callback.
    child.emit("exit", 0);
    await new Promise((resolve) => setTimeout(resolve, 20));

    // Pipe accept arrives after exit and delivers the launch result line.
    const statusSocket = new PassThrough();
    acceptConnection(statusSocket);
    statusSocket.write('{"result":"busy","holder":"other","pid":7}\n');
    statusSocket.end();

    await expect(promise).resolves.toEqual({ result: "busy", holder: "other", pid: 7 });
    expect(child.unref).toHaveBeenCalled();
  });

  it("resolves null when the child exits without ever connecting to the status pipe", async () => {
    setPlatform("win32");
    makeMockPipeServer();
    const child = makeMockChild();

    const start = performance.now();
    const promise = launchDaemon("C:\\nodetool-daemon.exe", "C:\\data\\nodetool.sqlite3", [], performance.now() + 5_000);

    await new Promise((resolve) => setImmediate(resolve));
    child.emit("exit", 1);

    await expect(promise).resolves.toBeNull();
    expect(performance.now() - start).toBeLessThan(2_000);
  });

  it("aborts immediately during the post-exit accept grace window", async () => {
    setPlatform("win32");
    makeMockPipeServer();
    const child = makeMockChild();
    const controller = new AbortController();

    const promise = launchDaemon(
      "C:\\nodetool-daemon.exe",
      "C:\\data\\nodetool.sqlite3",
      [],
      performance.now() + 5_000,
      controller.signal
    );

    await new Promise((resolve) => setImmediate(resolve));
    child.emit("exit", 1);
    const abortStart = performance.now();
    controller.abort();

    await expect(promise).rejects.toMatchObject({ code: ClientErrorCode.closed });
    expect(performance.now() - abortStart).toBeLessThan(100);
  });
});
