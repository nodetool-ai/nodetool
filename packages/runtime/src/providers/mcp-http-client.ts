/**
 * Minimal Streamable HTTP MCP client (JSON-RPC 2.0 over POST) for remote
 * vendor MCP servers such as Pika, Krea, Runway, and Higgsfield.
 *
 * Handles the `initialize` + `notifications/initialized` handshake,
 * `Mcp-Session-Id` and `MCP-Protocol-Version` headers, both `application/json`
 * and incremental `text/event-stream` (SSE) responses, strict JSON-RPC 2.0
 * response validation, session recovery on HTTP 404, live bearer refresh on
 * idempotent calls, `tools/list` pagination, and `tools/call`. Keeping this
 * client small keeps the full MCP SDK out of `@nodetool-ai/runtime`.
 */

import { assertSafePublicHttpsUrl, safeFetch } from "./safe-url.js";
import { creditAccountKey } from "./provider-credits.js";
import { setErrorBillingCredential } from "./provider-error.js";

const DEFAULT_PROTOCOL_VERSION = "2025-06-18";

/** Raised when a remote MCP server rejects authentication (401/403) or credentials are unavailable. */
export class McpAuthError extends Error {
  constructor(
    message: string,
    readonly status?: number
  ) {
    super(message);
    this.name = "McpAuthError";
  }
}

/** Raised when an MCP tool returns `isError: true` or a JSON-RPC error. */
export class McpToolError extends Error {
  constructor(
    message: string,
    readonly tool: string,
    readonly data: Record<string, unknown>
  ) {
    super(message);
    this.name = "McpToolError";
  }
}

/** Signal that an existing MCP session was rejected with HTTP 404. */
export class McpSessionExpiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "McpSessionExpiredError";
  }
}

/** One content block of an MCP `tools/call` result. */
export interface McpContentBlock {
  type?: string;
  text?: string;
  data?: string;
  mimeType?: string;
  uri?: string;
  resource?: {
    uri?: string;
    text?: string;
    blob?: string;
    mimeType?: string;
  };
  [key: string]: unknown;
}

/** An MCP `tools/call` result object. */
export interface McpToolResult {
  content?: McpContentBlock[];
  structuredContent?: unknown;
  isError?: boolean;
}

/** One tool entry returned by MCP `tools/list`. */
export interface McpToolDefinition {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

interface JsonRpcErrorObject {
  code: number;
  message: string;
  data?: unknown;
}

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: number;
  result?: unknown;
  error?: JsonRpcErrorObject;
}

export interface StreamableHttpMcpClientOptions {
  url: string;
  /** Static bearer token (optional when `getAccessToken` is supplied). */
  accessToken?: string;
  /** Live bearer token resolver for OAuth-backed sessions. */
  getAccessToken?: () => Promise<string | null>;
  /** Human-readable provider name for error messages. */
  providerName?: string;
  fetchImpl?: typeof fetch;
  clientName?: string;
  clientVersion?: string;
}

export interface McpCallOptions {
  signal?: AbortSignal;
  /**
   * True for read-only or idempotent tool calls (e.g. model listing, job
   * polling) that may safely retry once after bearer refresh (401/403) or
   * expired MCP session recovery (404). Paid submissions must keep this false.
   */
  idempotent?: boolean;
  /**
   * Set to `false` when the caller handles 401/403 refresh itself (e.g., to
   * re-discover per-account tool aliases before retrying). Defaults to `true`
   * when `idempotent` is `true`.
   */
  retryOnAuthError?: boolean;
  /**
   * Set to `false` when the caller handles HTTP 404 session recovery itself
   * (e.g., to re-discover tool aliases if the active credential changed).
   * Defaults to `true` when `idempotent` is `true`.
   */
  retryOnSessionExpired?: boolean;
  /**
   * Pin this call to the exact bearer token used during alias discovery so a
   * concurrent credential switch cannot dispatch one account's tool alias
   * under another account's bearer.
   */
  pinnedAccessToken?: string;
}

export interface DeadlineSignalHandle {
  /** Combined signal that aborts when either the caller aborts or the deadline expires. */
  signal: AbortSignal;
  /** True when the deadline timer (not the caller signal) triggered the abort. */
  didTimeout: () => boolean;
  /** Remaining milliseconds until the deadline (never negative). */
  remainingMs: () => number;
  /** Release timer and caller abort listener. Always call in `finally`. */
  dispose: () => void;
}

export function isJsonRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isAbortSignal(value: unknown): value is AbortSignal {
  return (
    typeof value === "object" &&
    value !== null &&
    ((typeof AbortSignal !== "undefined" && value instanceof AbortSignal) ||
      ("aborted" in value &&
        typeof (value as AbortSignal).addEventListener === "function"))
  );
}

