// Single-handle verified Windows named-pipe transport (TSA1).
//
// Node.js `net.Socket` on Windows does not expose the underlying Win32 pipe
// HANDLE to JavaScript, so checking ownership after `net.createConnection` by
// reopening the pipe name introduces a TOCTOU race and fails against servers
// with a single available pipe instance.
//
// Instead, on Windows this module spawns a minimal per-connection helper that:
//   1. Calls `CreateFileW` ONCE with `FILE_FLAG_OVERLAPPED | SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION`
//      (retrying `WaitNamedPipeW` up to 2 s on `ERROR_PIPE_BUSY`, matching `transport_win.cpp`).
//   2. Verifies `GetFileType(h) == FILE_TYPE_PIPE` and `GetSecurityInfo(h, SE_KERNEL_OBJECT, OWNER_SECURITY_INFORMATION)`
//      matches `WindowsIdentity.GetCurrent().User.Value` on THAT EXACT handle.
//   3. Closes the handle and exits non-zero (fail-closed) on any mismatch or error
//      BEFORE any `hello` frame is written.
//   4. Only after verification succeeds, prints `VERIFIED\n` on stderr and pumps
//      bytes bidirectionally between stdin/stdout and that exact verified handle.

import { spawn, type ChildProcessByStdio } from "node:child_process";
import { EventEmitter } from "node:events";
import { win32 as win32Path } from "node:path";
import type { Readable, Writable } from "node:stream";

import { isNamedPipePath, windowsSystem32Binary } from "./endpoint.js";
import { BACKLOG_FULL, ClientErrorCode, DaemonError, NOT_LISTENING } from "./errors.js";
import { stopped } from "./launch.js";

const VERIFY_TIMEOUT_MS = 5_000;

function hasRef(stream: Readable | Writable): stream is (Readable | Writable) & { ref(): void } {
  return "ref" in stream && typeof stream.ref === "function";
}

function hasUnref(stream: Readable | Writable): stream is (Readable | Writable) & { unref(): void } {
  return "unref" in stream && typeof stream.unref === "function";
}

/**
 * Minimal bidirectional stream contract shared by `net.Socket` (POSIX) and
 * {@link VerifiedWindowsPipeSocket} (Windows verified named pipes).
 */
export interface DaemonSocket extends EventEmitter {
  readonly destroyed: boolean;
  write(chunk: Uint8Array | Buffer): boolean;
  end(): this;
  end(chunk: Uint8Array | Buffer): this;
  pause(): this;
  resume(): this;
  cork(): void;
  uncork(): void;
  ref(): this;
  unref(): this;
  destroy(): this;
}

export type WindowsPipeBridgeProcess = Pick<
  ChildProcessByStdio<Writable, Readable, Readable>,
  "stdin" | "stdout" | "stderr" | "kill" | "ref" | "unref" | "once" | "removeListener"
>;

export interface WindowsPipeConnectOptions {
  platform?: NodeJS.Platform;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Injectable helper process spawner for cross-platform unit tests. */
  spawnBridge?: (pipePath: string) => WindowsPipeBridgeProcess;
}

