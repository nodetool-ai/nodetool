/**
 * Registration of `nodetool-mcp-relay`, the stdio MCP program of native
 * NodeTool apps (NodeTool Timeline and NodeTool Node Editor), in the config
 * files of local agent clients. Each app has its own entry name
 * (`nodetool-timeline`, `nodetool-node-editor`), so it sits beside the
 * NodeTool server entry that `@nodetool-ai/websocket/mcp-client-config` writes.
 */
import { accessSync, constants, existsSync, readFileSync, statSync } from "node:fs";
import {
  basename,
  dirname,
  join,
  parse,
  posix as posixPath,
  resolve,
  win32 as win32Path
} from "node:path";
import { fileURLToPath } from "node:url";
import {
  daemonBundledBinary,
  daemonPackageDir
} from "@nodetool-ai/daemon-client";
import {
  binaryFilename,
  getServiceSpec,
  NATIVE_SERVICES_CATALOG,
  platformPackageName,
  type ResolutionSource
} from "@nodetool-ai/native-services/catalog";
import {
  isEphemeralCachePath,
  resolveService,
  resolveSidecarNode,
  type ResolvedService,
  type ResolvedSidecarNode,
  type ResolveSidecarNodeOptions
} from "@nodetool-ai/native-services/locator";
import type {
  McpClientId,
  McpLaunch
} from "@nodetool-ai/websocket/mcp-client-config";
import {
  readMcpClientEntry,
  removeMcpClientEntry,
  writeMcpClientEntry
} from "@nodetool-ai/websocket/mcp-client-config";

export type { ResolvedService };

export type NativeRelayTargetId = "timeline" | "node-editor";

export interface NativeRelayTarget {
  id: NativeRelayTargetId;
  serverName: string;
  appTitle: string;
  appBundle: string;
  windowsDir: string;
  relayArgs: readonly string[];
  nativeDir: string;
  buildDirs: readonly string[];
}

export const TIMELINE_SERVER_NAME = "nodetool-timeline";
export const TIMELINE_RELAY_ARGS = ["--app", "timeline"];

export const NODE_EDITOR_SERVER_NAME = "nodetool-node-editor";
export const NODE_EDITOR_RELAY_ARGS = [
  "--app",
  "node-editor",
  "--title",
  "NodeTool Node Editor"
];

const RELAY_SPEC = getServiceSpec("nodetool-mcp-relay");
const TIMELINE_TARGET_SPEC = RELAY_SPEC.installedAppTargets?.["timeline"];
const NODE_EDITOR_TARGET_SPEC = RELAY_SPEC.installedAppTargets?.["node-editor"];

export const NATIVE_RELAY_TARGETS = {
  timeline: {
    id: "timeline",
    serverName: TIMELINE_SERVER_NAME,
    appTitle: "NodeTool Timeline",
    appBundle: TIMELINE_TARGET_SPEC?.appBundle ?? "NodeTool Timeline.app",
    windowsDir: TIMELINE_TARGET_SPEC?.windowsDir ?? "NodeTool Timeline",
    relayArgs: TIMELINE_RELAY_ARGS,
    nativeDir: TIMELINE_TARGET_SPEC?.nativeDir ?? "timeline",
    buildDirs: TIMELINE_TARGET_SPEC?.buildDirs ?? ["build-release", "build"]
  },
  "node-editor": {
    id: "node-editor",
    serverName: NODE_EDITOR_SERVER_NAME,
    appTitle: "NodeTool Node Editor",
    appBundle: NODE_EDITOR_TARGET_SPEC?.appBundle ?? "NodeTool Node Editor.app",
    windowsDir: NODE_EDITOR_TARGET_SPEC?.windowsDir ?? "NodeTool Node Editor",
    relayArgs: NODE_EDITOR_RELAY_ARGS,
    nativeDir: NODE_EDITOR_TARGET_SPEC?.nativeDir ?? "node-editor",
    buildDirs: NODE_EDITOR_TARGET_SPEC?.buildDirs ?? ["build-release", "build"]
  }
} satisfies Record<NativeRelayTargetId, NativeRelayTarget>;

