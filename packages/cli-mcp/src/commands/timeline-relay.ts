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
  daemonPackageDir,
  daemonPlatformPackageName
} from "@nodetool-ai/daemon-client";
import type {
  McpClientId,
  McpLaunch
} from "@nodetool-ai/websocket/mcp-client-config";
import {
  readMcpClientEntry,
  removeMcpClientEntry,
  writeMcpClientEntry
} from "@nodetool-ai/websocket/mcp-client-config";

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

export const NATIVE_RELAY_TARGETS = {
  timeline: {
    id: "timeline",
    serverName: TIMELINE_SERVER_NAME,
    appTitle: "NodeTool Timeline",
    appBundle: "NodeTool Timeline.app",
    windowsDir: "NodeTool Timeline",
    relayArgs: TIMELINE_RELAY_ARGS,
    nativeDir: "timeline",
    buildDirs: ["build-release", "build"]
  },
  "node-editor": {
    id: "node-editor",
    serverName: NODE_EDITOR_SERVER_NAME,
    appTitle: "NodeTool Node Editor",
    appBundle: "NodeTool Node Editor.app",
    windowsDir: "NodeTool Node Editor",
    relayArgs: NODE_EDITOR_RELAY_ARGS,
    nativeDir: "node-editor",
    buildDirs: ["build-release", "build"]
  }
} satisfies Record<NativeRelayTargetId, NativeRelayTarget>;

const RELAY_NAME = "nodetool-mcp-relay";
const STANDALONE_MCP_BUILD_DIRS = ["build-release", "build"] as const;

export interface McpRelayBinaryOptions {
  platform?: NodeJS.Platform;
  arch?: string;
  env?: NodeJS.ProcessEnv;
  exists?: (path: string) => boolean;
  resolvePackageDir?: (packageName: string) => string | null;
}

export function mcpRelayPlatformPackageName(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): string {
  return daemonPlatformPackageName(platform, arch);
}

/**
 * Locate the bundled `nodetool-mcp-relay` binary: explicit path,
 * `NODETOOL_MCP_RELAY_PATH`, then `@nodetool-ai/daemon-<platform>-<arch>`.
 * Returns null when absent.
 */
export function mcpRelayBinary(
  explicitPath?: string,
  options?: McpRelayBinaryOptions
): string | null {
  const trimmedExplicit = explicitPath?.trim();
  if (trimmedExplicit) {
    return trimmedExplicit;
  }
  const fromEnv = (options?.env ?? process.env)["NODETOOL_MCP_RELAY_PATH"]?.trim();
  if (fromEnv) {
    return fromEnv;
  }
  return daemonBundledBinary(RELAY_NAME, options);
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

interface PackageManifest {
  readonly name?: string;
  readonly workspaces?: readonly string[];
}

interface RelayCandidateCollection {
  readonly entries: ResolvedRelay[];
  readonly skippedEphemeralPkgDir: string | null;
}

const EPHEMERAL_CACHE_PATH =
  /(?:^|[\\/])(?:_npx|(?:pnpm|pnpm-cache)[\\/]dlx|bunx-[^\\/]+|dlx-[^\\/]+)(?:[\\/]|$)/i;

function isEphemeralCachePath(candidate: string): boolean {
  return EPHEMERAL_CACHE_PATH.test(candidate);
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

function collectRelayCandidates(options: RelaySearchOptions): RelayCandidateCollection {
  const target = NATIVE_RELAY_TARGETS[options.target ?? "timeline"];
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const env = options.env ?? process.env;
  const exe = platform === "win32" ? `${RELAY_NAME}.exe` : RELAY_NAME;
  const pathOps =
    platform === "win32"
      ? win32Path
      : platform === process.platform
        ? { join, resolve }
        : posixPath;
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
    push(pathOps.resolve(trimmedExplicit), "explicit");
  }
  const fromEnv = env["NODETOOL_MCP_RELAY_PATH"]?.trim();
  if (fromEnv) {
    push(pathOps.resolve(fromEnv), "env");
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
  for (const root of checkoutRoots(moduleDir, "mcp")) {
    for (const buildDir of STANDALONE_MCP_BUILD_DIRS) {
      push(join(root, "native", "mcp", buildDir, exe), "dev-build");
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

/** Resolve the absolute relay path and which source supplied it. */
export function resolveRelay(options: RelaySearchOptions): ResolvedRelay {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const pathOps =
    platform === "win32"
      ? win32Path
      : platform === process.platform
        ? { join, resolve }
        : posixPath;
  const { entries, skippedEphemeralPkgDir } = collectRelayCandidates(options);
  const trimmedExplicit = options.explicit?.trim();
  if (trimmedExplicit) {
    const path = pathOps.resolve(trimmedExplicit);
    if (!isFile(path)) {
      throw new Error(`--relay ${trimmedExplicit}: no file at ${path}`);
    }
    if (!isExecutable(path, platform)) {
      throw new Error(`--relay ${trimmedExplicit}: file is not executable at ${path}`);
    }
    return { path, source: "explicit" };
  }
  const fromEnv = env["NODETOOL_MCP_RELAY_PATH"]?.trim();
  if (fromEnv) {
    const path = pathOps.resolve(fromEnv);
    if (!isFile(path)) {
      throw new Error(`NODETOOL_MCP_RELAY_PATH ${fromEnv}: no file at ${path}`);
    }
    if (!isExecutable(path, platform)) {
      throw new Error(
        `NODETOOL_MCP_RELAY_PATH ${fromEnv}: file is not executable at ${path}`
      );
    }
    return { path, source: "env" };
  }
  const found = entries.find(
    (entry) => isFile(entry.path) && isExecutable(entry.path, platform)
  );
  if (found) {
    return found;
  }
  const pkgName = mcpRelayPlatformPackageName(options.platform, options.arch);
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

/** The absolute relay path, or an error that names `--relay`. */
export function findRelay(options: RelaySearchOptions): string {
  return resolveRelay(options).path;
}

export function relayLaunch(
  command: string,
  target: NativeRelayTargetId = "timeline"
): McpLaunch {
  return {
    transport: "stdio",
    command,
    args: [...NATIVE_RELAY_TARGETS[target].relayArgs]
  };
}

/** Write a native app relay entry. Returns the config file path. */
export function writeNativeRelayEntry(
  target: NativeRelayTargetId,
  client: McpClientId,
  command: string,
  home: string
): string {
  return writeMcpClientEntry(
    client,
    relayLaunch(command, target),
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