/** @internal PowerShell/.NET Framework 4.x+ single-handle named-pipe bridge script. */
export const WINDOWS_VERIFIED_PIPE_BRIDGE_PS = `
Add-Type -TypeDefinition @"
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Win32.SafeHandles;

public static class NodetoolVerifiedPipeBridge {
  const uint GENERIC_READ = 0x80000000;
  const uint GENERIC_WRITE = 0x40000000;
  const uint READ_CONTROL = 0x00020000;
  const uint OPEN_EXISTING = 3;
  const uint FILE_FLAG_OVERLAPPED = 0x40000000;
  const uint SECURITY_SQOS_PRESENT = 0x00100000;
  const uint SECURITY_IDENTIFICATION = 0x00010000;
  const uint FILE_TYPE_PIPE = 3;
  const int SE_KERNEL_OBJECT = 6;
  const uint OWNER_SECURITY_INFORMATION = 1;
  const int ERROR_FILE_NOT_FOUND = 2;
  const int ERROR_PIPE_BUSY = 231;
  const int ERROR_SEM_TIMEOUT = 121;

  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern IntPtr CreateFileW(string name, uint access, uint share, IntPtr sa, uint disp, uint flags, IntPtr tpl);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool WaitNamedPipeW(string name, uint timeout);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern uint GetFileType(IntPtr h);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool CloseHandle(IntPtr h);
  [DllImport("advapi32.dll", SetLastError = true)]
  static extern uint GetSecurityInfo(IntPtr h, int objectType, uint secInfo, out IntPtr pSidOwner, IntPtr pSidGroup, IntPtr pDacl, IntPtr pSacl, out IntPtr pSd);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern IntPtr LocalFree(IntPtr hMem);

  static bool VerifyOwner(IntPtr handle) {
    IntPtr pSid;
    IntPtr pSd;
    if (GetSecurityInfo(handle, SE_KERNEL_OBJECT, OWNER_SECURITY_INFORMATION, out pSid, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, out pSd) != 0) {
      return false;
    }
    try {
      if (pSid == IntPtr.Zero) return false;
      string ownerSid = new SecurityIdentifier(pSid).Value;
      var current = WindowsIdentity.GetCurrent();
      if (current == null || current.User == null) return false;
      return string.Equals(ownerSid, current.User.Value, StringComparison.OrdinalIgnoreCase);
    } finally {
      if (pSd != IntPtr.Zero) LocalFree(pSd);
    }
  }

  public static int Run(string path) {
    IntPtr handle = IntPtr.Zero;
    var sw = Stopwatch.StartNew();
    const long budgetMs = 2000;
    while (true) {
      handle = CreateFileW(path, GENERIC_READ | GENERIC_WRITE | READ_CONTROL, 0, IntPtr.Zero, OPEN_EXISTING,
                           FILE_FLAG_OVERLAPPED | SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION, IntPtr.Zero);
      if (handle != IntPtr.Zero && handle != new IntPtr(-1)) break;
      int err = Marshal.GetLastWin32Error();
      if (err == ERROR_FILE_NOT_FOUND) { Console.Error.WriteLine("NOT_FOUND"); return 2; }
      if (err != ERROR_PIPE_BUSY) { Console.Error.WriteLine("OPEN_ERROR:" + err); return 3; }
      long remaining = budgetMs - sw.ElapsedMilliseconds;
      if (remaining <= 0) { Console.Error.WriteLine("PIPE_BUSY"); return 4; }
      if (!WaitNamedPipeW(path, (uint)remaining)) {
        int waitErr = Marshal.GetLastWin32Error();
        if (waitErr == ERROR_FILE_NOT_FOUND) { Console.Error.WriteLine("NOT_FOUND"); return 2; }
        if (waitErr != ERROR_SEM_TIMEOUT) { Console.Error.WriteLine("OPEN_ERROR:" + waitErr); return 3; }
      }
    }
    if (GetFileType(handle) != FILE_TYPE_PIPE) {
      CloseHandle(handle);
      Console.Error.WriteLine("NOT_A_PIPE");
      return 5;
    }
    if (!VerifyOwner(handle)) {
      CloseHandle(handle);
      Console.Error.WriteLine("PIPE_OWNER_MISMATCH");
      return 6;
    }
    using (var safe = new SafeFileHandle(handle, true))
    using (var pipe = new FileStream(safe, FileAccess.ReadWrite, 4096, true))
    using (var stdin = Console.OpenStandardInput())
    using (var stdout = Console.OpenStandardOutput()) {
      Console.Error.WriteLine("VERIFIED");
      Console.Error.Flush();
      var cts = new CancellationTokenSource();
      var t1 = Task.Run(async () => {
        byte[] buf = new byte[65536];
        try {
          while (true) {
            int n = await stdin.ReadAsync(buf, 0, buf.Length, cts.Token);
            if (n <= 0) break;
            await pipe.WriteAsync(buf, 0, n, cts.Token);
            await pipe.FlushAsync(cts.Token);
          }
        } catch {}
        finally { cts.Cancel(); }
      });
      var t2 = Task.Run(async () => {
        byte[] buf = new byte[65536];
        try {
          while (true) {
            int n = await pipe.ReadAsync(buf, 0, buf.Length, cts.Token);
            if (n <= 0) break;
            await stdout.WriteAsync(buf, 0, n, cts.Token);
            await stdout.FlushAsync(cts.Token);
          }
        } catch {}
        finally { cts.Cancel(); }
      });
      Task.WhenAny(t1, t2).GetAwaiter().GetResult();
      cts.Cancel();
    }
    return 0;
  }
}
"@
[Environment]::Exit([NodetoolVerifiedPipeBridge]::Run($env:NODETOOL_PIPE_PATH))
`.trim();

function defaultSpawnWindowsBridge(pipePath: string): WindowsPipeBridgeProcess {
  const powershell = windowsSystem32Binary(win32Path.join("WindowsPowerShell", "v1.0", "powershell.exe"));
  return spawn(
    powershell,
    ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_VERIFIED_PIPE_BRIDGE_PS],
    {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, NODETOOL_PIPE_PATH: pipePath }
    }
  );
}

class VerifiedWindowsPipeSocket extends EventEmitter implements DaemonSocket {
  private _destroyed = false;
  private closedEmitted = false;
  private flowing = false;
  private explicitlyPaused = false;
  private readonly buffered: Buffer[] = [];
  private eofPending = false;
  private flushing = false;