const RELAY_NAME = RELAY_SPEC.executable;
const STANDALONE_DEV_BUILD_DIRS = RELAY_SPEC.standaloneDevBuildDirs ?? [
  "native/mcp/build-release",
  "native/mcp/build"
];

export interface McpRelayBinaryOptions {
  platform?: NodeJS.Platform;
  arch?: string;
  env?: NodeJS.ProcessEnv;
  invocationDir?: string;
  expectedVersion?: string;
  exists?: (path: string) => boolean;
  isFile?: (path: string) => boolean;
  isExecutable?: (path: string) => boolean;
  readFile?: (path: string) => string;
  resolvePackageDir?: (packageName: string) => string | null;
}

export function mcpRelayPlatformPackageName(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): string {
  return platformPackageName("nodetool-mcp-relay", platform, arch);
}

/**
 * Locate the validated bundled `nodetool-mcp-relay` binary: explicit path,
 * `NODETOOL_MCP_RELAY_PATH`, then `@nodetool-ai/daemon-<platform>-<arch>`.
 * Fails closed (`null`) on missing, relative, bare, or non-executable
 * overrides without falling through to bundled packages.
 */
export function mcpRelayBinary(
  explicitPath?: string,
  options?: McpRelayBinaryOptions
): string | null {
  const platform = options?.platform ?? process.platform;
  const arch = options?.arch ?? process.arch;
  const baseEnv = options?.env ?? process.env;
  const trimmedExplicit = explicitPath?.trim();
  const fromEnv = baseEnv["NODETOOL_MCP_RELAY_PATH"]?.trim();

  if (trimmedExplicit || fromEnv) {
    const resolved = resolveService("nodetool-mcp-relay", {
      explicitPath: trimmedExplicit || undefined,
      invocationDir: options?.invocationDir,
      platform,
      arch,
      home: "",
      env: fromEnv ? { NODETOOL_MCP_RELAY_PATH: fromEnv } : {},
      resolvePackageDir: () => null,
      exists: options?.exists,
      isFile: options?.isFile,
      isExecutable: options?.isExecutable,
      readFile: options?.readFile
    });
    return resolved.status === "found" ? resolved.executable : null;
  }

  if (options?.exists !== undefined) {
    return daemonBundledBinary(RELAY_NAME, options);
  }

  const candidate = daemonBundledBinary(RELAY_NAME, {
    platform,
    arch,
    exists: (filePath: string): boolean => {
      const checkFile = options?.isFile ?? isFile;
      const checkExec =
        options?.isExecutable ?? ((p: string): boolean => isExecutable(p, platform));
      return checkFile(filePath) && checkExec(filePath);
    },
    resolvePackageDir: options?.resolvePackageDir
  });
  return candidate;
}

export type RelaySource =
  | "explicit"
  | "env"
  | "installed-app"
  | "bundled-package"
  | "dev-build";

export interface ResolvedRelay {
  path: string;
  source: RelaySource;
}

