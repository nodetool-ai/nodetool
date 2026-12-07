/**
 * Registration of `nodetool-mcp-relay`, the stdio MCP program of the native
 * timeline app, in the config files of local agent clients. The entry has its
 * own name (`nodetool-timeline`), so it sits beside the NodeTool server entry
 * that `@nodetool-ai/websocket/mcp-client-config` writes.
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

export const TIMELINE_SERVER_NAME = "nodetool-timeline";
export const TIMELINE_RELAY_ARGS = ["--app", "timeline"];

const APP_BUNDLE = "NodeTool Timeline.app";
const RELAY_NAME = "nodetool-mcp-relay";

export interface RelaySearchOptions {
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

function checkoutRoots(start: string): string[] {
  const roots: string[] = [];
  let dir = resolve(start);
  for (;;) {
    if (existsSync(join(dir, "native", "timeline"))) roots.push(dir);
    const parent = dirname(dir);
    if (parent === dir || dir === parse(dir).root) break;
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
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const exe = platform === "win32" ? `${RELAY_NAME}.exe` : RELAY_NAME;
  const out: string[] = [];
  if (options.explicit) out.push(resolve(options.explicit));
  if (platform === "darwin") {
    for (const base of ["/Applications", join(options.home, "Applications")]) {
      out.push(join(base, APP_BUNDLE, "Contents", "Helpers", RELAY_NAME));
    }
  } else if (platform === "win32") {
    const bases = [
      env["LOCALAPPDATA"] && join(env["LOCALAPPDATA"], "Programs"),
      env["ProgramFiles"],
      env["ProgramFiles(x86)"]
    ].filter((b): b is string => Boolean(b));
    for (const base of bases) out.push(join(base, "NodeTool Timeline", exe));
  }
  const moduleDir =
    options.moduleDir ?? dirname(fileURLToPath(import.meta.url));
  const roots = [
    ...checkoutRoots(options.cwd ?? process.cwd()),
    ...checkoutRoots(moduleDir)
  ];
  for (const root of roots) {
    out.push(join(root, "native", "timeline", "build", exe));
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
  if (found) return found;
  throw new Error(
    `Cannot find nodetool-mcp-relay. Pass its path with --relay <path>.\nSearched:\n` +
      candidates.map((c) => `  ${c}`).join("\n")
  );
}

export function relayLaunch(command: string): McpLaunch {
  return { transport: "stdio", command, args: [...TIMELINE_RELAY_ARGS] };
}

/** Write the `nodetool-timeline` entry. Returns the config file path. */
export function writeTimelineEntry(
  client: McpClientId,
  command: string,
  home: string
): string {
  return writeMcpClientEntry(client, relayLaunch(command), home, TIMELINE_SERVER_NAME);
}

/** Remove the `nodetool-timeline` entry. Returns false when there was none. */
export function removeTimelineEntry(client: McpClientId, home: string): boolean {
  return removeMcpClientEntry(client, home, TIMELINE_SERVER_NAME);
}

/** The `nodetool-timeline` entry the client has now, or null. */
export function readTimelineEntry(
  client: McpClientId,
  home: string
): McpLaunch | null {
  return readMcpClientEntry(client, home, TIMELINE_SERVER_NAME);
}
