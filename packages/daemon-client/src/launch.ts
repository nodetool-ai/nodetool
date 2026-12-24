// The detached start of daemon.md 6.2 and its status channel, the Node twin
// of native/daemon/client/src/launch_posix.cpp. Node cannot fork twice, so the
// daemon is a child in its own session (setsid) that this process does not
// wait for. Its status pipe is file descriptor 3.
//
// Descriptors: stdin, stdout and stderr of the daemon are /dev/null. On macOS
// libuv starts the child with posix_spawn and POSIX_SPAWN_CLOEXEC_DEFAULT, so
// the daemon gets file descriptors 0 to 3 and no other. On Linux libuv forks,
// and the child keeps every descriptor without FD_CLOEXEC. Node and libuv
// open each descriptor of their own with O_CLOEXEC, so only a descriptor that
// this process inherited without FD_CLOEXEC from its parent reaches the
// daemon. The host that starts a sidecar must not pass it such a descriptor.

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer, type Server, type Socket } from "node:net";
import { dirname, join, posix as posixPath, win32 as win32Path } from "node:path";
import type { Readable } from "node:stream";

import { ClientErrorCode, DaemonError } from "./errors.js";

export const DAEMON_EXECUTABLE_NAME = process.platform === "win32" ? "nodetool-daemon.exe" : "nodetool-daemon";
export const STATUS_PIPE_PREFIX = "\\\\.\\pipe\\nodetool-daemon-status-";
const WINDOWS_EXIT_ACCEPT_GRACE_MS = 250;

/** One launch result: `{result: "serving" | "lost_race" | ..., ...}`. */
export type LaunchResult = Record<string, unknown>;

export interface DaemonBinaryOptions {
  platform?: NodeJS.Platform;
  arch?: string;
  execPath?: string;
  env?: NodeJS.ProcessEnv;
  exists?: (path: string) => boolean;
  resolvePackageDir?: (packageName: string) => string | null;
}

/** Paths discovered from an optionally installed `@nodetool-ai/native-runtime` package. */
export interface OptionalNativeRuntimePaths {
  readonly graphRunner: string | null;
  readonly guestBundle: string | null;
}

/** Optional npm package name holding the prebuilt daemon bundle for one platform/arch pair. */
export function daemonPlatformPackageName(platform: NodeJS.Platform = process.platform, arch: string = process.arch): string {
  return `@nodetool-ai/daemon-${platform}-${arch}`;
}

/** Resolve the installed `@nodetool-ai/daemon-<platform>-<arch>` directory, or null when absent. */
export function daemonPackageDir(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  resolvePackageDir: (packageName: string) => string | null = defaultResolvePackageDir
): string | null {
  return resolvePackageDir(daemonPlatformPackageName(platform, arch));
}

/** Locate any companion executable shipped inside `@nodetool-ai/daemon-<platform>-<arch>/bin/`. */
export function daemonBundledBinary(
  baseName: string,
  options?: Pick<DaemonBinaryOptions, "platform" | "arch" | "exists" | "resolvePackageDir">
): string | null {
  const platform = options?.platform ?? process.platform;
  const arch = options?.arch ?? process.arch;
  const exe = platform === "win32" ? `${baseName}.exe` : baseName;
  const pathOps = platform === "win32" ? win32Path : platform === process.platform ? { dirname, join } : posixPath;
  const exists = options?.exists ?? existsSync;
  const pkgDir = daemonPackageDir(platform, arch, options?.resolvePackageDir);
  if (pkgDir !== null) {
    const inBin = pathOps.join(pkgDir, "bin", exe);
    if (exists(inBin)) {
      return inBin;
    }
    const atRoot = pathOps.join(pkgDir, exe);
    if (exists(atRoot)) {
      return atRoot;
    }
  }
  return null;
}

function executableNameFor(platform: NodeJS.Platform): string {
  return platform === "win32" ? "nodetool-daemon.exe" : "nodetool-daemon";
}

function findPackageRoot(entryPath: string, packageName: string): string | null {
  let dir = dirname(entryPath);
  for (;;) {
    const manifest = join(dir, "package.json");
    if (existsSync(manifest)) {
      try {
        const parsed = JSON.parse(readFileSync(manifest, "utf8")) as { name?: unknown };
        if (parsed.name === packageName) {
          return dir;
        }
      } catch {
        // Keep walking if an intermediate directory has an unreadable package.json.
      }
    }
    const parent = dirname(dir);
    if (parent === dir) {
      return null;
    }
    dir = parent;
  }
}