function normalizeCallOptions(
  signalOrOptions?: AbortSignal | McpCallOptions
): {
  signal?: AbortSignal;
  idempotent: boolean;
  retryOnAuthError: boolean;
  retryOnSessionExpired: boolean;
  pinnedAccessToken?: string;
} {
  if (!signalOrOptions) {
    return {
      idempotent: false,
      retryOnAuthError: true,
      retryOnSessionExpired: true
    };
  }
  if (isAbortSignal(signalOrOptions)) {
    return {
      signal: signalOrOptions,
      idempotent: false,
      retryOnAuthError: true,
      retryOnSessionExpired: true
    };
  }
  return {
    signal: signalOrOptions.signal,
    idempotent: signalOrOptions.idempotent === true,
    retryOnAuthError: signalOrOptions.retryOnAuthError !== false,
    retryOnSessionExpired: signalOrOptions.retryOnSessionExpired !== false,
    pinnedAccessToken:
      typeof signalOrOptions.pinnedAccessToken === "string" &&
      signalOrOptions.pinnedAccessToken.trim().length > 0
        ? signalOrOptions.pinnedAccessToken.trim()
        : undefined
  };
}

function abortReason(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) return signal.reason;
  if (typeof DOMException !== "undefined" && signal.reason instanceof DOMException) {
    return signal.reason;
  }
  const err = new Error(
    typeof signal.reason === "string" && signal.reason
      ? signal.reason
      : "The operation was aborted"
  );
  err.name = "AbortError";
  return err;
}

/**
 * Race `promise` against `signal` so a stalled transport or mock that ignores
 * `init.signal` still aborts promptly when the deadline or caller cancels.
 */
async function awaitWithAbort<T>(
  promise: Promise<T>,
  signal?: AbortSignal
): Promise<T> {
  if (signal?.aborted) {
    throw abortReason(signal);
  }
  if (!signal) return promise;
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortReason(signal));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      }
    );
  });
}

/**
 * Combine an optional caller `AbortSignal` with a wall-clock deadline so every
 * poll request, body read, sleep, and media download is bounded.
 */
export function createDeadlineSignal(
  timeoutMs: number,
  callerSignal?: AbortSignal,
  timeoutMessage = "Operation timed out"
): DeadlineSignalHandle {
  const controller = new AbortController();
  const boundedMs = Math.max(0, timeoutMs);
  const deadlineAt = Date.now() + boundedMs;
  let timedOut = false;

  const onCallerAbort = () => {
    controller.abort(
      callerSignal?.reason ?? new DOMException("The operation was aborted", "AbortError")
    );
  };

  if (callerSignal) {
    if (callerSignal.aborted) {
      onCallerAbort();
    } else {
      callerSignal.addEventListener("abort", onCallerAbort, { once: true });
    }
  }

  let timer: ReturnType<typeof setTimeout> | null = null;
  if (!controller.signal.aborted) {
    timer = setTimeout(() => {
      timedOut = true;
      const err = new Error(timeoutMessage);
      err.name = "TimeoutError";
      controller.abort(err);
    }, boundedMs);
  }

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    remainingMs: () => Math.max(0, deadlineAt - Date.now()),
    dispose: () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      callerSignal?.removeEventListener("abort", onCallerAbort);
    }
  };
}

