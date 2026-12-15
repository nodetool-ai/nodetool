/**
 * MCP (Model Context Protocol) server for NodeTool.
 *
 * The mount exposes the CodeAct action, direct image/discovery tools, and
 * renderer steering tools on the CodeAct belt. A connected editor is reached
 * through the shared `/ws` renderer registry.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  StreamableHTTPClientTransport,
  StreamableHTTPError
} from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
  ErrorCode,
  isInitializedNotification,
  isInitializeRequest,
  isJSONRPCRequest,
  isJSONRPCResultResponse,
  LATEST_PROTOCOL_VERSION,
  type JSONRPCMessage,
  type JSONRPCRequest,
  type RequestId
} from "@modelcontextprotocol/sdk/types.js";
import { Agent as UndiciAgent } from "undici";
import { MCP_SERVER_INSTRUCTIONS } from "@nodetool-ai/agents";
import { createLogger } from "@nodetool-ai/config";
import type { NodeRegistry } from "@nodetool-ai/node-sdk";
import type { FrontendRendererService } from "./frontend-renderer-registry.js";
import { registerAgentMcpTools } from "./mcp-agent-tools.js";

export interface McpServerOptions {
  metadataRoots?: string[];
  metadataMaxDepth?: number;
  registry?: NodeRegistry;
  frontendRendererRegistry?: FrontendRendererService;
  /** Static example workflows directory — same as HttpApiOptions.examplesDir. */
  examplesDir?: string;
  /**
   * User scope for the session. Required: every capability runs against one
   * user's secrets and assets, so a session that cannot name a user has no
   * surface at all. `source` documents why the binding is safe: "stdio-local"
   * (single-user `nodetool mcp serve`), "local-dev-http" (the non-production
   * /mcp mount), or "http-session" (the production mount behind
   * NODETOOL_ENABLE_MCP, which passes the user the auth hook resolved).
   */
  agentToolsScope?: {
    userId: string;
    source: "stdio-local" | "local-dev-http" | "http-session";
  };
  /** Permit server-local paths only for a loopback development request. */
  allowLocalFilePaths?: boolean;
  /**
   * `WWW-Authenticate` challenge to attach to a `scopeRefusal()` 401 (the
   * mount's own auth hook already computed it — see `server.ts`'s
   * `mcpBearerChallenge`). Undefined when the OAuth flow is unconfigured or
   * disabled, in which case the refusal carries no header, same as before.
   */
  unauthorizedChallenge?: string;
}

/**
 * Refusal message for a session that cannot be bound to a user. Names the fix,
 * because the caller cannot see which mount answered them.
 */
export const MCP_SCOPE_REQUIRED_MESSAGE =
  "NodeTool MCP sessions must be bound to a user. This mount could not " +
  "authenticate one. Fix: sign in so the mount can bind the session's user id, " +
  "or run `nodetool mcp serve` for a single-user stdio mount.";

const log = createLogger("nodetool.websocket.mcp-server");

let jsonSchemaValidator: AjvJsonSchemaValidator | null = null;

/**
 * One validator for every session. The SDK builds an Ajv instance per server
 * when none is passed, and this server only uses it for elicitation, which it
 * never sends.
 */
function sharedJsonSchemaValidator(): AjvJsonSchemaValidator {
  jsonSchemaValidator ??= new AjvJsonSchemaValidator();
  return jsonSchemaValidator;
}

/**
 * Create a configured MCP server: `execute_code`, `view_image`, the
 * capabilities and sandbox resources, and the guest-contract instructions.
 *
 * Throws when `agentToolsScope` is missing — a session with no user binding
 * would hold zero tools, which is a server that answers and cannot act.
 */
export function createMcpServer(options?: McpServerOptions): McpServer {
  if (!options?.agentToolsScope) {
    throw new Error(MCP_SCOPE_REQUIRED_MESSAGE);
  }

  const server = new McpServer(
    {
      name: "NodeTool API Server",
      version: "1.0.0"
    },
    {
      instructions: MCP_SERVER_INSTRUCTIONS,
      jsonSchemaValidator: sharedJsonSchemaValidator()
    }
  );

  registerAgentMcpTools(server, options);

  return server;
}