export function defaultResolvePackageDirFrom(fromPath: string | URL, packageName: string): string | null {
  const req = createRequire(fromPath);
  try {
    return dirname(req.resolve(`${packageName}/package.json`));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code !== "ERR_PACKAGE_PATH_NOT_EXPORTED") {
      // Optional package may not be installed.
      return null;
    }
  }
  try {
    return findPackageRoot(req.resolve(packageName), packageName);
  } catch {
    return null;
  }
}

function defaultResolvePackageDir(packageName: string): string | null {
  return defaultResolvePackageDirFrom(import.meta.url, packageName);
}

/**
 * Optionally locate `nodetool-graph-runner` and `modules/guest.js` from an
 * installed `@nodetool-ai/native-runtime` family without declaring a runtime
 * dependency on `@nodetool-ai/native-runtime`.
 */
export function discoverOptionalNativeRuntime(
  options?: Pick<DaemonBinaryOptions, "platform" | "arch" | "exists" | "resolvePackageDir">
): OptionalNativeRuntimePaths {
  const platform = options?.platform ?? process.platform;
  const arch = options?.arch ?? process.arch;
  const pathOps = platform === "win32" ? win32Path : platform === process.platform ? { dirname, join } : posixPath;
  const exists = options?.exists ?? existsSync;
  const resolvePkg = options?.resolvePackageDir ?? defaultResolvePackageDir;

  const hostPkgDir = resolvePkg("@nodetool-ai/native-runtime");
  const platformPkgName = `@nodetool-ai/native-runtime-${platform}-${arch}`;
  const platformPkgDir = options?.resolvePackageDir
    ? options.resolvePackageDir(platformPkgName)
    : (hostPkgDir !== null
        ? defaultResolvePackageDirFrom(pathOps.join(hostPkgDir, "package.json"), platformPkgName)
        : null) ?? defaultResolvePackageDir(platformPkgName);

  let graphRunner: string | null = null;
  if (platformPkgDir !== null) {
    const runnerExe = platform === "win32" ? "nodetool-graph-runner.exe" : "nodetool-graph-runner";
    const inBin = pathOps.join(platformPkgDir, "bin", runnerExe);
    const atRoot = pathOps.join(platformPkgDir, runnerExe);
    if (exists(inBin)) {
      graphRunner = inBin;
    } else if (exists(atRoot)) {
      graphRunner = atRoot;
    }
  }

  let guestBundle: string | null = null;
  if (hostPkgDir !== null) {
    for (const name of ["guest.bin", "guest.js"]) {
      const candidate = pathOps.join(hostPkgDir, "modules", name);
      if (exists(candidate)) {
        guestBundle = candidate;
        break;
      }
    }
  }
  if (guestBundle === null && platformPkgDir !== null) {
    for (const candidate of [
      pathOps.join(platformPkgDir, "bin", "guest.bin"),
      pathOps.join(platformPkgDir, "bin", "guest.js"),
      pathOps.join(platformPkgDir, "bin", "modules", "guest.bin"),
      pathOps.join(platformPkgDir, "bin", "modules", "guest.js")
    ]) {
      if (exists(candidate)) {
        guestBundle = candidate;
        break;
      }
    }
  }

  return { graphRunner, guestBundle };
}

function hasExplicitGraphRunnerArg(extra: readonly string[]): boolean {
  return extra.some((arg) => arg === "--graph-runner" || arg.startsWith("--graph-runner="));
}

function hasAdjacentGraphRunnerOrAppBundle(
  daemonPath: string | undefined,
  platform: NodeJS.Platform,
  pathOps: { dirname: (p: string) => string; join: (...parts: string[]) => string },
  exists: (path: string) => boolean
): boolean {
  if (!daemonPath) {
    return false;
  }
  let resolvedDaemonPath = daemonPath;
  if (platform === process.platform) {
    try {
      resolvedDaemonPath = realpathSync(daemonPath);
    } catch {
      resolvedDaemonPath = daemonPath;
    }
  }
  const normalized = resolvedDaemonPath.replaceAll("\\", "/");
  const normalizedLower = platform === "win32" ? normalized.toLowerCase() : normalized;
  if (platform === "darwin" && normalized.includes(".app/Contents/")) {
    return true;
  }
  if (
    (platform === "win32" || platform === "linux") &&
    (normalizedLower.includes("/resources/daemon/") || normalizedLower.startsWith("resources/daemon/"))
  ) {
    return true;
  }
  const runnerExe = platform === "win32" ? "nodetool-graph-runner.exe" : "nodetool-graph-runner";
  const daemonDir = pathOps.dirname(resolvedDaemonPath);
  const candidates = [
    pathOps.join(daemonDir, runnerExe),
    pathOps.join(daemonDir, "graph-runner", runnerExe),
    pathOps.join(daemonDir, "..", "graph-runner", runnerExe),
    pathOps.join(daemonDir, "..", "..", "graph-runner", "build", runnerExe),
    pathOps.join(daemonDir, "..", "..", "..", "graph-runner", "build", runnerExe),
    pathOps.join(daemonDir, "..", "..", "node-editor", "build-release", "graph-runner", runnerExe)
  ];
  if (platform === "darwin") {
    candidates.push(pathOps.join(daemonDir, "..", "Helpers", runnerExe));
  }
  return candidates.some((candidate) => exists(candidate));
}