async function readTextWithAbort(
  res: Response,
  signal?: AbortSignal
): Promise<string> {
  if (signal?.aborted) {
    void res.body?.cancel?.(abortReason(signal)).catch(() => undefined);
    throw abortReason(signal);
  }
  const onAbort = () => {
    void res.body?.cancel?.(signal ? abortReason(signal) : undefined).catch(() => undefined);
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    return await awaitWithAbort(res.text(), signal);
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
}

type JsonRpcInspection =
  | { kind: "ignore" }
  | { kind: "invalid"; reason: string }
  | { kind: "match"; message: JsonRpcResponse };

/**
 * Single strict JSON-RPC 2.0 response validator applied identically to
 * single-object JSON, batch array JSON, and SSE payloads.
 */
function inspectJsonRpcCandidate(
  candidate: unknown,
  requestId: number
): JsonRpcInspection {
  if (!isJsonRecord(candidate)) {
    return { kind: "invalid", reason: "response payload is not a JSON object" };
  }
  // Server-initiated requests and notifications carry `method`; ignore them
  // when scanning batch arrays or SSE streams.
  if (typeof candidate.method === "string") {
    return { kind: "ignore" };
  }
  if (candidate.id !== requestId) {
    return { kind: "ignore" };
  }
  if (candidate.jsonrpc !== "2.0") {
    return {
      kind: "invalid",
      reason: `expected jsonrpc "2.0", got ${JSON.stringify(candidate.jsonrpc)}`
    };
  }
  const hasResult = Object.prototype.hasOwnProperty.call(candidate, "result");
  const hasError = Object.prototype.hasOwnProperty.call(candidate, "error");
  if (hasResult === hasError) {
    return {
      kind: "invalid",
      reason: hasResult
        ? "response must not contain both result and error"
        : "response must contain either result or error"
    };
  }
  if (hasError) {
    if (
      !isJsonRecord(candidate.error) ||
      typeof candidate.error.code !== "number" ||
      !Number.isInteger(candidate.error.code) ||
      typeof candidate.error.message !== "string"
    ) {
      return {
        kind: "invalid",
        reason: "response error must be an object with integer code and string message"
      };
    }
  }
  return { kind: "match", message: candidate as unknown as JsonRpcResponse };
}

function matchParsedJsonRpc(
  parsed: unknown,
  requestId: number,
  providerName: string,
  method: string,
  allowUnmatchedSingle: boolean
): JsonRpcResponse | null {
  if (Array.isArray(parsed)) {
    for (const item of parsed) {
      const check = inspectJsonRpcCandidate(item, requestId);
      if (check.kind === "match") return check.message;
      if (check.kind === "invalid") {
        throw new Error(
          `${providerName} MCP invalid JSON-RPC response for ${method}: ${check.reason}`
        );
      }
    }
    return null;
  }
  const check = inspectJsonRpcCandidate(parsed, requestId);
  if (check.kind === "match") return check.message;
  if (check.kind === "invalid") {
    throw new Error(
      `${providerName} MCP invalid JSON-RPC response for ${method}: ${check.reason}`
    );
  }
  if (!allowUnmatchedSingle) {
    throw new Error(
      `${providerName} MCP response for ${method} did not match request id ${requestId}`
    );
  }
  return null;
}

/**
 * Incrementally parse a WHATWG Server-Sent Events stream (`text/event-stream`),
 * assembling multiline `data:` fields per event and cancelling the reader as
 * soon as the JSON-RPC response matching `requestId` arrives.
 */
async function readSseJsonRpcAnswer(
  res: Response,
  requestId: number,
  providerName: string,
  method: string,
  signal?: AbortSignal
): Promise<JsonRpcResponse | null> {
  const dataLines: string[] = [];

  const dispatchEvent = (): JsonRpcResponse | null => {
    if (dataLines.length === 0) return null;
    const raw = dataLines.join("\n");
    dataLines.length = 0;
    const trimmed = raw.trim();
    if (!trimmed || trimmed === "[DONE]") return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return null;
    }
    return matchParsedJsonRpc(parsed, requestId, providerName, method, true);
  };

  const processLine = (line: string): JsonRpcResponse | null => {
    if (line === "") {
      return dispatchEvent();
    }
    if (line.startsWith(":")) {
      return null;
    }
    const colonIdx = line.indexOf(":");
    let field: string;
    let value: string;
    if (colonIdx === -1) {
      field = line;
      value = "";
    } else {
      field = line.slice(0, colonIdx);
      value = line.slice(colonIdx + 1);
      // Per WHATWG SSE spec, strip at most one leading U+0020 SPACE.
      if (value.startsWith(" ")) {
        value = value.slice(1);
      }
    }
    if (field === "data") {
      dataLines.push(value);
    }
    return null;
  };

  let buffer = "";
  let skipLeadingLf = false;

  const consumeText = (chunk: string, isFinal: boolean): JsonRpcResponse | null => {
    let text = chunk;
    if (skipLeadingLf) {
      if (text.startsWith("\n")) {
        text = text.slice(1);
      }
      skipLeadingLf = false;
    }
    buffer += text;

    let lineStart = 0;
    for (let i = 0; i < buffer.length; i++) {
      const ch = buffer[i];
      if (ch === "\n") {
        const match = processLine(buffer.slice(lineStart, i));
        if (match) return match;
        lineStart = i + 1;
      } else if (ch === "\r") {
        const match = processLine(buffer.slice(lineStart, i));
        if (match) return match;
        if (i + 1 < buffer.length) {
          if (buffer[i + 1] === "\n") {
            i += 1;
          }
          lineStart = i + 1;
        } else {
          lineStart = i + 1;
          if (!isFinal) {
            skipLeadingLf = true;
          }
        }
      }
    }
    buffer = buffer.slice(lineStart);
    if (isFinal && buffer.length > 0) {
      const match = processLine(buffer);
      buffer = "";
      if (match) return match;
    }
    return null;
  };

  if (!res.body) {
    const text = await readTextWithAbort(res, signal);
    return consumeText(text, true);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let finished = false;
  let failed = false;
  const onAbort = () => {
    void reader.cancel(signal ? abortReason(signal) : undefined).catch(() => {});
  };
  signal?.addEventListener("abort", onAbort, { once: true });

  try {
    while (true) {
      signal?.throwIfAborted();
      const { value, done } = await awaitWithAbort(reader.read(), signal);
      if (done) {
        finished = true;
        const tail = decoder.decode();
        return consumeText(tail, true);
      }
      if (value && value.byteLength > 0) {
        const chunk = decoder.decode(value, { stream: true });
        const match = consumeText(chunk, false);
        if (match) {
          return match;
        }
      }
    }
  } catch (err) {
    failed = true;
    throw err;
  } finally {
    signal?.removeEventListener("abort", onAbort);
    if (!finished) {
      const cancelPromise = reader
        .cancel(signal?.aborted ? abortReason(signal) : undefined)
        .catch(() => undefined);
      if (failed || signal?.aborted) {
        void cancelPromise;
      } else if (signal) {
        // Bound stream cleanup by the active deadline/caller signal so a
        // stalled `cancel()` cannot outlive the operation timeout.
        await awaitWithAbort(cancelPromise, signal);
      } else {
        await cancelPromise;
      }
    }
    try {
      reader.releaseLock();
    } catch {
      // Already released or still held by a background cancel.
    }
  }
}

/** Parse the JSON-RPC 2.0 response for `requestId` from JSON or incremental SSE. */
async function readJsonRpcAnswer(
  res: Response,
  requestId: number,
  providerName: string,
  method: string,
  signal?: AbortSignal
): Promise<JsonRpcResponse | null> {
  const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
  if (contentType.includes("text/event-stream")) {
    return readSseJsonRpcAnswer(res, requestId, providerName, method, signal);
  }
  const text = await readTextWithAbort(res, signal);
  if (!text.trim()) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new Error(
      `${providerName} MCP returned invalid JSON for ${method}: ${
        err instanceof Error ? err.message : String(err)
      }`
    );
  }
  return matchParsedJsonRpc(parsed, requestId, providerName, method, false);
}