/**
 * Create a stdio transport for CLI mode.
 */
export function createMcpStdioTransport(): StdioServerTransport {
  return new StdioServerTransport();
}

/** Connect stdio to the local API process when its MCP mount is available. */
export async function forwardMcpStdioToLocalServer(
  url: string = getLocalMcpServerUrl(),
  stdio: StdioServerTransport = createMcpStdioTransport()
): Promise<boolean> {
  const endpoint = new URL(url);
  if (endpoint.hostname !== "127.0.0.1" && endpoint.hostname !== "localhost") {
    throw new Error("The stdio MCP forwarder only connects to loopback");
  }

  // An MCP handshake proves that the port belongs to a reachable NodeTool MCP
  // mount. A health check alone could select an unrelated process on this port.
  const probe = new Client({ name: "nodetool-mcp-probe", version: "1.0.0" });
  const probeTransport = new StreamableHTTPClientTransport(endpoint);
  try {
    await probe.connect(probeTransport, { timeout: 5000 });
    if (probe.getServerVersion()?.name !== "NodeTool API Server") {
      return false;
    }
  } catch {
    return false;
  } finally {
    if (probeTransport.sessionId) {
      await probeTransport.terminateSession().catch(() => undefined);
    }
    await probe.close();
  }

  // The client's own handshake, kept so a replacement session can replay it.
  let initializeRequest: JSONRPCRequest | undefined;
  let initializedNotification: JSONRPCMessage | undefined;
  // While a replacement session replays `initialize`, its response belongs to
  // the forwarder, not to the client, which already received one.
  let replayResponse:
    | { transport: StreamableHTTPClientTransport; id: RequestId; resolve: () => void }
    | undefined;

  const openTransport = (): StreamableHTTPClientTransport => {
    const transport = new StreamableHTTPClientTransport(endpoint, {
      fetch: fetchWithoutTimeouts
    });
    transport.onmessage = (message) => {
      if (isJSONRPCResultResponse(message) && "protocolVersion" in message.result) {
        const version = message.result.protocolVersion;
        if (typeof version === "string") transport.setProtocolVersion(version);
      }
      if (
        replayResponse?.transport === transport &&
        "id" in message &&
        message.id === replayResponse.id
      ) {
        replayResponse.resolve();
        return;
      }
      void stdio.send(message);
    };
    transport.onerror = (error) => {
      log.warn("Local MCP HTTP transport failed", { error: error.message });
    };
    return transport;
  };

  const replayHandshake = async (
    transport: StreamableHTTPClientTransport
  ): Promise<void> => {
    if (!initializeRequest) {
      throw new Error("The client never initialized the MCP session");
    }
    const request = initializeRequest;
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        new Promise<void>((resolve, reject) => {
          replayResponse = { transport, id: request.id, resolve };
          transport.send(request).catch(reject);
        }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error("Replaying the MCP handshake timed out")),
            MCP_FORWARDER_HANDSHAKE_TIMEOUT_MS
          );
        })
      ]);
    } finally {
      clearTimeout(timer);
      replayResponse = undefined;
    }
    if (initializedNotification) {
      await transport.send(initializedNotification);
    }
  };

  let http = openTransport();
  let reconnection: Promise<void> | undefined;
  // A closed transport aborts every send at once. A reconnect that gave up
  // leaves `http` closed, so the next request opens a new session instead.
  const closedTransports = new WeakSet<StreamableHTTPClientTransport>();
  const closeTransport = (transport: StreamableHTTPClientTransport) => {
    closedTransports.add(transport);
    return transport.close();
  };

  // One replacement session for every request that failed on the same one.
  // A restarting server refuses connections for a few seconds, so retry those.
  const reconnect = (failed: StreamableHTTPClientTransport): Promise<void> => {
    if (http !== failed) return reconnection ?? Promise.resolve();
    reconnection ??= (async () => {
      void closeTransport(failed).catch(() => undefined);
      const deadline = Date.now() + MCP_FORWARDER_RECONNECT_WINDOW_MS;
      for (;;) {
        const next = openTransport();
        try {
          await next.start();
          await replayHandshake(next);
          http = next;
          log.info("Reopened the local MCP session");
          return;
        } catch (error) {
          await closeTransport(next).catch(() => undefined);
          if (
            classifyForwardFailure(error) !== "unreachable" ||
            Date.now() >= deadline
          ) {
            throw error;
          }
          await new Promise((resolve) =>
            setTimeout(resolve, MCP_FORWARDER_RECONNECT_DELAY_MS)
          );
        }
      }
    })().finally(() => {
      reconnection = undefined;
    });
    return reconnection;
  };

  // A request is resent only when the server provably never ran it: its
  // session was gone (404) or nothing accepted the connection. A connection
  // that drops mid-call may have run the tool already, so that request fails.
  const forward = async (message: JSONRPCMessage): Promise<void> => {
    await reconnection?.catch(() => undefined);
    if (initializeRequest && !isInitializeRequest(message) && closedTransports.has(http)) {
      await reconnect(http);
    }
    const transport = http;
    try {
      await transport.send(message);
    } catch (error) {
      if (
        !initializeRequest ||
        isInitializeRequest(message) ||
        classifyForwardFailure(error) === "other"
      ) {
        throw error;
      }
      log.info("Local MCP session lost; reconnecting", {
        error: error instanceof Error ? error.message : String(error)
      });
      await reconnect(transport);
      await http.send(message);
    }
  };

  let initialization = Promise.resolve();
  stdio.onmessage = (message) => {
    if (isInitializeRequest(message)) {
      initializeRequest = message as JSONRPCRequest;
    } else if (isInitializedNotification(message)) {
      initializedNotification = message;
    }
    const send = initialization.then(() => forward(message));
    if (isInitializeRequest(message)) {
      initialization = send;
    }
    void send.catch((error: unknown) => {
      const reason = error instanceof Error ? error.message : String(error);
      log.warn("Forwarding MCP request failed", { error: reason });
      // Without a session there is nothing to keep open.
      if (isInitializeRequest(message)) {
        void stdio.close();
        return;
      }
      // Fail this one request and keep stdio open: the next request
      // reconnects once the local server is back.
      if (isJSONRPCRequest(message)) {
        void stdio.send({
          jsonrpc: "2.0",
          id: message.id,
          error: {
            code: ErrorCode.ConnectionClosed,
            message: `NodeTool server request failed: ${reason}`
          }
        });
      }
    });
  };
  stdio.onclose = () => {
    void (async () => {
      await reconnection?.catch(() => undefined);
      if (http.sessionId) {
        await http.terminateSession().catch(() => undefined);
      }
      await http.close();
    })();
  };
  await http.start();
  await stdio.start();
  return true;
}

