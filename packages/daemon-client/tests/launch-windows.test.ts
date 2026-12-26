import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";

import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createServer: vi.fn()
}));

vi.mock("node:net", () => ({
  createServer: mocks.createServer
}));

import { ClientErrorCode } from "../src/errors.js";
import { launchDaemon } from "../src/launch.js";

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

afterEach(() => {
  mocks.createServer.mockReset();
});

describe("launchDaemon on Windows", () => {
  it("accepts a status-pipe connection that completes after child exit", async () => {
    const { acceptConnection } = makeMockPipeServer();
    let gone = false;
    const launchWindows = vi.fn(async () => ({ ok: true as const, method: "breakaway" as const, pid: 4242 }));

    const promise = launchDaemon(
      "C:\\nodetool-daemon.exe",
      "C:\\data\\nodetool.sqlite3",
      [],
      performance.now() + 5_000,
      undefined,
      {
        platform: "win32",
        exists: () => true,
        isProcessGone: () => gone,
        launchWindows
      }
    );

    // Wait until launchWindows has been called inside server.listen callback.
    await new Promise((resolve) => setImmediate(resolve));
    expect(launchWindows).toHaveBeenCalledTimes(1);

    // Child exits BEFORE libuv delivers the status-pipe connection callback.
    gone = true;
    await new Promise((resolve) => setTimeout(resolve, 130));

    // Pipe accept arrives during the post-exit grace window and delivers the launch result line.
    const statusSocket = new PassThrough();
    acceptConnection(statusSocket);
    statusSocket.write('{"result":"busy","holder":"other","pid":7}\n');
    statusSocket.end();

    await expect(promise).resolves.toEqual({ result: "busy", holder: "other", pid: 7 });
  });

  it("resolves null when the child exits without ever connecting to the status pipe", async () => {
    makeMockPipeServer();
    const launchWindows = vi.fn(async () => ({ ok: true as const, method: "breakaway" as const, pid: 4242 }));

    const start = performance.now();
    const promise = launchDaemon(
      "C:\\nodetool-daemon.exe",
      "C:\\data\\nodetool.sqlite3",
      [],
      performance.now() + 5_000,
      undefined,
      {
        platform: "win32",
        exists: () => true,
        isProcessGone: () => true,
        launchWindows
      }
    );

    await expect(promise).resolves.toBeNull();
    expect(performance.now() - start).toBeLessThan(2_000);
  });

  it("aborts immediately during the post-exit accept grace window", async () => {
    makeMockPipeServer();
    const controller = new AbortController();
    const launchWindows = vi.fn(async () => ({ ok: true as const, method: "breakaway" as const, pid: 4242 }));

    const promise = launchDaemon(
      "C:\\nodetool-daemon.exe",
      "C:\\data\\nodetool.sqlite3",
      [],
      performance.now() + 5_000,
      controller.signal,
      {
        platform: "win32",
        exists: () => true,
        isProcessGone: () => true,
        launchWindows
      }
    );

    // Wait until pidWatchTimer observes exit and arms the grace timer.
    await new Promise((resolve) => setTimeout(resolve, 130));
    const abortStart = performance.now();
    controller.abort();

    await expect(promise).rejects.toMatchObject({ code: ClientErrorCode.closed });
    expect(performance.now() - abortStart).toBeLessThan(100);
  });
});
