import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";

import { afterEach, describe, expect, it, vi } from "vitest";

import { DaemonError, NOT_LISTENING, BACKLOG_FULL } from "../src/errors.js";
import {
  connectVerifiedWindowsPipe,
  WINDOWS_VERIFIED_PIPE_BRIDGE_PS,
  type WindowsPipeBridgeProcess
} from "../src/windows-pipe.js";
import {
  caseRuleFor,
  checkEndpointDir,
  checkSocketOwner,
  currentUserSid,
  DATABASE_FILE_NAME,
  endpointFor,
  endpointKey,
  isNamedPipePath,
  namesDatabase,
  parseWindowsUserSid,
  pipeName,
  runtimeDir,
  sameFileName,
  socketPath,
  windowsSystem32Binary,
  type FolderIdentity
} from "../src/endpoint.js";

const made: string[] = [];

afterEach(async () => {
  await Promise.all(made.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("endpoint", () => {
  // The reference keys of tst_daemon_wire, from `printf '<input>' | shasum -a 256`.
  it("computes the keys of tst_daemon_wire", () => {
    expect(endpointKey({ volume: 1n, file: 2n })).toBe("b598b3a62a3f7ced");
    expect(endpointKey({ volume: 18446744073709551615n, file: 42n }, "S-1-5-21-3623811015-3361044348-30300820-1013")).toBe("a46c8e2bf8ad1727");
    expect(endpointKey({ volume: 1n, file: 2n }, "S-1-5-21-3623811015-3361044348-30300820-1013-1111111111-2222222222-33")).toBe(
      "e24754f0babc566e"
    );
    expect(endpointKey({ volume: 1n, file: 2n }, "S-1-5-21-3623811015-3361044348-30300820-1013-1111111111")).toBe("bc54bc1752295807");
    expect(endpointKey({ volume: 1n, file: 2n })).not.toBe(endpointKey({ volume: 2n, file: 1n }));
  });

  it("names the socket and refuses one that does not fit sun_path", () => {
    expect(socketPath("/run/user/501", "3fa9c1d2e4b5a697")).toBe("/run/user/501/nodetool-daemon/3fa9c1d2e4b5a697.sock");
    expect(() => socketPath(`/${"a".repeat(120)}`, "3fa9c1d2e4b5a697")).toThrow(/sun_path/);
  });

  it("folds case only under the fold rule", () => {
    expect(sameFileName("nodetool.sqlite3", "Nodetool.sqlite3", "fold")).toBe(true);
    expect(sameFileName("nodetool.sqlite3", "Nodetool.sqlite3", "exact")).toBe(false);
    expect(sameFileName("Ärger.sqlite3", "ärger.sqlite3", "fold")).toBe(true);
    expect(sameFileName("Бaзa.db", "бAЗA.db", "fold")).toBe(true);
    expect(sameFileName("Ärger.sqlite3", "Örger.sqlite3", "fold")).toBe(false);
    expect(sameFileName("a.sqlite3", "a.sqlite", "fold")).toBe(false);
  });

  it.runIf(process.platform === "darwin")("uses the per-user temporary folder of confstr on macOS", () => {
    expect(runtimeDir()).toBe(execFileSync("/usr/bin/getconf", ["DARWIN_USER_TEMP_DIR"], { encoding: "utf8" }).trim());
  });

  it("creates the data folder and keys the endpoint by its identity", async () => {
    const parent = await mkdtemp(join(tmpdir(), "daemon-client-endpoint-"));
    made.push(parent);
    const dataDir = join(parent, "data");
    const endpoint = await endpointFor(dataDir);
    const info = await stat(dataDir, { bigint: true });
    expect(endpoint.identity).toEqual({ volume: info.dev, file: info.ino });
    expect(endpoint.socket).toBe(join(runtimeDir(), "nodetool-daemon", `${endpointKey(endpoint.identity)}.sock`));
    expect(endpoint.database).toBe(join(endpoint.dbDir, "nodetool.sqlite3"));
    expect((await endpointFor(dataDir)).socket).toBe(endpoint.socket);
    expect(await namesDatabase(endpoint, join(dataDir, "nodetool.sqlite3"))).toBe(true);
    expect(await namesDatabase(endpoint, join(dataDir, "other.sqlite3"))).toBe(false);
    expect(await namesDatabase(endpoint, join(parent, "nodetool.sqlite3"))).toBe(false);
    if (endpoint.caseRule === "fold") {
      expect(await namesDatabase(endpoint, join(dataDir, "Nodetool.sqlite3"))).toBe(true);
    }
  });

  it("ASTRA2-16: endpointFor({ createDir: false }) never invokes mkdir or creates missing directories", async () => {
    const parent = await mkdtemp(join(tmpdir(), "daemon-client-no-create-"));
    made.push(parent);
    const missingParent = join(parent, "missing-parent");
    const missingDataDir = join(missingParent, "data");
    const mkdirSpy = vi.fn(async () => undefined);

    await expect(
      endpointFor(missingDataDir, DATABASE_FILE_NAME, { createDir: false, mkdir: mkdirSpy })
    ).rejects.toMatchObject({
      code: "no_daemon",
      details: { subject: "missing_data_dir" }
    });
    expect(mkdirSpy).not.toHaveBeenCalled();
    expect(existsSync(missingParent)).toBe(false);
    expect(existsSync(missingDataDir)).toBe(false);

    // Real filesystem without custom mkdir also creates nothing
    await expect(
      endpointFor(missingDataDir, DATABASE_FILE_NAME, { createDir: false })
    ).rejects.toMatchObject({
      code: "no_daemon",
      details: { subject: "missing_data_dir" }
    });
    expect(existsSync(missingParent)).toBe(false);

    // Regular file at dataDir rejects with validation without calling mkdir
    const regularFile = join(parent, "not-a-dir");
    await writeFile(regularFile, "file", "utf8");
    await expect(
      endpointFor(regularFile, DATABASE_FILE_NAME, { createDir: false, mkdir: mkdirSpy })
    ).rejects.toMatchObject({ code: "validation" });
    expect(mkdirSpy).not.toHaveBeenCalled();

    // Existing directory resolves cleanly with createDir: false and zero mkdir calls
    const existingDir = join(parent, "existing");
    await mkdir(existingDir, { recursive: true });
    const endpoint = await endpointFor(existingDir, DATABASE_FILE_NAME, {
      createDir: false,
      mkdir: mkdirSpy
    });
    expect(mkdirSpy).not.toHaveBeenCalled();
    expect(endpoint.socket).toBe((await endpointFor(existingDir)).socket);
  });

  // F1 of the T1 review: Node has no peer uid check, so the folders above the
  // socket must be ones that no other user can rename or replace.
  it.runIf(process.platform !== "win32")("refuses a runtime folder that another user could replace", async () => {
    // Under /tmp, a folder of root, so the folders above the test's own decide nothing.
    const base = await mkdtemp("/tmp/daemon-client-rt-");
    made.push(base);
    async function layout(rt: string, rtMode: number): Promise<string> {
      await mkdir(join(rt, "nodetool-daemon"), { recursive: true });
      await chmod(join(rt, "nodetool-daemon"), 0o700);
      await chmod(rt, rtMode);
      return join(rt, "nodetool-daemon");
    }
    async function refusal(dir: string): Promise<string> {
      try {
        await checkEndpointDir(dir);
      } catch (error) {
        expect(error).toBeInstanceOf(DaemonError);
        expect((error as DaemonError).code).toBe("endpoint_dir");
        return (error as DaemonError).message;
      }
      throw new Error(`${dir} was accepted`);
    }

    await expect(checkEndpointDir(await layout(join(base, "good"), 0o700))).resolves.toBeUndefined();
    expect(await refusal(await layout(join(base, "open"), 0o755))).toMatch(/mode 0700/);
    // A parent of <rt> that others can write lets them rename <rt> away.
    await mkdir(join(base, "shared"));
    const inShared = await layout(join(base, "shared", "rt"), 0o700);
    await chmod(join(base, "shared"), 0o777);
    expect(await refusal(inShared)).toMatch(/writable by other users/);
    await symlink(join(base, "good"), join(base, "link"));
    expect(await refusal(join(base, "link", "nodetool-daemon"))).toMatch(/symlink/);
  });

  // A case-sensitive volume mounted under the case-insensitive /Volumes. The
  // lookup of "cs" in /Volumes ignores case and reaches the mount, so a probe
  // across the mount point would report the rule of /Volumes.
  it("does not probe the case rule across a mount point", async () => {
    const folders: Record<string, FolderIdentity> = {
      "/": { volume: 1n, file: 2n },
      "/Volumes": { volume: 1n, file: 3n },
      "/Volumes/CS": { volume: 2n, file: 2n },
      "/Volumes/cs": { volume: 2n, file: 2n },
      "/Volumes/CS/2024": { volume: 2n, file: 9n },
      "/Volumes/cs/2024": { volume: 2n, file: 9n }
    };
    const lookup = async (path: string): Promise<FolderIdentity | null> => folders[path] ?? null;
    expect(await caseRuleFor("/Volumes/CS/2024", { volume: 2n, file: 9n }, "darwin", lookup)).toBe("exact");
    // The data folder is the mount point itself.
    expect(await caseRuleFor("/Volumes/cs", { volume: 2n, file: 2n }, "darwin", lookup)).toBe("exact");
    // On one volume the probe still decides.
    const flat: Record<string, FolderIdentity> = {
      "/": { volume: 1n, file: 2n },
      "/Users": { volume: 1n, file: 4n },
      "/Users/me": { volume: 1n, file: 5n },
      "/Users/ME": { volume: 1n, file: 5n }
    };
    expect(await caseRuleFor("/Users/me", { volume: 1n, file: 5n }, "darwin", async (path) => flat[path] ?? null)).toBe("fold");
  });

  it("computes Windows named pipe endpoints and validates pipe ownership via platform deps", async () => {
    const sid = "S-1-5-21-3623811015-3361044348-30300820-1013";
    expect(parseWindowsUserSid(`"DESKTOP\\alice","${sid}"\r\n`)).toBe(sid);
    expect(parseWindowsUserSid("no sid here")).toBeNull();
    expect(windowsSystem32Binary("whoami.exe", { SystemRoot: "D:\\Win" })).toBe("D:\\Win\\System32\\whoami.exe");
    expect(windowsSystem32Binary("whoami.exe", {})).toBe("C:\\Windows\\System32\\whoami.exe");

    // Must invoke System32\whoami.exe by absolute path so Git Bash /usr/bin/whoami.exe cannot shadow it.
    let invokedFile = "";
    let invokedArgs: readonly string[] = [];
    expect(
      currentUserSid("win32", {
        env: { SystemRoot: "C:\\Windows" },
        execFile: (file, args) => {
          invokedFile = file;
          invokedArgs = args;
          return `"DESKTOP\\alice","${sid}"\r\n`;
        }
      })
    ).toBe(sid);
    expect(invokedFile).toBe("C:\\Windows\\System32\\whoami.exe");
    expect(invokedArgs).toEqual(["/user", "/fo", "csv", "/nh"]);

    expect(pipeName("a46c8e2bf8ad1727")).toBe("\\\\.\\pipe\\nodetool-daemon-a46c8e2bf8ad1727");
    expect(isNamedPipePath("\\\\.\\pipe\\nodetool-daemon-a46c8e2bf8ad1727")).toBe(true);
    expect(isNamedPipePath("/tmp/nodetool/a.sock")).toBe(false);

    const endpoint = await endpointFor("C:\\Users\\alice\\AppData\\Local\\NodeTool", DATABASE_FILE_NAME, {
      platform: "win32",
      currentUserSid: () => sid,
      mkdir: async () => undefined,
      folderIdentity: async () => ({ volume: 18446744073709551615n, file: 42n }),
      realpath: async (dir) => dir
    });
    expect(endpoint.socketDir).toBe("");
    expect(endpoint.socket).toBe("\\\\.\\pipe\\nodetool-daemon-a46c8e2bf8ad1727");
    expect(endpoint.database).toBe("C:\\Users\\alice\\AppData\\Local\\NodeTool\\nodetool.sqlite3");
    expect(endpoint.caseRule).toBe("fold");

    await expect(checkEndpointDir("", "win32")).resolves.toBeUndefined();
    // TSA1: pathname-based checkSocketOwner always fails closed on Windows / named pipes
    // (ownership must be verified on the single connected handle via connectVerifiedWindowsPipe).
    await expect(checkSocketOwner(endpoint.socket, "win32")).rejects.toMatchObject({
      code: "endpoint_dir",
      details: { subject: "pipe_owner" }
    });
    await expect(checkSocketOwner("C:\\not-a-pipe", "win32")).rejects.toMatchObject({
      code: "endpoint_dir",
      details: { subject: "pipe_owner" }
    });
  });

  it("TSA1 & P2-NEW1: checkSocketOwner always fails closed on named pipes and Windows pipe helper uses .NET Framework 4.x compatible Stopwatch", async () => {
    const pipe = "\\\\.\\pipe\\nodetool-daemon-a46c8e2bf8ad1727";
    await expect(checkSocketOwner(pipe, "win32")).rejects.toMatchObject({
      code: "endpoint_dir",
      details: { subject: "pipe_owner" }
    });
    // Also fails closed on non-win32 if a named pipe path is passed
    await expect(checkSocketOwner(pipe, "darwin")).rejects.toMatchObject({
      code: "endpoint_dir",
      details: { subject: "pipe_owner" }
    });

    // P2-NEW1: Stock Windows powershell.exe runs .NET Framework 4.x where
    // Environment.TickCount64 does not exist. Verify the bridge source uses
    // System.Diagnostics.Stopwatch instead.
    expect(WINDOWS_VERIFIED_PIPE_BRIDGE_PS).not.toContain("TickCount64");
    expect(WINDOWS_VERIFIED_PIPE_BRIDGE_PS).toContain("using System.Diagnostics;");
    expect(WINDOWS_VERIFIED_PIPE_BRIDGE_PS).toContain("Stopwatch.StartNew()");
    expect(WINDOWS_VERIFIED_PIPE_BRIDGE_PS).toContain("ElapsedMilliseconds");
  });

  it("TSA1: connectVerifiedWindowsPipe verifies ownership on the single connected handle before allowing I/O", async () => {
    const pipe = "\\\\.\\pipe\\nodetool-daemon-a46c8e2bf8ad1727";

    // Fail closed on non-win32 when no bridge spawner is injected
    await expect(connectVerifiedWindowsPipe(pipe, { platform: "darwin" })).rejects.toMatchObject({
      code: "endpoint_dir",
      details: { subject: "pipe_owner" }
    });

    function makeFakeBridge(statusLine: string): {
      bridge: WindowsPipeBridgeProcess;
      stdin: PassThrough;
      stdout: PassThrough;
      stderr: PassThrough;
      kill: ReturnType<typeof vi.fn>;
      ref: ReturnType<typeof vi.fn>;
      unref: ReturnType<typeof vi.fn>;
    } {
      const emitter = new EventEmitter();
      const stdin = new PassThrough();
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      const kill = vi.fn(() => {
        emitter.emit("exit", 0);
        return true;
      });
      const ref = vi.fn();
      const unref = vi.fn();
      const bridge: WindowsPipeBridgeProcess = {
        stdin,
        stdout,
        stderr,
        kill,
        ref,
        unref,
        once: emitter.once.bind(emitter),
        removeListener: emitter.removeListener.bind(emitter)
      };
      process.nextTick(() => {
        stderr.write(`${statusLine}\n`);
        if (statusLine !== "VERIFIED") {
          emitter.emit("exit", 1);
        }
      });
      return { bridge, stdin, stdout, stderr, kill, ref, unref };
    }

    // Wrong owner SID fails closed and kills bridge before returning any socket
    const wrongOwner = makeFakeBridge("PIPE_OWNER_MISMATCH");
    await expect(
      connectVerifiedWindowsPipe(pipe, { platform: "win32", spawnBridge: () => wrongOwner.bridge })
    ).rejects.toMatchObject({ code: "endpoint_dir", details: { subject: "pipe_owner" } });
    expect(wrongOwner.kill).toHaveBeenCalled();

    // Missing pipe maps to NOT_LISTENING, busy maps to BACKLOG_FULL
    const notFound = makeFakeBridge("NOT_FOUND");
    await expect(
      connectVerifiedWindowsPipe(pipe, { platform: "win32", spawnBridge: () => notFound.bridge })
    ).rejects.toMatchObject({ code: NOT_LISTENING });

    const busy = makeFakeBridge("PIPE_BUSY");
    await expect(
      connectVerifiedWindowsPipe(pipe, { platform: "win32", spawnBridge: () => busy.bridge })
    ).rejects.toMatchObject({ code: BACKLOG_FULL, retryable: true });

    // Verified single handle relays bytes bidirectionally and forwards ref/unref/destroy
    const ok = makeFakeBridge("VERIFIED");
    const sock = await connectVerifiedWindowsPipe(pipe, {
      platform: "win32",
      spawnBridge: () => ok.bridge
    });
    const received: Buffer[] = [];
    sock.on("data", (chunk: Buffer) => received.push(chunk));
    sock.write(Buffer.from("hello-frame"));
    ok.stdout.write(Buffer.from("welcome-frame"));
    await new Promise((r) => setImmediate(r));
    expect(ok.stdin.read()?.toString("utf8")).toBe("hello-frame");
    expect(Buffer.concat(received).toString("utf8")).toBe("welcome-frame");
    sock.unref();
    sock.ref();
    expect(ok.unref).toHaveBeenCalled();
    expect(ok.ref).toHaveBeenCalled();
    sock.destroy();
    expect(sock.destroyed).toBe(true);
    expect(ok.kill).toHaveBeenCalled();
  });
});