/** Time a restarted local server gets to accept connections again. */
export const MCP_FORWARDER_RECONNECT_WINDOW_MS = 30_000;
const MCP_FORWARDER_RECONNECT_DELAY_MS = 500;
const MCP_FORWARDER_HANDSHAKE_TIMEOUT_MS = 10_000;

/**
 * The mount answers with JSON (`enableJsonResponse`), so response headers
 * arrive only when the tool finishes. undici's default 300 s headers timeout
 * would fail every call longer than five minutes.
 */
const noTimeoutDispatcher = new UndiciAgent({ headersTimeout: 0, bodyTimeout: 0 });

const fetchWithoutTimeouts = (
  url: string | URL,
  init?: RequestInit
): Promise<Response> =>
  fetch(url, { ...init, dispatcher: noTimeoutDispatcher } as RequestInit);

/**
 * "session-lost" and "unreachable" mean the server never ran the request;
 * "other" covers everything else, including a connection dropped mid-call.
 */
export function classifyForwardFailure(
  error: unknown
): "session-lost" | "unreachable" | "other" {
  if (error instanceof StreamableHTTPError && error.code === 404) {
    return "session-lost";
  }
  for (
    let current: unknown = error;
    current instanceof Error;
    current = current.cause
  ) {
    if ((current as NodeJS.ErrnoException).code === "ECONNREFUSED") {
      return "unreachable";
    }
  }
  return "other";
}