/** Extract the structured JSON payload from a tool result (`structuredContent` or first JSON text block). */
export function mcpToolData(result: McpToolResult): Record<string, unknown> {
  if (isJsonRecord(result.structuredContent)) return result.structuredContent;
  for (const block of result.content ?? []) {
    const text = typeof block.text === "string" ? block.text.trim() : "";
    if (!text.startsWith("{") && !text.startsWith("[")) continue;
    try {
      const parsed: unknown = JSON.parse(text);
      if (isJsonRecord(parsed)) return parsed;
      if (Array.isArray(parsed)) return { items: parsed };
    } catch {
      // Non-JSON prose starting with a brace; keep scanning blocks.
    }
  }
  return {};
}

/** Extract readable text from an MCP tool result for diagnostics and error messages. */
export function mcpToolText(result: McpToolResult): string {
  const data = mcpToolData(result);
  for (const key of ["error", "message", "detail", "reason"]) {
    const value = data[key];
    if (typeof value === "string" && value.trim()) return value.trim();
    if (isJsonRecord(value) && typeof value.message === "string" && value.message.trim()) {
      return value.message.trim();
    }
  }
  const texts = (result.content ?? [])
    .map((block) => (typeof block.text === "string" ? block.text.trim() : ""))
    .filter(Boolean);
  if (texts.length > 0) return texts.join(" ").slice(0, 500);
  return Object.keys(data).length > 0 ? JSON.stringify(data).slice(0, 500) : "";
}

/**
 * Recursively find the first `https://` URL under preferred keys inside a tool
 * response container, skipping input/thumbnail/cover fields when possible.
 */
