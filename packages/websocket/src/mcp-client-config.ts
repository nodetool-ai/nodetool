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
import {
  delimiter,
  join,
  posix as posixPath,
  win32 as win32Path
} from "node:path";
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

/**
 * Retired MCP server entries removed automatically during `nodetool mcp install`.
 *
 * `nodetool-timeline` is intentionally kept installed until the staged
 * `nodetool-timeline-render` binary implements and advertises headless
 * `stills` / `frame-server` capture commands (ASTRA-DOC-BE-28).
 */
export const STALE_MCP_SERVER_NAMES: readonly string[] = [
  "nodetool-node-editor"
];

/** The independently installed MCP command package. */
const CLI_PACKAGE = "@nodetool-ai/cli-mcp";
const CLI_COMMAND = "nodetool-mcp";

/**
 * Environment variables managed by NodeTool when writing stdio MCP client
 * entries. Managed keys are updated or removed when a launch changes, while
 * unrelated user-defined environment variables are preserved.
 */
export const MANAGED_MCP_ENV_KEYS = [
  "NODETOOL_NODE",
  "ELECTRON_RUN_AS_NODE"
] as const;

const MANAGED_MCP_ENV_KEY_SET: ReadonlySet<string> = new Set(MANAGED_MCP_ENV_KEYS);

const CODEX_SERVER_NAME_PATTERN = /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * The marked Codex block of one server. The default name keeps the original
 * markers. Another name adds itself to both, so blocks never overlap.
 */
function codexMarkers(name: string): { begin: string; end: string; block: RegExp } {
  if (!CODEX_SERVER_NAME_PATTERN.test(name)) {
    throw new Error(`Invalid MCP server name: ${name}`);
  }
  const suffix = name === SERVER_NAME ? "" : ` ${name}`;
  const begin = `# BEGIN NODETOOL MCP${suffix}`;
  const end = `# END NODETOOL MCP${suffix}`;
  return {
    begin,
    end,
    block: new RegExp(
      `^${escapeRegExp(begin)}\\r?$[\\s\\S]*?^${escapeRegExp(end)}\\r?$(?:\\r?\\n)?`,
      "m"
    )
  };
}

/**
 * Codex and OpenCode give a stdio server a short start window by default. The
 * first `npx` launch downloads the CLI, and a video generation can run for
 * minutes, so both limits are raised.
 */
const STARTUP_TIMEOUT_SEC = 120;
const TOOL_TIMEOUT_SEC = 900;

export interface BundledDesktopMcpOptions {
  /** Override host platform for testing macOS `.app` or Windows discovery. */
  platform?: NodeJS.Platform;
  /** Override environment variables (e.g. `PATH`, `NODETOOL_APP_RESOURCES`). */
  env?: NodeJS.ProcessEnv;
  /** Override executable path used to derive desktop install bundle paths. */
  execPath?: string;
  /** Explicit desktop `Resources` / `resources` directory override. */
  resourcesPath?: string;
  /** Override filesystem existence check (for deterministic unit tests). */
  exists?: (path: string) => boolean;
}

const BUNDLED_MCP_ENTRY_CANDIDATES: readonly string[] = [
  "mcp-stdio.mjs",
  "mcp-server.mjs",
  "node_modules/@nodetool-ai/cli-mcp/dist/nodetool.js"
];

function desktopPathOps(platform: NodeJS.Platform): {
  dirname: (p: string) => string;
  join: (...parts: string[]) => string;
} {
  if (platform === "win32") return win32Path;
  if (platform === process.platform) {
    return {
      dirname: (p: string) => posixPath.dirname(p),
      join
    };
  }
  return posixPath;
}

function desktopResourcesCandidates(options: BundledDesktopMcpOptions): string[] {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const pathOps = desktopPathOps(platform);
  const candidates: string[] = [];

  if (options.resourcesPath?.trim()) {
    candidates.push(options.resourcesPath.trim());
  }
  const envResources =
    env["NODETOOL_APP_RESOURCES"]?.trim() || env["NODETOOL_RESOURCES_PATH"]?.trim();
  if (envResources) {
    candidates.push(envResources);
  }
  const procResources = (process as { resourcesPath?: string }).resourcesPath;
  if (procResources?.trim()) {
    candidates.push(procResources.trim());
  }

  const execPath = options.execPath ?? process.execPath;
  const execDir = pathOps.dirname(execPath);
  if (platform === "darwin") {
    const contentsMatch = /^(.*?\.app\/Contents)(?:\/|$)/.exec(execPath);
    if (contentsMatch?.[1]) {
      candidates.push(pathOps.join(contentsMatch[1], "Resources"));
    }
    candidates.push(pathOps.join(pathOps.dirname(execDir), "Resources"));
  } else if (platform === "win32") {
    candidates.push(pathOps.join(execDir, "resources"));
    candidates.push(pathOps.join(pathOps.dirname(execDir), "resources"));
  } else {
    candidates.push(pathOps.join(execDir, "resources"));
  }

  return [...new Set(candidates)];
}

/**
 * Discover the bundled desktop `.app` / Windows stdio MCP launcher (bundled
 * `backend/runtime/node(.exe)` plus backend MCP entry script) so desktop users
 * without global `nodetool-mcp` or `npx` on `PATH` attach directly.
 */