/**
 * How long an HTTP session may sit idle before it is closed. Every session
 * holds a transport, an `McpServer`, and that session's whole tool registry,
 * and `onclose` only fires when the transport is explicitly closed — normally
 * a DELETE. A client that simply goes away never sends one, so without this
 * sweep the maps grow for the life of the process.
 */
export const MCP_SESSION_IDLE_TTL_MS = 30 * 60 * 1000;
/** Concurrent sessions one user may hold; opening another closes their oldest. */
export const MCP_MAX_SESSIONS_PER_USER = 8;
/** Concurrent sessions across every user. A new one past this is refused. */
export const MCP_MAX_SESSIONS = 256;

// Per-session transport map for stateful HTTP MCP
const sessionTransports = new Map<
  string,
  WebStandardStreamableHTTPServerTransport
>();

// The user each HTTP session was initialized for. A multi-user mount hands out
// session ids over an authenticated channel, but the id alone must not be a
// bearer credential: every later request is checked against the owner recorded
// here.
const sessionOwners = new Map<string, string>();

// When each session was last used, for idle eviction and for picking a user's
// oldest session when they are over their cap.
const sessionLastSeen = new Map<string, number>();

// Requests each session is still answering. Eviction skips a session with a
// call in flight, because closing its transport drops that call's response.
const sessionInFlight = new Map<string, number>();

function forgetSession(sessionId: string): void {
  sessionTransports.delete(sessionId);
  sessionOwners.delete(sessionId);
  sessionLastSeen.delete(sessionId);
  sessionInFlight.delete(sessionId);
}

function isSessionBusy(sessionId: string): boolean {
  return (sessionInFlight.get(sessionId) ?? 0) > 0;
}

/** JSON-RPC error code for a request the client cancelled (LSP's value). */
const REQUEST_CANCELLED_CODE = -32800;

/** The ids of the JSON-RPC requests (not notifications) in a POST body. */
export async function jsonRpcRequestIds(
  request: Request
): Promise<Array<string | number>> {
  if (request.method !== "POST") return [];
  let body: unknown;
  try {
    body = await request.clone().json();
  } catch {
    return [];
  }
  const messages = Array.isArray(body) ? body : [body];
  const ids: Array<string | number> = [];
  for (const message of messages) {
    if (typeof message !== "object" || message === null) continue;
    const { id, method } = message as { id?: unknown; method?: unknown };
    if (typeof method !== "string") continue;
    if (typeof id === "string" || typeof id === "number") ids.push(id);
  }
  return ids;
}

/**
 * When the client drops the HTTP request before its response is sent, cancel
 * the calls it carried as if the client had sent `notifications/cancelled`
 * for each. The SDK aborts each handler's `extra.signal` on that
 * notification, and the transport does not watch the request's own signal.
 * Returns the function that removes the listener.
 */
async function cancelOnDisconnect(
  transport: WebStandardStreamableHTTPServerTransport,
  request: Request
): Promise<() => void> {
  const signal = request.signal;
  const ids = await jsonRpcRequestIds(request);
  if (ids.length === 0) return () => {};
  const cancel = (): void => {
    for (const requestId of ids) {
      transport.onmessage?.({
        jsonrpc: "2.0",
        method: "notifications/cancelled",
        params: { requestId, reason: "The client disconnected." }
      });
      // The SDK sends nothing for a cancelled call, and a JSON-response
      // transport waits for every id in the batch before it answers. This
      // error settles the pending response so the request (and its in-flight
      // count) completes instead of hanging.
      void transport
        .send({
          jsonrpc: "2.0",
          id: requestId,
          error: { code: REQUEST_CANCELLED_CODE, message: "Request cancelled" }
        })
        .catch(() => {
          // Already answered: the call finished as the client left.
        });
    }
  };
  if (signal.aborted) {
    cancel();
    return () => {};
  }
  signal.addEventListener("abort", cancel, { once: true });
  return () => signal.removeEventListener("abort", cancel);
}

