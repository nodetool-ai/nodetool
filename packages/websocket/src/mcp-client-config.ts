/**
 * Register the NodeTool MCP server in the config files of local agent
 * harnesses: Claude Code, Codex, OpenCode, and Antigravity.
 *
 * Both `nodetool mcp install` and the Settings → MCP buttons write through this
 * module, so the two surfaces produce the same entry in the same place.
 *
 * An entry launches NodeTool one of two ways:
 * - `stdio`: the harness starts `nodetool-mcp serve` itself. This needs no
 *   running app. When the app is running, the stdio process forwards to it.
 * - `http`: the harness connects to a running NodeTool server's `/mcp` mount.
 */

import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync
} from "node:fs";
import { delimiter, join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";

export type McpClientId = "claude" | "codex" | "opencode" | "antigravity";

export type McpLaunch =
  | {
      transport: "stdio";
      command: string;
      args: string[];
      env?: Record<string, string>;
    }
  | { transport: "http"; url: string };

export const MCP_CLIENT_IDS: readonly McpClientId[] = [
  "claude",
  "codex",
  "opencode",
  "antigravity"
];

export const MCP_CLIENT_LABELS = {
  claude: "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
  antigravity: "Antigravity"
} satisfies Record<McpClientId, string>;

/** The name the server has in every client config. */
const SERVER_NAME = "nodetool";

/** The independently installed MCP command package. */
const CLI_PACKAGE = "@nodetool-ai/cli-mcp";
const CLI_COMMAND = "nodetool-mcp";

/**
 * The marked Codex block of one server. The default name keeps the original
 * markers. Another name adds itself to both, so blocks never overlap.
 */
function codexMarkers(name: string): { begin: string; end: string; block: RegExp } {
  if (!/^[A-Za-z0-9_-]+$/.test(name)) {
    throw new Error(`Invalid MCP server name: ${name}`);
  }
  const suffix = name === SERVER_NAME ? "" : ` ${name}`;
  const begin = `# BEGIN NODETOOL MCP${suffix}`;
  const end = `# END NODETOOL MCP${suffix}`;
  return {
    begin,
    end,
    block: new RegExp(`^${begin}$[\\s\\S]*?^${end}$\\n?`, "m")
  };
}

/**
 * Codex and OpenCode give a stdio server a short start window by default. The
 * first `npx` launch downloads the CLI, and a video generation can run for
 * minutes, so both limits are raised.
 */
const STARTUP_TIMEOUT_SEC = 120;
const TOOL_TIMEOUT_SEC = 900;

/** The stdio launch for `nodetool-mcp serve`. */
export function stdioLaunch(options: { npx: boolean }): McpLaunch {
  if (options.npx) {
    return {
      transport: "stdio",
      command: "npx",
      args: ["-y", CLI_PACKAGE, "serve"]
    };
  }
  return { transport: "stdio", command: CLI_COMMAND, args: ["serve"] };
}

/** The first executable with this name on `PATH`, or null. */
export function findOnPath(name: string, env: NodeJS.ProcessEnv): string | null {
  const dirs = (env["PATH"] ?? "").split(delimiter).filter(Boolean);
  const exts =
    process.platform === "win32"
      ? (env["PATHEXT"] ?? ".EXE;.CMD;.BAT").split(";")
      : [""];
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = join(dir, name + ext);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

/** True when an executable with this name is on `PATH`. */
export function isOnPath(name: string, env = process.env): boolean {
  return findOnPath(name, env) !== null;
}

/**
 * True when the independently installed MCP executable is on PATH. A copy in
 * npm's `_npx` cache does not count: `npx` puts it on PATH only while that
 * `npx` process runs, so a client config naming it fails once `npx` exits.
 */
export function hasNodetoolCli(env = process.env): boolean {
  const found = findOnPath(CLI_COMMAND, env);
  if (!found) return false;
  try {
    const target = realpathSync(found);
    if (target.split(/[\\/]/).includes("_npx")) return false;
    const head = readFileSync(target, "utf8").slice(0, 512);
    return process.platform === "win32"
      ? head.includes("nodetool.js")
      : /^#!.*\bnode\b/.test(head);
  } catch {
    return false;
  }
}

/** One line a person can read: the command, or the URL. */
export function describeLaunch(launch: McpLaunch): string {
  return launch.transport === "stdio"
    ? [launch.command, ...launch.args].join(" ")
    : launch.url;
}

/** The `mcpServers` JSON block most MCP clients accept. */
export function mcpServersSnippet(launch: McpLaunch): string {
  let server: JsonObject;
  if (launch.transport === "stdio") {
    server = { command: launch.command, args: launch.args };
    const env = normalizeEnv(launch.env);
    if (env) {
      server["env"] = env;
    }
  } else {
    server = { type: "http", url: launch.url };
  }
  return JSON.stringify({ mcpServers: { [SERVER_NAME]: server } }, null, 2);
}

/**
 * Codex's configuration directory: `CODEX_HOME` when set, as Codex itself
 * reads it, else `~/.codex`. A managed environment with a read-only home
 * points `CODEX_HOME` at a writable directory.
 */
export function codexHome(home: string, env: NodeJS.ProcessEnv = process.env): string {
  return env["CODEX_HOME"]?.trim() || join(home, ".codex");
}

/**
 * Antigravity's MCP file. The `agy` CLI, the Antigravity IDE, and the
 * Antigravity app all read this one user-scope file.
 */
function antigravityConfigDir(home: string): string {
  return join(home, ".gemini", "config");
}

export function mcpClientConfigPath(client: McpClientId, home: string): string {
  switch (client) {
    case "claude":
      return join(home, ".claude.json");
    case "codex":
      return join(codexHome(home), "config.toml");
    case "opencode":
      return join(home, ".config", "opencode", "opencode.json");
    case "antigravity":
      return join(antigravityConfigDir(home), "mcp_config.json");
  }
}

/** True when the client looks installed: its config dir or its binary. */
export function isMcpClientPresent(client: McpClientId, home: string): boolean {
  switch (client) {
    case "claude":
      return (
        existsSync(join(home, ".claude.json")) ||
        existsSync(join(home, ".claude")) ||
        isOnPath("claude")
      );
    case "codex":
      return existsSync(codexHome(home)) || isOnPath("codex");
    case "opencode":
      return (
        existsSync(join(home, ".config", "opencode")) || isOnPath("opencode")
      );
    case "antigravity":
      // `~/.gemini` alone belongs to the Gemini CLI, so only the Antigravity
      // data directories count.
      return (
        existsSync(join(home, ".gemini", "antigravity-cli")) ||
        existsSync(join(home, ".gemini", "antigravity")) ||
        isOnPath("agy")
      );
  }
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

function normalizeEnv(
  env: Readonly<Record<string, string>> | undefined
): Record<string, string> | undefined {
  if (!env) {
    return undefined;
  }
  const out: Record<string, string> = {};
  let count = 0;
  for (const [key, value] of Object.entries(env)) {
    if (key.length > 0 && typeof value === "string") {
      out[key] = value;
      count += 1;
    }
  }
  return count > 0 ? out : undefined;
}

function stringRecord(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const out: Record<string, string> = {};
  let count = 0;
  for (const [key, entryValue] of Object.entries(value as JsonObject)) {
    if (key.length > 0 && typeof entryValue === "string") {
      out[key] = entryValue;
      count += 1;
    }
  }
  return count > 0 ? out : undefined;
}

function formatTomlKey(key: string): string {
  return /^[A-Za-z0-9_-]+$/.test(key) ? key : JSON.stringify(key);
}

/**
 * Earlier installers wrote the Claude Code entry under `projects[<home>]`. That
 * is the local scope of the home directory, so the server appeared only in
 * sessions started in `~`. Remove that entry when it is the loopback HTTP
 * shape those installers wrote. Anything else there belongs to the user.
 */
function removeLegacyClaudeEntry(config: JsonObject, home: string): boolean {
  const project = asObject(asObject(config["projects"])[home]);
  const servers = asObject(project["mcpServers"]);
  const entry = asObject(servers[SERVER_NAME]);
  const url = typeof entry["url"] === "string" ? entry["url"] : "";
  if (entry["type"] !== "http" || !/^https?:\/\/127\.0\.0\.1:\d+\/mcp$/.test(url)) {
    return false;
  }
  delete servers[SERVER_NAME];
  return true;
}

function claudeEntry(launch: McpLaunch): JsonObject {
  if (launch.transport === "http") {
    return { type: "http", url: launch.url };
  }
  return {
    type: "stdio",
    command: launch.command,
    args: launch.args,
    env: normalizeEnv(launch.env) ?? {}
  };
}

function opencodeEntry(launch: McpLaunch): JsonObject {
  const timeout = STARTUP_TIMEOUT_SEC * 1000;
  if (launch.transport === "http") {
    return { type: "remote", url: launch.url, enabled: true, timeout };
  }
  const env = normalizeEnv(launch.env);
  const entry: JsonObject = {
    type: "local",
    command: [launch.command, ...launch.args],
    enabled: true,
    timeout
  };
  if (env) {
    entry["environment"] = env;
  }
  return entry;
}

/** TOML basic strings accept JSON string escaping, so quotes cannot break out. */
/** Antigravity names the Streamable HTTP endpoint `serverUrl`. */
function antigravityEntry(launch: McpLaunch): JsonObject {
  if (launch.transport === "http") {
    return { serverUrl: launch.url, timeoutSeconds: TOOL_TIMEOUT_SEC };
  }
  const env = normalizeEnv(launch.env);
  const entry: JsonObject = {
    command: launch.command,
    args: launch.args,
    timeoutSeconds: TOOL_TIMEOUT_SEC
  };
  if (env) {
    entry["env"] = env;
  }
  return entry;
}

function codexBlock(launch: McpLaunch, name: string): string {
  const { begin, end } = codexMarkers(name);
  const lines = [begin, `[mcp_servers.${name}]`];
  if (launch.transport === "stdio") {
    lines.push(
      `command = ${JSON.stringify(launch.command)}`,
      `args = ${JSON.stringify(launch.args)}`
    );
  } else {
    lines.push(`url = ${JSON.stringify(launch.url)}`);
  }
  lines.push(
    `startup_timeout_sec = ${STARTUP_TIMEOUT_SEC}`,
    `tool_timeout_sec = ${TOOL_TIMEOUT_SEC}`
  );
  if (launch.transport === "stdio") {
    const env = normalizeEnv(launch.env);
    if (env) {
      lines.push(`[mcp_servers.${name}.env]`);
      for (const [key, value] of Object.entries(env)) {
        lines.push(`${formatTomlKey(key)} = ${JSON.stringify(value)}`);
      }
    }
  }
  lines.push(end);
  return lines.join("\n");
}

function launchFromEntry(entry: JsonObject): McpLaunch | null {
  const url = entry["url"] ?? entry["serverUrl"];
  if (typeof url === "string") {
    return { transport: "http", url };
  }
  const env = stringRecord(entry["env"]) ?? stringRecord(entry["environment"]);
  const command = entry["command"];
  if (typeof command === "string") {
    const launch: McpLaunch = {
      transport: "stdio",
      command,
      args: stringArray(entry["args"])
    };
    if (env) {
      launch.env = env;
    }
    return launch;
  }
  // OpenCode stores the command and its arguments as one array.
  const [head, ...rest] = stringArray(command);
  if (!head) {
    return null;
  }
  const launch: McpLaunch = { transport: "stdio", command: head, args: rest };
  if (env) {
    launch.env = env;
  }
  return launch;
}

function parseCodexEnvSection(envSection: string): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  let count = 0;
  for (const rawLine of envSection.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }
    if (line.startsWith("[")) {
      break;
    }
    const match =
      /^([A-Za-z0-9_-]+|"(?:[^"\\]|\\.)*")\s*=\s*("(?:[^"\\]|\\.)*")\s*$/.exec(
        line
      );
    if (!match) {
      continue;
    }
    const rawKey = match[1]!;
    const rawValue = match[2]!;
    const key = rawKey.startsWith('"') ? (JSON.parse(rawKey) as string) : rawKey;
    const value = JSON.parse(rawValue) as string;
    if (key.length > 0) {
      out[key] = value;
      count += 1;
    }
  }
  return count > 0 ? out : undefined;
}

function parseCodexLaunch(block: string): McpLaunch | null {
  const envHeaderMatch = /^\[mcp_servers\.[^\]]+\.env\]\s*$/m.exec(block);
  const mainSection = envHeaderMatch
    ? block.slice(0, envHeaderMatch.index)
    : block;
  const envSection = envHeaderMatch
    ? block.slice(envHeaderMatch.index + envHeaderMatch[0].length)
    : "";
  const url = /^url\s*=\s*(".*")\s*$/m.exec(mainSection)?.[1];
  if (url) return { transport: "http", url: JSON.parse(url) as string };
  const command = /^command\s*=\s*(".*")\s*$/m.exec(mainSection)?.[1];
  if (!command) return null;
  const args = /^args\s*=\s*(\[.*\])\s*$/m.exec(mainSection)?.[1];
  const launch: McpLaunch = {
    transport: "stdio",
    command: JSON.parse(command) as string,
    args: args ? stringArray(JSON.parse(args)) : []
  };
  const env = envSection ? parseCodexEnvSection(envSection) : undefined;
  if (env) {
    launch.env = env;
  }
  return launch;
}

