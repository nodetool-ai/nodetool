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

import { spawn, type ChildProcessByStdio } from "node:child_process";
import { randomBytes } from "node:crypto";
import { accessSync, constants, existsSync, readFileSync, realpathSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { dirname, join, posix as posixPath, win32 as win32Path } from "node:path";
import type { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import {
  binaryFilename,
  platformPackageName
} from "@nodetool-ai/native-services/catalog";
import {
  resolvePackageDirFrom,
  resolveService,
  type ResolvedService
} from "@nodetool-ai/native-services/locator";
import {
  buildDaemonColdStartEnv,
  buildWindowsDaemonWmiEnv,
  DAEMON_COLD_START_ENV_KEYS,
  DAEMON_COLD_START_ENV_PREFIXES,
  DAEMON_DEV_LOADER_ENV_KEYS,
  DAEMON_DEV_LOADER_ENV_PREFIXES,
  isDevLoaderEnvKey,
  isSidecarCredentialEnvKey,
  isValidAbsoluteEnvPath,
  WINDOWS_DAEMON_WMI_ENV_KEYS
} from "@nodetool-ai/native-services/process";

import { windowsSystem32Binary } from "./endpoint.js";
import { ClientErrorCode, DaemonError } from "./errors.js";

export type { ResolvedService };

export const DAEMON_EXECUTABLE_NAME = binaryFilename("nodetool-daemon", process.platform);
export const STATUS_PIPE_PREFIX = "\\\\.\\pipe\\nodetool-daemon-status-";
const DEFAULT_MODULE_DIR = dirname(fileURLToPath(import.meta.url));
const WINDOWS_EXIT_ACCEPT_GRACE_MS = 250;

/** Explicit dev opt-in environment variable unlocking gated loader/sanitizer/test vars. */
export const DAEMON_ALLOW_DEV_ENV_VAR = "NODETOOL_DAEMON_ALLOW_DEV_ENV";

/**
 * Exact 12-variable WMI allowlist from `@nodetool-ai/native-services/process`,
 * matching `kDaemonVariables` in `native/daemon/client/src/launch_win.cpp` (`OP-ARCH-14`).
 */
export const WINDOWS_WMI_DAEMON_ENV_ALLOWLIST = WINDOWS_DAEMON_WMI_ENV_KEYS;

const COLD_START_DAEMON_ENV_EXACT = new Set<string>(DAEMON_COLD_START_ENV_KEYS);
const COLD_START_DAEMON_ENV_UPPER = new Set<string>(
  DAEMON_COLD_START_ENV_KEYS.map((name) => name.toUpperCase())
);
const DEV_LOADER_DAEMON_ENV_EXACT = new Set<string>(DAEMON_DEV_LOADER_ENV_KEYS);
const DEV_LOADER_DAEMON_ENV_UPPER = new Set<string>(
  DAEMON_DEV_LOADER_ENV_KEYS.map((name) => name.toUpperCase())
);

const WINDOWS_HELPER_ENV_KEYS = new Set<string>([
  "SYSTEMROOT",
  "WINDIR",
  "PATH",
  "TEMP",
  "TMP",
  "COMSPEC",
  "PATHEXT"
]);

/** One launch result: `{result: "serving" | "lost_race" | ..., ...}`. */
export type LaunchResult = Record<string, unknown>;

export interface DaemonColdStartFilterOptions {
  /**
   * Permit dev/loader/sanitizer/test variables (`LD_LIBRARY_PATH`, `DYLD_*`,
   * `ASAN_OPTIONS`, `UBSAN_OPTIONS`, `LSAN_OPTIONS`, `TSAN_OPTIONS`,
   * `NODETOOL_DAEMON_TEST_*`, `NODETOOL_DAEMON_CRASH_RECOVERY_MARKER`).
   * Defaults to `false` in production unless `NODETOOL_DAEMON_ALLOW_DEV_ENV=1`
   * is explicitly set in the base environment.
   */
  readonly allowDevLoaderEnv?: boolean;
}

export interface WindowsDaemonLaunchRequest {
  readonly binary: string;
  readonly commandLine: string;
  readonly env: Readonly<Record<string, string>>;
  readonly wmiEnv: readonly string[];
}

export interface WindowsDaemonLaunchResult {
  readonly ok: boolean;
  readonly method: "breakaway" | "wmi";
  readonly pid?: number;
  readonly errorCode?: number;
  readonly message?: string;
}

export type WindowsDaemonLauncher = (
  request: WindowsDaemonLaunchRequest,
  signal?: AbortSignal
) => Promise<WindowsDaemonLaunchResult>;

export type WindowsLaunchHelperProcess = Pick<
  ChildProcessByStdio<Writable, Readable, Readable>,
  "stdin" | "stdout" | "stderr" | "kill" | "once" | "removeListener"
>;

export interface DaemonBinaryOptions {
  platform?: NodeJS.Platform;
  arch?: string;
  execPath?: string;
  env?: Readonly<NodeJS.ProcessEnv>;
  invocationDir?: string;
  moduleDir?: string;
  expectedVersion?: string;
  exists?: (path: string) => boolean;
  isFile?: (path: string) => boolean;
  isDirectory?: (path: string) => boolean;
  isExecutable?: (path: string) => boolean;
  readFile?: (path: string) => string;
  resolvePackageDir?: (packageName: string) => string | null;
}

/** Options accepted by the strict typed `resolveDaemonService()` adapter. */
export interface ResolveDaemonServiceOptions extends DaemonBinaryOptions {
  readonly managedHostRoot?: string;
  readonly managedHostExecutable?: string;
  readonly home?: string;
  readonly requireCompanionAssets?: boolean;
}

/** Options accepted by `discoverOptionalNativeRuntime()`. */
export type DiscoverOptionalNativeRuntimeOptions = Pick<
  DaemonBinaryOptions,
  "platform" | "arch" | "expectedVersion" | "exists" | "isFile" | "isDirectory" | "isExecutable" | "readFile" | "resolvePackageDir"
> & {
  /** Optional explicit or adjacent `nodetool-graph-runner` executable to validate as a complete compatibility unit. */
  readonly graphRunnerPath?: string;
  /** Optional explicit `NODETOOL_GUEST_BUNDLE` override validated alongside its sibling `<stem>.assets/` directory. */
  readonly guestBundle?: string;
};

/** Options accepted by `daemonLaunchEnv()`. */
export interface DaemonLaunchEnvOptions extends DiscoverOptionalNativeRuntimeOptions {
  readonly env?: Readonly<NodeJS.ProcessEnv>;
  readonly daemonPath?: string;
  /** Override dev/loader/sanitizer/test env forwarding (default `false` unless `NODETOOL_DAEMON_ALLOW_DEV_ENV=1`). */
  readonly allowDevLoaderEnv?: boolean;
}

/** Options accepted by `launchDaemon()`. */
export interface DaemonLaunchOptions extends DaemonLaunchEnvOptions {
  /** Override Windows breakaway/WMI process creator (primarily for unit tests). */
  readonly launchWindows?: WindowsDaemonLauncher;
  /** Override named-pipe prefix on Windows (primarily for cross-platform unit tests). */
  readonly statusPipePrefix?: string;
  /** Override liveness check for a launched Windows daemon PID (primarily for unit tests). */
  readonly isProcessGone?: (pid: number) => boolean;
}

/** Paths discovered from an optionally installed `@nodetool-ai/native-runtime` package. */
export interface OptionalNativeRuntimePaths {
  readonly graphRunner: string | null;
  readonly guestBundle: string | null;
}

function pathOpsFor(platform: NodeJS.Platform): {
  dirname: (p: string) => string;
  join: (...parts: string[]) => string;
} {
  return platform === "win32"
    ? win32Path
    : platform === process.platform
      ? { dirname, join }
      : posixPath;
}

/** Optional npm package name holding the prebuilt daemon bundle for one platform/arch pair. */
export function daemonPlatformPackageName(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): string {
  return platformPackageName("daemon", platform, arch);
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
  const exe = binaryFilename(baseName, platform);
  const pathOps = pathOpsFor(platform);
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

export function defaultResolvePackageDirFrom(
  fromPath: string | URL,
  packageName: string
): string | null {
  return resolvePackageDirFrom(fromPath, packageName);
}

function defaultResolvePackageDir(packageName: string): string | null {
  return resolvePackageDirFrom(import.meta.url, packageName);
}

function hasSurroundingWhitespace(value: string): boolean {
  return value.length > 0 && value !== value.trim();
}

function readEnvValue(
  env: Readonly<NodeJS.ProcessEnv>,
  key: string,
  platform: NodeJS.Platform
): string | undefined {
  if (platform !== "win32") {
    return env[key];
  }
  const lower = key.toLowerCase();
  let matched: string | undefined;
  for (const [entryKey, entryValue] of Object.entries(env)) {
    if (entryKey.toLowerCase() === lower) {
      matched = entryValue;
    }
  }
  return matched;
}

function deleteEnvKey(
  target: NodeJS.ProcessEnv,
  key: string,
  platform: NodeJS.Platform
): void {
  if (platform !== "win32") {
    delete target[key];
    return;
  }
  const lower = key.toLowerCase();
  for (const existing of Object.keys(target)) {
    if (existing.toLowerCase() === lower) {
      delete target[existing];
    }
  }
}

function pathsEqualForPlatform(a: string, b: string, platform: NodeJS.Platform): boolean {
  const normA = a.replaceAll("\\", "/");
  const normB = b.replaceAll("\\", "/");
  if (platform === "win32") {
    if (normA.toLowerCase() === normB.toLowerCase()) {
      return true;
    }
  } else if (normA === normB) {
    return true;
  }
  if (platform === process.platform) {
    try {
      const realA = realpathSync(a);
      const realB = realpathSync(b);
      return platform === "win32"
        ? realA.toLowerCase() === realB.toLowerCase()
        : realA === realB;
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Optionally locate or validate `nodetool-graph-runner`, its matching guest
 * bundle, and sibling `<stem>.assets/` directory as one strict compatibility
 * unit without declaring a runtime dependency on `@nodetool-ai/native-runtime`.
 *
 * When `options.graphRunnerPath` is supplied, validates that executable with
 * its own companion guest + `guest.assets/` (or its matching npm host guest
 * when pointing to the installed npm package runner); an independent guest is
 * permitted ONLY via an explicit validated `options.guestBundle`.
 *
 * Returns `{ graphRunner: null, guestBundle: null }` whenever the runner or
 * guest is absent, whitespace-padded, relative, non-executable, mismatched,
 * missing its companion guest bundle, or missing `<stem>.assets/`.
 */
export function discoverOptionalNativeRuntime(
  options?: DiscoverOptionalNativeRuntimeOptions
): OptionalNativeRuntimePaths {
  const platform = options?.platform ?? process.platform;
  const arch = options?.arch ?? process.arch;
  const explicitGuest = options?.guestBundle;
  if (explicitGuest !== undefined && explicitGuest.length > 0) {
    if (!isValidAbsoluteEnvPath(explicitGuest, platform)) {
      return { graphRunner: null, guestBundle: null };
    }
  }
  const explicitRunner = options?.graphRunnerPath;
  if (explicitRunner !== undefined && explicitRunner.length > 0) {
    if (!isValidAbsoluteEnvPath(explicitRunner, platform)) {
      return { graphRunner: null, guestBundle: null };
    }
  }

  const normalizedGuest =
    explicitGuest !== undefined && explicitGuest.length > 0 ? explicitGuest : undefined;
  const normalizedRunner =
    explicitRunner !== undefined && explicitRunner.length > 0 ? explicitRunner : undefined;

  const baseResolveOptions = {
    platform,
    arch,
    execPath: "",
    env: {},
    resolveFrom: import.meta.url,
    resolvePackageDir: options?.resolvePackageDir,
    expectedVersion: options?.expectedVersion,
    requireCompanionAssets: true,
    requireGuestAssets: true,
    exists: options?.exists,
    isFile: options?.isFile,
    isDirectory: options?.isDirectory,
    isExecutable: options?.isExecutable,
    readFile: options?.readFile
  };

  if (normalizedRunner !== undefined) {
    const resolved = resolveService("nodetool-graph-runner", {
      ...baseResolveOptions,
      explicitPath: normalizedRunner,
      guestBundle: normalizedGuest
    });
    if (resolved.status === "found") {
      const guestBundle = resolved.assets["guestBundle"] ?? null;
      const guestAssets = resolved.assets["guestAssets"] ?? null;
      if (guestBundle !== null && guestAssets !== null) {
        return {
          graphRunner: resolved.executable,
          guestBundle
        };
      }
    }
    // When explicit runner points directly at the installed npm platform
    // package binary and no explicit guest override was given, accept the
    // matching npm compatibility unit (host modules/guest.{bin,js} + guest.assets/).
    if (normalizedGuest === undefined) {
      const npmResolved = resolveService("nodetool-graph-runner", baseResolveOptions);
      if (npmResolved.status === "found") {
        const guestBundle = npmResolved.assets["guestBundle"] ?? null;
        const guestAssets = npmResolved.assets["guestAssets"] ?? null;
        if (
          guestBundle !== null &&
          guestAssets !== null &&
          pathsEqualForPlatform(normalizedRunner, npmResolved.executable, platform)
        ) {
          return {
            graphRunner: npmResolved.executable,
            guestBundle
          };
        }
      }
    }
    return { graphRunner: null, guestBundle: null };
  }

  const resolved = resolveService("nodetool-graph-runner", {
    ...baseResolveOptions,
    guestBundle: normalizedGuest
  });
  if (resolved.status !== "found") {
    return { graphRunner: null, guestBundle: null };
  }
  const guestBundle = resolved.assets["guestBundle"] ?? null;
  const guestAssets = resolved.assets["guestAssets"] ?? null;
  if (guestBundle === null || guestAssets === null) {
    return { graphRunner: null, guestBundle: null };
  }
  return {
    graphRunner: resolved.executable,
    guestBundle
  };
}

function hasExplicitGraphRunnerArg(extra: readonly string[]): boolean {
  return extra.some((arg) => arg === "--graph-runner" || arg.startsWith("--graph-runner="));
}

function resolveCanonicalDaemonPath(daemonPath: string, platform: NodeJS.Platform): string {
  if (platform === process.platform) {
    try {
      return realpathSync(daemonPath);
    } catch {
      return daemonPath;
    }
  }
  return daemonPath;
}

function isAppBundledDaemonPath(resolvedDaemonPath: string, platform: NodeJS.Platform): boolean {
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
  return false;
}

function adjacentGraphRunnerCandidates(
  resolvedDaemonPath: string,
  platform: NodeJS.Platform,
  pathOps: { dirname: (p: string) => string; join: (...parts: string[]) => string }
): readonly string[] {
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
    candidates.push(
      pathOps.join(daemonDir, "..", "Helpers", runnerExe),
      pathOps.join(daemonDir, "..", "..", "Helpers", runnerExe)
    );
  }
  return candidates;
}

function isExecutableOnDisk(filePath: string, platform: NodeJS.Platform): boolean {
  if (!existsSync(filePath)) {
    return false;
  }
  if (platform === "win32") {
    return true;
  }
  try {
    accessSync(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function resolveAllowDevLoaderEnv(
  baseEnv: Readonly<NodeJS.ProcessEnv>,
  platform: NodeJS.Platform,
  explicitAllow: boolean | undefined
): boolean {
  if (explicitAllow !== undefined) {
    return explicitAllow;
  }
  return readEnvValue(baseEnv, DAEMON_ALLOW_DEV_ENV_VAR, platform)?.trim() === "1";
}

/**
 * True when an environment variable name is permitted in a cold-started
 * daemon's environment under the unified `@nodetool-ai/native-services/process`
 * contract (`D3` / `F16` / `ASTRA-10`). Always rejects `NODETOOL_SIDECAR_*`
 * (case-insensitively) and gates dynamic loader, sanitizer, and test variables
 * behind `allowDevLoaderEnv: true` (default `false` in production).
 */
export function isAllowedDaemonColdStartEnvVar(
  name: string,
  platform: NodeJS.Platform = process.platform,
  options?: DaemonColdStartFilterOptions
): boolean {
  if (!name || isSidecarCredentialEnvKey(name)) {
    return false;
  }
  const allowDevLoader = options?.allowDevLoaderEnv === true;
  if (!allowDevLoader && isDevLoaderEnvKey(name)) {
    return false;
  }
  if (platform === "win32") {
    const upper = name.toUpperCase();
    if (
      COLD_START_DAEMON_ENV_UPPER.has(upper) ||
      DAEMON_COLD_START_ENV_PREFIXES.some((prefix) => upper.startsWith(prefix.toUpperCase()))
    ) {
      return true;
    }
    if (!allowDevLoader) {
      return false;
    }
    return (
      DEV_LOADER_DAEMON_ENV_UPPER.has(upper) ||
      DAEMON_DEV_LOADER_ENV_PREFIXES.some((prefix) => upper.startsWith(prefix.toUpperCase()))
    );
  }
  if (
    COLD_START_DAEMON_ENV_EXACT.has(name) ||
    DAEMON_COLD_START_ENV_PREFIXES.some((prefix) => name.startsWith(prefix))
  ) {
    return true;
  }
  if (!allowDevLoader) {
    return false;
  }
  return (
    DEV_LOADER_DAEMON_ENV_EXACT.has(name) ||
    DAEMON_DEV_LOADER_ENV_PREFIXES.some((prefix) => name.startsWith(prefix))
  );
}

/**
 * Filter a parent environment down to the unified cold-start daemon contract
 * via `buildDaemonColdStartEnv()` from `@nodetool-ai/native-services/process`.
 */
export function filterDaemonColdStartEnv(
  baseEnv: Readonly<NodeJS.ProcessEnv>,
  platform: NodeJS.Platform = process.platform,
  options?: DaemonColdStartFilterOptions
): NodeJS.ProcessEnv {
  return buildDaemonColdStartEnv({
    baseEnv,
    platform,
    allowDevLoaderEnv: resolveAllowDevLoaderEnv(baseEnv, platform, options?.allowDevLoaderEnv)
  });
}

/**
 * Extract the exact 12-variable `NAME=value` list passed to
 * `Win32_ProcessStartup.EnvironmentVariables` on the Windows WMI fallback path,
 * reusing `buildWindowsDaemonWmiEnv()` from `@nodetool-ai/native-services/process`
 * so direct Windows launches and WMI fallback launches enforce identical
 * absolute-path and whitespace validation (`ASTRA2-18`).
 */
export function buildWindowsWmiDaemonEnv(env: Readonly<NodeJS.ProcessEnv>): string[] {
  return [...buildWindowsDaemonWmiEnv(env)];
}

/**
 * Quote one Windows CreateProcessW command-line argument, matching
 * `transport::win::quoteArgument` in `native/daemon/client/src/transport_win.cpp`.
 */
export function quoteWindowsArgument(text: string): string {
  if (text.length > 0 && !/[ \t\n\v"]/.test(text)) {
    return text;
  }
  let out = '"';
  let backslashes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "\\") {
      backslashes += 1;
      continue;
    }
    out += "\\".repeat(ch === '"' ? backslashes * 2 + 1 : backslashes);
    out += ch;
    backslashes = 0;
  }
  out += "\\".repeat(backslashes * 2);
  out += '"';
  return out;
}

/**
 * Build the environment for spawning `nodetool-daemon`. Filters the parent
 * environment through `buildDaemonColdStartEnv()` from
 * `@nodetool-ai/native-services/process` (preserving `SECRETS_MASTER_KEY`,
 * `NODETOOL_DISABLE_TRIGGERS`, validated absolute runtime path overrides, and
 * required OS/user/locale vars while stripping `NODETOOL_SIDECAR_*`, unrelated
 * provider keys, relative or whitespace-padded path overrides, and gated
 * dev/loader vars; `F16` / `ASTRA2-18`). When triggers are enabled and
 * `--graph-runner` is not passed, validates the complete runner + guest +
 * `<stem>.assets/` compatibility unit through `discoverOptionalNativeRuntime()`
 * before forwarding `NODETOOL_GRAPH_RUNNER_PATH` and `NODETOOL_GUEST_BUNDLE`,
 * allowing an independent guest only via an explicit validated
 * `NODETOOL_GUEST_BUNDLE` (`ASTRA2-7`).
 */
export function daemonLaunchEnv(
  extra: readonly string[] = [],
  options?: DaemonLaunchEnvOptions
): NodeJS.ProcessEnv {
  const baseEnv = options?.env ?? process.env;
  const platform = options?.platform ?? process.platform;
  const env: NodeJS.ProcessEnv = buildDaemonColdStartEnv({
    baseEnv,
    platform,
    allowDevLoaderEnv: resolveAllowDevLoaderEnv(baseEnv, platform, options?.allowDevLoaderEnv)
  });

  if (
    extra.includes("--disable-triggers") ||
    readEnvValue(baseEnv, "NODETOOL_DISABLE_TRIGGERS", platform) === "1" ||
    hasExplicitGraphRunnerArg(extra)
  ) {
    return env;
  }

  const rawPrimaryRunner = readEnvValue(baseEnv, "NODETOOL_GRAPH_RUNNER_PATH", platform);
  const rawLegacyRunner = readEnvValue(baseEnv, "NODETOOL_GRAPH_RUNNER", platform);
  const rawGuest = readEnvValue(baseEnv, "NODETOOL_GUEST_BUNDLE", platform);

  // Clear trigger runtime vars up front; forward them ONLY after validating the complete unit.
  deleteEnvKey(env, "NODETOOL_GRAPH_RUNNER_PATH", platform);
  deleteEnvKey(env, "NODETOOL_GRAPH_RUNNER", platform);
  deleteEnvKey(env, "NODETOOL_GUEST_BUNDLE", platform);

  let validatedGuestOverride: string | undefined;
  if (rawGuest !== undefined && rawGuest.length > 0) {
    if (!isValidAbsoluteEnvPath(rawGuest, platform)) {
      return env;
    }
    validatedGuestOverride = rawGuest;
  }

  const hasPrimaryRunner = rawPrimaryRunner !== undefined && rawPrimaryRunner.length > 0;
  const hasLegacyRunner = rawLegacyRunner !== undefined && rawLegacyRunner.length > 0;
  if (hasPrimaryRunner || hasLegacyRunner) {
    const rawRunner = hasPrimaryRunner ? rawPrimaryRunner : rawLegacyRunner;
    if (rawRunner === undefined || !isValidAbsoluteEnvPath(rawRunner, platform)) {
      return env;
    }
    const unit = discoverOptionalNativeRuntime({
      ...options,
      graphRunnerPath: rawRunner,
      guestBundle: validatedGuestOverride
    });
    if (unit.graphRunner !== null && unit.guestBundle !== null) {
      env.NODETOOL_GRAPH_RUNNER_PATH = unit.graphRunner;
      env.NODETOOL_GUEST_BUNDLE = unit.guestBundle;
    }
    return env;
  }

  const pathOps = pathOpsFor(platform);
  const rawOptionDaemonPath = options?.daemonPath;
  const rawEnvDaemonPath = readEnvValue(baseEnv, "NODETOOL_DAEMON_PATH", platform);
  const effectiveDaemonPath =
    rawOptionDaemonPath !== undefined && isValidAbsoluteEnvPath(rawOptionDaemonPath, platform)
      ? rawOptionDaemonPath
      : rawEnvDaemonPath !== undefined && isValidAbsoluteEnvPath(rawEnvDaemonPath, platform)
        ? rawEnvDaemonPath
        : undefined;

  if (effectiveDaemonPath !== undefined) {
    const resolvedDaemonPath = resolveCanonicalDaemonPath(effectiveDaemonPath, platform);
    const checkPresent =
      options?.isFile ??
      options?.exists ??
      ((candidate: string): boolean => existsSync(candidate));
    const existingAdjacentRunners = adjacentGraphRunnerCandidates(
      resolvedDaemonPath,
      platform,
      pathOps
    ).filter((candidate) => checkPresent(candidate));

    if (existingAdjacentRunners.length > 0) {
      for (const candidate of existingAdjacentRunners) {
        const unit = discoverOptionalNativeRuntime({
          ...options,
          graphRunnerPath: candidate,
          guestBundle: validatedGuestOverride
        });
        if (unit.graphRunner !== null && unit.guestBundle !== null) {
          env.NODETOOL_GRAPH_RUNNER_PATH = unit.graphRunner;
          env.NODETOOL_GUEST_BUNDLE = unit.guestBundle;
          return env;
        }
      }
      // Incomplete adjacent runner must neither be forwarded nor cross-paired with an unrelated npm runner.
      return env;
    }

    if (isAppBundledDaemonPath(resolvedDaemonPath, platform)) {
      return env;
    }
  }

  const discovered = discoverOptionalNativeRuntime({
    ...options,
    guestBundle: validatedGuestOverride
  });
  if (discovered.graphRunner !== null && discovered.guestBundle !== null) {
    env.NODETOOL_GRAPH_RUNNER_PATH = discovered.graphRunner;
    env.NODETOOL_GUEST_BUNDLE = discovered.guestBundle;
  }
  return env;
}

/**
 * Resolve `nodetool-daemon` and its companion assets (`modules/descriptors.json`,
 * `modules/migrate.bin`, `nodetool-migrate`) as one typed compatibility unit
 * via `@nodetool-ai/native-services/locator`.
 */
export function resolveDaemonService(
  daemonPath?: string,
  options?: ResolveDaemonServiceOptions
): ResolvedService {
  const platform = options?.platform ?? process.platform;
  const env = options?.env ?? process.env;
  if (daemonPath !== undefined && hasSurroundingWhitespace(daemonPath)) {
    return {
      status: "invalid",
      service: "nodetool-daemon",
      source: "explicit",
      executable: daemonPath,
      assets: {},
      reason: "invalid_override",
      detail: `Explicit nodetool-daemon path must not have leading or trailing whitespace: ${daemonPath}`
    };
  }
  if (daemonPath === undefined || daemonPath.length === 0) {
    const rawEnvDaemon = readEnvValue(env, "NODETOOL_DAEMON_PATH", platform);
    if (rawEnvDaemon !== undefined && hasSurroundingWhitespace(rawEnvDaemon)) {
      return {
        status: "invalid",
        service: "nodetool-daemon",
        source: "env",
        executable: rawEnvDaemon,
        assets: {},
        reason: "invalid_override",
        detail: `Environment override NODETOOL_DAEMON_PATH must not have leading or trailing whitespace: ${rawEnvDaemon}`
      };
    }
  }
  return resolveService("nodetool-daemon", {
    explicitPath: daemonPath,
    invocationDir: options?.invocationDir,
    managedHostRoot: options?.managedHostRoot,
    managedHostExecutable: options?.managedHostExecutable,
    platform,
    arch: options?.arch,
    execPath: options?.execPath,
    home:
      options?.home ??
      (options?.env !== undefined ? (options.env.HOME ?? options.env.USERPROFILE ?? "") : undefined),
    env,
    resolveFrom: import.meta.url,
    moduleDir: options?.moduleDir ?? (platform === process.platform ? DEFAULT_MODULE_DIR : undefined),
    resolvePackageDir: options?.resolvePackageDir,
    expectedVersion: options?.expectedVersion,
    requireCompanionAssets: options?.requireCompanionAssets ?? true,
    exists: options?.exists,
    isFile: options?.isFile,
    isDirectory: options?.isDirectory,
    isExecutable: options?.isExecutable,
    readFile: options?.readFile
  });
}

/**
 * The validated binary to start: explicit `daemonPath`, then
 * `NODETOOL_DAEMON_PATH`, then `nodetool-daemon` beside this process's
 * executable, then `../Helpers/nodetool-daemon` of a macOS bundle, then the
 * optional platform package `@nodetool-ai/daemon-<platform>-<arch>`, then an
 * installed macOS `Nodetool.app` bundle (`/Applications` or `~/Applications`).
 *
 * Fails closed (`null`) on missing, relative, bare, non-executable, or
 * companion-incomplete installations without falling through from invalid
 * overrides.
 */
export function daemonBinary(daemonPath?: string, options?: DaemonBinaryOptions): string | null {
  if (options?.exists === undefined) {
    const resolved = resolveDaemonService(daemonPath, {
      ...options,
      requireCompanionAssets: true
    });
    return resolved.status === "found" ? resolved.executable : null;
  }

  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  if (daemonPath !== undefined && hasSurroundingWhitespace(daemonPath)) {
    return null;
  }
  if (daemonPath === undefined || daemonPath.length === 0) {
    const rawEnvDaemon = readEnvValue(env, "NODETOOL_DAEMON_PATH", platform);
    if (rawEnvDaemon !== undefined && hasSurroundingWhitespace(rawEnvDaemon)) {
      return null;
    }
  }
  const arch = options.arch ?? process.arch;
  const pathOps = pathOpsFor(platform);
  const exists = options.exists;
  const exe = binaryFilename("nodetool-daemon", platform);
  const expectedPkgName = daemonPlatformPackageName(platform, arch);
  const rawResolvePkg = options.resolvePackageDir ?? defaultResolvePackageDir;
  let syntheticManifestPath: string | null = null;

  const compatResolvePackageDir = (packageName: string): string | null => {
    const dir = rawResolvePkg(packageName);
    if (dir === null) {
      return null;
    }
    if (!exists(pathOps.join(dir, "bin", exe)) && !exists(pathOps.join(dir, exe))) {
      return null;
    }
    const manifestPath = pathOps.join(dir, "package.json");
    if (!exists(manifestPath)) {
      syntheticManifestPath = manifestPath;
    }
    return dir;
  };

  const resolved = resolveService("nodetool-daemon", {
    explicitPath: daemonPath,
    invocationDir: options.invocationDir,
    platform,
    arch,
    execPath: options.execPath ?? process.execPath,
    env,
    home: env.HOME ?? "",
    resolveFrom: import.meta.url,
    moduleDir: options.moduleDir ?? (platform === process.platform ? DEFAULT_MODULE_DIR : undefined),
    resolvePackageDir: compatResolvePackageDir,
    expectedVersion: options.expectedVersion,
    requireCompanionAssets: false,
    isFile:
      options.isFile ??
      ((filePath: string): boolean => filePath === syntheticManifestPath || exists(filePath)),
    isDirectory: options.isDirectory ?? ((filePath: string): boolean => exists(filePath)),
    isExecutable: options.isExecutable ?? ((filePath: string): boolean => exists(filePath)),
    readFile:
      options.readFile ??
      ((filePath: string): string =>
        filePath === syntheticManifestPath
          ? JSON.stringify({ name: expectedPkgName })
          : readFileSync(filePath, "utf8"))
  });

  return resolved.status === "found" ? resolved.executable : null;
}

/**
 * Build the structured `DaemonError` for a non-`found` `resolveDaemonService()`
 * result (`invalid` installation/override or `unavailable` service).
 */
export function daemonResolutionError(
  resolved: Exclude<ResolvedService, { readonly status: "found" }>
): DaemonError {
  if (resolved.status === "invalid") {
    const details: Record<string, string> = {
      subject: "invalid_daemon_installation",
      service: resolved.service,
      source: resolved.source,
      reason: resolved.reason,
      detail: resolved.detail
    };
    if (resolved.executable !== undefined) {
      details.executable = resolved.executable;
    }
    return new DaemonError(
      ClientErrorCode.daemonNotFound,
      `invalid nodetool-daemon installation (${resolved.reason}): ${resolved.detail}`,
      details
    );
  }
  return new DaemonError(
    ClientErrorCode.daemonNotFound,
    resolved.detail,
    {
      subject: "daemon_unavailable",
      service: resolved.service,
      reason: resolved.reason
    }
  );
}

/**
 * Check whether a validated `nodetool-daemon` installation is available for
 * backend selection, failing closed on an `invalid` override or broken
 * installation (`OPUS-3`).
 *
 * Returns `false` without probing or throwing when `NODETOOL_DAEMON === "0"`.
 * Otherwise returns `true` for `"found"`, `false` for `"unavailable"`, and
 * throws `daemonResolutionError(resolved)` for `"invalid"`.
 */
export function hasDaemonBinaryOrThrow(
  daemonPath?: string,
  options?: ResolveDaemonServiceOptions
): boolean {
  const env = options?.env ?? process.env;
  const platform = options?.platform ?? process.platform;
  if (readEnvValue(env, "NODETOOL_DAEMON", platform) === "0") {
    return false;
  }
  const resolved = resolveDaemonService(daemonPath, {
    ...options,
    requireCompanionAssets: options?.requireCompanionAssets ?? true
  });
  if (resolved.status === "found") {
    return true;
  }
  if (resolved.status === "invalid") {
    throw daemonResolutionError(resolved);
  }
  return false;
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

function validateLaunchBinaryPath(
  binary: string,
  platform: NodeJS.Platform = process.platform,
  options?: Pick<DaemonLaunchOptions, "exists" | "isExecutable" | "launchWindows">
): DaemonError | null {
  if (!isValidAbsoluteEnvPath(binary, platform)) {
    return new DaemonError(
      ClientErrorCode.daemonNotFound,
      `the nodetool-daemon executable path must be absolute without surrounding whitespace: ${binary}`,
      { subject: "invalid_override", reason: "invalid_override", executable: binary }
    );
  }
  if (options?.launchWindows !== undefined) {
    const checkExists = options.exists ?? existsSync;
    if (!checkExists(binary)) {
      return new DaemonError(
        ClientErrorCode.daemonNotFound,
        `the nodetool-daemon executable ${binary} does not exist`,
        { subject: "invalid_override", reason: "invalid_override", executable: binary }
      );
    }
    if (options.isExecutable !== undefined && !options.isExecutable(binary)) {
      return new DaemonError(
        ClientErrorCode.daemonNotFound,
        `the nodetool-daemon executable ${binary} is not executable`,
        { subject: "not_executable", reason: "not_executable", executable: binary }
      );
    }
    return null;
  }
  if (!existsSync(binary)) {
    return new DaemonError(
      ClientErrorCode.daemonNotFound,
      `the nodetool-daemon executable ${binary} does not exist`,
      { subject: "invalid_override", reason: "invalid_override", executable: binary }
    );
  }
  if (!isExecutableOnDisk(binary, platform)) {
    return new DaemonError(
      ClientErrorCode.daemonNotFound,
      `the nodetool-daemon executable ${binary} is not executable`,
      { subject: "not_executable", reason: "not_executable", executable: binary }
    );
  }
  return null;
}

/**
 * @internal Windows PowerShell/.NET launcher matching `native/daemon/client/src/launch_win.cpp`:
 * tries `CreateProcessW` with `DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP |
 * CREATE_BREAKAWAY_FROM_JOB | CREATE_UNICODE_ENVIRONMENT` and the filtered cold-start
 * environment block, and on `ERROR_ACCESS_DENIED` (5) falls back to WMI
 * `Win32_Process.Create` with `ShowWindow = 0` (`SW_HIDE`) and the 12-variable
 * `WINDOWS_WMI_DAEMON_ENV_ALLOWLIST`. Payload arrives as UTF-8 JSON on stdin
 * (via `[Console]::OpenStandardInput()` so headless/no-console sessions never
 * fail on `SetConsoleCP`) and secrets never appear on a command line.
 */
export const WINDOWS_BREAKAWAY_LAUNCH_PS = String.raw`
$utf8 = [System.Text.UTF8Encoding]::new($false)
$reader = [System.IO.StreamReader]::new([Console]::OpenStandardInput(), $utf8)
$rawInput = $reader.ReadToEnd()
$reader.Dispose()
function Write-JsonOut($obj) {
  $json = ($obj | ConvertTo-Json -Compress) + [char]10
  $bytes = $utf8.GetBytes($json)
  $stdout = [Console]::OpenStandardOutput()
  $stdout.Write($bytes, 0, $bytes.Length)
  $stdout.Flush()
}
$payload = $rawInput | ConvertFrom-Json
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class NodetoolBreakawayLauncher {
  const uint DETACHED_PROCESS = 0x00000008;
  const uint CREATE_NEW_PROCESS_GROUP = 0x00000200;
  const uint CREATE_UNICODE_ENVIRONMENT = 0x00000400;
  const uint CREATE_BREAKAWAY_FROM_JOB = 0x01000000;

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct STARTUPINFOW {
    public int cb;
    public string lpReserved;
    public string lpDesktop;
    public string lpTitle;
    public int dwX;
    public int dwY;
    public int dwXSize;
    public int dwYSize;
    public int dwXCountChars;
    public int dwYCountChars;
    public int dwFillAttribute;
    public int dwFlags;
    public short wShowWindow;
    public short cbReserved2;
    public IntPtr lpReserved2;
    public IntPtr hStdInput;
    public IntPtr hStdOutput;
    public IntPtr hStdError;
  }

  [StructLayout(LayoutKind.Sequential)]
  struct PROCESS_INFORMATION {
    public IntPtr hProcess;
    public IntPtr hThread;
    public int dwProcessId;
    public int dwThreadId;
  }

  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CreateProcessW(
    string lpApplicationName,
    StringBuilder lpCommandLine,
    IntPtr lpProcessAttributes,
    IntPtr lpThreadAttributes,
    bool bInheritHandles,
    uint dwCreationFlags,
    IntPtr lpEnvironment,
    string lpCurrentDirectory,
    ref STARTUPINFOW lpStartupInfo,
    out PROCESS_INFORMATION lpProcessInformation
  );

  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool CloseHandle(IntPtr hObject);

  public static int[] Launch(string binary, string commandLine, string[] envEntries) {
    Array.Sort(envEntries, (a, b) => {
      int ia = a.IndexOf('=');
      int ib = b.IndexOf('=');
      string ka = ia >= 0 ? a.Substring(0, ia) : a;
      string kb = ib >= 0 ? b.Substring(0, ib) : b;
      return StringComparer.OrdinalIgnoreCase.Compare(ka, kb);
    });
    var sb = new StringBuilder();
    foreach (string entry in envEntries) {
      if (!string.IsNullOrEmpty(entry)) {
        sb.Append(entry);
        sb.Append('\0');
      }
    }
    if (sb.Length == 0) {
      sb.Append('\0');
    }
    sb.Append('\0');
    byte[] envBytes = Encoding.Unicode.GetBytes(sb.ToString());
    IntPtr envPtr = Marshal.AllocHGlobal(envBytes.Length);
    try {
      Marshal.Copy(envBytes, 0, envPtr, envBytes.Length);
      var si = new STARTUPINFOW();
      si.cb = Marshal.SizeOf(typeof(STARTUPINFOW));
      PROCESS_INFORMATION pi;
      var cmd = new StringBuilder(commandLine, commandLine.Length + 16);
      uint flags = DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP | CREATE_BREAKAWAY_FROM_JOB | CREATE_UNICODE_ENVIRONMENT;
      bool ok = CreateProcessW(binary, cmd, IntPtr.Zero, IntPtr.Zero, false, flags, envPtr, null, ref si, out pi);
      if (!ok) {
        return new int[] { 0, Marshal.GetLastWin32Error() };
      }
      if (pi.hThread != IntPtr.Zero) CloseHandle(pi.hThread);
      if (pi.hProcess != IntPtr.Zero) CloseHandle(pi.hProcess);
      return new int[] { 1, pi.dwProcessId };
    } finally {
      Marshal.FreeHGlobal(envPtr);
    }
  }
}
'@
$envEntries = [string[]]@($payload.envEntries | Where-Object { $_ -ne $null -and $_ -ne '' })
$launch = [NodetoolBreakawayLauncher]::Launch([string]$payload.binary, [string]$payload.commandLine, $envEntries)
if ($launch[0] -eq 1) {
  Write-JsonOut ([PSCustomObject]@{ ok = $true; method = "breakaway"; pid = [int]$launch[1] })
  exit 0
}
$winErr = [int]$launch[1]
if ($winErr -ne 5) {
  Write-JsonOut ([PSCustomObject]@{ ok = $false; method = "breakaway"; errorCode = $winErr; message = "CreateProcessW failed with Win32 error $winErr" })
  exit 1
}
try {
  $startup = ([wmiclass]"\\.\root\cimv2:Win32_ProcessStartup").CreateInstance()
  $startup.ShowWindow = 0
  $wmiEnv = [string[]]@($payload.wmiEnv | Where-Object { $_ -ne $null -and $_ -ne '' })
  if ($wmiEnv.Count -gt 0) {
    $startup.EnvironmentVariables = $wmiEnv
  }
  $procClass = [wmiclass]"\\.\root\cimv2:Win32_Process"
  $res = $procClass.Create([string]$payload.commandLine, $null, $startup)
  if ([int]$res.ReturnValue -eq 0) {
    Write-JsonOut ([PSCustomObject]@{ ok = $true; method = "wmi"; pid = [int]$res.ProcessId })
    exit 0
  }
  Write-JsonOut ([PSCustomObject]@{ ok = $false; method = "wmi"; errorCode = [int]$res.ReturnValue; message = "Win32_Process.Create returned $($res.ReturnValue)" })
  exit 1
} catch {
  Write-JsonOut ([PSCustomObject]@{ ok = $false; method = "wmi"; errorCode = -1; message = "Win32_Process.Create failed: $($_.Exception.Message)" })
  exit 1
}
`.trim();

function buildWindowsHelperEnv(baseEnv: Readonly<NodeJS.ProcessEnv>): NodeJS.ProcessEnv {
  const helperEnv: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value !== undefined && WINDOWS_HELPER_ENV_KEYS.has(key.toUpperCase())) {
      helperEnv[key] = value;
    }
  }
  helperEnv.PSModulePath = "";
  return helperEnv;
}

function parseWindowsLaunchHelperOutput(stdout: string): WindowsDaemonLaunchResult | null {
  const cleaned = stdout.replace(/^\uFEFF/, "").trim();
  if (!cleaned) {
    return null;
  }
  const lines = cleaned
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const candidates = lines.length > 1 ? [cleaned, lines[lines.length - 1]] : [cleaned];
  for (const candidate of candidates) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        continue;
      }
      if (!("ok" in parsed) || typeof parsed.ok !== "boolean") {
        continue;
      }
      if (!("method" in parsed) || (parsed.method !== "breakaway" && parsed.method !== "wmi")) {
        continue;
      }
      const pid = "pid" in parsed && typeof parsed.pid === "number" && Number.isInteger(parsed.pid) ? parsed.pid : undefined;
      const errorCode =
        "errorCode" in parsed && typeof parsed.errorCode === "number" && Number.isInteger(parsed.errorCode)
          ? parsed.errorCode
          : undefined;
      const message = "message" in parsed && typeof parsed.message === "string" ? parsed.message : undefined;
      const result: {
        ok: boolean;
        method: "breakaway" | "wmi";
        pid?: number;
        errorCode?: number;
        message?: string;
      } = {
        ok: parsed.ok,
        method: parsed.method
      };
      if (pid !== undefined) {
        result.pid = pid;
      }
      if (errorCode !== undefined) {
        result.errorCode = errorCode;
      }
      if (message !== undefined) {
        result.message = message;
      }
      return result;
    } catch {
      // Try next line.
    }
  }
  return null;
}

/**
 * Execute the Windows `CREATE_BREAKAWAY_FROM_JOB` + WMI fallback launcher helper.
 * Exported for deterministic unit testing with an injectable `spawnHelper`.
 */
export function executeWindowsBreakawayLaunch(
  request: WindowsDaemonLaunchRequest,
  options?: {
    readonly signal?: AbortSignal;
    readonly baseEnv?: Readonly<NodeJS.ProcessEnv>;
    readonly spawnHelper?: (
      command: string,
      args: readonly string[],
      env: NodeJS.ProcessEnv
    ) => WindowsLaunchHelperProcess;
  }
): Promise<WindowsDaemonLaunchResult> {
  return new Promise<WindowsDaemonLaunchResult>((resolvePromise, rejectPromise) => {
    if (options?.signal?.aborted) {
      rejectPromise(stopped());
      return;
    }
    const baseEnv = options?.baseEnv ?? process.env;
    const powershell = windowsSystem32Binary(win32Path.join("WindowsPowerShell", "v1.0", "powershell.exe"), baseEnv);
    const encodedCommand = Buffer.from(WINDOWS_BREAKAWAY_LAUNCH_PS, "utf16le").toString("base64");
    const args = ["-NoProfile", "-NonInteractive", "-EncodedCommand", encodedCommand];
    const helperEnv = buildWindowsHelperEnv(baseEnv);
    let helper: WindowsLaunchHelperProcess;
    try {
      helper = options?.spawnHelper
        ? options.spawnHelper(powershell, args, helperEnv)
        : spawn(powershell, args, {
            windowsHide: true,
            stdio: ["pipe", "pipe", "pipe"],
            env: helperEnv
          });
    } catch (error) {
      rejectPromise(
        new DaemonError(
          ClientErrorCode.startFailed,
          `cannot start Windows breakaway launcher: ${(error as Error).message}`
        )
      );
      return;
    }

    let settled = false;
    let stdout = "";
    let stderr = "";

    const cleanup = (): void => {
      options?.signal?.removeEventListener("abort", onAbort);
      helper.removeListener("error", onError);
      helper.removeListener("close", onClose);
    };

    const finish = (outcome: WindowsDaemonLaunchResult | DaemonError): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      if (outcome instanceof DaemonError) {
        try {
          helper.kill();
        } catch {
          // Helper already exited.
        }
        rejectPromise(outcome);
      } else {
        resolvePromise(outcome);
      }
    };

    const onAbort = (): void => finish(stopped());
    options?.signal?.addEventListener("abort", onAbort, { once: true });

    const onError = (error: NodeJS.ErrnoException): void => {
      finish(
        new DaemonError(
          ClientErrorCode.startFailed,
          `cannot start Windows breakaway launcher: ${error.message}`
        )
      );
    };

    const onClose = (): void => {
      const parsed = parseWindowsLaunchHelperOutput(stdout);
      if (parsed !== null) {
        finish(parsed);
        return;
      }
      const detail = stderr.trim() || stdout.trim() || "no structured launcher output";
      finish(
        new DaemonError(
          ClientErrorCode.startFailed,
          `Windows breakaway launcher failed for ${request.binary}: ${detail}`
        )
      );
    };

    helper.stdout.setEncoding("utf8");
    helper.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    helper.stderr.setEncoding("utf8");
    helper.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    helper.stdin.on("error", () => undefined);
    helper.once("error", onError);
    helper.once("close", onClose);

    const envEntries = Object.entries(request.env).map(([key, value]) => `${key}=${value}`);
    const payload = JSON.stringify({
      binary: request.binary,
      commandLine: request.commandLine,
      envEntries,
      wmiEnv: request.wmiEnv
    });
    helper.stdin.end(payload, "utf8");
  });
}

function buildWindowsCommandLine(
  binary: string,
  database: string,
  token: string,
  extra: readonly string[]
): string {
  const parts = [
    quoteWindowsArgument(binary),
    "serve",
    "--database",
    quoteWindowsArgument(database),
    "--status",
    token,
    ...extra.map((arg) => quoteWindowsArgument(arg))
  ];
  return parts.join(" ");
}

function toStringRecord(env: Readonly<NodeJS.ProcessEnv>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) {
      out[key] = value;
    }
  }
  return out;
}