/**
 * Answer one request on a session, counting it as in flight until the
 * response is ready, and touch the session again when it completes so a long
 * call does not read as idle.
 */
async function handleSessionRequest(
  sessionId: string,
  transport: WebStandardStreamableHTTPServerTransport,
  request: Request
): Promise<Response> {
  sessionInFlight.set(sessionId, (sessionInFlight.get(sessionId) ?? 0) + 1);
  const stopOnDisconnect = await cancelOnDisconnect(transport, request);
  try {
    return await transport.handleRequest(request);
  } finally {
    stopOnDisconnect();
    const remaining = (sessionInFlight.get(sessionId) ?? 1) - 1;
    if (remaining > 0) sessionInFlight.set(sessionId, remaining);
    else sessionInFlight.delete(sessionId);
    touchSession(sessionId);
  }
}

function touchSession(sessionId: string, now: number = Date.now()): void {
  if (sessionTransports.has(sessionId)) sessionLastSeen.set(sessionId, now);
}

/**
 * Drop a session and close its transport, which releases the `McpServer`
 * behind it. `forgetSession` runs first so the transport's own `onclose`
 * finds nothing left to do.
 */
function closeSession(sessionId: string): void {
  const transport = sessionTransports.get(sessionId);
  forgetSession(sessionId);
  void transport?.close().catch((err: unknown) => {
    log.warn("Closing MCP session transport failed", {
      sessionId,
      error: err instanceof Error ? err.message : String(err)
    });
  });
}

/** Close every session idle for longer than the TTL. Lazy — runs per request,
 * so an idle process holds no timer. */
function sweepIdleSessions(now: number): void {
  for (const [sessionId, lastSeen] of sessionLastSeen) {
    if (now - lastSeen > MCP_SESSION_IDLE_TTL_MS && !isSessionBusy(sessionId)) {
      log.debug("Evicting idle MCP session", { sessionId });
      closeSession(sessionId);
    }
  }
}

/**
 * Close a user's oldest idle sessions until opening one more keeps them at the
 * cap. Returns false when their busy sessions alone fill it: those are never
 * closed, so the new session must be refused instead.
 */
function evictOverflowForUser(userId: string): boolean {
  const owned = [...sessionOwners]
    .filter(([sessionId, owner]) => owner === userId && !isSessionBusy(sessionId))
    .map(([sessionId]) => sessionId);
  const busy = [...sessionOwners].filter(
    ([sessionId, owner]) => owner === userId && isSessionBusy(sessionId)
  ).length;
  const overflow = owned.length + busy - (MCP_MAX_SESSIONS_PER_USER - 1);
  if (overflow <= 0) return true;
  const oldestFirst = owned.sort(
    (a, b) => (sessionLastSeen.get(a) ?? 0) - (sessionLastSeen.get(b) ?? 0)
  );
  for (const sessionId of oldestFirst.slice(0, overflow)) {
    log.debug("Evicting oldest MCP session for user over cap", {
      userId,
      sessionId
    });
    closeSession(sessionId);
  }
  return owned.length >= overflow;
}

/** Close every open HTTP session. For shutdown, and for tests that need a
 * clean process-wide session table. */
export function closeAllMcpHttpSessions(): void {
  for (const sessionId of [...sessionTransports.keys()]) {
    closeSession(sessionId);
  }
}

/** Open HTTP sessions in this process, for tests and diagnostics. */
export function mcpHttpSessionCount(): number {
  return sessionTransports.size;
}

/**
 * True when the session exists and belongs to somebody other than the caller.
 * A session with no recorded owner (stdio, or a mount that predates the
 * binding) is left alone — the transport map is the authority there.
 */
