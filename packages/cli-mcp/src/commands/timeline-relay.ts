/**
 * Registration of `nodetool-mcp-relay`, the stdio MCP program of native
 * NodeTool apps (NodeTool Timeline and NodeTool Node Editor), in the config
 * files of local agent clients. Each app has its own entry name
 * (`nodetool-timeline`, `nodetool-node-editor`), so it sits beside the
 * NodeTool server entry that `@nodetool-ai/websocket/mcp-client-config` writes.
 */
import { existsSync, statSync } from "node:fs";
import { dirname, join, parse, resolve } from "node:path";
import { fileURLToPath } from "node:url";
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
    buildDirs: ["build"]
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

export interface RelaySearchOptions {
  /** Native app target. Defaults to `"timeline"`. */
  target?: NativeRelayTargetId;
  /** The `--relay` value. */
  explicit?: string;
  home: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  /** Directory of this module, for the checkout that holds it. */
  moduleDir?: string;
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function checkoutRoots(start: string, nativeDir: string): string[] {
  const roots: string[] = [];
  let dir = resolve(start);
  for (;;) {
    if (existsSync(join(dir, "native", nativeDir))) {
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

/**
 * The relay candidates in search order: `--relay`, the installed app (the
 * macOS bundle in /Applications and ~/Applications, the Windows install
 * folders), then a dev build in a checkout.
 */
export function relayCandidates(options: RelaySearchOptions): string[] {
  const target = NATIVE_RELAY_TARGETS[options.target ?? "timeline"];
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const exe = platform === "win32" ? `${RELAY_NAME}.exe` : RELAY_NAME;
  const out: string[] = [];
  if (options.explicit) {
    out.push(resolve(options.explicit));
  }
  if (platform === "darwin") {
    for (const base of ["/Applications", join(options.home, "Applications")]) {
      out.push(join(base, target.appBundle, "Contents", "Helpers", RELAY_NAME));
    }
  } else if (platform === "win32") {
    const bases = [
      env["LOCALAPPDATA"] && join(env["LOCALAPPDATA"], "Programs"),
      env["ProgramFiles"],
      env["ProgramFiles(x86)"]
    ].filter((b): b is string => Boolean(b));
    for (const base of bases) {
      out.push(join(base, target.windowsDir, exe));
    }
  }
  const moduleDir =
    options.moduleDir ?? dirname(fileURLToPath(import.meta.url));
  const roots = [
    ...checkoutRoots(options.cwd ?? process.cwd(), target.nativeDir),
    ...checkoutRoots(moduleDir, target.nativeDir)
  ];
  for (const root of roots) {
    for (const buildDir of target.buildDirs) {
      out.push(join(root, "native", target.nativeDir, buildDir, exe));
    }
  }
  return [...new Set(out)];
}

/** The absolute relay path, or an error that names `--relay`. */
export function findRelay(options: RelaySearchOptions): string {
  const candidates = relayCandidates(options);
  if (options.explicit) {
    const path = candidates[0]!;
    if (!isFile(path)) {
      throw new Error(`--relay ${options.explicit}: no file at ${path}`);
    }
    return path;
  }
  const found = candidates.find(isFile);
  if (found) {
    return found;
  }
  throw new Error(
    `Cannot find nodetool-mcp-relay. Pass its path with --relay <path>.\nSearched:\n` +
      candidates.map((c) => `  ${c}`).join("\n")
  );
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

/** Write the `nodetool-timeline` entry. Returns the config file path. */
export function writeTimelineEntry(
  client: McpClientId,
  command: string,
  home: string
): string {
  return writeNativeRelayEntry("timeline", client, command, home);
}

/** Remove the `nodetool-timeline` entry. Returns false when there was none. */
export function removeTimelineEntry(client: McpClientId, home: string): boolean {
  return removeNativeRelayEntry("timeline", client, home);
}

/** The `nodetool-timeline` entry the client has now, or null. */
export function readTimelineEntry(
  client: McpClientId,
  home: string
): McpLaunch | null {
  return readNativeRelayEntry("timeline", client, home);
}