export interface RelaySearchOptions {
  /** Native app target. Defaults to `"timeline"`. */
  target?: NativeRelayTargetId;
  /** The `--relay` value. */
  explicit?: string;
  /** Documented invocation directory used only to resolve a relative explicit `--relay` CLI argument. */
  invocationDir?: string;
  home: string;
  platform?: NodeJS.Platform;
  arch?: string;
  env?: NodeJS.ProcessEnv;
  /** @deprecated Ignored for dev-build discovery; use `moduleDir`, `--relay`, or `NODETOOL_MCP_RELAY_PATH`. */
  cwd?: string;
  /** Directory of this module, for the checkout that holds it. */
  moduleDir?: string;
  resolvePackageDir?: (packageName: string) => string | null;
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function isExecutable(path: string, platform: NodeJS.Platform): boolean {
  if (platform === "win32") {
    return true;
  }
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function isPackageManifestPath(filePath: string): boolean {
  return filePath.endsWith("/package.json") || filePath.endsWith("\\package.json");
}

function pathOpsFor(platform: NodeJS.Platform): {
  join: (...parts: string[]) => string;
  resolve: (...parts: string[]) => string;
} {
  return platform === "win32"
    ? win32Path
    : platform === process.platform
      ? { join, resolve }
      : posixPath;
}

interface PackageManifest {
  readonly name?: string;
  readonly workspaces?: readonly string[];
}

interface RelayCandidateCollection {
  readonly entries: ResolvedRelay[];
  readonly skippedEphemeralPkgDir: string | null;
}

function readPackageManifest(manifestPath: string): PackageManifest | null {
  try {
    // SAFETY: Non-object values fail the null/array check below and leave named string/array checks false.
    const parsed = JSON.parse(readFileSync(manifestPath, "utf8")) as PackageManifest | null;
    if (parsed === null || Array.isArray(parsed)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function isNodetoolCheckoutRoot(dir: string): boolean {
  const rootManifestPath = join(dir, "package.json");
  const cliMcpManifestPath = join(dir, "packages", "cli-mcp", "package.json");
  if (!existsSync(rootManifestPath) || !existsSync(cliMcpManifestPath)) {
    return false;
  }
  const rootManifest = readPackageManifest(rootManifestPath);
  const cliMcpManifest = readPackageManifest(cliMcpManifestPath);
  return (
    rootManifest?.name === "nodetool" &&
    Array.isArray(rootManifest.workspaces) &&
    rootManifest.workspaces.includes("packages/cli-mcp") &&
    cliMcpManifest?.name === "@nodetool-ai/cli-mcp"
  );
}

function checkoutRoots(start: string, nativeDir: string): string[] {
  const roots: string[] = [];
  let dir = resolve(start);
  if (/(?:^|[\\/])node_modules(?:[\\/]|$)/i.test(dir)) {
    return roots;
  }
  for (;;) {
    if (basename(dir).toLowerCase() === "node_modules") {
      break;
    }
    if (isNodetoolCheckoutRoot(dir) && existsSync(join(dir, "native", nativeDir))) {
      roots.push(dir);
    }
    const parent = dirname(dir);
    if (parent === dir || dir === parse(dir).root) {
      break;
    }
    dir = parent;
  }
  return roots;
}

function isAbsoluteForPlatform(candidate: string, platform: NodeJS.Platform): boolean {
  if (candidate.length === 0 || candidate.includes("\0")) {
    return false;
  }
  if (platform === "win32") {
    return (
      win32Path.isAbsolute(candidate) &&
      (/^[a-zA-Z]:[\\/]/.test(candidate) || /^\\\\[^\\]+[\\/][^\\]+/.test(candidate))
    );
  }
  return posixPath.isAbsolute(candidate);
}

function collectRelayCandidates(options: RelaySearchOptions): RelayCandidateCollection {
  const target = NATIVE_RELAY_TARGETS[options.target ?? "timeline"];
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const env = options.env ?? process.env;
  const exe = binaryFilename(RELAY_NAME, platform);
  const pathOps = pathOpsFor(platform);
  const entries: ResolvedRelay[] = [];
  const seen = new Set<string>();
  const push = (path: string, source: RelaySource): void => {
    if (!seen.has(path)) {
      seen.add(path);
      entries.push({ path, source });
    }
  };
  const trimmedExplicit = options.explicit?.trim();
  if (trimmedExplicit) {
    if (isAbsoluteForPlatform(trimmedExplicit, platform)) {
      push(trimmedExplicit, "explicit");
    } else if (
      options.invocationDir &&
      isAbsoluteForPlatform(options.invocationDir.trim(), platform)
    ) {
      push(pathOps.resolve(options.invocationDir.trim(), trimmedExplicit), "explicit");
    }
  }
  const fromEnv = env["NODETOOL_MCP_RELAY_PATH"]?.trim();
  if (fromEnv && isAbsoluteForPlatform(fromEnv, platform)) {
    push(fromEnv, "env");
  }
  if (platform === "darwin") {
    for (const base of ["/Applications", pathOps.join(options.home, "Applications")]) {
      push(
        pathOps.join(base, target.appBundle, "Contents", "Helpers", RELAY_NAME),
        "installed-app"
      );
    }
  } else if (platform === "win32") {
    const bases = [
      env["LOCALAPPDATA"] && pathOps.join(env["LOCALAPPDATA"], "Programs"),
      env["ProgramFiles"],
      env["ProgramFiles(x86)"]
    ].filter((b): b is string => Boolean(b));
    for (const base of bases) {
      push(pathOps.join(base, target.windowsDir, exe), "installed-app");
    }
  }
  let skippedEphemeralPkgDir: string | null = null;
  const pkgDir = daemonPackageDir(platform, arch, options.resolvePackageDir);
  if (pkgDir !== null) {
    if (isEphemeralCachePath(pkgDir)) {
      skippedEphemeralPkgDir = pkgDir;
    } else {
      push(pathOps.join(pkgDir, "bin", exe), "bundled-package");
      push(pathOps.join(pkgDir, exe), "bundled-package");
    }
  }
  const moduleDir =
    options.moduleDir ?? dirname(fileURLToPath(import.meta.url));
  for (const root of checkoutRoots(moduleDir, target.nativeDir)) {
    for (const buildDir of target.buildDirs) {
      push(join(root, "native", target.nativeDir, buildDir, exe), "dev-build");
    }
  }
  for (const relBuildDir of STANDALONE_DEV_BUILD_DIRS) {
    const segments = relBuildDir.split("/");
    const nativeSubDir = segments[0] === "native" && segments[1] ? segments[1] : "";
    if (!nativeSubDir) {
      continue;
    }
    for (const root of checkoutRoots(moduleDir, nativeSubDir)) {
      push(join(root, ...segments, exe), "dev-build");
    }
  }
  return { entries, skippedEphemeralPkgDir };
}

/**
 * The relay candidates in search order:
 * 1. `--relay`
 * 2. `NODETOOL_MCP_RELAY_PATH`
 * 3. The installed app (macOS bundle in `/Applications` and `~/Applications`,
 *    or Windows install folders)
 * 4. Bundled `@nodetool-ai/daemon-<platform>-<arch>/{bin/,}nodetool-mcp-relay(.exe)`
 *    (skipped when located inside an ephemeral `_npx`, `pnpm dlx`, `bunx`, or `yarn dlx` cache)
 * 5. A dev build in the NodeTool checkout holding this CLI module
 *    (`native/<app>/{build-release,build}`, then `native/mcp/{build-release,build}`)
 */
export function relayCandidates(options: RelaySearchOptions): string[] {
  return collectRelayCandidates(options).entries.map((entry) => entry.path);
}

/**
 * Resolve `nodetool-mcp-relay` as a typed `ResolvedService` through
 * `@nodetool-ai/native-services/locator` (host-anchored to
 * `@nodetool-ai/daemon-client`, installed-app-first, skipping ephemeral
 * package runner caches).
 */
export function resolveRelayService(options: RelaySearchOptions): ResolvedService {
  const targetId: NativeRelayTargetId = options.target ?? "timeline";
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const env = options.env ?? process.env;
  const moduleDir =
    options.moduleDir ?? dirname(fileURLToPath(import.meta.url));
  const pkgName = mcpRelayPlatformPackageName(platform, arch);
  const resolvePkg = (packageName: string): string | null => {
    if (options.resolvePackageDir) {
      return options.resolvePackageDir(packageName);
    }
    return packageName === pkgName ? daemonPackageDir(platform, arch) : null;
  };
  return resolveService("nodetool-mcp-relay", {
    explicitPath: options.explicit,
    invocationDir: options.invocationDir,
    platform,
    arch,
    home: options.home,
    env,
    appTarget: targetId,
    moduleDir,
    resolvePackageDir: resolvePkg
  });
}

function toRelaySource(source: ResolutionSource): RelaySource {
  switch (source) {
    case "explicit":
      return "explicit";
    case "env":
      return "env";
    case "installed-app":
      return "installed-app";
    case "npm-package":
      return "bundled-package";
    default:
      return "dev-build";
  }
}

/** Resolve the absolute relay path and which source supplied it. */
export function resolveRelay(options: RelaySearchOptions): ResolvedRelay {
  const targetId: NativeRelayTargetId = options.target ?? "timeline";
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const env = options.env ?? process.env;
  const pathOps = pathOpsFor(platform);
  const moduleDir =
    options.moduleDir ?? dirname(fileURLToPath(import.meta.url));
  const pkgName = mcpRelayPlatformPackageName(platform, arch);
  const exe = binaryFilename(RELAY_NAME, platform);

  const trimmedExplicit = options.explicit?.trim();
  if (trimmedExplicit) {
    const resolved = resolveService("nodetool-mcp-relay", {
      explicitPath: trimmedExplicit,
      invocationDir: options.invocationDir,
      platform,
      arch,
      home: options.home,
      env: {},
      appTarget: targetId,
      moduleDir,
      resolvePackageDir: () => null
    });
    if (resolved.status === "found") {
      return { path: resolved.executable, source: "explicit" };
    }
    if (resolved.status === "invalid") {
      const targetPath = resolved.executable ?? trimmedExplicit;
      if (resolved.reason === "not_executable") {
        throw new Error(`--relay ${trimmedExplicit}: file is not executable at ${targetPath}`);
      }
      if (resolved.detail.includes("must be absolute")) {
        throw new Error(`--relay ${trimmedExplicit}: ${resolved.detail}`);
      }
      throw new Error(`--relay ${trimmedExplicit}: no file at ${targetPath}`);
    }
    throw new Error(`--relay ${trimmedExplicit}: no file at ${trimmedExplicit}`);
  }

  const fromEnv = env["NODETOOL_MCP_RELAY_PATH"]?.trim();
  if (fromEnv) {
    const resolved = resolveService("nodetool-mcp-relay", {
      platform,
      arch,
      home: options.home,
      env,
      appTarget: targetId,
      moduleDir,
      resolvePackageDir: () => null
    });
    if (resolved.status === "found") {
      return { path: resolved.executable, source: "env" };
    }
    if (resolved.status === "invalid") {
      const targetPath = resolved.executable ?? fromEnv;
      if (resolved.reason === "not_executable") {
        throw new Error(
          `NODETOOL_MCP_RELAY_PATH ${fromEnv}: file is not executable at ${targetPath}`
        );
      }
      if (resolved.detail.includes("must be an absolute path")) {
        throw new Error(`NODETOOL_MCP_RELAY_PATH ${fromEnv}: must be an absolute path`);
      }
      throw new Error(`NODETOOL_MCP_RELAY_PATH ${fromEnv}: no file at ${targetPath}`);
    }
    throw new Error(`NODETOOL_MCP_RELAY_PATH ${fromEnv}: no file at ${fromEnv}`);
  }

  const isExeFile = (filePath: string): boolean =>
    isFile(filePath) && isExecutable(filePath, platform);
  let syntheticManifestPath: string | null = null;
  const compatResolvePackageDir = (packageName: string): string | null => {
    const dir = options.resolvePackageDir
      ? options.resolvePackageDir(packageName)
      : packageName === pkgName
        ? daemonPackageDir(platform, arch)
        : null;
    if (dir === null) {
      return null;
    }
    if (isEphemeralCachePath(dir)) {
      // Pass through so resolveService records ephemeral_cache_excluded and continues to dev-build.
      return dir;
    }
    // Auto-discovery skips non-executable or absent package binaries so lower-priority candidates can still resolve.
    if (!isExeFile(pathOps.join(dir, "bin", exe)) && !isExeFile(pathOps.join(dir, exe))) {
      return null;
    }
    if (options.resolvePackageDir !== undefined) {
      const manifestPath = pathOps.join(dir, "package.json");
      if (!isFile(manifestPath)) {
        syntheticManifestPath = manifestPath;
      }
    }
    return dir;
  };

  const resolved = resolveService("nodetool-mcp-relay", {
    platform,
    arch,
    home: options.home,
    env: { ...env, NODETOOL_MCP_RELAY_PATH: undefined },
    appTarget: targetId,
    moduleDir,
    resolvePackageDir: compatResolvePackageDir,
    isFile: (filePath: string): boolean =>
      isPackageManifestPath(filePath)
        ? filePath === syntheticManifestPath || isFile(filePath)
        : isExeFile(filePath),
    isDirectory,
    isExecutable: isExeFile,
    readFile: (filePath: string): string =>
      filePath === syntheticManifestPath
        ? JSON.stringify({ name: pkgName })
        : readFileSync(filePath, "utf8")
  });

  if (resolved.status === "found") {
    return {
      path: resolved.executable,
      source: toRelaySource(resolved.source)
    };
  }

  const { entries, skippedEphemeralPkgDir } = collectRelayCandidates(options);
  const ephemeralNote = skippedEphemeralPkgDir
    ? `\nSkipped bundled relay inside ephemeral package runner cache (${skippedEphemeralPkgDir}). Install the app or package globally instead of running via npx, pnpm dlx, bunx, or yarn dlx.`
    : "";
  const searched =
    entries.length > 0
      ? `\nSearched:\n${entries.map((entry) => `  ${entry.path}`).join("\n")}`
      : "";
  throw new Error(
    `Cannot find nodetool-mcp-relay (checked installed apps, ${pkgName}, and dev builds). ` +
      `Pass its path with --relay <path> or set NODETOOL_MCP_RELAY_PATH.${ephemeralNote}${searched}`
  );
}

/** Error thrown when `NODETOOL_NODE` or an explicit sidecar Node override fails strict validation. */
export class RelaySidecarNodeError extends Error {
  readonly reason: Extract<ResolvedSidecarNode, { readonly status: "invalid" }>["reason"];
  readonly source: Extract<ResolvedSidecarNode, { readonly status: "invalid" }>["source"];
  readonly executable?: string;

  constructor(
    resolved: Extract<ResolvedSidecarNode, { readonly status: "invalid" }>
  ) {
    super(
      `Invalid ${NATIVE_SERVICES_CATALOG.sidecar.nodeEnvVar} (${resolved.reason}): ${resolved.detail}`
    );
    this.name = "RelaySidecarNodeError";
    this.reason = resolved.reason;
    this.source = resolved.source;
    if (resolved.executable !== undefined) {
      this.executable = resolved.executable;
    }
  }
}

export interface RelayLaunchOptions {
  /** Process environment used to validate/resolve `NODETOOL_NODE` (defaults to `process.env`). */
  readonly env?: NodeJS.ProcessEnv;
  /** Optional `resolveSidecarNode()` overrides (for host wrappers and tests). */
  readonly sidecarOptions?: Omit<ResolveSidecarNodeOptions, "env">;
}

/**
 * Resolve ONLY the validated non-secret sidecar runtime environment variables
 * (`NODETOOL_NODE`, and `ELECTRON_RUN_AS_NODE="1"` when required) through
 * `resolveSidecarNode()`. Throws `RelaySidecarNodeError` when an explicit or
 * inherited `NODETOOL_NODE` override is invalid (relative, missing,
 * non-executable, or Electron without `ELECTRON_RUN_AS_NODE=1`).
 */
export function resolveRelayLaunchEnv(
  options?: RelayLaunchOptions
): Record<string, string> | undefined {
  const baseEnv = options?.env ?? process.env;
  const node = resolveSidecarNode({ ...options?.sidecarOptions, env: baseEnv });
  if (node.status === "invalid") {
    throw new RelaySidecarNodeError(node);
  }
  if (node.status !== "found") {
    return undefined;
  }
  const nodeEnvVar = NATIVE_SERVICES_CATALOG.sidecar.nodeEnvVar;
  if (node.requiresRunAsNode) {
    return {
      [nodeEnvVar]: node.executable,
      ELECTRON_RUN_AS_NODE: "1"
    };
  }
  return {
    [nodeEnvVar]: node.executable
  };
}

/**
 * Build a child environment for spawning `nodetool-mcp-relay`, routing both
 * explicit and inherited `NODETOOL_NODE` strictly through `resolveSidecarNode()`
 * so the relay's provider sidecar never executes an unvalidated relative binary
 * or falls back to ambient `PATH`.
 */
export function relayProcessEnv(
  baseEnv: NodeJS.ProcessEnv = process.env,
  sidecarOptions?: Omit<ResolveSidecarNodeOptions, "env">
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...baseEnv };
  const nodeEnvVar = NATIVE_SERVICES_CATALOG.sidecar.nodeEnvVar;
  const resolvedEnv = resolveRelayLaunchEnv({ env: baseEnv, sidecarOptions });
  if (resolvedEnv !== undefined) {
    for (const [key, value] of Object.entries(resolvedEnv)) {
      env[key] = value;
    }
  } else {
    delete env[nodeEnvVar];
  }
  return env;
}

/** The absolute relay path, or an error that names `--relay`. */
export function findRelay(options: RelaySearchOptions): string {
  return resolveRelay(options).path;
}

/**
 * Build an `McpLaunch` for `nodetool-mcp-relay`, forwarding ONLY the validated
 * non-secret `NODETOOL_NODE` (and `ELECTRON_RUN_AS_NODE="1"` if required) from
 * `relayProcessEnv()` / `resolveSidecarNode()` so persisted client launch
 * configs work without ambient `PATH` and never persist secrets.
 */
export function relayLaunch(
  command: string,
  target: NativeRelayTargetId = "timeline",
  options?: RelayLaunchOptions
): McpLaunch {
  const launchEnv = resolveRelayLaunchEnv(options);
  const launch: McpLaunch = {
    transport: "stdio",
    command,
    args: [...NATIVE_RELAY_TARGETS[target].relayArgs]
  };
  if (launchEnv !== undefined) {
    launch.env = launchEnv;
  }
  return launch;
}

/** Write a native app relay entry. Returns the config file path. */
export function writeNativeRelayEntry(
  target: NativeRelayTargetId,
  client: McpClientId,
  command: string,
  home: string,
  options?: RelayLaunchOptions
): string {
  return writeMcpClientEntry(
    client,
    relayLaunch(command, target, options),
    home,
    NATIVE_RELAY_TARGETS[target].serverName
  );
}

/** Remove a native app relay entry. Returns false when there was none. */
export function removeNativeRelayEntry(
  target: NativeRelayTargetId,
  client: McpClientId,
  home: string
): boolean {
  return removeMcpClientEntry(
    client,
    home,
    NATIVE_RELAY_TARGETS[target].serverName
  );
}

/** The native app relay entry the client has now, or null. */
export function readNativeRelayEntry(
  target: NativeRelayTargetId,
  client: McpClientId,
  home: string
): McpLaunch | null {
  return readMcpClientEntry(
    client,
    home,
    NATIVE_RELAY_TARGETS[target].serverName
  );
}