function isForeignSession(
  sessionId: string,
  options?: McpServerOptions
): boolean {
  const owner = sessionOwners.get(sessionId);
  if (owner === undefined) return false;
  return owner !== options?.agentToolsScope?.userId;
}

/**
 * Answer as if the session did not exist. A 403 would confirm the id is real to
 * a caller who guessed it; a 404 tells them nothing.
 */
function sessionNotFound(): Response {
  return new Response("Session not found", { status: 404 });
}

const SERVER_SESSIONS_FULL_MESSAGE =
  "This server is holding its maximum number of MCP sessions. " +
  "Close an existing session with DELETE /mcp, or retry later.";

const USER_SESSIONS_BUSY_MESSAGE =
  `Every one of your ${MCP_MAX_SESSIONS_PER_USER} MCP sessions has a call ` +
  "running. Wait for one to finish, or close one with DELETE /mcp, then retry.";

/** Refusal for an initialize the mount has no room for. Retryable: an idle
 * session frees a slot on the next sweep, and a busy one when its call ends. */
function sessionsExhausted(
  message: string = SERVER_SESSIONS_FULL_MESSAGE
): Response {
  return new Response(
    JSON.stringify({
      jsonrpc: "2.0",
      id: null,
      error: {
        code: -32002,
        message
      }
    }),
    {
      status: 503,
      headers: {
        "content-type": "application/json",
        "retry-after": "60"
      }
    }
  );
}

export function getLocalMcpServerUrl(): string {
  const port = Number(process.env["PORT"] ?? 7777);
  const tlsEnabled = Boolean(process.env["TLS_CERT"] && process.env["TLS_KEY"]);
  const protocol = tlsEnabled ? "https" : "http";
  return `${protocol}://127.0.0.1:${port}/mcp`;
}

/** JSON-RPC refusal for an initialize the mount cannot scope to a user. */
function scopeRefusal(challenge?: string): Response {
  const headers = new Headers({ "content-type": "application/json" });
  if (challenge) headers.set("WWW-Authenticate", challenge);
  return new Response(
    JSON.stringify({
      jsonrpc: "2.0",
      id: null,
      error: { code: -32001, message: MCP_SCOPE_REQUIRED_MESSAGE }
    }),
    { status: 401, headers }
  );
}

/** Session ids this mount accepts: the spec's visible-ASCII range, bounded. */
const SESSION_ID_PATTERN = /^[\x21-\x7E]{1,128}$/;

/** Whether a POST body is, or contains, an `initialize` request. */
async function carriesInitialize(request: Request): Promise<boolean> {
  let body: unknown;
  try {
    body = await request.clone().json();
  } catch {
    return false;
  }
  const messages = Array.isArray(body) ? body : [body];
  return messages.some((message) => isInitializeRequest(message));
}

/** JSON-RPC error body, the shape the SDK transport uses for its own refusals. */
function jsonRpcError(status: number, code: number, message: string): Response {
  return new Response(
    JSON.stringify({ jsonrpc: "2.0", id: null, error: { code, message } }),
    { status, headers: { "content-type": "application/json" } }
  );
}

/**
 * Build a transport and server for the scoped user. With `sessionId`, the
 * transport reuses that id instead of minting one, which is how a lost session
 * comes back under the id its client already holds.
 */
async function openSessionTransport(
  options: McpServerOptions & {
    agentToolsScope: NonNullable<McpServerOptions["agentToolsScope"]>;
  },
  sessionId?: string
): Promise<WebStandardStreamableHTTPServerTransport> {
  const ownerUserId = options.agentToolsScope.userId;
  const transport = new WebStandardStreamableHTTPServerTransport({
    enableJsonResponse: true,
    sessionIdGenerator: () => sessionId ?? crypto.randomUUID(),
    onsessioninitialized: (id) => {
      sessionTransports.set(id, transport);
      sessionOwners.set(id, ownerUserId);
      sessionLastSeen.set(id, Date.now());
    }
  });
  // Evict the session when the transport closes (client disconnect without an
  // explicit DELETE) so sessionTransports — and the McpServer each entry keeps
  // alive — does not grow unbounded over the process lifetime. A transport
  // that a revival already replaced must not forget its successor.
  transport.onclose = () => {
    const id = transport.sessionId;
    if (id && sessionTransports.get(id) === transport) forgetSession(id);
  };
  const server = createMcpServer(options);
  await server.connect(transport);
  return transport;
}