/** The NodeTool entry the client has now, or null. Throws on unreadable config. */
export function readMcpClientEntry(
  client: McpClientId,
  home: string,
  name: string = SERVER_NAME
): McpLaunch | null {
  const path = mcpClientConfigPath(client, home);
  if (!existsSync(path)) return null;
  switch (client) {
    case "claude": {
      const servers = asObject(readJson(path)["mcpServers"]);
      return launchFromEntry(asObject(servers[name]));
    }
    case "codex": {
      const block = codexMarkers(name).block.exec(readFileSync(path, "utf8"))?.[0];
      return block ? parseCodexLaunch(block) : null;
    }
    case "opencode": {
      const servers = asObject(readJson(path)["mcp"]);
      return launchFromEntry(asObject(servers[name]));
    }
    case "antigravity": {
      const servers = asObject(readJson(path)["mcpServers"]);
      return launchFromEntry(asObject(servers[name]));
    }
  }
}

/** Write the NodeTool entry. Returns the config file path. */
export function writeMcpClientEntry(
  client: McpClientId,
  launch: McpLaunch,
  home: string,
  name: string = SERVER_NAME
): string {
  const path = mcpClientConfigPath(client, home);
  switch (client) {
    case "claude": {
      // Top-level `mcpServers` is Claude Code's user scope: every project.
      const config = readJson(path);
      if (name === SERVER_NAME) removeLegacyClaudeEntry(config, home);
      const servers = asObject(config["mcpServers"]);
      servers[name] = claudeEntry(launch);
      config["mcpServers"] = servers;
      writeJson(path, config);
      return path;
    }
    case "codex": {
      mkdirSync(codexHome(home), { recursive: true });
      const block = codexBlock(launch, name);
      const pattern = codexMarkers(name).block;
      const content = existsSync(path) ? readFileSync(path, "utf8") : "";
      const next = pattern.test(content)
        ? content.replace(pattern, block + "\n")
        : (content.trim() ? content.trimEnd() + "\n\n" : "") + block + "\n";
      writeFileSync(path, next);
      return path;
    }
    case "opencode": {
      mkdirSync(join(home, ".config", "opencode"), { recursive: true });
      const config = readJson(path);
      const servers = asObject(config["mcp"]);
      servers[name] = opencodeEntry(launch);
      config["mcp"] = servers;
      writeJson(path, config);
      return path;
    }
    case "antigravity": {
      mkdirSync(antigravityConfigDir(home), { recursive: true });
      const config = readJson(path);
      const servers = asObject(config["mcpServers"]);
      servers[name] = antigravityEntry(launch);
      config["mcpServers"] = servers;
      writeJson(path, config);
      return path;
    }
  }
}

