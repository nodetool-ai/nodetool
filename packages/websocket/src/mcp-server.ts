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
  isJSONRPCErrorResponse,
  isJSONRPCRequest,
  isJSONRPCResultResponse,
  LATEST_PROTOCOL_VERSION,
  SUPPORTED_PROTOCOL_VERSIONS,
  type JSONRPCMessage,
  type JSONRPCRequest,
  type RequestId
} from "@modelcontextprotocol/sdk/types.js";
import type { Readable, Writable } from "node:stream";
import { Agent as UndiciAgent } from "undici";
import { MCP_SERVER_INSTRUCTIONS } from "@nodetool-ai/agents";
import { createLogger } from "@nodetool-ai/config";
import type { NodeRegistry } from "@nodetool-ai/node-sdk";
import type { DocumentBackend } from "@nodetool-ai/document-services/backend";
import type { FrontendRendererService } from "./frontend-renderer-registry.js";
import type { TimelineRenderOptions } from "./lib/timeline-render-binary.js";
import { registerAgentMcpTools } from "./mcp-agent-tools.js";

export interface McpServerOptions {
  metadataRoots?: string[];
  metadataMaxDepth?: number;
  registry?: NodeRegistry;
  frontendRendererRegistry?: FrontendRendererService;
  /** Static example workflows directory — same as HttpApiOptions.examplesDir. */
  examplesDir?: string;
  /** Optional `DocumentBackend` override for headless MCP tool calls and tests. */
  documentBackend?: DocumentBackend;
  /** Optional `nodetool-timeline-render` locator/exec override for headless frame capture. */
  timelineRenderOptions?: TimelineRenderOptions;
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

const MCP_SERVER_NAME = "NodeTool API Server";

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
      name: MCP_SERVER_NAME,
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

const eofWiredTransports = new WeakSet<StdioServerTransport>();

/**
 * Turn stdin `end`/`close` into one idempotent `transport.close()`.
 * The SDK's `StdioServerTransport` listens only to `data` and `error`, so EOF
 * on stdin otherwise leaves the transport and any forwarded HTTP session open.
 */
function wireStdioEofClose(
  transport: StdioServerTransport,
  stdin: Readable | undefined
): void {
  if (eofWiredTransports.has(transport)) return;
  eofWiredTransports.add(transport);

  let closePromise: Promise<void> | undefined;
  const originalStart = transport.start.bind(transport);
  const originalClose = transport.close.bind(transport);

  const onInputEnded = (): void => {
    void transport.close();
  };

  const detach = (): void => {
    stdin?.off("end", onInputEnded);
    stdin?.off("close", onInputEnded);
  };

  transport.start = async () => {
    await originalStart();
    if (!stdin || closePromise) return;
    stdin.on("end", onInputEnded);
    stdin.on("close", onInputEnded);
    if (stdin.readableEnded || stdin.destroyed) {
      queueMicrotask(onInputEnded);
    }
  };

  transport.close = () => {
    if (closePromise) return closePromise;
    detach();
    closePromise = originalClose();
    return closePromise;
  };
}

/**
 * Create a stdio transport for CLI mode.
 */
export function createMcpStdioTransport(
  stdin: Readable = process.stdin,
  stdout: Writable = process.stdout
): StdioServerTransport {
  const transport = new StdioServerTransport(stdin, stdout);
  wireStdioEofClose(transport, stdin);
  return transport;
}

function getCancelledRequestId(message: JSONRPCMessage): RequestId | undefined {
  if (
    !("id" in message) &&
    "method" in message &&
    message.method === "notifications/cancelled" &&
    message.params &&
    typeof message.params === "object"
  ) {
    const requestId = (message.params as { requestId?: unknown }).requestId;
    if (typeof requestId === "string" || typeof requestId === "number") {
      return requestId;
    }
  }
  return undefined;
}

function validateInitializeReplayResult(
  message: JSONRPCMessage
): { ok: true; protocolVersion: string } | { ok: false; error: Error } {
  if (isJSONRPCErrorResponse(message)) {
    return {
      ok: false,
      error: new Error(
        `Replaying MCP initialize failed (${message.error.code}): ${message.error.message}`
      )
    };
  }
  if (!isJSONRPCResultResponse(message)) {
    return {
      ok: false,
      error: new Error("Unexpected response while replaying MCP initialize")
    };
  }
  const result = message.result;
  const protocolVersion = result.protocolVersion;
  if (
    typeof protocolVersion !== "string" ||
    !(SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(protocolVersion)
  ) {
    return {
      ok: false,
      error: new Error(
        `Unsupported protocol version in replayed MCP initialize: ${String(protocolVersion)}`
      )
    };
  }
  const serverInfo = result.serverInfo;
  if (
    typeof serverInfo !== "object" ||
    serverInfo === null ||
    (serverInfo as { name?: unknown }).name !== MCP_SERVER_NAME
  ) {
    return {
      ok: false,
      error: new Error("Unexpected server identity in replayed MCP initialize")
    };
  }
  const capabilities = result.capabilities;
  if (
    typeof capabilities !== "object" ||
    capabilities === null ||
    Array.isArray(capabilities)
  ) {
    return {
      ok: false,
      error: new Error("Missing capabilities in replayed MCP initialize")
    };
  }
  return { ok: true, protocolVersion };
}

async function terminateTransportSessionBounded(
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

async function sendFallbackSessionDelete(
  endpoint: URL,
  sessionId: string,
  protocolVersion: string | undefined,
  timeoutMs: number
): Promise<void> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  try {
    const headers = new Headers({ "mcp-session-id": sessionId });
    if (protocolVersion) {
      headers.set("mcp-protocol-version", protocolVersion);
    }
    const response = await fetchWithoutTimeouts(endpoint, {
      method: "DELETE",
      headers,
      signal: controller.signal
    });
    await response.body?.cancel().catch(() => undefined);
  } catch {
    // Best-effort cleanup when a session ID arrived right as transport closed.
  } finally {
    clearTimeout(timer);
  }
}

export interface ForwardMcpStdioOptions {
  reconnectWindowMs?: number;
  reconnectDelayMs?: number;
  handshakeTimeoutMs?: number;
  terminateTimeoutMs?: number;
  drainTimeoutMs?: number;
}

/** Connect stdio to the local API process when its MCP mount is available. */
export async function forwardMcpStdioToLocalServer(
  url: string = getLocalMcpServerUrl(),
  stdio: StdioServerTransport = createMcpStdioTransport(),
  options: ForwardMcpStdioOptions = {}
): Promise<boolean> {
  const endpoint = new URL(url);
  if (endpoint.hostname !== "127.0.0.1" && endpoint.hostname !== "localhost") {
    throw new Error("The stdio MCP forwarder only connects to loopback");
  }

  const reconnectWindowMs =
    options.reconnectWindowMs ?? MCP_FORWARDER_RECONNECT_WINDOW_MS;
  const reconnectDelayMs =
    options.reconnectDelayMs ?? MCP_FORWARDER_RECONNECT_DELAY_MS;
  const handshakeTimeoutMs =
    options.handshakeTimeoutMs ?? MCP_FORWARDER_HANDSHAKE_TIMEOUT_MS;
  const terminateTimeoutMs =
    options.terminateTimeoutMs ?? MCP_FORWARDER_TERMINATE_TIMEOUT_MS;
  const drainTimeoutMs =
    options.drainTimeoutMs ?? MCP_FORWARDER_DRAIN_TIMEOUT_MS;

  // An MCP handshake proves that the port belongs to a reachable NodeTool MCP
  // mount. A health check alone could select an unrelated process on this port.
  const probe = new Client({ name: "nodetool-mcp-probe", version: "1.0.0" });
  const probeTransport = new StreamableHTTPClientTransport(endpoint);
  try {
    await probe.connect(probeTransport, { timeout: 5000 });
    if (probe.getServerVersion()?.name !== MCP_SERVER_NAME) {
      return false;
    }
  } catch {
    return false;
  } finally {
    await terminateTransportSessionBounded(
      probeTransport,
      Math.min(terminateTimeoutMs, 5000)
    );
    await probe.close().catch(() => undefined);
  }

  const stdioStdin = (stdio as unknown as { _stdin?: Readable })._stdin;
  wireStdioEofClose(stdio, stdioStdin);

  // The client's own handshake, kept so a replacement session can replay it.
  let initializeRequest: JSONRPCRequest | undefined;
  let initializedNotification: JSONRPCMessage | undefined;
  // While a replacement session replays `initialize`, its response belongs to
  // the forwarder, not to the client, which already received one.
  let replayResponse:
    | {
        transport: StreamableHTTPClientTransport;
        id: RequestId;
        resolve: () => void;
        reject: (error: Error) => void;
      }
    | undefined;

  let stopping = false;
  let shutdownPromise: Promise<void> | undefined;
  const shutdownController = new AbortController();

  const activeTransports = new Set<StreamableHTTPClientTransport>();
  const retiredTransports = new WeakSet<StreamableHTTPClientTransport>();
  const initializedOnTransport = new WeakSet<StreamableHTTPClientTransport>();
  const transportInFlight = new Map<StreamableHTTPClientTransport, number>();
  const drainTimers = new Map<StreamableHTTPClientTransport, NodeJS.Timeout>();

  const requestStates = new Map<
    RequestId,
    "queued" | "dispatched" | "cancelled"
  >();
  const dispatchedTransports = new Map<
    RequestId,
    StreamableHTTPClientTransport
  >();
  const cancelledRequestIds = new Set<RequestId>();

  const terminateAndCloseTransport = async (
    transport: StreamableHTTPClientTransport,
    timeoutMs: number
  ): Promise<void> => {
    activeTransports.delete(transport);
    const timer = drainTimers.get(transport);
    if (timer) {
      clearTimeout(timer);
      drainTimers.delete(transport);
    }
    const triedSessionId = transport.sessionId;
    if (triedSessionId) {
      await terminateTransportSessionBounded(transport, timeoutMs);
    }
    await transport.close().catch(() => undefined);
    if (transport.sessionId && transport.sessionId !== triedSessionId) {
      await sendFallbackSessionDelete(
        endpoint,
        transport.sessionId,
        transport.protocolVersion,
        timeoutMs
      );
    }
  };

  const beginTransportCall = (
    transport: StreamableHTTPClientTransport
  ): void => {
    transportInFlight.set(
      transport,
      (transportInFlight.get(transport) ?? 0) + 1
    );
  };

  const endTransportCall = (transport: StreamableHTTPClientTransport): void => {
    const remaining = (transportInFlight.get(transport) ?? 1) - 1;
    if (remaining > 0) {
      transportInFlight.set(transport, remaining);
      return;
    }
    transportInFlight.delete(transport);
    if (retiredTransports.has(transport)) {
      void terminateAndCloseTransport(transport, terminateTimeoutMs);
    }
  };

  const retireTransport = (transport: StreamableHTTPClientTransport): void => {
    if (retiredTransports.has(transport)) return;
    retiredTransports.add(transport);
    const inFlight = transportInFlight.get(transport) ?? 0;
    if (stopping || inFlight === 0) {
      // No calls are still running on this transport. When nothing is in flight
      // because the session was lost or unreachable, close locally without
      // stalling on an extra DELETE; shutdown handles full termination.
      activeTransports.delete(transport);
      void transport.close().catch(() => undefined);
      return;
    }
    if (!drainTimers.has(transport)) {
      const timer = setTimeout(() => {
        drainTimers.delete(transport);
        void terminateAndCloseTransport(transport, terminateTimeoutMs);
      }, drainTimeoutMs);
      timer.unref?.();
      drainTimers.set(transport, timer);
    }
  };

  const openTransport = (): StreamableHTTPClientTransport => {
    const transport = new StreamableHTTPClientTransport(endpoint, {
      fetch: fetchWithoutTimeouts
    });
    activeTransports.add(transport);
    transport.onmessage = (message) => {
      if (
        replayResponse?.transport === transport &&
        "id" in message &&
        message.id === replayResponse.id
      ) {
        const validation = validateInitializeReplayResult(message);
        if (!validation.ok) {
          replayResponse.reject(validation.error);
          return;
        }
        transport.setProtocolVersion(validation.protocolVersion);
        replayResponse.resolve();
        return;
      }
      if (isJSONRPCResultResponse(message) && "protocolVersion" in message.result) {
        const version = message.result.protocolVersion;
        if (typeof version === "string") transport.setProtocolVersion(version);
      }
      if (!stopping) {
        void stdio.send(message);
      }
    };
    transport.onerror = (error) => {
      log.warn("Local MCP HTTP transport failed", { error: error.message });
    };
    return transport;
  };

  const waitWithAbort = (ms: number): Promise<void> => {
    if (ms <= 0 || stopping) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const onAbort = (): void => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        shutdownController.signal.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      timer.unref?.();
      shutdownController.signal.addEventListener("abort", onAbort, {
        once: true
      });
    });
  };

