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
import { accessSync, constants, existsSync, readFileSync, realpathSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { dirname, join, posix as posixPath, win32 as win32Path } from "node:path";
import type { Readable } from "node:stream";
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
  isDaemonAbsolutePathEnvKey,
  isSidecarCredentialEnvKey,
  isValidAbsoluteEnvPath
} from "@nodetool-ai/native-services/process";

import { ClientErrorCode, DaemonError } from "./errors.js";

export type { ResolvedService };

export const DAEMON_EXECUTABLE_NAME = binaryFilename("nodetool-daemon", process.platform);
export const STATUS_PIPE_PREFIX = "\\\\.\\pipe\\nodetool-daemon-status-";
const WINDOWS_EXIT_ACCEPT_GRACE_MS = 250;

/** One launch result: `{result: "serving" | "lost_race" | ..., ...}`. */
export type LaunchResult = Record<string, unknown>;

export interface DaemonBinaryOptions {
  platform?: NodeJS.Platform;
  arch?: string;
  execPath?: string;
  env?: Readonly<NodeJS.ProcessEnv>;
  invocationDir?: string;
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

/** Options accepted by `daemonLaunchEnv()` and `launchDaemon()`. */
export interface DaemonLaunchEnvOptions extends DiscoverOptionalNativeRuntimeOptions {
  readonly env?: Readonly<NodeJS.ProcessEnv>;
  readonly daemonPath?: string;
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

/**
 * Build the environment for spawning `nodetool-daemon`. Strips sidecar
 * credentials and rejects runtime path overrides with surrounding whitespace
 * or non-absolute paths (`ASTRA2-18`). When triggers are enabled and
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
  const env: NodeJS.ProcessEnv = {};

  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined || isSidecarCredentialEnvKey(key)) {
      continue;
    }
    if (isDaemonAbsolutePathEnvKey(key) && !isValidAbsoluteEnvPath(value, platform)) {
      continue;
    }
    env[key] = value;
  }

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

function validateLaunchBinaryPath(binary: string): DaemonError | null {
  if (!isValidAbsoluteEnvPath(binary, process.platform)) {
    return new DaemonError(
      ClientErrorCode.daemonNotFound,
      `the nodetool-daemon executable path must be absolute without surrounding whitespace: ${binary}`,
      { subject: "invalid_override", reason: "invalid_override", executable: binary }
    );
  }
  if (!existsSync(binary)) {
    return new DaemonError(
      ClientErrorCode.daemonNotFound,
      `the nodetool-daemon executable ${binary} does not exist`,
      { subject: "invalid_override", reason: "invalid_override", executable: binary }
    );
  }
  if (!isExecutableOnDisk(binary, process.platform)) {
    return new DaemonError(
      ClientErrorCode.daemonNotFound,
      `the nodetool-daemon executable ${binary} is not executable`,
      { subject: "not_executable", reason: "not_executable", executable: binary }
    );
  }
  return null;
}

function launchDaemonWindows(
  binary: string,
  database: string,
  extra: readonly string[],
  deadline: number,
  signal?: AbortSignal,
  options?: Omit<DaemonLaunchEnvOptions, "daemonPath">
): Promise<LaunchResult | null> {
  return new Promise((resolvePromise, rejectPromise) => {
    if (signal?.aborted) {
      rejectPromise(stopped());
      return;
    }
    const pathProblem = validateLaunchBinaryPath(binary);
    if (pathProblem !== null) {
      rejectPromise(pathProblem);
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
  options?: Omit<DaemonLaunchEnvOptions, "daemonPath">
): Promise<LaunchResult | null> {
  if (process.platform === "win32") {
    return launchDaemonWindows(binary, database, extra, deadline, signal, options);
  }
  return new Promise((resolvePromise, rejectPromise) => {
    if (signal?.aborted) {
      rejectPromise(stopped());
      return;
    }
    const pathProblem = validateLaunchBinaryPath(binary);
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