/**
 * Build the environment for spawning `nodetool-daemon`. When triggers are not
 * disabled and the caller did not override `--graph-runner`, fills
 * `NODETOOL_GRAPH_RUNNER_PATH` and `NODETOOL_GUEST_BUNDLE` from an installed
 * `@nodetool-ai/native-runtime` so `nodetool-daemon` advertises `triggers.v1`.
 * Skips injection when launching an app-bundled daemon or a daemon with an
 * adjacent `nodetool-graph-runner`.
 */
export function daemonLaunchEnv(
  extra: readonly string[] = [],
  options?: Pick<DaemonBinaryOptions, "platform" | "arch" | "env" | "exists" | "resolvePackageDir"> & {
    daemonPath?: string;
  }
): NodeJS.ProcessEnv {
  const baseEnv = options?.env ?? process.env;
  const env: NodeJS.ProcessEnv = { ...baseEnv };
  delete env.NODETOOL_SIDECAR_TOKEN;
  delete env.NODETOOL_SIDECAR_URL;
  if (
    extra.includes("--disable-triggers") ||
    baseEnv.NODETOOL_DISABLE_TRIGGERS === "1" ||
    hasExplicitGraphRunnerArg(extra)
  ) {
    return env;
  }

  const explicitRunner = baseEnv.NODETOOL_GRAPH_RUNNER_PATH?.trim() || undefined;
  const legacyRunner = baseEnv.NODETOOL_GRAPH_RUNNER?.trim() || undefined;
  const explicitGuest = baseEnv.NODETOOL_GUEST_BUNDLE?.trim() || undefined;

  if (explicitRunner !== undefined) {
    if (explicitGuest === undefined) {
      const discovered = discoverOptionalNativeRuntime(options);
      if (discovered.graphRunner === explicitRunner && discovered.guestBundle !== null) {
        env.NODETOOL_GUEST_BUNDLE = discovered.guestBundle;
      }
    }
    return env;
  }

  if (legacyRunner !== undefined) {
    env.NODETOOL_GRAPH_RUNNER_PATH = legacyRunner;
    if (explicitGuest === undefined) {
      const discovered = discoverOptionalNativeRuntime(options);
      if (discovered.graphRunner === legacyRunner && discovered.guestBundle !== null) {
        env.NODETOOL_GUEST_BUNDLE = discovered.guestBundle;
      }
    }
    return env;
  }

  const platform = options?.platform ?? process.platform;
  const pathOps = platform === "win32" ? win32Path : platform === process.platform ? { dirname, join } : posixPath;
  const exists = options?.exists ?? existsSync;
  const effectiveDaemonPath = options?.daemonPath?.trim() || baseEnv.NODETOOL_DAEMON_PATH?.trim() || undefined;
  if (hasAdjacentGraphRunnerOrAppBundle(effectiveDaemonPath, platform, pathOps, exists)) {
    return env;
  }

  const discovered = discoverOptionalNativeRuntime(options);
  if (discovered.graphRunner !== null) {
    env.NODETOOL_GRAPH_RUNNER_PATH = discovered.graphRunner;
    if (explicitGuest === undefined && discovered.guestBundle !== null) {
      env.NODETOOL_GUEST_BUNDLE = discovered.guestBundle;
    }
  }
  return env;
}

/**
 * The binary to start: the given path, then NODETOOL_DAEMON_PATH, then
 * `nodetool-daemon` beside this process's executable, then
 * `../Helpers/nodetool-daemon` of a macOS bundle, then the optional platform
 * package `@nodetool-ai/daemon-<platform>-<arch>`, then an installed macOS
 * `Nodetool.app` bundle (`/Applications` or `~/Applications`). Null: none
 * exists. In a sidecar the executable is the Node runtime, not the app, so the
 * sidecar must pass `daemonPath` or set NODETOOL_DAEMON_PATH.
 */
