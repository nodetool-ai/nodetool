import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";

import { afterEach, describe, expect, it, vi } from "vitest";

const spawnMock = vi.hoisted(() => vi.fn());

vi.mock("node:child_process", () => ({
  spawn: spawnMock
}));

import {
  connectVerifiedWindowsPipe,
  WINDOWS_VERIFIED_PIPE_BRIDGE_PS,
  type WindowsPipeBridgeProcess
} from "../src/windows-pipe.js";

const ENV_KEYS = ["SystemRoot", "WINDIR", "PATH"] as const;
const savedEnv = new Map<string, string | undefined>();

function setEnv(overrides: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>): void {
  for (const key of ENV_KEYS) {
    if (!savedEnv.has(key)) {
      savedEnv.set(key, process.env[key]);
    }
    if (Object.prototype.hasOwnProperty.call(overrides, key)) {
      const value = overrides[key];
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
}

function makeVerifiedFakeBridge(): {
  bridge: WindowsPipeBridgeProcess;
  kill: ReturnType<typeof vi.fn>;
} {
  const emitter = new EventEmitter();
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const kill = vi.fn(() => {
    emitter.emit("exit", 0);
    return true;
  });
  const bridge: WindowsPipeBridgeProcess = {
    stdin,
    stdout,
    stderr,
    kill,
    ref: vi.fn(),
    unref: vi.fn(),
    once: emitter.once.bind(emitter),
    removeListener: emitter.removeListener.bind(emitter)
  };
  process.nextTick(() => {
    stderr.write("VERIFIED\n");
  });
  return { bridge, kill };
}

afterEach(() => {
  spawnMock.mockReset();
  for (const [key, value] of savedEnv.entries()) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  savedEnv.clear();
});

describe("connectVerifiedWindowsPipe default PowerShell launcher", () => {
  const pipe = "\\\\.\\pipe\\nodetool-daemon-a46c8e2bf8ad1727";

  it("resolves absolute System32 powershell.exe from non-default SystemRoot even with Git Bash in PATH", async () => {
    setEnv({
      SystemRoot: "D:\\CustomWin",
      WINDIR: "C:\\IgnoredWin",
      PATH: "C:\\Program Files\\Git\\usr\\bin;C:\\Program Files\\PowerShell\\7"
    });
    const fake = makeVerifiedFakeBridge();
    spawnMock.mockReturnValue(fake.bridge);

    const sock = await connectVerifiedWindowsPipe(pipe, { platform: "win32" });
    expect(spawnMock).toHaveBeenCalledTimes(1);
    expect(spawnMock).toHaveBeenCalledWith(
      "D:\\CustomWin\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_VERIFIED_PIPE_BRIDGE_PS],
      expect.objectContaining({
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
        env: expect.objectContaining({
          NODETOOL_PIPE_PATH: pipe,
          SystemRoot: "D:\\CustomWin"
        })
      })
    );

    sock.destroy();
    expect(fake.kill).toHaveBeenCalled();
  });

  it("falls back to WINDIR and then C:\\Windows when SystemRoot is unset", async () => {
    setEnv({
      SystemRoot: undefined,
      WINDIR: "E:\\Win",
      PATH: "/usr/bin:/bin"
    });
    const windirFake = makeVerifiedFakeBridge();
    spawnMock.mockReturnValueOnce(windirFake.bridge);

    const windirSock = await connectVerifiedWindowsPipe(pipe, { platform: "win32" });
    expect(spawnMock).toHaveBeenNthCalledWith(
      1,
      "E:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_VERIFIED_PIPE_BRIDGE_PS],
      expect.objectContaining({ windowsHide: true, stdio: ["pipe", "pipe", "pipe"] })
    );
    windirSock.destroy();

    setEnv({
      SystemRoot: undefined,
      WINDIR: undefined,
      PATH: "C:\\Program Files\\Git\\usr\\bin"
    });
    const defaultFake = makeVerifiedFakeBridge();
    spawnMock.mockReturnValueOnce(defaultFake.bridge);

    const defaultSock = await connectVerifiedWindowsPipe(pipe, { platform: "win32" });
    expect(spawnMock).toHaveBeenNthCalledWith(
      2,
      "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_VERIFIED_PIPE_BRIDGE_PS],
      expect.objectContaining({ windowsHide: true, stdio: ["pipe", "pipe", "pipe"] })
    );
    defaultSock.destroy();
  });

  it("waits for stderr flush instead of failing on early child exit", async () => {
    const emitter = new EventEmitter();
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const bridge: WindowsPipeBridgeProcess = {
      stdin,
      stdout,
      stderr,
      kill: vi.fn(() => true),
      ref: vi.fn(),
      unref: vi.fn(),
      once: emitter.once.bind(emitter),
      removeListener: emitter.removeListener.bind(emitter)
    };

    const promise = connectVerifiedWindowsPipe(pipe, {
      platform: "win32",
      spawnBridge: () => bridge
    });

    // Simulate child emitting `exit` before stderr finishes flushing its status line.
    emitter.emit("exit", 2);
    await new Promise((resolve) => setImmediate(resolve));
    stderr.write("NOT_FOUND");
    stderr.end();
    emitter.emit("close", 2);

    await expect(promise).rejects.toMatchObject({ code: "not_listening" });

    const busyEmitter = new EventEmitter();
    const busyStderr = new PassThrough();
    const busyBridge: WindowsPipeBridgeProcess = {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: busyStderr,
      kill: vi.fn(() => true),
      ref: vi.fn(),
      unref: vi.fn(),
      once: busyEmitter.once.bind(busyEmitter),
      removeListener: busyEmitter.removeListener.bind(busyEmitter)
    };

    const busyPromise = connectVerifiedWindowsPipe(pipe, {
      platform: "win32",
      spawnBridge: () => busyBridge
    });
    busyEmitter.emit("exit", 4);
    await new Promise((resolve) => setImmediate(resolve));
    busyStderr.write("PIPE_BUSY\n");
    busyStderr.end();
    busyEmitter.emit("close", 4);

    await expect(busyPromise).rejects.toMatchObject({ code: "backlog_full", retryable: true });
  });

  it("buffers early stdout before a data listener is attached and drains stdout before emitting close", async () => {
    const emitter = new EventEmitter();
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const bridge: WindowsPipeBridgeProcess = {
      stdin,
      stdout,
      stderr,
      kill: vi.fn(() => true),
      ref: vi.fn(),
      unref: vi.fn(),
      once: emitter.once.bind(emitter),
      removeListener: emitter.removeListener.bind(emitter)
    };

    const connectPromise = connectVerifiedWindowsPipe(pipe, {
      platform: "win32",
      spawnBridge: () => bridge
    });
    stderr.write("VERIFIED\n");
    // Data arrives on stdout before the caller attaches a `data` listener.
    stdout.write(Buffer.from("early-welcome"));
    const sock = await connectPromise;
    await new Promise((resolve) => setImmediate(resolve));

    const events: string[] = [];
    sock.on("data", (chunk: Buffer) => events.push(`data:${chunk.toString("utf8")}`));
    sock.on("close", () => events.push("close"));

    await new Promise((resolve) => setImmediate(resolve));
    expect(events).toEqual(["data:early-welcome"]);

    // Pause explicitly, verify attaching another data listener keeps it paused until resume().
    sock.pause();
    stdout.write(Buffer.from("paused-frame"));
    sock.on("data", () => undefined);
    await new Promise((resolve) => setImmediate(resolve));
    expect(events).toEqual(["data:early-welcome"]);
    sock.resume();
    await new Promise((resolve) => setImmediate(resolve));
    expect(events).toEqual(["data:early-welcome", "data:paused-frame"]);

    // Child emits `exit` before the trailing frame on stdout finishes draining.
    emitter.emit("exit", 0);
    await new Promise((resolve) => setImmediate(resolve));
    expect(sock.destroyed).toBe(false);
    stdout.write(Buffer.from("goodbye-frame"));
    stdout.end();
    emitter.emit("close", 0);

    await new Promise((resolve) => setImmediate(resolve));
    expect(events).toEqual(["data:early-welcome", "data:paused-frame", "data:goodbye-frame", "close"]);
    expect(sock.destroyed).toBe(true);
  });
});