function isWindowsNotFoundResult(result: WindowsDaemonLaunchResult): boolean {
  if (result.method === "breakaway") {
    return result.errorCode === 2 || result.errorCode === 3;
  }
  return result.errorCode === 9;
}

function launchDaemonWindows(
  binary: string,
  database: string,
  extra: readonly string[],
  deadline: number,
  signal?: AbortSignal,
  options?: Omit<DaemonLaunchOptions, "daemonPath">
): Promise<LaunchResult | null> {
  return new Promise((resolvePromise, rejectPromise) => {
    if (signal?.aborted) {
      rejectPromise(stopped());
      return;
    }
    const pathProblem = validateLaunchBinaryPath(binary, "win32", options);
    if (pathProblem !== null) {
      rejectPromise(pathProblem);
      return;
    }
    const baseEnv = options?.env ?? process.env;
    const childEnv = daemonLaunchEnv(extra, { ...options, env: baseEnv, platform: "win32", daemonPath: binary });
    const filteredRecord = toStringRecord(childEnv);
    const wmiEnv = buildWindowsWmiDaemonEnv(childEnv);
    const token = randomBytes(16).toString("hex");
    const pipePath = `${options?.statusPipePrefix ?? STATUS_PIPE_PREFIX}${token}`;
    const commandLine = buildWindowsCommandLine(binary, database, token, extra);
    const checkGone = options?.isProcessGone ?? processGone;
    let text = "";
    let settled = false;
    let connected = false;
    let statusSocket: Socket | null = null;
    let server: Server | null = null;
    let exitTimer: NodeJS.Timeout | undefined;
    let pidWatchTimer: NodeJS.Timeout | undefined;
    const launcherAbort = new AbortController();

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
      if (pidWatchTimer !== undefined) {
        clearInterval(pidWatchTimer);
      }
      signal?.removeEventListener("abort", onAbort);
      launcherAbort.abort();
      statusSocket?.destroy();
      server?.close();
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
      if (pidWatchTimer !== undefined) {
        clearInterval(pidWatchTimer);
        pidWatchTimer = undefined;
      }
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
      const launchImpl: WindowsDaemonLauncher =
        options?.launchWindows ??
        ((req, sig) => executeWindowsBreakawayLaunch(req, { signal: sig, baseEnv }));

      void launchImpl(
        {
          binary,
          commandLine,
          env: filteredRecord,
          wmiEnv
        },
        launcherAbort.signal
      ).then(
        (launchOutcome) => {
          if (settled) {
            return;
          }
          if (!launchOutcome.ok) {
            finish(
              new DaemonError(
                isWindowsNotFoundResult(launchOutcome) ? ClientErrorCode.daemonNotFound : ClientErrorCode.startFailed,
                `cannot start ${binary}: ${launchOutcome.message ?? `error ${String(launchOutcome.errorCode ?? "unknown")}`}`
              )
            );
            return;
          }
          const pid = launchOutcome.pid ?? 0;
          if (!connected && pid > 0) {
            pidWatchTimer = setInterval(() => {
              if (!connected && !settled && checkGone(pid)) {
                if (pidWatchTimer !== undefined) {
                  clearInterval(pidWatchTimer);
                  pidWatchTimer = undefined;
                }
                const graceMs = Math.min(WINDOWS_EXIT_ACCEPT_GRACE_MS, Math.max(0, deadline - performance.now()));
                exitTimer = setTimeout(() => {
                  if (!connected && !settled) {
                    finish(parseLaunchLine(text));
                  }
                }, graceMs);
                exitTimer.unref?.();
              }
            }, 100);
            pidWatchTimer.unref?.();
          }
        },
        (error: unknown) => {
          if (settled) {
            return;
          }
          if (error instanceof DaemonError) {
            finish(error);
            return;
          }
          finish(
            new DaemonError(
              ClientErrorCode.startFailed,
              `cannot start ${binary}: ${error instanceof Error ? error.message : String(error)}`
            )
          );
        }
      );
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
  options?: Omit<DaemonLaunchOptions, "daemonPath">
): Promise<LaunchResult | null> {
  const platform = options?.platform ?? process.platform;
  if (platform === "win32") {
    return launchDaemonWindows(binary, database, extra, deadline, signal, options);
  }
  return new Promise((resolvePromise, rejectPromise) => {
    if (signal?.aborted) {
      rejectPromise(stopped());
      return;
    }
    const pathProblem = validateLaunchBinaryPath(binary, platform, options);
    if (pathProblem !== null) {
      rejectPromise(pathProblem);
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
