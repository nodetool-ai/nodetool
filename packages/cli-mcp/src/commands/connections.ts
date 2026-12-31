/**
 * `nodetool mcp connections list | connect | test | disconnect` — harness-first
 * CLI for managing OAuth-connected external MCP servers (Issue #8414).
 *
 * Talks to a running NodeTool server over its tRPC `externalMcp.*` procedures
 * and `/api/oauth/mcp/*` routes. Never prints bearer tokens, refresh tokens,
 * or authorization headers.
 */
import type { Command } from "commander";
import { printTable } from "@nodetool-ai/cli-common/commands/output";

const DEFAULT_API_URL = "http://127.0.0.1:7777";

export interface McpConnectionSummary {
  id: string;
  server_id: string;
  resource: string;
  issuer: string;
  client_id: string;
  granted_scopes: string[];
  token_type: string;
  expires_at: string | null;
  account_ref: string | null;
  account_label: string | null;
  state: "connected" | "reconnect_required" | "revoked";
  generation_enabled: boolean;
  background_enabled: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface McpPresetSummary {
  id: string;
  service: string;
  providerId?: string;
  displayName: string;
  mcpUrl: string;
  scopes: string[];
  supportsGeneration?: boolean;
  supportsGenerationProfile?: boolean;
}

export interface McpConnectionsListResult {
  connections: McpConnectionSummary[];
  presets: McpPresetSummary[];
}

export interface McpConnectionStartResult {
  status?: "scope_selection_required";
  auth_url?: string;
  state?: string;
  redirect_uri?: string;
  manual?: boolean;
  server_id?: string;
  registration_mode?: "cimd" | "dcr";
  scopes?: string[];
  scopes_supported?: string[];
  resource?: string;
  issuer?: string;
}

export interface McpConnectionCompleteResult {
  success: boolean;
  server_id: string;
  connection: McpConnectionSummary;
  tools: Array<{ name: string; description?: string }>;
}

export interface McpConnectionTestResult {
  server_id: string;
  ok: boolean;
  state: "connected" | "reconnect_required" | "revoked" | "disconnected";
  tools: Array<{ name: string; description?: string }>;
  error: string | null;
}

export interface McpConnectionDisconnectResult {
  success: boolean;
  removed: boolean;
  remote_revoked: boolean;
}

export interface McpConnectionsClientOptions {
  apiUrl?: string;
  token?: string;
  fetchImpl?: typeof fetch;
}

interface CommonConnectionCommandOptions {
  apiUrl?: string;
  token?: string;
  json?: boolean;
}

interface ConnectCommandOptions extends CommonConnectionCommandOptions {
  url?: string;
  name?: string;
  scopes?: string;
  manual?: boolean;
  redirectUrl?: string;
  code?: string;
  state?: string;
  iss?: string;
}

const SENSITIVE_FIELDS = new Set([
  "access_token",
  "refresh_token",
  "id_token",
  "token",
  "client_secret",
  "authorization"
]);

function trimTrailingSlashes(url: string): string {
  let end = url.length;
  while (end > 0 && url.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return url.slice(0, end);
}

function resolveApiUrl(apiUrl?: string): string {
  const raw = apiUrl?.trim() || process.env.NODETOOL_API_URL?.trim() || DEFAULT_API_URL;
  return trimTrailingSlashes(raw);
}

function resolveAuthToken(token?: string): string | undefined {
  const raw = token?.trim() || process.env.NODETOOL_AUTH_TOKEN?.trim();
  return raw && raw.length > 0 ? raw : undefined;
}

type JsonPrimitive = string | number | boolean | null;
type JsonValue = JsonPrimitive | JsonObject | JsonValue[];
interface JsonObject {
  [key: string]: JsonValue;
}

type McpConnectionRequestInput =
  | {
      server_id: string;
      mcp_url?: string;
      name?: string;
      scopes?: string[];
      manual?: boolean;
    }
  | {
      redirect_url?: string;
      code?: string;
      state?: string;
      iss?: string;
    }
  | { server_id: string };

function isJsonObject(value: JsonValue): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isJsonString(value: JsonValue): value is string {
  return typeof value === "string";
}

function stripSensitiveJson(value: JsonValue): JsonValue {
  if (Array.isArray(value)) {
    return value.map((item) => stripSensitiveJson(item));
  }
  if (isJsonObject(value)) {
    const out: JsonObject = {};
    for (const [key, entry] of Object.entries(value)) {
      if (SENSITIVE_FIELDS.has(key.toLowerCase())) continue;
      out[key] = stripSensitiveJson(entry);
    }
    return out;
  }
  return value;
}

function parseJsonSafe(text: string): JsonValue {
  if (!text.trim()) {
    const empty: JsonObject = {};
    return empty;
  }
  try {
    // SAFETY: JSON.parse returns a valid JSON value (primitive, array, or plain object).
    return JSON.parse(text) as JsonValue;
  } catch {
    const fallback: JsonObject = { message: text.slice(0, 300) };
    return fallback;
  }
}

function extractErrorMessage(body: JsonValue, status: number): string {
  if (isJsonObject(body)) {
    const errField = body.error;
    if (errField !== undefined && isJsonObject(errField)) {
      const errMessage = errField.message;
      if (errMessage !== undefined && isJsonString(errMessage) && errMessage.trim()) {
        return errMessage.trim();
      }
      const errJson = errField.json;
      if (errJson !== undefined && isJsonObject(errJson)) {
        const jsonMessage = errJson.message;
        if (jsonMessage !== undefined && isJsonString(jsonMessage) && jsonMessage.trim()) {
          return jsonMessage.trim();
        }
      }
    }
    for (const field of ["detail", "message", "error"]) {
      const candidate = body[field];
      if (candidate !== undefined && isJsonString(candidate) && candidate.trim()) {
        return candidate.trim();
      }
    }
  }
  return `Request failed with HTTP ${status}`;
}

function unwrapTrpcData(body: JsonValue): JsonValue {
  if (isJsonObject(body)) {
    const result = body.result;
    if (result !== undefined && isJsonObject(result) && "data" in result) {
      const data = result.data;
      if (data !== undefined && isJsonObject(data) && "json" in data) {
        return data.json;
      }
      return data;
    }
  }
  return body;
}

export class McpConnectionsClient {
  private readonly baseUrl: string;
  private readonly token: string | undefined;
  private readonly fetchImpl: typeof fetch;

  constructor(options: McpConnectionsClientOptions = {}) {
    this.baseUrl = resolveApiUrl(options.apiUrl);
    this.token = resolveAuthToken(options.token);
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private headers(hasBody = false): Headers {
    const headers = new Headers({
      accept: "application/json"
    });
    if (hasBody) {
      headers.set("content-type", "application/json");
    }
    if (this.token) {
      headers.set("authorization", `Bearer ${this.token}`);
    }
    return headers;
  }

  private async trpcQuery<T>(procedure: string): Promise<T> {
    const response = await this.fetchImpl(
      `${this.baseUrl}/trpc/${procedure}`,
      {
        method: "GET",
        headers: this.headers(false)
      }
    );
    const body = parseJsonSafe(await response.text());
    if (!response.ok) {
      throw new Error(extractErrorMessage(body, response.status));
    }
    const unwrapped = stripSensitiveJson(unwrapTrpcData(body));
    // SAFETY: Caller specifies the response shape matching the server tRPC query.
    return unwrapped as T;
  }

  private async trpcMutation<T>(
    procedure: string,
    input: McpConnectionRequestInput
  ): Promise<T> {
    const response = await this.fetchImpl(`${this.baseUrl}/trpc/${procedure}`, {
      method: "POST",
      headers: this.headers(true),
      body: JSON.stringify(input)
    });
    const body = parseJsonSafe(await response.text());
    if (!response.ok) {
      throw new Error(extractErrorMessage(body, response.status));
    }
    const unwrapped = stripSensitiveJson(unwrapTrpcData(body));
    // SAFETY: Caller specifies the response shape matching the server tRPC mutation.
    return unwrapped as T;
  }

  private async postJson<T>(
    path: string,
    input: McpConnectionRequestInput
  ): Promise<T> {
    const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
      method: "POST",
      headers: this.headers(true),
      body: JSON.stringify(input)
    });
    const body = parseJsonSafe(await response.text());
    if (!response.ok) {
      throw new Error(extractErrorMessage(body, response.status));
    }
    const sanitized = stripSensitiveJson(body);
    // SAFETY: Caller specifies the response shape matching the server HTTP endpoint.
    return sanitized as T;
  }

  async list(): Promise<McpConnectionsListResult> {
    const [connectionsRes, presetsRes] = await Promise.all([
      this.trpcQuery<{ connections: McpConnectionSummary[] }>(
        "externalMcp.listConnections"
      ),
      this.trpcQuery<{ presets: McpPresetSummary[] }>(
        "externalMcp.presets"
      ).catch(() => ({ presets: [] }))
    ]);
    return {
      connections: connectionsRes.connections ?? [],
      presets: presetsRes.presets ?? []
    };
  }

  async startConnect(input: {
    server_id: string;
    mcp_url?: string;
    name?: string;
    scopes?: string[];
    manual?: boolean;
  }): Promise<McpConnectionStartResult> {
    return this.postJson<McpConnectionStartResult>("/api/oauth/mcp/start", input);
  }

  async completeConnect(input: {
    redirect_url?: string;
    code?: string;
    state?: string;
    iss?: string;
  }): Promise<McpConnectionCompleteResult> {
    return this.postJson<McpConnectionCompleteResult>(
      "/api/oauth/mcp/complete",
      input
    );
  }

  async test(serverId: string): Promise<McpConnectionTestResult> {
    return this.trpcMutation<McpConnectionTestResult>(
      "externalMcp.testConnection",
      { server_id: serverId }
    );
  }

  async disconnect(serverId: string): Promise<McpConnectionDisconnectResult> {
    return this.postJson<McpConnectionDisconnectResult>(
      "/api/oauth/mcp/disconnect",
      { server_id: serverId }
    );
  }
}

function addConnectionCommonOptions(command: Command): Command {
  return command
    .option(
      "--api-url <url>",
      `NodeTool server URL (default: NODETOOL_API_URL or ${DEFAULT_API_URL})`
    )
    .option(
      "--token <token>",
      "Bearer token for authenticated NodeTool servers (default: NODETOOL_AUTH_TOKEN)"
    )
    .option("--json", "Output machine-readable JSON");
}

function parseScopesOption(raw: string | undefined): string[] | undefined {
  if (!raw) return undefined;
  const scopes = raw
    .split(/[\s,]+/u)
    .map((entry) => entry.trim())
    .filter(Boolean);
  return scopes.length > 0 ? scopes : undefined;
}

export function registerMcpConnectionCommands(
  mcp: Command,
  options: { fetchImpl?: typeof fetch } = {}
): void {
  const connections = mcp
    .command("connections")
    .description("Manage OAuth-connected external MCP servers");

  const makeClient = (opts: CommonConnectionCommandOptions) =>
    new McpConnectionsClient({
      apiUrl: opts.apiUrl,
      token: opts.token,
      fetchImpl: options.fetchImpl
    });

  addConnectionCommonOptions(
    connections
      .command("list")
      .description("List connected external MCP servers and available presets")
  ).action(async (opts: CommonConnectionCommandOptions) => {
    try {
      const result = await makeClient(opts).list();
      if (opts.json) {
        console.log(JSON.stringify(result, null, 2));
        return;
      }
      if (result.connections.length === 0) {
        console.log("\nNo OAuth-connected external MCP servers.");
      } else {
        console.log("\nConnected external MCP servers\n");
        printTable(
          result.connections.map((conn) => ({
            server_id: conn.server_id,
            state: conn.state,
            account: conn.account_label ?? conn.account_ref ?? "-",
            generation: conn.generation_enabled ? "on" : "off",
            background: conn.background_enabled ? "on" : "off",
            resource: conn.resource
          }))
        );
      }
      if (result.presets.length > 0) {
        console.log("\nAvailable presets\n");
        printTable(
          result.presets.map((preset) => ({
            id: preset.id,
            service: preset.service,
            name: preset.displayName,
            url: preset.mcpUrl,
            scopes: preset.scopes.join(" ")
          }))
        );
      }
      console.log();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (opts.json) {
        console.log(JSON.stringify({ ok: false, error: message }, null, 2));
      } else {
        console.error(`Failed to list MCP connections: ${message}`);
      }
      process.exitCode = 1;
    }
  });

  addConnectionCommonOptions(
    connections
      .command("connect")
      .argument("<serverId>", "Preset id (e.g. kling_ai, elevenlabs) or custom server id")
      .description("Start or complete OAuth sign-in for an external MCP server")
      .option("--url <mcpUrl>", "Remote Streamable HTTP MCP URL for custom servers")
      .option("--name <name>", "Display name for the connection")
      .option("--scopes <scopes>", "Comma- or space-separated OAuth scopes")
      .option("--manual", "Use manual paste-back OAuth completion")
      .option("--redirect-url <url>", "Complete sign-in by pasting the callback redirect URL")
      .option("--code <code>", "Complete sign-in with an authorization code")
      .option("--state <state>", "OAuth state token (when completing with --code)")
      .option("--iss <issuer>", "Optional RFC 9207 issuer parameter (when completing with --code)")
  ).action(async (serverId: string, opts: ConnectCommandOptions) => {
    try {
      const client = makeClient(opts);
      if (opts.redirectUrl || opts.code) {
        const completed = await client.completeConnect({
          ...(opts.redirectUrl && { redirect_url: opts.redirectUrl }),
          ...(opts.code && { code: opts.code }),
          ...(opts.state && { state: opts.state }),
          ...(opts.iss && { iss: opts.iss })
        });
        if (opts.json) {
          console.log(JSON.stringify(completed, null, 2));
          return;
        }
        console.log(
          `Connected ${completed.server_id} (${completed.connection.account_label ?? completed.connection.resource}) — ${completed.tools.length} tool(s) available.`
        );
        return;
      }

      const scopes = parseScopesOption(opts.scopes);
      const started = await client.startConnect({
        server_id: serverId,
        ...(opts.url && { mcp_url: opts.url }),
        ...(opts.name && { name: opts.name }),
        ...(scopes && { scopes }),
        ...(opts.manual !== undefined && { manual: opts.manual })
      });
      if (opts.json) {
        console.log(JSON.stringify(started, null, 2));
        return;
      }
      if (started.status === "scope_selection_required") {
        console.log(
          `Scope selection required for ${started.resource ?? serverId}. Re-run with --scopes using supported scopes: ${(started.scopes_supported ?? []).join(", ")}`
        );
        process.exitCode = 1;
        return;
      }
      console.log(`\nOpen this URL to sign in to ${started.server_id ?? serverId}:\n`);
      console.log(`  ${started.auth_url ?? ""}\n`);
      if (started.manual) {
        console.log(
          `After approving in your browser, complete sign-in with:\n  nodetool mcp connections connect ${serverId} --redirect-url "<callback-url>"\n`
        );
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (opts.json) {
        console.log(JSON.stringify({ ok: false, error: message }, null, 2));
      } else {
        console.error(`Failed to connect ${serverId}: ${message}`);
      }
      process.exitCode = 1;
    }
  });

  addConnectionCommonOptions(
    connections
      .command("test")
      .argument("<serverId>", "Server id of the connected external MCP server")
      .description("Test an OAuth-connected external MCP server and list its tools")
  ).action(async (serverId: string, opts: CommonConnectionCommandOptions) => {
    try {
      const result = await makeClient(opts).test(serverId);
      if (!result.ok) {
        process.exitCode = 1;
      }
      if (opts.json) {
        console.log(JSON.stringify(result, null, 2));
        return;
      }
      if (result.ok) {
        console.log(
          `OK: ${result.server_id} (${result.state}) — ${result.tools.length} tool(s)`
        );
      } else {
        console.error(
          `Failed: ${result.server_id} (${result.state}) — ${result.error ?? "Connection test failed"}`
        );
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (opts.json) {
        console.log(JSON.stringify({ ok: false, error: message }, null, 2));
      } else {
        console.error(`Failed to test ${serverId}: ${message}`);
      }
      process.exitCode = 1;
    }
  });

  addConnectionCommonOptions(
    connections
      .command("disconnect")
      .argument("<serverId>", "Server id of the connected external MCP server")
      .description("Disconnect an OAuth-connected external MCP server and revoke its tokens")
  ).action(async (serverId: string, opts: CommonConnectionCommandOptions) => {
    try {
      const result = await makeClient(opts).disconnect(serverId);
      if (opts.json) {
        console.log(JSON.stringify(result, null, 2));
        return;
      }
      console.log(
        result.removed
          ? `Disconnected ${serverId}${result.remote_revoked ? " (remote token revoked)" : ""}.`
          : `No active OAuth connection found for ${serverId}.`
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (opts.json) {
        console.log(JSON.stringify({ ok: false, error: message }, null, 2));
      } else {
        console.error(`Failed to disconnect ${serverId}: ${message}`);
      }
      process.exitCode = 1;
    }
  });
}