/** Remove the NodeTool entry. Returns false when there was none. */
export function removeMcpClientEntry(
  client: McpClientId,
  home: string,
  name: string = SERVER_NAME
): boolean {
  const path = mcpClientConfigPath(client, home);
  if (!existsSync(path)) return false;
  switch (client) {
    case "claude": {
      const config = readJson(path);
      const servers = asObject(config["mcpServers"]);
      const hadEntry = name in servers;
      delete servers[name];
      const hadLegacy = name === SERVER_NAME && removeLegacyClaudeEntry(config, home);
      if (!hadEntry && !hadLegacy) return false;
      writeJson(path, config);
      return true;
    }
    case "codex": {
      const content = readFileSync(path, "utf8");
      const pattern = codexMarkers(name).block;
      if (!pattern.test(content)) return false;
      writeFileSync(path, content.replace(pattern, "").trimEnd() + "\n");
      return true;
    }
    case "opencode": {
      const config = readJson(path);
      const servers = asObject(config["mcp"]);
      if (!(name in servers)) return false;
      delete servers[name];
      writeJson(path, config);
      return true;
    }
    case "antigravity": {
      const config = readJson(path);
      const servers = asObject(config["mcpServers"]);
      if (!(name in servers)) return false;
      delete servers[name];
      writeJson(path, config);
      return true;
    }
  }
}