export function findBundledDesktopMcpLaunch(
  options: BundledDesktopMcpOptions = {}
): McpLaunch | null {
  const platform = options.platform ?? process.platform;
  const exists = options.exists ?? existsSync;
  const pathOps = desktopPathOps(platform);
  const nodeExe = platform === "win32" ? "node.exe" : "node";

  for (const resourcesDir of desktopResourcesCandidates(options)) {
    const backendDir = pathOps.join(resourcesDir, "backend");
    const bundledNode = pathOps.join(backendDir, "runtime", nodeExe);
    if (!exists(bundledNode)) continue;
    for (const relEntry of BUNDLED_MCP_ENTRY_CANDIDATES) {
      const entryPath = pathOps.join(backendDir, relEntry);
      if (exists(entryPath)) {
        return {
          transport: "stdio",
          command: bundledNode,
          args: [entryPath, "serve"]
        };
      }
    }
  }
  return null;
}

/**
 * The stdio launch for `nodetool`.
 *
 * Precedence when a standalone desktop install is present and global
 * `nodetool-mcp` is absent from `PATH`: launch the bundled desktop
 * `backend/runtime` Node + backend MCP entry directly (zero `npx` dependency).
 */
export function stdioLaunch(
  options: { npx: boolean } & BundledDesktopMcpOptions
): McpLaunch {
  const env = options.env ?? process.env;
  if (!hasNodetoolCli(env)) {
    const bundled = findBundledDesktopMcpLaunch(options);
    if (bundled) {
      return bundled;
    }
  }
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

function mergeManagedEnv(
  existingEnv: Readonly<Record<string, string>> | undefined,
  nextEnv: Readonly<Record<string, string>> | undefined
): Record<string, string> | undefined {
  const merged: Record<string, string> = {};
  let count = 0;
  if (existingEnv) {
    for (const [key, value] of Object.entries(existingEnv)) {
      if (key.length > 0 && !MANAGED_MCP_ENV_KEY_SET.has(key)) {
        merged[key] = value;
        count += 1;
      }
    }
  }
  const normalizedNext = normalizeEnv(nextEnv);
  if (normalizedNext) {
    for (const [key, value] of Object.entries(normalizedNext)) {
      if (!(key in merged)) {
        count += 1;
      }
      merged[key] = value;
    }
  }
  return count > 0 ? merged : undefined;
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

function claudeEntry(launch: McpLaunch, existing?: JsonObject): JsonObject {
  const entry: JsonObject = existing ? { ...existing } : {};
  if (launch.transport === "http") {
    delete entry["command"];
    delete entry["args"];
    delete entry["env"];
    entry["type"] = "http";
    entry["url"] = launch.url;
    return entry;
  }
  delete entry["url"];
  const mergedEnv = mergeManagedEnv(stringRecord(entry["env"]), launch.env);
  entry["type"] = "stdio";
  entry["command"] = launch.command;
  entry["args"] = launch.args;
  entry["env"] = mergedEnv ?? {};
  return entry;
}

function opencodeEntry(launch: McpLaunch, existing?: JsonObject): JsonObject {
  const entry: JsonObject = existing ? { ...existing } : {};
  if (!("enabled" in entry)) {
    entry["enabled"] = true;
  }
  if (!("timeout" in entry)) {
    entry["timeout"] = STARTUP_TIMEOUT_SEC * 1000;
  }
  if (launch.transport === "http") {
    delete entry["command"];
    delete entry["environment"];
    entry["type"] = "remote";
    entry["url"] = launch.url;
    return entry;
  }
  delete entry["url"];
  const mergedEnv = mergeManagedEnv(stringRecord(entry["environment"]), launch.env);
  entry["type"] = "local";
  entry["command"] = [launch.command, ...launch.args];
  if (mergedEnv) {
    entry["environment"] = mergedEnv;
  } else {
    delete entry["environment"];
  }
  return entry;
}

/** Antigravity names the Streamable HTTP endpoint `serverUrl`. */
function antigravityEntry(launch: McpLaunch, existing?: JsonObject): JsonObject {
  const entry: JsonObject = existing ? { ...existing } : {};
  if (!("timeoutSeconds" in entry)) {
    entry["timeoutSeconds"] = TOOL_TIMEOUT_SEC;
  }
  if (launch.transport === "http") {
    delete entry["command"];
    delete entry["args"];
    delete entry["env"];
    delete entry["url"];
    entry["serverUrl"] = launch.url;
    return entry;
  }
  delete entry["serverUrl"];
  delete entry["url"];
  const mergedEnv = mergeManagedEnv(stringRecord(entry["env"]), launch.env);
  entry["command"] = launch.command;
  entry["args"] = launch.args;
  if (mergedEnv) {
    entry["env"] = mergedEnv;
  } else {
    delete entry["env"];
  }
  return entry;
}

/** TOML basic strings accept JSON string escaping, so quotes cannot break out. */
function formatCodexEnvLines(
  name: string,
  env: Readonly<Record<string, string>>
): string[] {
  const lines = [`[mcp_servers.${formatTomlKey(name)}.env]`];
  for (const [key, value] of Object.entries(env)) {
    lines.push(`${formatTomlKey(key)} = ${JSON.stringify(value)}`);
  }
  return lines;
}

function codexBlock(
  launch: McpLaunch,
  name: string,
  envOverride?: Readonly<Record<string, string>>
): string {
  const { begin, end } = codexMarkers(name);
  const tableKey = formatTomlKey(name);
  const lines = [begin, `[mcp_servers.${tableKey}]`];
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
    const env = envOverride ?? normalizeEnv(launch.env);
    if (env) {
      lines.push(...formatCodexEnvLines(name, env));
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

interface TomlScanState {
  bracketDepth: number;
  braceDepth: number;
  multilineQuote: '"""' | "'''" | null;
}

interface CodexStatement {
  readonly keys: readonly string[];
  readonly rawValue: string;
  readonly startLine: number;
  readonly endLine: number;
}

interface CodexSection {
  readonly kind: "table" | "array";
  readonly keys: readonly string[];
  readonly headerLine: number;
  readonly bodyEndLine: number;
  readonly statements: readonly CodexStatement[];
}

interface CodexMarkerRange {
  readonly name: string;
  readonly beginLine: number;
  readonly endLine: number;
}

interface CodexDocument {
  readonly lines: string[];
  readonly sections: readonly CodexSection[];
  readonly markers: readonly CodexMarkerRange[];
}

interface LineEdit {
  readonly startLine: number;
  readonly endLine: number;
  readonly replacement: readonly string[] | null;
}

const CODEX_MARKER_LINE_PATTERN =
  /^# (BEGIN|END) NODETOOL MCP(?: ([A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*))?$/;

function skipSpacesTabs(input: string, start: number): number {
  let pos = start;
  while (pos < input.length && (input[pos] === " " || input[pos] === "\t")) {
    pos += 1;
  }
  return pos;
}

function skipTomlWhitespaceAndComments(input: string, start: number): number {
  let pos = start;
  while (pos < input.length) {
    const ch = input[pos];
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
      pos += 1;
      continue;
    }
    if (ch === "#") {
      while (pos < input.length && input[pos] !== "\n") {
        pos += 1;
      }
      continue;
    }
    break;
  }
  return pos;
}

function isOnlySpacesTabsOrComment(input: string, start: number): boolean {
  const pos = skipSpacesTabs(input, start);
  return pos >= input.length || input[pos] === "#";
}

function parseTomlBasicString(
  input: string,
  start: number
): { value: string; next: number } | null {
  if (input[start] !== '"') {
    return null;
  }
  let out = "";
  let i = start + 1;
  while (i < input.length) {
    const ch = input[i]!;
    if (ch === '"') {
      return { value: out, next: i + 1 };
    }
    if (ch === "\n" || ch === "\r") {
      return null;
    }
    if (ch === "\\") {
      const esc = input[i + 1];
      if (esc === undefined) {
        return null;
      }
      switch (esc) {
        case '"':
          out += '"';
          i += 2;
          break;
        case "\\":
          out += "\\";
          i += 2;
          break;
        case "b":
          out += "\b";
          i += 2;
          break;
        case "f":
          out += "\f";
          i += 2;
          break;
        case "n":
          out += "\n";
          i += 2;
          break;
        case "r":
          out += "\r";
          i += 2;
          break;
        case "t":
          out += "\t";
          i += 2;
          break;
        case "u": {
          const hex = input.slice(i + 2, i + 6);
          if (!/^[0-9A-Fa-f]{4}$/.test(hex)) {
            return null;
          }
          const code = parseInt(hex, 16);
          if (code >= 0xd800 && code <= 0xdfff) {
            return null;
          }
          out += String.fromCodePoint(code);
          i += 6;
          break;
        }
        case "U": {
          const hex = input.slice(i + 2, i + 10);
          if (!/^[0-9A-Fa-f]{8}$/.test(hex)) {
            return null;
          }
          const code = parseInt(hex, 16);
          if (code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) {
            return null;
          }
          out += String.fromCodePoint(code);
          i += 10;
          break;
        }
        default:
          return null;
      }
      continue;
    }
    out += ch;
    i += 1;
  }
  return null;
}

function parseTomlLiteralString(
  input: string,
  start: number
): { value: string; next: number } | null {
  if (input[start] !== "'") {
    return null;
  }
  for (let i = start + 1; i < input.length; i += 1) {
    const ch = input[i]!;
    if (ch === "\n" || ch === "\r") {
      return null;
    }
    if (ch === "'") {
      return { value: input.slice(start + 1, i), next: i + 1 };
    }
  }
  return null;
}

function readTomlKeySegment(
  input: string,
  start: number
): { key: string; next: number } | null {
  const pos = skipSpacesTabs(input, start);
  if (pos >= input.length) {
    return null;
  }
  if (input[pos] === '"') {
    const parsed = parseTomlBasicString(input, pos);
    return parsed ? { key: parsed.value, next: parsed.next } : null;
  }
  if (input[pos] === "'") {
    const parsed = parseTomlLiteralString(input, pos);
    return parsed ? { key: parsed.value, next: parsed.next } : null;
  }
  let end = pos;
  while (end < input.length && /[A-Za-z0-9_-]/.test(input[end]!)) {
    end += 1;
  }
  if (end === pos) {
    return null;
  }
  return { key: input.slice(pos, end), next: end };
}

function parseTomlDottedKey(
  input: string,
  start: number
): { keys: string[]; next: number } | null {
  const first = readTomlKeySegment(input, start);
  if (!first) {
    return null;
  }
  const keys = [first.key];
  let pos = first.next;
  while (pos < input.length) {
    const nextPos = skipSpacesTabs(input, pos);
    if (input[nextPos] !== ".") {
      return { keys, next: pos };
    }
    const seg = readTomlKeySegment(input, nextPos + 1);
    if (!seg) {
      return null;
    }
    keys.push(seg.key);
    pos = seg.next;
  }
  return { keys, next: pos };
}

function parseTomlTableHeader(
  line: string
): { kind: "table" | "array"; keys: string[] } | null {
  let pos = skipSpacesTabs(line, 0);
  if (line[pos] !== "[") {
    return null;
  }
  const isArray = line[pos + 1] === "[";
  pos += isArray ? 2 : 1;
  const parsed = parseTomlDottedKey(line, pos);
  if (!parsed) {
    return null;
  }
  pos = skipSpacesTabs(line, parsed.next);
  if (isArray) {
    if (line.slice(pos, pos + 2) !== "]]") {
      return null;
    }
    pos += 2;
  } else {
    if (line[pos] !== "]") {
      return null;
    }
    pos += 1;
  }
  if (!isOnlySpacesTabsOrComment(line, pos)) {
    return null;
  }
  return { kind: isArray ? "array" : "table", keys: parsed.keys };
}

function parseTomlAssignment(
  line: string
): { keys: string[]; valueStart: number } | null {
  const pos = skipSpacesTabs(line, 0);
  if (pos >= line.length || line[pos] === "#" || line[pos] === "[") {
    return null;
  }
  const parsed = parseTomlDottedKey(line, pos);
  if (!parsed) {
    return null;
  }
  const eqPos = skipSpacesTabs(line, parsed.next);
  if (line[eqPos] !== "=") {
    return null;
  }
  return { keys: parsed.keys, valueStart: skipSpacesTabs(line, eqPos + 1) };
}

function advanceTomlValueState(text: string, state: TomlScanState): void {
  let i = 0;
  while (i < text.length) {
    if (state.multilineQuote === '"""') {
      if (text[i] === "\\") {
        i += 2;
        continue;
      }
      if (text.startsWith('"""', i)) {
        let run = 3;
        while (run < 5 && text[i + run] === '"') {
          run += 1;
        }
        state.multilineQuote = null;
        i += run;
        continue;
      }
      i += 1;
      continue;
    }
    if (state.multilineQuote === "'''") {
      if (text.startsWith("'''", i)) {
        let run = 3;
        while (run < 5 && text[i + run] === "'") {
          run += 1;
        }
        state.multilineQuote = null;
        i += run;
        continue;
      }
      i += 1;
      continue;
    }
    const ch = text[i]!;
    if (ch === "#") {
      break;
    }
    if (text.startsWith('"""', i)) {
      state.multilineQuote = '"""';
      i += 3;
      continue;
    }
    if (text.startsWith("'''", i)) {
      state.multilineQuote = "'''";
      i += 3;
      continue;
    }
    if (ch === '"') {
      const parsed = parseTomlBasicString(text, i);
      if (!parsed) {
        break;
      }
      i = parsed.next;
      continue;
    }
    if (ch === "'") {
      const parsed = parseTomlLiteralString(text, i);
      if (!parsed) {
        break;
      }
      i = parsed.next;
      continue;
    }
    if (ch === "[") {
      state.bracketDepth += 1;
    } else if (ch === "]") {
      state.bracketDepth = Math.max(0, state.bracketDepth - 1);
    } else if (ch === "{") {
      state.braceDepth += 1;
    } else if (ch === "}") {
      state.braceDepth = Math.max(0, state.braceDepth - 1);
    }
    i += 1;
  }
}

function isTomlValueIncomplete(state: TomlScanState): boolean {
  return (
    state.bracketDepth > 0 ||
    state.braceDepth > 0 ||
    state.multilineQuote !== null
  );
}

function parseTomlScalarString(rawValue: string): string | null {
  const pos = skipSpacesTabs(rawValue, 0);
  if (pos >= rawValue.length) {
    return null;
  }
  const parsed =
    rawValue[pos] === '"'
      ? parseTomlBasicString(rawValue, pos)
      : rawValue[pos] === "'"
        ? parseTomlLiteralString(rawValue, pos)
        : null;
  if (!parsed) {
    return null;
  }
  if (!isOnlySpacesTabsOrComment(rawValue, parsed.next)) {
    return null;
  }
  return parsed.value;
}

function parseTomlStringArrayValue(rawValue: string): string[] | null {
  let pos = skipTomlWhitespaceAndComments(rawValue, 0);
  if (rawValue[pos] !== "[") {
    return null;
  }
  pos += 1;
  const items: string[] = [];
  for (;;) {
    pos = skipTomlWhitespaceAndComments(rawValue, pos);
    if (pos >= rawValue.length) {
      return null;
    }
    if (rawValue[pos] === "]") {
      return isOnlySpacesTabsOrComment(rawValue, pos + 1) ? items : null;
    }
    const parsed =
      rawValue[pos] === '"'
        ? parseTomlBasicString(rawValue, pos)
        : rawValue[pos] === "'"
          ? parseTomlLiteralString(rawValue, pos)
          : null;
    if (!parsed) {
      return null;
    }
    items.push(parsed.value);
    pos = skipTomlWhitespaceAndComments(rawValue, parsed.next);
    if (rawValue[pos] === ",") {
      pos += 1;
      continue;
    }
    if (rawValue[pos] === "]") {
      return isOnlySpacesTabsOrComment(rawValue, pos + 1) ? items : null;
    }
    return null;
  }
}

function parseTomlInlineEnvTable(rawValue: string): Record<string, string> | null {
  let pos = skipTomlWhitespaceAndComments(rawValue, 0);
  if (rawValue[pos] !== "{") {
    return null;
  }
  pos += 1;
  const out: Record<string, string> = {};
  for (;;) {
    pos = skipTomlWhitespaceAndComments(rawValue, pos);
    if (pos >= rawValue.length) {
      return null;
    }
    if (rawValue[pos] === "}") {
      return isOnlySpacesTabsOrComment(rawValue, pos + 1) ? out : null;
    }
    const keySeg = readTomlKeySegment(rawValue, pos);
    if (!keySeg) {
      return null;
    }
    pos = skipSpacesTabs(rawValue, keySeg.next);
    if (rawValue[pos] !== "=") {
      return null;
    }
    pos = skipSpacesTabs(rawValue, pos + 1);
    const valParsed =
      rawValue[pos] === '"'
        ? parseTomlBasicString(rawValue, pos)
        : rawValue[pos] === "'"
          ? parseTomlLiteralString(rawValue, pos)
          : null;
    if (!valParsed) {
      return null;
    }
    if (keySeg.key.length > 0) {
      out[keySeg.key] = valParsed.value;
    }
    pos = skipTomlWhitespaceAndComments(rawValue, valParsed.next);
    if (rawValue[pos] === ",") {
      pos += 1;
      continue;
    }
    if (rawValue[pos] === "}") {
      return isOnlySpacesTabsOrComment(rawValue, pos + 1) ? out : null;
    }
    return null;
  }
}

function parseCodexMarkerLine(
  line: string
): { kind: "begin" | "end"; name: string } | null {
  const match = CODEX_MARKER_LINE_PATTERN.exec(line);
  if (!match) {
    return null;
  }
  return {
    kind: match[1] === "BEGIN" ? "begin" : "end",
    name: match[2] ?? SERVER_NAME
  };
}

function computeSectionBodyEnd(
  lines: readonly string[],
  headerLine: number,
  statements: readonly CodexStatement[],
  rawEndLine: number
): number {
  const lastStatementOrHeader =
    statements.length > 0
      ? statements[statements.length - 1]!.endLine
      : headerLine;
  let end = rawEndLine;
  while (end > headerLine && lines[end]!.trim() === "") {
    end -= 1;
  }
  // Keep a trailing comment block that sits after a blank line attached to the
  // section that follows instead of treating it as part of this section.
  if (end > lastStatementOrHeader && lines[end]!.trim().startsWith("#")) {
    let k = end;
    while (k > lastStatementOrHeader && lines[k]!.trim().startsWith("#")) {
      k -= 1;
    }
    if (k > lastStatementOrHeader && lines[k]!.trim() === "") {
      end = k;
      while (end > lastStatementOrHeader && lines[end]!.trim() === "") {
        end -= 1;
      }
    }
  }
  return end;
}

function parseCodexDocument(content: string): CodexDocument {
  const rawLines = content.length === 0 ? [] : content.split(/\r?\n/);
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === "") {
    rawLines.pop();
  }
  const sections: CodexSection[] = [];
  const markers: CodexMarkerRange[] = [];
  const openMarkers = new Map<string, number>();

  let currentHeader: {
    kind: "table" | "array";
    keys: readonly string[];
    headerLine: number;
    statements: CodexStatement[];
  } | null = null;

  const closeCurrent = (rawEndLine: number): void => {
    if (!currentHeader) {
      return;
    }
    const bodyEndLine = computeSectionBodyEnd(
      rawLines,
      currentHeader.headerLine,
      currentHeader.statements,
      rawEndLine
    );
    sections.push({
      kind: currentHeader.kind,
      keys: currentHeader.keys,
      headerLine: currentHeader.headerLine,
      bodyEndLine,
      statements: currentHeader.statements
    });
    currentHeader = null;
  };

  for (let i = 0; i < rawLines.length; i += 1) {
    const line = rawLines[i]!;
    const marker = parseCodexMarkerLine(line);
    if (marker) {
      closeCurrent(i - 1);
      if (marker.kind === "begin") {
        openMarkers.set(marker.name, i);
      } else {
        const beginLine = openMarkers.get(marker.name);
        if (beginLine !== undefined) {
          markers.push({ name: marker.name, beginLine, endLine: i });
          openMarkers.delete(marker.name);
        }
      }
      continue;
    }
    const header = parseTomlTableHeader(line);
    if (header) {
      closeCurrent(i - 1);
      currentHeader = {
        kind: header.kind,
        keys: header.keys,
        headerLine: i,
        statements: []
      };
      continue;
    }
    const assignment = parseTomlAssignment(line);
    if (!assignment) {
      continue;
    }
    const startLine = i;
    let rawValue = line.slice(assignment.valueStart);
    const state: TomlScanState = {
      bracketDepth: 0,
      braceDepth: 0,
      multilineQuote: null
    };
    advanceTomlValueState(rawValue, state);
    while (isTomlValueIncomplete(state) && i + 1 < rawLines.length) {
      i += 1;
      const nextLine = rawLines[i]!;
      rawValue += "\n" + nextLine;
      advanceTomlValueState(nextLine, state);
    }
    if (currentHeader) {
      currentHeader.statements.push({
        keys: assignment.keys,
        rawValue,
        startLine,
        endLine: i
      });
    }
  }
  closeCurrent(rawLines.length - 1);

  return { lines: rawLines, sections, markers };
}

function isCodexServerTable(keys: readonly string[], name: string): boolean {
  return keys.length === 2 && keys[0] === "mcp_servers" && keys[1] === name;
}

function isCodexServerEnvTable(keys: readonly string[], name: string): boolean {
  return (
    keys.length === 3 &&
    keys[0] === "mcp_servers" &&
    keys[1] === name &&
    keys[2] === "env"
  );
}

function extractCodexEnvFromSections(
  mainSection: CodexSection | undefined,
  envSection: CodexSection | undefined
): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  let count = 0;
  if (mainSection) {
    for (const stmt of mainSection.statements) {
      if (stmt.keys.length === 1 && stmt.keys[0] === "env") {
        const inlineEnv = parseTomlInlineEnvTable(stmt.rawValue);
        if (inlineEnv) {
          for (const [k, v] of Object.entries(inlineEnv)) {
            if (!(k in out)) {
              count += 1;
            }
            out[k] = v;
          }
        }
      } else if (stmt.keys.length === 2 && stmt.keys[0] === "env") {
        const key = stmt.keys[1]!;
        const value = parseTomlScalarString(stmt.rawValue);
        if (key.length > 0 && value !== null) {
          if (!(key in out)) {
            count += 1;
          }
          out[key] = value;
        }
      }
    }
  }
  if (envSection) {
    for (const stmt of envSection.statements) {
      if (stmt.keys.length !== 1) {
        continue;
      }
      const key = stmt.keys[0]!;
      const value = parseTomlScalarString(stmt.rawValue);
      if (key.length > 0 && value !== null) {
        if (!(key in out)) {
          count += 1;
        }
        out[key] = value;
      }
    }
  }
  return count > 0 ? out : undefined;
}

function readCodexEntry(content: string, name: string): McpLaunch | null {
  codexMarkers(name);
  const doc = parseCodexDocument(content);
  const mainSection = doc.sections.find(
    (section) => section.kind === "table" && isCodexServerTable(section.keys, name)
  );
  if (!mainSection) {
    return null;
  }
  const envSection = doc.sections.find(
    (section) => section.kind === "table" && isCodexServerEnvTable(section.keys, name)
  );

  let url: string | null = null;
  let command: string | null = null;
  let args: string[] = [];
  for (const stmt of mainSection.statements) {
    if (stmt.keys.length !== 1) {
      continue;
    }
    const key = stmt.keys[0]!;
    if (key === "url") {
      url = parseTomlScalarString(stmt.rawValue);
    } else if (key === "command") {
      command = parseTomlScalarString(stmt.rawValue);
    } else if (key === "args") {
      const parsedArgs = parseTomlStringArrayValue(stmt.rawValue);
      if (parsedArgs !== null) {
        args = parsedArgs;
      }
    }
  }

  if (url !== null) {
    return { transport: "http", url };
  }
  if (command === null) {
    return null;
  }
  const launch: McpLaunch = {
    transport: "stdio",
    command,
    args
  };
  const env = extractCodexEnvFromSections(mainSection, envSection);
  if (env) {
    launch.env = env;
  }
  return launch;
}

function rebuildCodexMainSection(
  lines: readonly string[],
  section: CodexSection,
  launch: McpLaunch
): string[] {
  const statementByStart = new Map<number, CodexStatement>();
  for (const stmt of section.statements) {
    statementByStart.set(stmt.startLine, stmt);
  }

  const bodyLines: string[] = [];
  let wroteCommand = false;
  let wroteArgs = false;
  let wroteUrl = false;
  let hasStartupTimeout = false;
  let hasToolTimeout = false;

  for (let i = section.headerLine + 1; i <= section.bodyEndLine; i += 1) {
    const stmt = statementByStart.get(i);
    if (!stmt) {
      bodyLines.push(lines[i]!);
      continue;
    }
    i = stmt.endLine;
    const isSingle = stmt.keys.length === 1;
    const firstKey = stmt.keys[0];

    if (firstKey === "env") {
      // Inline or dotted `env` moves into `[mcp_servers.<name>.env]` (or is dropped for HTTP).
      continue;
    }
    if (isSingle && firstKey === "startup_timeout_sec") {
      hasStartupTimeout = true;
      for (let lineIdx = stmt.startLine; lineIdx <= stmt.endLine; lineIdx += 1) {
        bodyLines.push(lines[lineIdx]!);
      }
      continue;
    }
    if (isSingle && firstKey === "tool_timeout_sec") {
      hasToolTimeout = true;
      for (let lineIdx = stmt.startLine; lineIdx <= stmt.endLine; lineIdx += 1) {
        bodyLines.push(lines[lineIdx]!);
      }
      continue;
    }

    if (launch.transport === "stdio") {
      if (isSingle && firstKey === "url") {
        continue;
      }
      if (isSingle && firstKey === "command") {
        if (!wroteCommand) {
          bodyLines.push(`command = ${JSON.stringify(launch.command)}`);
          wroteCommand = true;
        }
        continue;
      }
      if (isSingle && firstKey === "args") {
        if (!wroteArgs) {
          bodyLines.push(`args = ${JSON.stringify(launch.args)}`);
          wroteArgs = true;
        }
        continue;
      }
    } else {
      if (isSingle && (firstKey === "command" || firstKey === "args")) {
        continue;
      }
      if (isSingle && firstKey === "url") {
        if (!wroteUrl) {
          bodyLines.push(`url = ${JSON.stringify(launch.url)}`);
          wroteUrl = true;
        }
        continue;
      }
    }

    for (let lineIdx = stmt.startLine; lineIdx <= stmt.endLine; lineIdx += 1) {
      bodyLines.push(lines[lineIdx]!);
    }
  }

  const prefixLines: string[] = [];
  if (launch.transport === "stdio") {
    if (!wroteCommand) {
      prefixLines.push(`command = ${JSON.stringify(launch.command)}`);
    }
    if (!wroteArgs) {
      prefixLines.push(`args = ${JSON.stringify(launch.args)}`);
    }
  } else if (!wroteUrl) {
    prefixLines.push(`url = ${JSON.stringify(launch.url)}`);
  }

  if (!hasStartupTimeout) {
    bodyLines.push(`startup_timeout_sec = ${STARTUP_TIMEOUT_SEC}`);
  }
  if (!hasToolTimeout) {
    bodyLines.push(`tool_timeout_sec = ${TOOL_TIMEOUT_SEC}`);
  }

  return [lines[section.headerLine]!, ...prefixLines, ...bodyLines];
}

function rebuildCodexEnvSection(
  lines: readonly string[],
  section: CodexSection,
  mergedEnv: Readonly<Record<string, string>>,
  nextLaunchEnv: Readonly<Record<string, string>> | undefined
): string[] {
  const statementByStart = new Map<number, CodexStatement>();
  for (const stmt of section.statements) {
    statementByStart.set(stmt.startLine, stmt);
  }

  const out: string[] = [lines[section.headerLine]!];
  const writtenKeys = new Set<string>();

  for (let i = section.headerLine + 1; i <= section.bodyEndLine; i += 1) {
    const stmt = statementByStart.get(i);
    if (!stmt) {
      out.push(lines[i]!);
      continue;
    }
    i = stmt.endLine;
    if (stmt.keys.length !== 1) {
      for (let lineIdx = stmt.startLine; lineIdx <= stmt.endLine; lineIdx += 1) {
        out.push(lines[lineIdx]!);
      }
      continue;
    }
    const key = stmt.keys[0]!;
    if (MANAGED_MCP_ENV_KEY_SET.has(key)) {
      const nextValue = mergedEnv[key];
      if (nextValue !== undefined && !writtenKeys.has(key)) {
        out.push(`${formatTomlKey(key)} = ${JSON.stringify(nextValue)}`);
        writtenKeys.add(key);
      }
      continue;
    }
    if (
      nextLaunchEnv &&
      Object.prototype.hasOwnProperty.call(nextLaunchEnv, key) &&
      mergedEnv[key] !== undefined
    ) {
      if (!writtenKeys.has(key)) {
        out.push(`${formatTomlKey(key)} = ${JSON.stringify(mergedEnv[key])}`);
        writtenKeys.add(key);
      }
      continue;
    }
    for (let lineIdx = stmt.startLine; lineIdx <= stmt.endLine; lineIdx += 1) {
      out.push(lines[lineIdx]!);
    }
    writtenKeys.add(key);
  }

  for (const [key, value] of Object.entries(mergedEnv)) {
    if (!writtenKeys.has(key)) {
      out.push(`${formatTomlKey(key)} = ${JSON.stringify(value)}`);
    }
  }

  return out;
}

function applyCodexLineEdits(
  lines: readonly string[],
  edits: readonly LineEdit[]
): string[] {
  const out = [...lines];
  const sorted = [...edits].sort((a, b) => b.startLine - a.startLine);
  for (const edit of sorted) {
    if (edit.replacement !== null) {
      out.splice(
        edit.startLine,
        edit.endLine - edit.startLine + 1,
        ...edit.replacement
      );
      continue;
    }
    let start = edit.startLine;
    let end = edit.endLine;
    const prevBlank = start > 0 && out[start - 1]!.trim() === "";
    const nextLine = end + 1 < out.length ? out[end + 1]! : undefined;
    const nextBlank = nextLine !== undefined && nextLine.trim() === "";
    const nextIsMarkerEnd =
      nextLine !== undefined && parseCodexMarkerLine(nextLine)?.kind === "end";
    if (prevBlank && nextBlank) {
      end += 1;
    } else if (start === 0 && nextBlank) {
      end += 1;
    } else if (prevBlank && (end === out.length - 1 || nextIsMarkerEnd)) {
      start -= 1;
    }
    out.splice(start, end - start + 1);
  }
  return out;
}

function finalizeCodexLines(lines: readonly string[]): string {
  let start = 0;
  let end = lines.length;
  while (start < end && lines[start]!.trim() === "") {
    start += 1;
  }
  while (end > start && lines[end - 1]!.trim() === "") {
    end -= 1;
  }
  if (start >= end) {
    return "";
  }
  return lines.slice(start, end).join("\n") + "\n";
}

function updateCodexConfig(
  content: string,
  launch: McpLaunch,
  name: string
): string {
  const markers = codexMarkers(name);
  const doc = parseCodexDocument(content);
  const mainSection = doc.sections.find(
    (section) => section.kind === "table" && isCodexServerTable(section.keys, name)
  );
  const envSection = doc.sections.find(
    (section) => section.kind === "table" && isCodexServerEnvTable(section.keys, name)
  );
  const markerRange = doc.markers.find((range) => range.name === name);

  if (!mainSection) {
    const existingEnv = extractCodexEnvFromSections(undefined, envSection);
    const mergedEnv =
      launch.transport === "stdio"
        ? mergeManagedEnv(existingEnv, launch.env)
        : undefined;
    const block = codexBlock(launch, name, mergedEnv);

    if (markerRange && !envSection) {
      return content.replace(markers.block, () => block + "\n");
    }

    const baseContent = envSection
      ? finalizeCodexLines(
          applyCodexLineEdits(doc.lines, [
            {
              startLine: envSection.headerLine,
              endLine: envSection.bodyEndLine,
              replacement: null
            }
          ])
        )
      : content;

    if (markers.block.test(baseContent)) {
      return baseContent.replace(markers.block, () => block + "\n");
    }
    return (
      (baseContent.trim() ? baseContent.trimEnd() + "\n\n" : "") + block + "\n"
    );
  }

  const existingEnv = extractCodexEnvFromSections(mainSection, envSection);
  const mergedEnv =
    launch.transport === "stdio"
      ? mergeManagedEnv(existingEnv, launch.env)
      : undefined;
  const updatedMainLines = rebuildCodexMainSection(doc.lines, mainSection, launch);
  const edits: LineEdit[] = [];

  if (envSection) {
    edits.push({
      startLine: mainSection.headerLine,
      endLine: mainSection.bodyEndLine,
      replacement: updatedMainLines
    });
    if (mergedEnv) {
      const normalizedLaunchEnv =
        launch.transport === "stdio" ? normalizeEnv(launch.env) : undefined;
      edits.push({
        startLine: envSection.headerLine,
        endLine: envSection.bodyEndLine,
        replacement: rebuildCodexEnvSection(
          doc.lines,
          envSection,
          mergedEnv,
          normalizedLaunchEnv
        )
      });
    } else {
      edits.push({
        startLine: envSection.headerLine,
        endLine: envSection.bodyEndLine,
        replacement: null
      });
    }
  } else if (mergedEnv) {
    const mainInsideMarkers =
      markerRange !== undefined &&
      mainSection.headerLine > markerRange.beginLine &&
      mainSection.bodyEndLine < markerRange.endLine;
    const newEnvLines = formatCodexEnvLines(name, mergedEnv);
    edits.push({
      startLine: mainSection.headerLine,
      endLine: mainSection.bodyEndLine,
      replacement: mainInsideMarkers
        ? [...updatedMainLines, ...newEnvLines]
        : [...updatedMainLines, "", ...newEnvLines]
    });
  } else {
    edits.push({
      startLine: mainSection.headerLine,
      endLine: mainSection.bodyEndLine,
      replacement: updatedMainLines
    });
  }

  return finalizeCodexLines(applyCodexLineEdits(doc.lines, edits));
}

function mergeRanges(
  ranges: readonly { startLine: number; endLine: number }[]
): { startLine: number; endLine: number }[] {
  if (ranges.length === 0) {
    return [];
  }
  const sorted = [...ranges].sort((a, b) => a.startLine - b.startLine);
  const merged: { startLine: number; endLine: number }[] = [
    { ...sorted[0]! }
  ];
  for (let i = 1; i < sorted.length; i += 1) {
    const current = sorted[i]!;
    const prev = merged[merged.length - 1]!;
    if (current.startLine <= prev.endLine + 1) {
      prev.endLine = Math.max(prev.endLine, current.endLine);
    } else {
      merged.push({ ...current });
    }
  }
  return merged;
}

function removeCodexConfig(
  content: string,
  name: string
): { removed: boolean; content: string } {
  codexMarkers(name);
  const doc = parseCodexDocument(content);
  const matchingSections = doc.sections.filter(
    (section) =>
      section.kind === "table" &&
      (isCodexServerTable(section.keys, name) ||
        isCodexServerEnvTable(section.keys, name))
  );
  const markerRanges = doc.markers.filter((range) => range.name === name);

  if (matchingSections.length === 0 && markerRanges.length === 0) {
    return { removed: false, content };
  }

  const rawDeletes: { startLine: number; endLine: number }[] = [];
  for (const section of matchingSections) {
    rawDeletes.push({
      startLine: section.headerLine,
      endLine: section.bodyEndLine
    });
  }

  for (const marker of markerRanges) {
    const hasUnrelatedInside = doc.sections.some(
      (section) =>
        section.headerLine > marker.beginLine &&
        section.headerLine < marker.endLine &&
        !(
          section.kind === "table" &&
          (isCodexServerTable(section.keys, name) ||
            isCodexServerEnvTable(section.keys, name))
        )
    );
    if (!hasUnrelatedInside) {
      rawDeletes.push({ startLine: marker.beginLine, endLine: marker.endLine });
    } else {
      rawDeletes.push({ startLine: marker.beginLine, endLine: marker.beginLine });
      rawDeletes.push({ startLine: marker.endLine, endLine: marker.endLine });
    }
  }

  const edits: LineEdit[] = mergeRanges(rawDeletes).map((range) => ({
    startLine: range.startLine,
    endLine: range.endLine,
    replacement: null
  }));
  const next = finalizeCodexLines(applyCodexLineEdits(doc.lines, edits));
  return { removed: true, content: next };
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
      return readCodexEntry(readFileSync(path, "utf8"), name);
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
      servers[name] = claudeEntry(launch, asObject(servers[name]));
      config["mcpServers"] = servers;
      writeJson(path, config);
      return path;
    }
    case "codex": {
      mkdirSync(codexHome(home), { recursive: true });
      const content = existsSync(path) ? readFileSync(path, "utf8") : "";
      const next = updateCodexConfig(content, launch, name);
      writeFileSync(path, next);
      return path;
    }
    case "opencode": {
      mkdirSync(join(home, ".config", "opencode"), { recursive: true });
      const config = readJson(path);
      const servers = asObject(config["mcp"]);
      servers[name] = opencodeEntry(launch, asObject(servers[name]));
      config["mcp"] = servers;
      writeJson(path, config);
      return path;
    }
    case "antigravity": {
      mkdirSync(antigravityConfigDir(home), { recursive: true });
      const config = readJson(path);
      const servers = asObject(config["mcpServers"]);
      servers[name] = antigravityEntry(launch, asObject(servers[name]));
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
      const result = removeCodexConfig(content, name);
      if (!result.removed) return false;
      writeFileSync(path, result.content);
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

/**
 * Remove retired MCP server entries (`nodetool-node-editor`,
 * `nodetool-timeline`) from a client config. Returns the names that were
 * present and removed.
 */
export function removeStaleMcpClientEntries(
  client: McpClientId,
  home: string
): string[] {
  const removed: string[] = [];
  for (const staleName of STALE_MCP_SERVER_NAMES) {
    if (removeMcpClientEntry(client, home, staleName)) {
      removed.push(staleName);
    }
  }
  return removed;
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