export function extractHttpsUrl(
  value: unknown,
  preferredKeys: readonly string[] = [
    "url",
    "output_url",
    "outputUrl",
    "media_url",
    "mediaUrl",
    "video_url",
    "videoUrl",
    "image_url",
    "imageUrl",
    "audio_url",
    "audioUrl",
    "model_url",
    "modelUrl",
    "glb_url",
    "glbUrl",
    "download_url",
    "downloadUrl",
    "file_url",
    "fileUrl"
  ]
): string | undefined {
  if (typeof value === "string" && value.startsWith("https://")) {
    return value;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = extractHttpsUrl(item, preferredKeys);
      if (found) return found;
    }
    return undefined;
  }
  if (!isJsonRecord(value)) return undefined;

  for (const key of preferredKeys) {
    const candidate = value[key];
    if (typeof candidate === "string" && candidate.startsWith("https://")) {
      return candidate;
    }
    if (Array.isArray(candidate) || isJsonRecord(candidate)) {
      const found = extractHttpsUrl(candidate, preferredKeys);
      if (found) return found;
    }
  }

  for (const containerKey of [
    "result",
    "results",
    "output",
    "outputs",
    "urls",
    "files",
    "media",
    "assets",
    "asset",
    "artifacts",
    "data",
    "job",
    "task",
    "video",
    "videos",
    "image",
    "images",
    "audio",
    "audios",
    "model"
  ]) {
    if (value[containerKey] == null) continue;
    const found = extractHttpsUrl(value[containerKey], preferredKeys);
    if (found) return found;
  }
  return undefined;
}