export function daemonBinary(daemonPath?: string, options?: DaemonBinaryOptions): string | null {
  if (daemonPath) {
    return daemonPath;
  }
  const env = options?.env ?? process.env;
  const fromEnv = env.NODETOOL_DAEMON_PATH;
  if (fromEnv) {
    return fromEnv;
  }
  const platform = options?.platform ?? process.platform;
  const arch = options?.arch ?? process.arch;
  const exe = executableNameFor(platform);
  const pathOps = platform === "win32" ? win32Path : platform === process.platform ? { dirname, join } : posixPath;
  const exists = options?.exists ?? existsSync;
  const self = pathOps.dirname(options?.execPath ?? process.execPath);
  const beside = pathOps.join(self, exe);
  if (exists(beside)) {
    return beside;
  }
  if (platform === "darwin") {
    // <App>.app/Contents/MacOS/<exe> -> <App>.app/Contents/Helpers/nodetool-daemon
    const helper = pathOps.join(pathOps.dirname(self), "Helpers", exe);
    if (exists(helper)) {
      return helper;
    }
  }
  const pkgName = daemonPlatformPackageName(platform, arch);
  const pkgDir = (options?.resolvePackageDir ?? defaultResolvePackageDir)(pkgName);
  if (pkgDir !== null) {
    const inBin = pathOps.join(pkgDir, "bin", exe);
    if (exists(inBin)) {
      return inBin;
    }
    const atRoot = pathOps.join(pkgDir, exe);
    if (exists(atRoot)) {
      return atRoot;
    }
  }
  if (platform === "darwin") {
    const systemApp = pathOps.join("/Applications/Nodetool.app/Contents/Resources/daemon", exe);
    if (exists(systemApp)) {
      return systemApp;
    }
    if (env.HOME) {
      const userApp = pathOps.join(env.HOME, "Applications/Nodetool.app/Contents/Resources/daemon", exe);
      if (exists(userApp)) {
        return userApp;
      }
    }
  }
  return null;
}

/** The text a status channel carried, as a launch result. Null: no line. */
export function parseLaunchLine(text: string): LaunchResult | null {
  const end = text.indexOf("\n");
  const line = end === -1 ? text : text.slice(0, end);
  if (!line) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(line);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as LaunchResult) : null;
  } catch {
    return null;
  }
}

function launchDaemonWindows(
  binary: string,
  database: string,
  extra: readonly string[],
  deadline: number,
  signal?: AbortSignal,
  options?: Pick<DaemonBinaryOptions, "platform" | "arch" | "env" | "exists" | "resolvePackageDir">
): Promise<LaunchResult | null> {
  return new Promise((resolvePromise, rejectPromise) => {
    if (signal?.aborted) {
      rejectPromise(stopped());
      return;
    }
    if (!existsSync(binary)) {
      rejectPromise(new DaemonError(ClientErrorCode.daemonNotFound, `the nodetool-daemon executable ${binary} does not exist`));
      return;
    }
    const childEnv = daemonLaunchEnv(extra, { ...options, daemonPath: binary });
    const token = randomBytes(16).toString("hex");
    const pipePath = `${STATUS_PIPE_PREFIX}${token}`;
    let text = "";
    let settled = false;
    let connected = false;
    let statusSocket: Socket | null = null;
    let childProcess: ReturnType<typeof spawn> | null = null;
    let server: Server | null = null;
    let exitTimer: NodeJS.Timeout | undefined;

    const timer = setTimeout(
      () => finish(new DaemonError(ClientErrorCode.startFailed, "the daemon did not report its start in time", { subject: "start_timeout" }, true)),
      Math.max(0, deadline - performance.now())
    );
    const onAbort = (): void => finish(stopped());
    signal?.addEventListener("abort", onAbort, { once: true });

    function finish(outcome: LaunchResult | null | DaemonError): void {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      clearTimeout(exitTimer);
      signal?.removeEventListener("abort", onAbort);
      statusSocket?.destroy();
      server?.close();
      childProcess?.unref();
      if (outcome instanceof DaemonError) {
        rejectPromise(outcome);
      } else {
        resolvePromise(outcome);
      }
    }

    server = createServer((socket) => {
      if (connected || settled) {
        socket.destroy();
        return;
      }
      connected = true;
      clearTimeout(exitTimer);
      exitTimer = undefined;
      statusSocket = socket;
      socket.setEncoding("utf8");
      socket.on("data", (chunk: string) => {
        text += chunk;
        if (text.includes("\n")) {
          finish(parseLaunchLine(text));
        }
      });
      const closed = (): void => {
        setImmediate(() => finish(parseLaunchLine(text)));
      };
      socket.once("end", closed);
      socket.once("close", closed);
      socket.once("error", closed);
    });

    server.once("error", (error: NodeJS.ErrnoException) => {
      finish(new DaemonError(ClientErrorCode.startFailed, `cannot create status pipe ${pipePath}: ${error.message}`));
    });

    server.listen(pipePath, () => {
      if (settled) {
        return;
      }
      childProcess = spawn(binary, ["serve", "--database", database, "--status", token, ...extra], {
        detached: true,
        windowsHide: true,
        env: childEnv,
        stdio: "ignore"
      });
      childProcess.once("error", (error: NodeJS.ErrnoException) => {
        const missing = error.code === "ENOENT" || error.code === "EACCES";
        finish(
          new DaemonError(
            missing ? ClientErrorCode.daemonNotFound : ClientErrorCode.startFailed,
            `cannot start ${binary}: ${error.message}`
          )
        );
      });
      childProcess.once("exit", () => {
        if (!connected && !settled) {
          const graceMs = Math.min(WINDOWS_EXIT_ACCEPT_GRACE_MS, Math.max(0, deadline - performance.now()));
          exitTimer = setTimeout(() => {
            if (!connected && !settled) {
              finish(parseLaunchLine(text));
            }
          }, graceMs);
        }
      });
    });
  });
}