  constructor(private readonly child: WindowsPipeBridgeProcess) {
    super();
    child.stdout.pause();
    child.stdout.on("data", (chunk: Buffer) => {
      if (this._destroyed) {
        return;
      }
      if (!this.flowing || this.buffered.length > 0) {
        this.buffered.push(chunk);
        return;
      }
      this.emit("data", chunk);
    });
    const onEnd = (): void => {
      if (this._destroyed) {
        return;
      }
      if (this.buffered.length > 0 || this.child.stdout.readableLength > 0) {
        this.eofPending = true;
        if (this.flowing) {
          this.scheduleFlush();
        }
        return;
      }
      this.emitCloseOnce();
    };
    child.stdout.once("end", onEnd);
    child.stdout.once("close", onEnd);
    child.stdout.on("error", onEnd);
    child.stdin.on("error", () => undefined);
    child.once("close", onEnd);
    child.once("error", onEnd);
  }

  override addListener(eventName: string | symbol, listener: (...args: unknown[]) => void): this {
    super.addListener(eventName, listener);
    if (eventName === "data" && !this.explicitlyPaused && !this.flowing && !this._destroyed) {
      this.resume();
    }
    return this;
  }

  override on(eventName: string | symbol, listener: (...args: unknown[]) => void): this {
    return this.addListener(eventName, listener);
  }

  override prependListener(eventName: string | symbol, listener: (...args: unknown[]) => void): this {
    super.prependListener(eventName, listener);
    if (eventName === "data" && !this.explicitlyPaused && !this.flowing && !this._destroyed) {
      this.resume();
    }
    return this;
  }

  get destroyed(): boolean {
    return this._destroyed;
  }

  write(chunk: Uint8Array | Buffer): boolean {
    if (this._destroyed) {
      return false;
    }
    return this.child.stdin.write(chunk);
  }

  end(chunk?: Uint8Array | Buffer): this {
    if (this._destroyed) {
      return this;
    }
    if (chunk !== undefined) {
      this.child.stdin.end(chunk);
    } else {
      this.child.stdin.end();
    }
    return this;
  }

  pause(): this {
    this.flowing = false;
    this.explicitlyPaused = true;
    this.child.stdout.pause();
    return this;
  }

  resume(): this {
    if (this._destroyed) {
      return this;
    }
    this.explicitlyPaused = false;
    this.flowing = true;
    if (this.buffered.length > 0 || this.eofPending) {
      this.scheduleFlush();
    } else {
      this.child.stdout.resume();
    }
    return this;
  }

  cork(): void {
    this.child.stdin.cork();
  }

  uncork(): void {
    this.child.stdin.uncork();
  }

  ref(): this {
    this.child.ref();
    for (const stream of [this.child.stdin, this.child.stdout, this.child.stderr]) {
      if (hasRef(stream)) {
        stream.ref();
      }
    }
    return this;
  }

  unref(): this {
    this.child.unref();
    for (const stream of [this.child.stdin, this.child.stdout, this.child.stderr]) {
      if (hasUnref(stream)) {
        stream.unref();
      }
    }
    return this;
  }

  destroy(): this {
    if (this._destroyed) {
      return this;
    }
    this._destroyed = true;
    this.flowing = false;
    this.buffered.length = 0;
    this.eofPending = false;
    this.child.stdin.destroy();
    this.child.stdout.destroy();
    this.child.stderr.destroy();
    try {
      this.child.kill();
    } catch {
      // Already exited.
    }
    this.emitCloseOnce();
    return this;
  }

  private scheduleFlush(): void {
    if (this.flushing) {
      return;
    }
    this.flushing = true;
    process.nextTick(() => {
      this.flushing = false;
      while (this.flowing && !this._destroyed && this.buffered.length > 0) {
        const chunk = this.buffered.shift();
        if (chunk !== undefined) {
          this.emit("data", chunk);
        }
      }
      if (!this.flowing || this._destroyed) {
        return;
      }
      if (this.child.stdout.readableLength > 0) {
        this.child.stdout.resume();
        return;
      }
      if (this.eofPending && this.buffered.length === 0) {
        this.emitCloseOnce();
        return;
      }
      this.child.stdout.resume();
    });
  }

  private emitCloseOnce(): void {
    if (this.closedEmitted) {
      return;
    }
    this.closedEmitted = true;
    this._destroyed = true;
    this.flowing = false;
    this.emit("close");
  }
}