export interface McpProbeResult {
  serverName: string;
  tools: string[];
  elapsedMs: number;
}

const PROBE_TERMINATE_TIMEOUT_MS = 5_000;

async function terminateProbeSession(
  transport: StreamableHTTPClientTransport,
  timeoutMs: number
): Promise<void> {
  if (!transport.sessionId) return;
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      transport.terminateSession().catch(() => undefined),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
        timer.unref?.();
      })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Start the server the way a harness would, complete the MCP handshake, and
 * list its tools. A stdio probe also warms the `npx` cache, so the harness's
 * own first start stays inside its startup timeout.
 */
export async function probeMcpLaunch(
  launch: McpLaunch,
  timeoutMs = STARTUP_TIMEOUT_SEC * 1000
): Promise<McpProbeResult> {
  const started = Date.now();
  let stderr = "";
  let transport: Transport;
  let httpTransport: StreamableHTTPClientTransport | undefined;
  if (launch.transport === "stdio") {
    const env = normalizeEnv(launch.env);
    const stdio = new StdioClientTransport(
      env
        ? {
            command: launch.command,
            args: launch.args,
            env,
            stderr: "pipe"
          }
        : {
            command: launch.command,
            args: launch.args,
            stderr: "pipe"
          }
    );
    stdio.stderr?.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-2000);
    });
    transport = stdio;
  } else {
    httpTransport = new StreamableHTTPClientTransport(new URL(launch.url));
    transport = httpTransport;
  }
  const client = new Client({ name: "nodetool-mcp-probe", version: "1.0.0" });
  try {
    await client.connect(transport, { timeout: timeoutMs });
    const { tools } = await client.listTools(undefined, { timeout: timeoutMs });
    return {
      serverName: client.getServerVersion()?.name ?? "",
      tools: tools.map((tool) => tool.name),
      elapsedMs: Date.now() - started
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const tail = stderr.trim().split("\n").slice(-5).join("\n");
    throw new Error(tail ? `${reason}\n${tail}` : reason);
  } finally {
    if (httpTransport) {
      await terminateProbeSession(
        httpTransport,
        Math.min(timeoutMs, PROBE_TERMINATE_TIMEOUT_MS)
      );
    }
    await client.close().catch(() => undefined);
  }
}