/**
 * Starts `binary serve --database <database> --status <fd|token> <extra>` detached and
 * reads one launch result. Null: the channel closed with no line, so the
 * daemon died. Rejects with `start_failed` at `deadline` (a performance.now()
 * value), with `daemon_not_found` when the binary cannot be started, and with
 * `closed` when `signal` aborts. A daemon that started still runs then.
 */
export function launchDaemon(
  binary: string,
  database: string,
  extra: readonly string[],
  deadline: number,
  signal?: AbortSignal,
  options?: Pick<DaemonBinaryOptions, "platform" | "arch" | "env" | "exists" | "resolvePackageDir">
): Promise<LaunchResult | null> {
  if (process.platform === "win32") {
    return launchDaemonWindows(binary, database, extra, deadline, signal, options);
  }
  return new Promise((resolvePromise, rejectPromise) => {
    if (signal?.aborted) {
      rejectPromise(stopped());
      return;
    }
    if (!existsSync(binary)) {
      rejectPromise(new DaemonError(ClientErrorCode.daemonNotFound, `the nodetool-daemon executable ${binary} does not exist`));
      return;
    }
    const childEnv = daemonLaunchEnv(extra, { ...options, daemonPath: binary });
    let text = "";
    let settled = false;
    const child = spawn(binary, ["serve", "--database", database, "--status", "3", ...extra], {
      detached: true,
      env: childEnv,
      stdio: ["ignore", "ignore", "ignore", "pipe"]
    });
    const channel = child.stdio[3] as Readable | null;
    const timer = setTimeout(
      () => finish(new DaemonError(ClientErrorCode.startFailed, "the daemon did not report its start in time", { subject: "start_timeout" }, true)),
      Math.max(0, deadline - performance.now())
    );
    const onAbort = (): void => finish(stopped());
    signal?.addEventListener("abort", onAbort, { once: true });

    function finish(outcome: LaunchResult | null | DaemonError): void {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      channel?.destroy();
      // The daemon outlives this process. It is not waited for.
      child.unref();
      if (outcome instanceof DaemonError) {
        rejectPromise(outcome);
      } else {
        resolvePromise(outcome);
      }
    }

    child.once("error", (error: NodeJS.ErrnoException) => {
      const missing = error.code === "ENOENT" || error.code === "EACCES";
      finish(
        new DaemonError(
          missing ? ClientErrorCode.daemonNotFound : ClientErrorCode.startFailed,
          `cannot start ${binary}: ${error.message}`
        )
      );
    });
    if (channel === null) {
      finish(new DaemonError(ClientErrorCode.startFailed, "the status channel of the daemon did not open"));
      return;
    }
    channel.setEncoding("utf8");
    channel.on("data", (chunk: string) => {
      text += chunk;
      if (text.includes("\n")) {
        finish(parseLaunchLine(text));
      }
    });
    // A spawn failure also closes the channel. The next turn lets its `error` event win.
    const closed = (): void => {
      setImmediate(() => finish(parseLaunchLine(text)));
    };
    channel.once("end", closed);
    channel.once("close", closed);
    channel.once("error", closed);
  });
}

/** The error of a discovery that the client's close() stopped. */
export function stopped(): DaemonError {
  return new DaemonError(ClientErrorCode.closed, "the daemon client is closed");
}

/** True when no process has this id. A process of another user counts as present. */
export function processGone(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}
