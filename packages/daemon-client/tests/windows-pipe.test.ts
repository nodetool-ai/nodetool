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
});