/** Download a provider-returned media URL through NodeTool's SSRF-guarded `safeFetch`. */
export async function downloadMcpMedia(
  url: string,
  providerName: string,
  signal?: AbortSignal
): Promise<{ bytes: Uint8Array; contentType: string | null }> {
  const fetchPromise = safeFetch(url, { signal });
  let res: Response;
  try {
    res = await awaitWithAbort(fetchPromise, signal);
  } catch (err) {
    void fetchPromise.then((late) => late.body?.cancel?.().catch(() => {}), () => {});
    throw err;
  }
  if (!res.ok) {
    void res.body?.cancel?.().catch(() => undefined);
    throw Object.assign(
      new Error(`${providerName} media download failed with HTTP ${res.status}`),
      { status: res.status }
    );
  }
  const onAbort = () => {
    void res.body?.cancel?.(signal ? abortReason(signal) : undefined).catch(() => {});
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const buffer = await awaitWithAbort(res.arrayBuffer(), signal);
    const bytes = new Uint8Array(buffer);
    const contentType = res.headers.get("content-type")?.split(";")[0]?.trim() || null;
    return { bytes, contentType };
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
}

interface SharedInitState {
  promise: Promise<void>;
  controller: AbortController;
  waiters: number;
}

interface CredentialSessionState {
  sessionId: string | null;
  protocolVersion: string;
  initialized: boolean;
}

export class StreamableHttpMcpClient {
  private readonly url: string;
  private currentToken: string;
  private readonly getAccessToken?: () => Promise<string | null>;
  private readonly providerName: string;
  private readonly injectedFetch?: typeof fetch;
  private readonly clientName: string;
  private readonly clientVersion: string;
  /** Per-credential MCP sessions so switching accounts never reuses a prior account's session. */
  private readonly sessions = new Map<string, CredentialSessionState>();
  private readonly initStates = new Map<string, SharedInitState>();
  private nextId = 1;

  constructor(options: StreamableHttpMcpClientOptions) {
    this.url = options.url;
    this.currentToken =
      typeof options.accessToken === "string" ? options.accessToken.trim() : "";
    this.getAccessToken = options.getAccessToken;
    this.providerName = options.providerName ?? "MCP";
    this.injectedFetch = options.fetchImpl;
    this.clientName = options.clientName ?? "nodetool";
    this.clientVersion = options.clientVersion ?? "1.0.0";

    if (!this.injectedFetch) {
      assertSafePublicHttpsUrl(this.url);
    }
  }

  private getSessionState(credKey: string): CredentialSessionState {
    let state = this.sessions.get(credKey);
    if (!state) {
      state = {
        sessionId: null,
        protocolVersion: DEFAULT_PROTOCOL_VERSION,
        initialized: false
      };
      this.sessions.set(credKey, state);
    }
    return state;
  }

  private headers(token: string, credKey: string): Record<string, string> {
    const session = this.sessions.get(credKey);
    const hdrs: Record<string, string> = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${token}`,
      "mcp-protocol-version": session?.protocolVersion ?? DEFAULT_PROTOCOL_VERSION
    };
    if (session?.sessionId) {
      hdrs["mcp-session-id"] = session.sessionId;
    }
    return hdrs;
  }

  private clearSession(credKey?: string): void {
    if (credKey) {
      this.sessions.delete(credKey);
    } else {
      this.sessions.clear();
    }
  }

  private async resolveBearerToken(signal?: AbortSignal): Promise<string> {
    if (signal?.aborted) throw abortReason(signal);
    if (this.getAccessToken) {
      const fresh = await awaitWithAbort(this.getAccessToken(), signal);
      if (signal?.aborted) throw abortReason(signal);
      if (typeof fresh === "string" && fresh.trim().length > 0) {
        this.currentToken = fresh.trim();
        return this.currentToken;
      }
      this.clearSession();
      throw new McpAuthError(
        `${this.providerName} authentication expired or was disconnected.`,
        401
      );
    }
    if (this.currentToken) {
      return this.currentToken;
    }
    throw new McpAuthError(
      `${this.providerName} is missing authentication credentials.`,
      401
    );
  }

  /**
   * Derive a non-secret cache key for a specific bearer token.
   */
  credentialKeyFor(token: string): string {
    return creditAccountKey(this.providerName.toLowerCase(), token);
  }

  /**
   * Resolve the active bearer credential and return a non-secret cache key
   * so provider-local caches stay isolated across account switches.
   */
  async currentCredentialKey(signal?: AbortSignal): Promise<string> {
    const token = await this.resolveBearerToken(signal);
    return this.credentialKeyFor(token);
  }

  private async post(
    body: Record<string, unknown>,
    token: string,
    signal?: AbortSignal
  ): Promise<Response> {
    if (signal?.aborted) throw abortReason(signal);
    const credKey = this.credentialKeyFor(token);
    const init: RequestInit = {
      method: "POST",
      headers: this.headers(token, credKey),
      body: JSON.stringify(body),
      signal
    };
    const fetchPromise = this.injectedFetch
      ? this.injectedFetch(this.url, init)
      : safeFetch(this.url, init);
    let res: Response;
    try {
      res = await awaitWithAbort(fetchPromise, signal);
    } catch (err) {
      void fetchPromise.then((late) => late.body?.cancel?.().catch(() => {}), () => {});
      setErrorBillingCredential(err, token);
      throw err;
    }

    if (res.status === 401 || res.status === 403) {
      void res.body?.cancel?.().catch(() => undefined);
      this.clearSession(credKey);
      const err = new McpAuthError(
        `${this.providerName} rejected the credentials (HTTP ${res.status}).`,
        res.status
      );
      setErrorBillingCredential(err, token);
      throw err;
    }
    if (res.status === 404) {
      const existing = this.sessions.get(credKey);
      const hadSession =
        existing !== undefined && (existing.sessionId !== null || existing.initialized);
      const snippet = (await readTextWithAbort(res, signal).catch(() => "")).slice(0, 300);
      this.clearSession(credKey);
      const err = hadSession
        ? new McpSessionExpiredError(
            `${this.providerName} MCP session expired (HTTP 404)${snippet ? `: ${snippet}` : ""}`
          )
        : new Error(
            `${this.providerName} MCP request failed (HTTP 404)${snippet ? `: ${snippet}` : ""}`
          );
      setErrorBillingCredential(err, token);
      throw err;
    }

    const returnedSession = res.headers.get("mcp-session-id");
    if (returnedSession) {
      this.getSessionState(credKey).sessionId = returnedSession;
    }
    return res;
  }

  private async rpc(
    method: string,
    params: Record<string, unknown>,
    token: string,
    signal?: AbortSignal
  ): Promise<unknown> {
    const id = this.nextId++;
    const res = await this.post(
      { jsonrpc: "2.0", id, method, params },
      token,
      signal
    );
    if (!res.ok) {
      const snippet = (await readTextWithAbort(res, signal).catch(() => "")).slice(0, 300);
      const err = Object.assign(
        new Error(
          `${this.providerName} MCP ${method} failed (HTTP ${res.status})${snippet ? `: ${snippet}` : ""}`
        ),
        { status: res.status }
      );
      setErrorBillingCredential(err, token);
      throw err;
    }
    let message: JsonRpcResponse | null;
    try {
      message = await readJsonRpcAnswer(
        res,
        id,
        this.providerName,
        method,
        signal
      );
    } catch (err) {
      setErrorBillingCredential(err, token);
      throw err;
    }
    if (!message) {
      const err = new Error(
        `${this.providerName} MCP returned an empty answer for ${method}`
      );
      setErrorBillingCredential(err, token);
      throw err;
    }
    if (message.error !== undefined) {
      const err = new McpToolError(
        `${this.providerName} MCP ${method} error: ${message.error.message}`,
        method,
        isJsonRecord(message.error.data) ? message.error.data : {}
      );
      setErrorBillingCredential(err, token);
      throw err;
    }
    return message.result;
  }

  private async runInitialize(
    initSignal: AbortSignal,
    token: string,
    credKey: string
  ): Promise<void> {
    try {
      const session = this.getSessionState(credKey);
      const result = await this.rpc(
        "initialize",
        {
          protocolVersion: session.protocolVersion,
          capabilities: {},
          clientInfo: {
            name: this.clientName,
            version: this.clientVersion
          }
        },
        token,
        initSignal
      );
      if (isJsonRecord(result) && typeof result.protocolVersion === "string") {
        this.getSessionState(credKey).protocolVersion = result.protocolVersion;
      }
      const notifRes = await this.post(
        { jsonrpc: "2.0", method: "notifications/initialized", params: {} },
        token,
        initSignal
      );
      if (!notifRes.ok) {
        const snippet = (await readTextWithAbort(notifRes, initSignal).catch(() => "")).slice(
          0,
          300
        );
        const err = Object.assign(
          new Error(
            `${this.providerName} MCP notifications/initialized failed (HTTP ${notifRes.status})${
              snippet ? `: ${snippet}` : ""
            }`
          ),
          { status: notifRes.status }
        );
        setErrorBillingCredential(err, token);
        throw err;
      }
      if (notifRes.body) {
        const cancelPromise = notifRes.body.cancel().catch(() => undefined);
        await awaitWithAbort(cancelPromise, initSignal);
      }
      this.getSessionState(credKey).initialized = true;
    } catch (err) {
      this.clearSession(credKey);
      throw err;
    }
  }

  private async ensureInitialized(
    signal?: AbortSignal,
    preResolvedToken?: string
  ): Promise<void> {
    if (signal?.aborted) throw abortReason(signal);
    const token = preResolvedToken ?? (await this.resolveBearerToken(signal));
    const credKey = this.credentialKeyFor(token);
    if (this.sessions.get(credKey)?.initialized) return;

    let state = this.initStates.get(credKey);
    if (!state || state.controller.signal.aborted) {
      const controller = new AbortController();
      const created: SharedInitState = {
        promise: Promise.resolve(),
        controller,
        waiters: 0
      };
      const promise = this.runInitialize(controller.signal, token, credKey).finally(() => {
        if (this.initStates.get(credKey) === created) {
          this.initStates.delete(credKey);
        }
      });
      // Prevent unhandled rejection when all waiters abort before settlement.
      promise.catch(() => {});
      created.promise = promise;
      this.initStates.set(credKey, created);
      state = created;
    }

    const activeState = state;
    activeState.waiters += 1;

    let released = false;
    const releaseWaiter = (aborted: boolean) => {
      if (released) return;
      released = true;
      activeState.waiters -= 1;
      if (aborted && activeState.waiters <= 0) {
        if (this.initStates.get(credKey) === activeState) {
          this.initStates.delete(credKey);
        }
        activeState.controller.abort();
      }
    };

    if (!signal) {
      try {
        await activeState.promise;
      } finally {
        releaseWaiter(false);
      }
      return;
    }

    return new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        releaseWaiter(true);
        reject(abortReason(signal));
      };
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
      activeState.promise.then(
        () => {
          signal.removeEventListener("abort", onAbort);
          releaseWaiter(false);
          if (signal.aborted) {
            reject(abortReason(signal));
          } else {
            resolve();
          }
        },
        (err) => {
          signal.removeEventListener("abort", onAbort);
          releaseWaiter(false);
          reject(err);
        }
      );
    });
  }

  async initialize(signal?: AbortSignal): Promise<void> {
    await this.ensureInitialized(signal);
  }

  private async runIdempotent<T>(
    operation: (token: string) => Promise<T>,
    signal?: AbortSignal,
    retryOnAuthError = true,
    retryOnSessionExpired = true
  ): Promise<{ value: T; credentialUsed: string }> {
    let authRetried = false;
    let sessionRetried = false;
    let token = await this.resolveBearerToken(signal);

    while (true) {
      try {
        await this.ensureInitialized(signal, token);
        const value = await operation(token);
        return { value, credentialUsed: token };
      } catch (err) {
        if (
          err instanceof McpAuthError &&
          retryOnAuthError &&
          !authRetried &&
          this.getAccessToken
        ) {
          authRetried = true;
          const refreshed = await this.resolveBearerToken(signal);
          if (refreshed !== token) {
            token = refreshed;
            continue;
          }
          throw err;
        }
        if (
          err instanceof McpSessionExpiredError &&
          retryOnSessionExpired &&
          !sessionRetried
        ) {
          sessionRetried = true;
          token = await this.resolveBearerToken(signal);
          continue;
        }
        throw err;
      }
    }
  }

  async listToolsWithMeta(
    signal?: AbortSignal
  ): Promise<{ tools: McpToolDefinition[]; credentialUsed: string }> {
    const { value, credentialUsed } = await this.runIdempotent(async (token) => {
      const tools: McpToolDefinition[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 20; page++) {
        const params: Record<string, unknown> = cursor ? { cursor } : {};
        const result = await this.rpc("tools/list", params, token, signal);
        if (!isJsonRecord(result) || !Array.isArray(result.tools)) {
          const err = new Error(
            `${this.providerName} MCP tools/list returned an invalid tools payload`
          );
          setErrorBillingCredential(err, token);
          throw err;
        }
        for (const raw of result.tools) {
          if (
            !isJsonRecord(raw) ||
            typeof raw.name !== "string" ||
            raw.name.length === 0 ||
            raw.name !== raw.name.trim()
          ) {
            const err = new Error(
              `${this.providerName} MCP tools/list returned a malformed tool entry`
            );
            setErrorBillingCredential(err, token);
            throw err;
          }
          const tool: McpToolDefinition = {
            name: raw.name
          };
          if (typeof raw.title === "string") {
            tool.title = raw.title;
          }
          if (typeof raw.description === "string") {
            tool.description = raw.description;
          }
          if (isJsonRecord(raw.inputSchema)) {
            tool.inputSchema = raw.inputSchema;
          }
          tools.push(tool);
        }
        cursor =
          typeof result.nextCursor === "string" && result.nextCursor.length > 0
            ? result.nextCursor
            : undefined;
        if (!cursor) break;
      }
      return tools;
    }, signal);
    return { tools: value, credentialUsed };
  }

  async listTools(signal?: AbortSignal): Promise<McpToolDefinition[]> {
    return (await this.listToolsWithMeta(signal)).tools;
  }

  async currentAccessToken(signal?: AbortSignal): Promise<string> {
    return this.resolveBearerToken(signal);
  }

  async callToolWithMeta(
    name: string,
    args: Record<string, unknown> = {},
    signalOrOptions?: AbortSignal | McpCallOptions
  ): Promise<{ result: McpToolResult; credentialUsed: string }> {
    const {
      signal,
      idempotent,
      retryOnAuthError,
      retryOnSessionExpired,
      pinnedAccessToken
    } = normalizeCallOptions(signalOrOptions);
    const invoke = async (token: string): Promise<McpToolResult> => {
      const raw = await this.rpc(
        "tools/call",
        { name, arguments: args },
        token,
        signal
      );
      const result: McpToolResult = isJsonRecord(raw)
        ? (raw as McpToolResult)
        : {};
      if (result.isError) {
        const err = new McpToolError(
          mcpToolText(result) || `${this.providerName} MCP tool ${name} failed`,
          name,
          mcpToolData(result)
        );
        setErrorBillingCredential(err, token);
        throw err;
      }
      return result;
    };

    if (pinnedAccessToken) {
      await this.ensureInitialized(signal, pinnedAccessToken);
      const result = await invoke(pinnedAccessToken);
      return { result, credentialUsed: pinnedAccessToken };
    }

    if (idempotent) {
      const { value, credentialUsed } = await this.runIdempotent(
        invoke,
        signal,
        retryOnAuthError,
        retryOnSessionExpired
      );
      return { result: value, credentialUsed };
    }

    // Non-idempotent (e.g. paid generation submission): resolve the latest token
    // up front and never automatically retry the `tools/call` after sending it.
    let token = await this.resolveBearerToken(signal);
    try {
      await this.ensureInitialized(signal, token);
    } catch (err) {
      if (err instanceof McpAuthError && this.getAccessToken) {
        const refreshed = await this.resolveBearerToken(signal);
        if (refreshed !== token) {
          token = refreshed;
          await this.ensureInitialized(signal, token);
        } else {
          throw err;
        }
      } else {
        throw err;
      }
    }
    const result = await invoke(token);
    return { result, credentialUsed: token };
  }

  async callTool(
    name: string,
    args: Record<string, unknown> = {},
    signalOrOptions?: AbortSignal | McpCallOptions
  ): Promise<McpToolResult> {
    return (await this.callToolWithMeta(name, args, signalOrOptions)).result;
  }

  async callJsonWithMeta(
    name: string,
    args: Record<string, unknown> = {},
    signalOrOptions?: AbortSignal | McpCallOptions
  ): Promise<{ data: Record<string, unknown>; credentialUsed: string }> {
    const { result, credentialUsed } = await this.callToolWithMeta(
      name,
      args,
      signalOrOptions
    );
    return { data: mcpToolData(result), credentialUsed };
  }

  async callJson(
    name: string,
    args: Record<string, unknown> = {},
    signalOrOptions?: AbortSignal | McpCallOptions
  ): Promise<Record<string, unknown>> {
    return (await this.callJsonWithMeta(name, args, signalOrOptions)).data;
  }
}