function mapBridgeStatusError(pipePath: string, line: string): DaemonError {
  if (line === "NOT_FOUND") {
    return new DaemonError(NOT_LISTENING, `no daemon listens at ${pipePath}`);
  }
  if (line === "PIPE_BUSY") {
    return new DaemonError(BACKLOG_FULL, `the daemon at ${pipePath} is busy`, undefined, true);
  }
  if (line.startsWith("OPEN_ERROR:")) {
    return new DaemonError(ClientErrorCode.offline, `connect ${pipePath}: Win32 error ${line.slice("OPEN_ERROR:".length)}`);
  }
  if (line === "NOT_A_PIPE") {
    return new DaemonError(ClientErrorCode.endpointDir, `${pipePath} is not a Windows named pipe`, { subject: "pipe_owner" });
  }
  return new DaemonError(
    ClientErrorCode.endpointDir,
    "the daemon pipe belongs to another user or its owner could not be verified",
    { subject: "pipe_owner" }
  );
}

/**
 * Connect to a Windows named pipe by opening a single handle, verifying
 * `GetFileType == FILE_TYPE_PIPE` and owner SID on that exact connected handle,
 * and returning a {@link DaemonSocket} only after ownership is confirmed.
 * Always fails closed when ownership cannot be verified.
 */
export function connectVerifiedWindowsPipe(
  pipePath: string,
  options: WindowsPipeConnectOptions = {}
): Promise<DaemonSocket> {
  if (!isNamedPipePath(pipePath)) {
    return Promise.reject(
      new DaemonError(ClientErrorCode.endpointDir, `${pipePath} is not a Windows named pipe`, { subject: "pipe_owner" })
    );
  }
  const platform = options.platform ?? process.platform;
  if (platform !== "win32" && options.spawnBridge === undefined) {
    return Promise.reject(
      new DaemonError(
        ClientErrorCode.endpointDir,
        "cannot verify Windows named-pipe owner on this platform",
        { subject: "pipe_owner" }
      )
    );
  }
  if (options.signal?.aborted) {
    return Promise.reject(stopped());
  }

  let child: WindowsPipeBridgeProcess;
  try {
    child = (options.spawnBridge ?? defaultSpawnWindowsBridge)(pipePath);
  } catch {
    return Promise.reject(
      new DaemonError(
        ClientErrorCode.endpointDir,
        "the daemon pipe owner could not be verified",
        { subject: "pipe_owner" }
      )
    );
  }

  return new Promise<DaemonSocket>((resolve, reject) => {
    let settled = false;
    let stderrBuf = "";

    const cleanup = (): void => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      child.stderr.removeListener("data", onStderr);
      child.stderr.removeListener("end", onClose);
      child.stderr.removeListener("close", onClose);
      child.removeListener("close", onClose);
      child.removeListener("error", onError);
    };

    const fail = (error: DaemonError): void => {
      if (settled) return;
      settled = true;
      cleanup();
      try {
        child.kill();
      } catch {
        // Already exited.
      }
      reject(error);
    };

    const onAbort = (): void => fail(stopped());
    const timer = setTimeout(
      () =>
        fail(
          new DaemonError(
            ClientErrorCode.endpointDir,
            "timed out verifying the daemon pipe owner",
            { subject: "pipe_owner" }
          )
        ),
      options.timeoutMs ?? VERIFY_TIMEOUT_MS
    );
    options.signal?.addEventListener("abort", onAbort, { once: true });

    const onStderr = (chunk: Buffer | string): void => {
      stderrBuf += typeof chunk === "string" ? chunk : chunk.toString("utf8");
      const newline = stderrBuf.indexOf("\n");
      if (newline === -1) {
        return;
      }
      const line = stderrBuf.slice(0, newline).trim();
      if (line === "VERIFIED") {
        settled = true;
        cleanup();
        // Keep draining stderr so the bridge never blocks on stderr writes.
        child.stderr.resume();
        resolve(new VerifiedWindowsPipeSocket(child));
      } else {
        fail(mapBridgeStatusError(pipePath, line));
      }
    };

    const onClose = (): void => {
      if (child.stderr.readableLength > 0) {
        const remaining = child.stderr.read() as Buffer | string | null;
        if (remaining !== null) {
          stderrBuf += typeof remaining === "string" ? remaining : remaining.toString("utf8");
        }
      }
      const line = stderrBuf.split("\n")[0]?.trim() ?? "";
      fail(mapBridgeStatusError(pipePath, line));
    };

    const onError = (): void => {
      fail(
        new DaemonError(
          ClientErrorCode.endpointDir,
          "the daemon pipe owner could not be verified",
          { subject: "pipe_owner" }
        )
      );
    };

    child.stderr.on("data", onStderr);
    child.stderr.once("end", onClose);
    child.stderr.once("close", onClose);
    child.once("close", onClose);
    child.once("error", onError);
  });
}