/**
 * Replay a handshake on a fresh transport so it serves `sessionId` again.
 *
 * A session id only lives in the process that minted it. Production runs two
 * replicas behind cookie affinity that MCP clients do not carry, every deploy
 * replaces both processes, and idle or over-cap sessions are closed here. Each
 * of those used to answer the client's next request with a 404, and most MCP
 * clients surface that as a dead connection the user has to reconnect by hand.
 *
 * Nothing a client negotiates is needed again: this server sends no
 * server-initiated requests and reads no client capability. Every tool runs
 * against the authenticated caller, so the id grants nothing by itself — a
 * revived session is bound to whoever presented it, exactly like a new one.
 * What does not survive is in-process state: queued, uncommitted graph edits
 * from earlier actions.
 */
async function reviveSession(
  request: Request,
  sessionId: string,
  options: McpServerOptions & {
    agentToolsScope: NonNullable<McpServerOptions["agentToolsScope"]>;
  }
): Promise<WebStandardStreamableHTTPServerTransport | Response> {
  const transport = await openSessionTransport(options, sessionId);
  const protocolVersion =
    request.headers.get("mcp-protocol-version") ?? LATEST_PROTOCOL_VERSION;
  const post = (body: unknown, withSession: boolean): Promise<Response> => {
    const headers = new Headers({
      "content-type": "application/json",
      accept: "application/json, text/event-stream"
    });
    if (withSession) {
      headers.set("mcp-session-id", sessionId);
      headers.set("mcp-protocol-version", protocolVersion);
    }
    return transport.handleRequest(
      new Request(request.url, {
        method: "POST",
        headers,
        body: JSON.stringify(body)
      })
    );
  };
  const initialized = await post(
    {
      jsonrpc: "2.0",
      id: "nodetool-session-revival",
      method: "initialize",
      params: {
        protocolVersion,
        capabilities: {},
        clientInfo: { name: "nodetool-session-revival", version: "1.0.0" }
      }
    },
    false
  );
  if (!initialized.ok || transport.sessionId !== sessionId) {
    void transport.close().catch(() => undefined);
    if (transport.sessionId === sessionId) forgetSession(sessionId);
    log.warn("Could not revive MCP session", {
      sessionId,
      status: initialized.status
    });
    return sessionNotFound();
  }
  await post({ jsonrpc: "2.0", method: "notifications/initialized" }, true);
  log.info("Revived MCP session", {
    sessionId,
    userId: options.agentToolsScope.userId
  });
  return transport;
}

// Revivals in flight, so concurrent requests on one lost id share one session.
const pendingRevivals = new Map<
  string,
  Promise<WebStandardStreamableHTTPServerTransport | Response>
>();

/**
 * Handle an MCP HTTP request at the /mcp path.
 * Uses WebStandardStreamableHTTPServerTransport for stateful sessions.
 *
 * A failure inside the mount answers with a JSON-RPC error rather than
 * escaping to the HTTP framework, whose generic 500 body an MCP client cannot
 * parse.
 */
export async function handleMcpHttpRequest(
  request: Request,
  options?: McpServerOptions
): Promise<Response | null> {
  const url = new URL(request.url);
  if (!url.pathname.startsWith("/mcp")) return null;
  try {
    return await routeMcpHttpRequest(request, options);
  } catch (err) {
    log.error("MCP HTTP request failed", {
      method: request.method,
      error: err instanceof Error ? err.message : String(err)
    });
    return jsonRpcError(
      500,
      ErrorCode.InternalError,
      "The NodeTool MCP server failed to handle this request. Retry it."
    );
  }
}