  const replayHandshake = async (
    transport: StreamableHTTPClientTransport,
    deadline: number
  ): Promise<void> => {
    if (!initializeRequest) {
      throw new Error("The client never initialized the MCP session");
    }
    if (stopping) {
      throw new Error("MCP stdio forwarder closed");
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      throw new Error("Replaying the MCP handshake timed out");
    }
    const timeoutMs = Math.min(handshakeTimeoutMs, remaining);
    const request = initializeRequest;
    const notifToReplay = initializedNotification;

    let timer: NodeJS.Timeout | undefined;
    let onShutdownAbort: (() => void) | undefined;
    const runHandshake = async (): Promise<void> => {
      await new Promise<void>((resolve, reject) => {
        replayResponse = { transport, id: request.id, resolve, reject };
        transport.send(request).catch(reject);
      });
      if (replayResponse?.transport === transport) {
        replayResponse = undefined;
      }
      if (stopping) {
        throw new Error("MCP stdio forwarder closed");
      }
      if (notifToReplay) {
        await transport.send(notifToReplay);
        initializedOnTransport.add(transport);
      }
    };

    const handshakePromise = runHandshake();
    // Prevent an unhandled rejection if the timeout/abort branch wins the race
    // and closing the transport subsequently aborts an in-flight `send`.
    handshakePromise.catch(() => undefined);

    try {
      await Promise.race([
        handshakePromise,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error("Replaying the MCP handshake timed out")),
            timeoutMs
          );
          timer.unref?.();
          onShutdownAbort = () =>
            reject(new Error("MCP stdio forwarder closed"));
          if (shutdownController.signal.aborted) {
            onShutdownAbort();
            return;
          }
          shutdownController.signal.addEventListener("abort", onShutdownAbort, {
            once: true
          });
        })
      ]);
    } finally {
      if (timer) clearTimeout(timer);
      if (onShutdownAbort) {
        shutdownController.signal.removeEventListener("abort", onShutdownAbort);
      }
      if (replayResponse?.transport === transport) {
        replayResponse = undefined;
      }
    }
  };

  let http = openTransport();
  let reconnection: Promise<void> | undefined;

  // One replacement session for every request that failed on the same one.
  // A restarting server refuses connections for a few seconds, so retry those.
  const reconnect = (failed: StreamableHTTPClientTransport): Promise<void> => {
    if (stopping) {
      return Promise.reject(new Error("MCP stdio forwarder closed"));
    }
    if (http !== failed) return reconnection ?? Promise.resolve();
    reconnection ??= (async () => {
      retireTransport(failed);
      const deadline = Date.now() + reconnectWindowMs;
      for (;;) {
        if (stopping) {
          throw new Error("MCP stdio forwarder closed");
        }
        const next = openTransport();
        try {
          await next.start();
          if (stopping) {
            throw new Error("MCP stdio forwarder closed");
          }
          await replayHandshake(next, deadline);
          if (stopping) {
            throw new Error("MCP stdio forwarder closed");
          }
          http = next;
          log.info("Reopened the local MCP session");
          return;
        } catch (error) {
          await terminateAndCloseTransport(next, terminateTimeoutMs);
          if (
            stopping ||
            classifyForwardFailure(error) !== "unreachable" ||
            Date.now() >= deadline
          ) {
            throw error;
          }
          await waitWithAbort(
            Math.min(reconnectDelayMs, Math.max(0, deadline - Date.now()))
          );
        }
      }
    })().finally(() => {
      reconnection = undefined;
    });
    return reconnection;
  };

  const isRequestCancelled = (message: JSONRPCMessage): boolean =>
    isJSONRPCRequest(message) &&
    (requestStates.get(message.id) === "cancelled" ||
      cancelledRequestIds.has(message.id));

  const clearRequestTracking = (message: JSONRPCMessage): void => {
    if (!isJSONRPCRequest(message)) return;
    requestStates.delete(message.id);
    dispatchedTransports.delete(message.id);
    cancelledRequestIds.delete(message.id);
  };

  const sendOnTransport = async (
    transport: StreamableHTTPClientTransport,
    message: JSONRPCMessage
  ): Promise<void> => {
    if (isJSONRPCRequest(message)) {
      requestStates.set(message.id, "dispatched");
      dispatchedTransports.set(message.id, transport);
    }
    beginTransportCall(transport);
    try {
      await transport.send(message);
      if (isInitializedNotification(message)) {
        initializedOnTransport.add(transport);
      }
    } finally {
      endTransportCall(transport);
      if (isJSONRPCRequest(message)) {
        if (dispatchedTransports.get(message.id) === transport) {
          dispatchedTransports.delete(message.id);
        }
      }
    }
  };

  // A request is resent only when the server provably never ran it: its
  // session was gone (404) or nothing accepted the connection. A connection
  // that drops mid-call may have run the tool already, so that request fails.
  const forward = async (message: JSONRPCMessage): Promise<void> => {
    if (stopping) {
      clearRequestTracking(message);
      return;
    }

    const cancelledTargetId = getCancelledRequestId(message);
    if (cancelledTargetId !== undefined) {
      const targetTransport = dispatchedTransports.get(cancelledTargetId);
      if (targetTransport && activeTransports.has(targetTransport)) {
        beginTransportCall(targetTransport);
        try {
          await targetTransport.send(message);
        } finally {
          endTransportCall(targetTransport);
        }
        return;
      }
      if (
        requestStates.has(cancelledTargetId) ||
        reconnection ||
        retiredTransports.has(http)
      ) {
        // The request was never dispatched, already settled, or no live session
        // exists. Never open a replacement session solely to send cancellation.
        return;
      }
      beginTransportCall(http);
      try {
        await http.send(message);
      } finally {
        endTransportCall(http);
      }
      return;
    }

    if (isRequestCancelled(message)) {
      clearRequestTracking(message);
      return;
    }

    while (
      reconnection ||
      (initializeRequest &&
        !isInitializeRequest(message) &&
        retiredTransports.has(http))
    ) {
      if (reconnection) {
        await reconnection.catch(() => undefined);
      }
      if (stopping || isRequestCancelled(message)) {
        clearRequestTracking(message);
        return;
      }
      if (
        initializeRequest &&
        !isInitializeRequest(message) &&
        retiredTransports.has(http)
      ) {
        await reconnect(http);
        if (stopping || isRequestCancelled(message)) {
          clearRequestTracking(message);
          return;
        }
      }
    }

    if (stopping || isRequestCancelled(message)) {
      clearRequestTracking(message);
      return;
    }

    const transport = http;
    if (
      isInitializedNotification(message) &&
      initializedOnTransport.has(transport)
    ) {
      return;
    }

    try {
      await sendOnTransport(transport, message);
      clearRequestTracking(message);
    } catch (error) {
      if (stopping || isRequestCancelled(message)) {
        clearRequestTracking(message);
        return;
      }
      if (
        !initializeRequest ||
        isInitializeRequest(message) ||
        classifyForwardFailure(error) === "other"
      ) {
        clearRequestTracking(message);
        throw error;
      }
      if (isJSONRPCRequest(message)) {
        requestStates.set(message.id, "queued");
      }
      log.info("Local MCP session lost; reconnecting", {
        error: error instanceof Error ? error.message : String(error)
      });
      await reconnect(transport);
      if (stopping || isRequestCancelled(message)) {
        clearRequestTracking(message);
        return;
      }
      const nextTransport = http;
      if (
        isInitializedNotification(message) &&
        initializedOnTransport.has(nextTransport)
      ) {
        return;
      }
      try {
        await sendOnTransport(nextTransport, message);
      } finally {
        clearRequestTracking(message);
      }
    }
  };

  const shutdown = (): Promise<void> => {
    stopping = true;
    if (!shutdownController.signal.aborted) {
      shutdownController.abort(new Error("MCP stdio forwarder closed"));
    }
    if (shutdownPromise) return shutdownPromise;
    shutdownPromise = (async () => {
      for (const timer of drainTimers.values()) {
        clearTimeout(timer);
      }
      drainTimers.clear();
      await reconnection?.catch(() => undefined);
      const transports = [...activeTransports];
      activeTransports.clear();
      await Promise.all(
        transports.map((transport) =>
          terminateAndCloseTransport(transport, terminateTimeoutMs)
        )
      );
    })();
    return shutdownPromise;
  };

  let initialization = Promise.resolve();
  stdio.onmessage = (message) => {
    if (stopping) return;
    if (isInitializeRequest(message)) {
      initializeRequest = message as JSONRPCRequest;
    } else if (isInitializedNotification(message)) {
      initializedNotification = message;
    } else {
      const cancelledId = getCancelledRequestId(message);
      if (cancelledId !== undefined) {
        const state = requestStates.get(cancelledId);
        if (state === "queued") {
          requestStates.set(cancelledId, "cancelled");
          cancelledRequestIds.add(cancelledId);
          return;
        }
        if (state === "cancelled") {
          return;
        }
        if (state === "dispatched") {
          cancelledRequestIds.add(cancelledId);
        } else if (reconnection || retiredTransports.has(http)) {
          return;
        }
      } else if (isJSONRPCRequest(message)) {
        requestStates.set(message.id, "queued");
        cancelledRequestIds.delete(message.id);
      }
    }
    const send = initialization.then(() => forward(message));
    if (isInitializeRequest(message)) {
      initialization = send;
    }
    void send.catch((error: unknown) => {
      if (stopping) return;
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
        if (cancelledRequestIds.has(message.id)) return;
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
    void shutdown();
  };
  const closeStdio = stdio.close.bind(stdio);
  stdio.close = async () => {
    await closeStdio();
    await shutdown();
  };
  await http.start();
  await stdio.start();
  return true;
}

/** Time a restarted local server gets to accept connections again. */
export const MCP_FORWARDER_RECONNECT_WINDOW_MS = 30_000;
const MCP_FORWARDER_RECONNECT_DELAY_MS = 500;
const MCP_FORWARDER_HANDSHAKE_TIMEOUT_MS = 10_000;
const MCP_FORWARDER_TERMINATE_TIMEOUT_MS = 5_000;
const MCP_FORWARDER_DRAIN_TIMEOUT_MS = 30_000;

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

// Capacity slots reserved synchronously while an initialize or revival is still
// opening asynchronously, so concurrent callers cannot overshoot per-user or
// server-wide caps before `onsessioninitialized` runs.
const pendingSessionReservations = new Map<symbol, string>();

interface PendingHttpRequest {
  settled: boolean;
  registered: boolean;
  cancelReason?: string;
}

interface SessionCancellationState {
  pendingRequests: Map<RequestId, PendingHttpRequest>;
  deliverMessage: (
    message: JSONRPCMessage,
    extra?: Parameters<
      NonNullable<WebStandardStreamableHTTPServerTransport["onmessage"]>
    >[1]
  ) => void;
  settleCancelled: (requestId: RequestId) => void;
}

const transportCancellationStates = new WeakMap<
  WebStandardStreamableHTTPServerTransport,
  SessionCancellationState
>();

function attachCancellationCoordination(
  transport: WebStandardStreamableHTTPServerTransport
): SessionCancellationState {
  const pendingRequests = new Map<RequestId, PendingHttpRequest>();
  const originalSend = transport.send.bind(transport);
  const originalOnMessage = transport.onmessage;

  const settleCancelled = (requestId: RequestId): void => {
    const entry = pendingRequests.get(requestId);
    if (!entry || entry.settled) return;
    entry.settled = true;
    pendingRequests.delete(requestId);
    void originalSend({
      jsonrpc: "2.0",
      id: requestId,
      error: { code: REQUEST_CANCELLED_CODE, message: "Request cancelled" }
    }).catch(() => {
      // Already answered or transport closed.
    });
  };

  const deliverMessage: SessionCancellationState["deliverMessage"] = (
    message,
    extra
  ) => {
    originalOnMessage?.(message, extra);
  };

  transport.send = async (message, options) => {
    if (
      (isJSONRPCResultResponse(message) || isJSONRPCErrorResponse(message)) &&
      message.id !== undefined
    ) {
      const entry = pendingRequests.get(message.id);
      if (entry) {
        if (entry.settled) {
          return;
        }
        entry.settled = true;
        pendingRequests.delete(message.id);
      }
    }
    return originalSend(message, options);
  };

  transport.onmessage = (message, extra) => {
    if (isJSONRPCRequest(message)) {
      const entry = pendingRequests.get(message.id);
      if (entry?.cancelReason !== undefined) {
        settleCancelled(message.id);
        return;
      }
      deliverMessage(message, extra);
      if (entry) {
        entry.registered = true;
        if (entry.cancelReason !== undefined) {
          deliverMessage({
            jsonrpc: "2.0",
            method: "notifications/cancelled",
            params: { requestId: message.id, reason: entry.cancelReason }
          });
          void Promise.resolve().then(() => settleCancelled(message.id));
        }
      }
      return;
    }

    const cancelledId = getCancelledRequestId(message);
    if (cancelledId !== undefined) {
      const entry = pendingRequests.get(cancelledId);
      if (entry && !entry.registered) {
        const reason =
          "params" in message &&
          message.params &&
          typeof message.params === "object" &&
          typeof (message.params as { reason?: unknown }).reason === "string"
            ? (message.params as { reason: string }).reason
            : "Request cancelled";
        entry.cancelReason = reason;
        return;
      }
      deliverMessage(message, extra);
      if (entry && !entry.settled) {
        void Promise.resolve().then(() => settleCancelled(cancelledId));
      }
      return;
    }

    deliverMessage(message, extra);
  };

  const originalOnClose = transport.onclose;
  transport.onclose = () => {
    pendingRequests.clear();
    originalOnClose?.();
  };

  const state: SessionCancellationState = {
    pendingRequests,
    deliverMessage,
    settleCancelled
  };
  transportCancellationStates.set(transport, state);
  return state;
}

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

async function readRequestIdsUntilAborted(
  request: Request
): Promise<Array<string | number> | null> {
  if (request.signal.aborted) return null;
  let onAbort: (() => void) | undefined;
  try {
    return await Promise.race([
      jsonRpcRequestIds(request),
      new Promise<null>((resolve) => {
        onAbort = () => resolve(null);
        request.signal.addEventListener("abort", onAbort, { once: true });
      })
    ]);
  } finally {
    if (onAbort) {
      request.signal.removeEventListener("abort", onAbort);
    }
  }
}

function cancelledRequestResponse(): Response {
  return jsonRpcError(499, REQUEST_CANCELLED_CODE, "Request cancelled");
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
  if (request.signal.aborted) {
    return cancelledRequestResponse();
  }
  sessionInFlight.set(sessionId, (sessionInFlight.get(sessionId) ?? 0) + 1);
  const ownedEntries: Array<[RequestId, PendingHttpRequest]> = [];
  const state = transportCancellationStates.get(transport);
  let removeAbortListener: (() => void) | undefined;
  try {
    const ids = await readRequestIdsUntilAborted(request);
    if (ids === null || request.signal.aborted) {
      return cancelledRequestResponse();
    }
    if (ids.length > 0 && state) {
      for (const id of ids) {
        const entry: PendingHttpRequest = {
          settled: false,
          registered: false
        };
        state.pendingRequests.set(id, entry);
        ownedEntries.push([id, entry]);
      }
      const onDisconnect = (): void => {
        for (const [requestId, entry] of ownedEntries) {
          if (entry.settled) continue;
          if (!entry.registered) {
            entry.cancelReason = "The client disconnected.";
            continue;
          }
          state.deliverMessage({
            jsonrpc: "2.0",
            method: "notifications/cancelled",
            params: { requestId, reason: "The client disconnected." }
          });
          void Promise.resolve().then(() => state.settleCancelled(requestId));
        }
      };
      request.signal.addEventListener("abort", onDisconnect, { once: true });
      removeAbortListener = () =>
        request.signal.removeEventListener("abort", onDisconnect);
    }
    return await transport.handleRequest(request);
  } finally {
    removeAbortListener?.();
    if (state) {
      for (const [id, entry] of ownedEntries) {
        if (state.pendingRequests.get(id) === entry) {
          state.pendingRequests.delete(id);
        }
      }
    }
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
 * Reserve one session slot synchronously for `userId` before opening a
 * transport, evicting their oldest idle sessions only when the admission
 * checks succeed. Returns a reservation token that must be released on failure
 * or converted on `onsessioninitialized`.
 */
function reserveSessionCapacity(
  userId: string
): { token: symbol } | { refusal: Response } {
  const ownedIdle = [...sessionOwners]
    .filter(([sessionId, owner]) => owner === userId && !isSessionBusy(sessionId))
    .map(([sessionId]) => sessionId);
  const ownedBusy = [...sessionOwners].filter(
    ([sessionId, owner]) => owner === userId && isSessionBusy(sessionId)
  ).length;
  let ownedReserved = 0;
  for (const owner of pendingSessionReservations.values()) {
    if (owner === userId) ownedReserved += 1;
  }
  const evictCount = Math.max(
    0,
    ownedIdle.length + ownedBusy + ownedReserved - (MCP_MAX_SESSIONS_PER_USER - 1)
  );
  if (evictCount > ownedIdle.length) {
    log.warn("Refusing MCP session: user's sessions are all busy", {
      cap: MCP_MAX_SESSIONS_PER_USER
    });
    return { refusal: sessionsExhausted(USER_SESSIONS_BUSY_MESSAGE) };
  }
  const projectedGlobal =
    sessionTransports.size + pendingSessionReservations.size - evictCount;
  if (projectedGlobal >= MCP_MAX_SESSIONS) {
    log.warn("Refusing MCP session: server session cap reached", {
      cap: MCP_MAX_SESSIONS
    });
    return { refusal: sessionsExhausted() };
  }
  if (evictCount > 0) {
    const oldestFirst = ownedIdle.sort(
      (a, b) => (sessionLastSeen.get(a) ?? 0) - (sessionLastSeen.get(b) ?? 0)
    );
    for (const sessionId of oldestFirst.slice(0, evictCount)) {
      log.debug("Evicting oldest MCP session for user over cap", {
        userId,
        sessionId
      });
      closeSession(sessionId);
    }
  }
  const token = Symbol("mcp-session-reservation");
  pendingSessionReservations.set(token, userId);
  return { token };
}

/** Close every open HTTP session. For shutdown, and for tests that need a
 * clean process-wide session table. */
export function closeAllMcpHttpSessions(): void {
  pendingSessionReservations.clear();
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
  sessionId?: string,
  reservationToken?: symbol
): Promise<WebStandardStreamableHTTPServerTransport> {
  const ownerUserId = options.agentToolsScope.userId;
  const transport = new WebStandardStreamableHTTPServerTransport({
    enableJsonResponse: true,
    sessionIdGenerator: () => sessionId ?? crypto.randomUUID(),
    onsessioninitialized: (id) => {
      if (reservationToken) {
        pendingSessionReservations.delete(reservationToken);
      }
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
  attachCancellationCoordination(transport);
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
  },
  reservationToken: symbol
): Promise<WebStandardStreamableHTTPServerTransport | Response> {
  let transport: WebStandardStreamableHTTPServerTransport;
  try {
    transport = await openSessionTransport(options, sessionId, reservationToken);
  } catch (err) {
    pendingSessionReservations.delete(reservationToken);
    throw err;
  }
  try {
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
  } finally {
    pendingSessionReservations.delete(reservationToken);
  }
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

    if (request.signal.aborted) {
      return cancelledRequestResponse();
    }

    // One user's clients cannot crowd out everyone else's: their oldest
    // session goes first. The global cap is what is left after that, and it
    // refuses rather than evicting a stranger's live session.
    const ownerUserId = scoped.agentToolsScope.userId;

    if (sessionId) {
      // A session id this process does not hold: another replica minted it,
      // a deploy restarted the process, or it was closed here as idle or over
      // the cap. Bring it back instead of making the client reconnect.
      let pending = pendingRevivals.get(sessionId);
      if (!pending) {
        const reserved = reserveSessionCapacity(ownerUserId);
        if ("refusal" in reserved) return reserved.refusal;
        pending = reviveSession(
          request,
          sessionId,
          scoped,
          reserved.token
        ).finally(() => {
          pendingRevivals.delete(sessionId);
        });
        pendingRevivals.set(sessionId, pending);
      }
      const revived = await pending;
      if (revived instanceof Response) return revived;
      if (isForeignSession(sessionId, options)) return sessionNotFound();
      if (request.signal.aborted) return cancelledRequestResponse();
      touchSession(sessionId, Date.now());
      return handleSessionRequest(sessionId, revived, request);
    }

    const reserved = reserveSessionCapacity(ownerUserId);
    if ("refusal" in reserved) return reserved.refusal;
    let transport: WebStandardStreamableHTTPServerTransport | undefined;
    try {
      transport = await openSessionTransport(scoped, undefined, reserved.token);
      if (request.signal.aborted) {
        void transport.close().catch(() => undefined);
        return cancelledRequestResponse();
      }
      const response = await transport.handleRequest(request);
      if (!transport.sessionId) {
        void transport.close().catch(() => undefined);
      }
      return response;
    } catch (err) {
      void transport?.close().catch(() => undefined);
      throw err;
    } finally {
      pendingSessionReservations.delete(reserved.token);
    }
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
