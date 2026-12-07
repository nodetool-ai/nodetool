/**
 * Registration of `nodetool-mcp-relay`, the stdio MCP program of the native
 * timeline app, in the config files of local agent clients. The entry has its
 * own name (`nodetool-timeline`), so it sits beside the NodeTool server entry
 * that `@nodetool-ai/websocket/mcp-client-config` writes.
 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync
} from "node:fs";
import { dirname, join, parse, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  McpClientId,
  McpLaunch
} from "@nodetool-ai/websocket/mcp-client-config";
import {
  codexHome,
  mcpClientConfigPath
} from "@nodetool-ai/websocket/mcp-client-config";

export const TIMELINE_SERVER_NAME = "nodetool-timeline";
export const TIMELINE_RELAY_ARGS = ["--app", "timeline"];

const APP_BUNDLE = "NodeTool Timeline.app";
const RELAY_NAME = "nodetool-mcp-relay";

const CODEX_BEGIN = "# BEGIN NODETOOL TIMELINE MCP";
const CODEX_END = "# END NODETOOL TIMELINE MCP";
const CODEX_BLOCK =
  /# BEGIN NODETOOL TIMELINE MCP[\s\S]*?# END NODETOOL TIMELINE MCP\n?/;
const STARTUP_TIMEOUT_SEC = 120;
const TOOL_TIMEOUT_SEC = 900;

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

type JsonObject = Record<string, unknown>;

function readJson(path: string): JsonObject {
  if (!existsSync(path)) return {};
  return JSON.parse(readFileSync(path, "utf8")) as JsonObject;
}

function writeJson(path: string, value: JsonObject): void {
  writeFileSync(path, JSON.stringify(value, null, 2) + "\n");
}

function asObject(value: unknown): JsonObject {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonObject)
    : {};
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

/** The JSON key that holds the servers, and the entry shape, per client. */
function jsonLayout(
  client: Exclude<McpClientId, "codex">,
  launch: Extract<McpLaunch, { transport: "stdio" }>
): { key: string; entry: JsonObject } {
  switch (client) {
    case "claude":
      return {
        key: "mcpServers",
        entry: {
          type: "stdio",
          command: launch.command,
          args: launch.args,
          env: {}
        }
      };
    case "opencode":
      return {
        key: "mcp",
        entry: {
          type: "local",
          command: [launch.command, ...launch.args],
          enabled: true,
          timeout: STARTUP_TIMEOUT_SEC * 1000
        }
      };
    case "antigravity":
      return {
        key: "mcpServers",
        entry: {
          command: launch.command,
          args: launch.args,
          timeoutSeconds: TOOL_TIMEOUT_SEC
        }
      };
  }
}

function codexBlock(launch: Extract<McpLaunch, { transport: "stdio" }>): string {
  return [
    CODEX_BEGIN,
    `[mcp_servers.${TIMELINE_SERVER_NAME}]`,
    `command = ${JSON.stringify(launch.command)}`,
    `args = ${JSON.stringify(launch.args)}`,
    `startup_timeout_sec = ${STARTUP_TIMEOUT_SEC}`,
    `tool_timeout_sec = ${TOOL_TIMEOUT_SEC}`,
    CODEX_END
  ].join("\n");
}

/** Write the `nodetool-timeline` entry. Returns the config file path. */
export function writeTimelineEntry(
  client: McpClientId,
  command: string,
  home: string
): string {
  const path = mcpClientConfigPath(client, home);
  const launch = relayLaunch(command) as Extract<
    McpLaunch,
    { transport: "stdio" }
  >;
  if (client === "codex") {
    mkdirSync(codexHome(home), { recursive: true });
    const block = codexBlock(launch);
    const content = existsSync(path) ? readFileSync(path, "utf8") : "";
    const next = CODEX_BLOCK.test(content)
      ? content.replace(CODEX_BLOCK, block + "\n")
      : (content.trim() ? content.trimEnd() + "\n\n" : "") + block + "\n";
    writeFileSync(path, next);
    return path;
  }
  mkdirSync(dirname(path), { recursive: true });
  const { key, entry } = jsonLayout(client, launch);
  const config = readJson(path);
  const servers = asObject(config[key]);
  servers[TIMELINE_SERVER_NAME] = entry;
  config[key] = servers;
  writeJson(path, config);
  return path;
}

/** Remove the `nodetool-timeline` entry. Returns false when there was none. */
export function removeTimelineEntry(client: McpClientId, home: string): boolean {
  const path = mcpClientConfigPath(client, home);
  if (!existsSync(path)) return false;
  if (client === "codex") {
    const content = readFileSync(path, "utf8");
    if (!CODEX_BLOCK.test(content)) return false;
    writeFileSync(path, content.replace(CODEX_BLOCK, "").trimEnd() + "\n");
    return true;
  }
  const { key } = jsonLayout(client, relayLaunch("") as never);
  const config = readJson(path);
  const servers = asObject(config[key]);
  if (!(TIMELINE_SERVER_NAME in servers)) return false;
  delete servers[TIMELINE_SERVER_NAME];
  writeJson(path, config);
  return true;
}

/** The `nodetool-timeline` entry the client has now, or null. */
export function readTimelineEntry(
  client: McpClientId,
  home: string
): McpLaunch | null {
  const path = mcpClientConfigPath(client, home);
  if (!existsSync(path)) return null;
  if (client === "codex") {
    const block = CODEX_BLOCK.exec(readFileSync(path, "utf8"))?.[0];
    const command = block && /^command\s*=\s*(".*")\s*$/m.exec(block)?.[1];
    if (!command) return null;
    const args = /^args\s*=\s*(\[.*\])\s*$/m.exec(block)?.[1];
    return {
      transport: "stdio",
      command: JSON.parse(command) as string,
      args: args ? stringArray(JSON.parse(args)) : []
    };
  }
  const { key } = jsonLayout(client, relayLaunch("") as never);
  const entry = asObject(asObject(readJson(path)[key])[TIMELINE_SERVER_NAME]);
  if (typeof entry["command"] === "string") {
    return {
      transport: "stdio",
      command: entry["command"],
      args: stringArray(entry["args"])
    };
  }
  const [head, ...rest] = stringArray(entry["command"]);
  return head ? { transport: "stdio", command: head, args: rest } : null;
}
