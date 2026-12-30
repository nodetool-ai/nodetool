/**
 * A minimal MCP client (tools only) for Suno's Streamable HTTP server at
 * `https://api.suno.com/mcp`.
 *
 * It speaks JSON-RPC over POST: the `initialize` handshake, the
 * `Mcp-Session-Id` header the server hands back, and answers that arrive as
 * either a JSON body or a `text/event-stream` body. Only `tools/call` is
 * needed, so the full SDK client and its dependency tree stay out of the
 * runtime package.
 */

const MCP_PROTOCOL_VERSION = "2025-06-18";

/** Raised when Suno refuses the access token; the user has to sign in again. */
export class SunoAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SunoAuthError";
  }
}

/** Raised when a Suno tool answers `isError` or the server answers a JSON-RPC error. */
export class SunoToolError extends Error {
  constructor(
    message: string,
    readonly tool: string,
    readonly data: Record<string, unknown>
  ) {
    super(message);
    this.name = "SunoToolError";
  }
}

/** One content block of a tool result. */
export interface McpContentBlock {
  type?: string;
  text?: string;
  data?: string;
  mimeType?: string;
  [key: string]: unknown;
}

/** A `tools/call` result as the server returns it. */
export interface McpToolResult {
  content?: McpContentBlock[];
  structuredContent?: unknown;
  isError?: boolean;
}

interface JsonRpcMessage {
  jsonrpc?: string;
  id?: number | string;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown } | string;
}

export interface SunoMcpClientOptions {
  url: string;
  accessToken: string;
  fetchImpl?: typeof fetch;
  clientName?: string;
  clientVersion?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The JSON-RPC answer to `requestId` from a JSON or an SSE response body. */
async function readAnswer(
  res: Response,
  requestId: number
): Promise<JsonRpcMessage | null> {
  const contentType = res.headers.get("content-type") ?? "";
  const text = await res.text();
  if (!text.trim()) return null;
  if (!contentType.includes("text/event-stream")) {
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) ? (parsed as JsonRpcMessage) : null;
  }
  let answer: JsonRpcMessage | null = null;
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith("data:")) continue;
    const raw = line.slice(5).trim();
    if (!raw) continue;
    let message: unknown;
    try {
      message = JSON.parse(raw);
    } catch {
      // A non-JSON data line is a keep-alive or a partial event; skip it.
      continue;
    }
    if (isRecord(message) && message.id === requestId) {
      answer = message as JsonRpcMessage;
    }
  }
  return answer;
}

/** The tool's JSON answer: `structuredContent`, or the first JSON text block. */
export function toolData(result: McpToolResult): Record<string, unknown> {
  if (isRecord(result.structuredContent)) return result.structuredContent;
  for (const block of result.content ?? []) {
    const text = typeof block.text === "string" ? block.text.trim() : "";
    if (!text.startsWith("{")) continue;
    try {
      const parsed: unknown = JSON.parse(text);
      if (isRecord(parsed)) return parsed;
    } catch {
      // Prose that starts with a brace is not the tool's JSON; keep looking.
    }
  }
  return {};
}

/** The readable text of a result, for error messages. */
export function toolText(result: McpToolResult): string {
  const data = toolData(result);
  for (const key of ["error", "message", "detail"]) {
    const value = data[key];
    if (typeof value === "string" && value) return value;
    if (isRecord(value) && typeof value.message === "string")
      return value.message;
  }
  const texts = (result.content ?? [])
    .map((block) => (typeof block.text === "string" ? block.text : ""))
    .filter(Boolean);
  if (texts.length > 0) return texts.join(" ").slice(0, 500);
  return Object.keys(data).length > 0 ? JSON.stringify(data).slice(0, 500) : "";
}

export class SunoMcpClient {
  private readonly url: string;
  private readonly token: string;
  private readonly fetchImpl: typeof fetch;
  private readonly clientName: string;
  private readonly clientVersion: string;
  private sessionId: string | null = null;
  private protocolVersion: string | null = null;
  private nextId = 0;
  private initializing: Promise<void> | null = null;

  constructor(options: SunoMcpClientOptions) {
    this.url = options.url;
    this.token = options.accessToken.trim();
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.clientName = options.clientName ?? "NodeTool";
    this.clientVersion = options.clientVersion ?? "1.0.0";
  }

  private headers(): Record<string, string> {
    const headers: Record<string, string> = {
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      authorization: `Bearer ${this.token}`
    };
    if (this.sessionId) headers["mcp-session-id"] = this.sessionId;
    if (this.protocolVersion)
      headers["mcp-protocol-version"] = this.protocolVersion;
    return headers;
  }

  private async post(body: unknown, signal?: AbortSignal): Promise<Response> {
    const res = await this.fetchImpl(this.url, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify(body),
      signal
    });
    if (res.status === 401) {
      await res.body?.cancel();
      throw new SunoAuthError(
        "Suno refused the sign-in (HTTP 401). Sign in to Suno again in Settings > Providers."
      );
    }
    if (!res.ok) {
      const text = await res.text();
      throw new Error(
        `Suno MCP request failed (HTTP ${res.status}): ${text.slice(0, 300)}`
      );
    }
    const session = res.headers.get("mcp-session-id");
    if (session) this.sessionId = session;
    return res;
  }

  private async request(
    method: string,
    params: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<unknown> {
    this.nextId += 1;
    const id = this.nextId;
    const res = await this.post({ jsonrpc: "2.0", id, method, params }, signal);
    const answer = await readAnswer(res, id);
    if (!answer) {
      throw new Error(`Suno MCP sent no answer to ${method}`);
    }
    if (answer.error) {
      const message =
        typeof answer.error === "string"
          ? answer.error
          : (answer.error.message ?? "unknown error");
      throw new SunoToolError(
        `Suno MCP ${method} failed: ${message}`,
        method,
        isRecord(answer.error) ? answer.error : {}
      );
    }
    return answer.result;
  }

  private async ensureInitialized(signal?: AbortSignal): Promise<void> {
    if (this.protocolVersion) return;
    if (!this.initializing) {
      this.initializing = (async () => {
        const result = await this.request(
          "initialize",
          {
            protocolVersion: MCP_PROTOCOL_VERSION,
            capabilities: {},
            clientInfo: { name: this.clientName, version: this.clientVersion }
          },
          signal
        );
        const version = isRecord(result) ? result.protocolVersion : undefined;
        this.protocolVersion =
          typeof version === "string" && version
            ? version
            : MCP_PROTOCOL_VERSION;
        const ack = await this.post(
          { jsonrpc: "2.0", method: "notifications/initialized" },
          signal
        );
        await ack.body?.cancel();
      })().catch((err: unknown) => {
        this.initializing = null;
        throw err;
      });
    }
    await this.initializing;
  }

  /** Call one tool. Throws {@link SunoToolError} when the tool reports an error. */
  async callTool(
    name: string,
    args: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<McpToolResult> {
    await this.ensureInitialized(signal);
    const raw = await this.request(
      "tools/call",
      { name, arguments: args },
      signal
    );
    const result: McpToolResult = isRecord(raw) ? (raw as McpToolResult) : {};
    if (result.isError) {
      const text = toolText(result) || "unknown error";
      if (/\b(unauthenticated|invalid access token)\b/i.test(text)) {
        throw new SunoAuthError(
          `Suno refused the sign-in: ${text}. Sign in to Suno again in Settings > Providers.`
        );
      }
      throw new SunoToolError(
        `Suno ${name} failed: ${text}`,
        name,
        toolData(result)
      );
    }
    return result;
  }
}