async function routeMcpHttpRequest(
  request: Request,
  options?: McpServerOptions
): Promise<Response> {
  const method = request.method;
  const now = Date.now();
  sweepIdleSessions(now);

  if (method === "POST") {
    const sessionId = request.headers.get("mcp-session-id");
    if (sessionId && sessionTransports.has(sessionId)) {
      if (isForeignSession(sessionId, options)) return sessionNotFound();
      const transport = sessionTransports.get(sessionId)!;
      touchSession(sessionId, now);
      return handleSessionRequest(sessionId, transport, request);
    }

    // A session this mount cannot bind to a user is refused here, at
    // initialize or revival, rather than answering with an empty surface.
    if (!options?.agentToolsScope) {
      log.warn("Refusing MCP session: no authenticated user to bind");
      return scopeRefusal(options?.unauthorizedChallenge);
    }
    const scoped = { ...options, agentToolsScope: options.agentToolsScope };
    if (sessionId && !SESSION_ID_PATTERN.test(sessionId)) {
      return sessionNotFound();
    }
    // Only an initialize opens a session. Anything else without a session id
    // is refused here, before a server is built for it (about 5 ms and a
    // session's memory) and before it can evict one of the user's sessions.
    if (!sessionId && !(await carriesInitialize(request))) {
      return jsonRpcError(
        400,
        ErrorCode.ConnectionClosed,
        "Bad Request: Server not initialized"
      );
    }

    // One user's clients cannot crowd out everyone else's: their oldest
    // session goes first. The global cap is what is left after that, and it
    // refuses rather than evicting a stranger's live session.
    const ownerUserId = scoped.agentToolsScope.userId;
    if (!(sessionId && pendingRevivals.has(sessionId))) {
      if (!evictOverflowForUser(ownerUserId)) {
        log.warn("Refusing MCP session: user's sessions are all busy", {
          cap: MCP_MAX_SESSIONS_PER_USER
        });
        return sessionsExhausted(USER_SESSIONS_BUSY_MESSAGE);
      }
      if (sessionTransports.size >= MCP_MAX_SESSIONS) {
        log.warn("Refusing MCP session: server session cap reached", {
          cap: MCP_MAX_SESSIONS
        });
        return sessionsExhausted();
      }
    }

    if (sessionId) {
      // A session id this process does not hold: another replica minted it,
      // a deploy restarted the process, or it was closed here as idle or over
      // the cap. Bring it back instead of making the client reconnect.
      let pending = pendingRevivals.get(sessionId);
      if (!pending) {
        pending = reviveSession(request, sessionId, scoped).finally(() => {
          pendingRevivals.delete(sessionId);
        });
        pendingRevivals.set(sessionId, pending);
      }
      const revived = await pending;
      if (revived instanceof Response) return revived;
      if (isForeignSession(sessionId, options)) return sessionNotFound();
      touchSession(sessionId, Date.now());
      return handleSessionRequest(sessionId, revived, request);
    }

    const transport = await openSessionTransport(scoped);
    return transport.handleRequest(request);
  }

  if (method === "GET") {
    // This mount answers every request in its POST response and never sends
    // a server-initiated message, so it offers no standalone SSE stream. The
    // spec's answer for that is 405, which clients treat as "no stream". An
    // open stream here was never delivered: the route buffers the whole
    // response body, so the request hung, and the stream it registered made
    // every later GET on the session fail with 409.
    return new Response("Method not allowed", {
      status: 405,
      headers: { allow: "POST, DELETE" }
    });
  }

  if (method === "DELETE") {
    const sessionId = request.headers.get("mcp-session-id");
    if (
      sessionId &&
      sessionTransports.has(sessionId) &&
      !isForeignSession(sessionId, options)
    ) {
      const transport = sessionTransports.get(sessionId)!;
      const response = await transport.handleRequest(request);
      forgetSession(sessionId);
      return response;
    }
    return sessionNotFound();
  }

  return new Response("Method not allowed", { status: 405 });
}
