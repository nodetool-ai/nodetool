/**
 * Stdio ↔ Streamable-HTTP bridge for the NodeTool MCP bundle (.mcpb).
 *
 * Claude Desktop (and any stdio-only MCP client) launches this file; it
 * connects to a running NodeTool server's /mcp endpoint and forwards every
 * request, response, and notification in both directions. Keeping the bundle
 * a thin bridge means no native modules and no database inside the .mcpb —
 * the real MCP server (workflows, assets, nodes, jobs, agent tools) lives in
 * the NodeTool app the user already runs.
 *
 * The bridge never refuses to start: when the NodeTool server is not
 * reachable it comes up in offline mode, exposing a single `nodetool_status`
 * tool that explains how to start the app, and keeps retrying in the
 * background. Once the server appears (or comes back after a restart) it
 * attaches and emits list_changed notifications so the client refreshes its
 * tool/resource/prompt lists.
 *
 * Env (wired from manifest.json user_config):
 *   NODETOOL_MCP_URL       endpoint URL, default http://127.0.0.1:7777/mcp
 *   NODETOOL_MCP_TOKEN     optional bearer token, sent as Authorization header
 *   NODETOOL_MCP_RETRY_MS  reconnect interval while offline, default 5000
 *
 * Stdout is the MCP protocol channel — all logging goes to stderr.
 */

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  StreamableHTTPClientTransport,
  StreamableHTTPError
} from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { McpError, ErrorCode } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

// __BRIDGE_VERSION__ is injected by esbuild `define` in scripts/build-mcpb.mjs.
/* global __BRIDGE_VERSION__ */
const BRIDGE_VERSION =
  typeof __BRIDGE_VERSION__ !== "undefined" ? __BRIDGE_VERSION__ : "dev";
const DEFAULT_URL = "http://127.0.0.1:7777/mcp";
const RETRY_MS = Number(process.env.NODETOOL_MCP_RETRY_MS) || 5000;
const SHUTDOWN_TERMINATE_TIMEOUT_MS =
  Number(process.env.NODETOOL_MCP_SHUTDOWN_TIMEOUT_MS) || 2000;

const OFFLINE_HTTP_STATUSES = new Set([404, 502, 503, 504]);
const CONNECTION_ERROR_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "EPIPE",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "UND_ERR_SOCKET",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_CLOSED"
]);

// Forwarded results are validated by the remote server; the bridge passes
// them through untouched.
const PassthroughResultSchema = z.object({}).passthrough();

// Workflow runs can be long; progress notifications reset the clock.
const FORWARD_REQUEST_OPTIONS = {
  timeout: 10 * 60 * 1000,
  resetTimeoutOnProgress: true
};

const STATUS_TOOL = {
  name: "nodetool_status",
  description:
    "Check whether the local NodeTool server is reachable. When NodeTool " +
    "is not running, returns instructions for starting it; once it is " +
    "running, the full NodeTool tool set becomes available.",
  inputSchema: { type: "object", properties: {} }
};

function log(message) {
  process.stderr.write(`[nodetool-mcpb] ${message}\n`);
}

/**
 * True for failures that mean "the server went away" (app quit, restart with
 * a fresh session store) as opposed to a real error from a live server.
 */
function isConnectionError(error) {
  if (error instanceof McpError) {
    return error.code === ErrorCode.ConnectionClosed;
  }
  if (error instanceof StreamableHTTPError) {
    return (
      typeof error.code === "number" && OFFLINE_HTTP_STATUSES.has(error.code)
    );
  }
  if (error && typeof error === "object") {
    const code = error.code ?? error.cause?.code;
    if (typeof code === "string" && CONNECTION_ERROR_CODES.has(code)) {
      return true;
    }
  }
  const message = error instanceof Error ? error.message : String(error);
  return /fetch failed|ECONNREFUSED|ECONNRESET|socket hang up|Not connected|terminated|Session not found|HTTP 404|HTTP 502|HTTP 503|HTTP 504/i.test(
    message
  );
}

function cancelledRequestError(signal) {
  return new McpError(
    ErrorCode.ConnectionClosed,
    signal?.reason ? String(signal.reason) : "Request was cancelled"
  );
}

function throwIfAborted(signal) {
  if (signal?.aborted) {
    throw cancelledRequestError(signal);
  }
}

function waitWithSignal(promise, signal) {
  if (!signal) {
    return promise;
  }
  if (signal.aborted) {
    return Promise.reject(cancelledRequestError(signal));
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      reject(cancelledRequestError(signal));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      }
    );
  });
}

async function terminateAndClose(entry, timeoutMs) {
  const { client, transport } = entry;
  try {
    if (transport.sessionId) {
      let timer = null;
      try {
        await Promise.race([
          transport.terminateSession().catch(() => {}),
          new Promise((resolve) => {
            timer = setTimeout(resolve, timeoutMs);
            timer.unref?.();
          })
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    }
  } finally {
    await client.close().catch(() => {});
  }
}

function offlineHelp(url) {
  return [
    `The NodeTool server is not reachable at ${url}.`,
    "",
    "To use NodeTool tools, start the server: open the NodeTool desktop",
    "app, or run `nodetool server serve` in a terminal. This connector retries",
    `automatically every ${Math.round(RETRY_MS / 1000)}s and will pick the`,
    "server up as soon as it is running — no restart needed. Call the",
    "nodetool_status tool to re-check availability."
  ].join("\n");
}

async function main() {
  const url = process.env.NODETOOL_MCP_URL?.trim() || DEFAULT_URL;
  const token = process.env.NODETOOL_MCP_TOKEN?.trim();

  // Fixed capability superset: capabilities are declared once at initialize
  // and cannot change when the remote attaches later, so declare everything
  // the NodeTool server may offer.
  const server = new Server(
    { name: "nodetool", version: BRIDGE_VERSION },
    {
      capabilities: {
        tools: { listChanged: true },
        resources: { listChanged: true, subscribe: true },
        prompts: { listChanged: true },
        logging: {},
        completions: {}
      },
      instructions:
        "Bridge to a local NodeTool server (workflows, assets, nodes, jobs, " +
        "agent tools). If only the nodetool_status tool is listed, the " +
        "NodeTool app is not running — call it for startup instructions."
    }
  );

  /** Connected { client, transport } pair, or null while offline. */
  let remote = null;
  let connecting = null;
  let pendingConnect = null;
  let retryTimer = null;
  let shuttingDown = false;
  let shutdownPromise = null;

  const notifyListsChanged = () => {
    if (shuttingDown) return;
    for (const method of [
      "notifications/tools/list_changed",
      "notifications/resources/list_changed",
      "notifications/prompts/list_changed"
    ]) {
      void server.notification({ method }).catch(() => {
        // stdio client not connected yet (startup) — it will list fresh anyway.
      });
    }
  };

  const scheduleRetry = () => {
    if (shuttingDown || retryTimer) return;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (shuttingDown) return;
      void ensureRemote().then((entry) => {
        if (!entry && !shuttingDown) scheduleRetry();
      });
    }, RETRY_MS);
    // Don't hold the process open just to retry — stdio keeps it alive.
    retryTimer.unref?.();
  };

  const tryConnect = async () => {
    if (shuttingDown) return null;
    const client = new Client(
      { name: "nodetool-mcpb-bridge", version: BRIDGE_VERSION },
      { capabilities: {} }
    );
    const transportOptions = token
      ? { requestInit: { headers: { Authorization: `Bearer ${token}` } } }
      : {};
    const transport = new StreamableHTTPClientTransport(
      new URL(url),
      transportOptions
    );
    const entry = { client, transport };
    pendingConnect = entry;
    try {
      await client.connect(transport);
    } finally {
      if (pendingConnect === entry) {
        pendingConnect = null;
      }
    }

    if (shuttingDown) {
      await terminateAndClose(entry, SHUTDOWN_TERMINATE_TIMEOUT_MS);
      return null;
    }

    // Remote-to-client notifications (tools/list_changed, logging, ...).
    client.fallbackNotificationHandler = async (notification) => {
      try {
        await server.notification(notification);
      } catch {
        // Not connected yet or already closed — nothing to relay to.
      }
    };
    client.onerror = (error) =>
      log(
        `remote transport error: ${error instanceof Error ? error.message : String(error)}`
      );
    client.onclose = () => dropRemote(entry);
    return entry;
  };

  /** Detach a dead client and go back to offline mode. Idempotent. */
  const dropRemote = (entry) => {
    if (shuttingDown || remote !== entry) return false;
    remote = null;
    void entry.client.close().catch(() => {});
    log("NodeTool server connection lost — switching to offline mode.");
    notifyListsChanged();
    scheduleRetry();
    return true;
  };

  /** Return the connected entry, attempting one (deduped) connect if offline. */
  const ensureRemote = async () => {
    if (shuttingDown) return null;
    if (remote) return remote;
    if (!connecting) {
      connecting = tryConnect()
        .then(async (entry) => {
          if (!entry) return null;
          if (shuttingDown) {
            await terminateAndClose(entry, SHUTDOWN_TERMINATE_TIMEOUT_MS);
            return null;
          }
          remote = entry;
          const info = entry.client.getServerVersion();
          log(
            `connected to NodeTool server at ${url}` +
              (info ? ` (${info.name} ${info.version})` : "")
          );
          notifyListsChanged();
          return entry;
        })
        .catch((error) => {
          if (!shuttingDown) {
            log(
              `NodeTool server not reachable at ${url}: ${error instanceof Error ? error.message : String(error)}`
            );
          }
          return null;
        })
        .finally(() => {
          connecting = null;
        });
    }
    return connecting;
  };

  const statusResult = (entry = remote) => {
    const info = entry?.client.getServerVersion();
    const text = entry
      ? `NodeTool server is running at ${url}` +
        (info ? ` (${info.name} ${info.version})` : "") +
        ". All NodeTool tools are available."
      : offlineHelp(url);
    return { content: [{ type: "text", text }] };
  };

  // Forward every request the Server has no built-in handler for (i.e.
  // everything except the initialize handshake). While offline, answer list
  // requests with a minimal surface instead of erroring so the client stays
  // healthy.
  const offlineResult = (method) => {
    scheduleRetry();
    switch (method) {
      case "tools/list":
        return { tools: [STATUS_TOOL] };
      case "prompts/list":
        return { prompts: [] };
      case "resources/list":
        return { resources: [] };
      case "resources/templates/list":
        return { resourceTemplates: [] };
      case "tools/call":
        return {
          isError: true,
          content: [{ type: "text", text: offlineHelp(url) }]
        };
      default:
        throw new McpError(ErrorCode.InternalError, offlineHelp(url));
    }
  };

  server.fallbackRequestHandler = async (request, extra) => {
    const method = request.method;
    const signal = extra?.signal;
    throwIfAborted(signal);

    if (method === "tools/call" && request.params?.name === STATUS_TOOL.name) {
      // Actively verify the connection — a quit app doesn't always close the
      // HTTP session, so trust a ping, not the cached client.
      const entry = await waitWithSignal(ensureRemote(), signal);
      throwIfAborted(signal);
      if (entry) {
        try {
          await entry.client.ping(signal ? { signal } : undefined);
        } catch (error) {
          if (signal?.aborted) {
            throw error;
          }
          if (isConnectionError(error)) {
            dropRemote(entry);
            return statusResult(null);
          }
        }
      }
      return statusResult(remote);
    }

    const entry = await waitWithSignal(ensureRemote(), signal);
    throwIfAborted(signal);
    if (entry) {
      const progressToken = request.params?._meta?.progressToken;
      const options = {
        ...FORWARD_REQUEST_OPTIONS,
        ...(signal ? { signal } : {})
      };
      if (progressToken !== undefined) {
        options.onprogress = (progress) => {
          if (signal?.aborted) return;
          void server
            .notification({
              method: "notifications/progress",
              params: { ...progress, progressToken }
            })
            .catch(() => {
              // stdio client went away mid-run; the close handler exits.
            });
        };
      }
      try {
        const result = await entry.client.request(
          request,
          PassthroughResultSchema,
          options
        );
        if (method === "tools/list") {
          result.tools = [...(result.tools ?? []), STATUS_TOOL];
        }
        return result;
      } catch (error) {
        if (signal?.aborted) {
          throw error;
        }
        // The server died mid-session (app quit/restart). Fall back to the
        // offline surface instead of surfacing raw fetch errors; real errors
        // from a live server propagate unchanged.
        if (isConnectionError(error)) {
          dropRemote(entry);
          return offlineResult(method);
        }
        throw error;
      }
    }

    return offlineResult(method);
  };

  // Client-to-remote notifications the Server core doesn't consume itself.
  server.fallbackNotificationHandler = async (notification) => {
    try {
      await remote?.client.notification(notification);
    } catch {
      // Remote session gone; the onclose handler flips to offline mode.
    }
  };

  const shutdown = (reason) => {
    if (shutdownPromise) return shutdownPromise;
    shuttingDown = true;
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    log(`${reason} — shutting down.`);
    const active = remote;
    remote = null; // keep dropRemote from re-entering offline mode mid-exit
    const inFlight = pendingConnect;
    pendingConnect = null;
    shutdownPromise = (async () => {
      try {
        const cleanups = [];
        if (active) {
          cleanups.push(
            terminateAndClose(active, SHUTDOWN_TERMINATE_TIMEOUT_MS)
          );
        }
        if (inFlight && inFlight !== active) {
          cleanups.push(
            terminateAndClose(inFlight, SHUTDOWN_TERMINATE_TIMEOUT_MS)
          );
        }
        await Promise.all(cleanups);
        await server.close().catch(() => {});
      } finally {
        process.exit(0);
      }
    })();
    return shutdownPromise;
  };

  process.stdin.once("end", () => {
    void shutdown("stdin ended");
  });
  process.stdin.once("close", () => {
    void shutdown("stdin closed");
  });
  process.once("SIGINT", () => {
    void shutdown("received SIGINT");
  });
  process.once("SIGTERM", () => {
    void shutdown("received SIGTERM");
  });

  // First connect attempt before serving, so a running server is bridged
  // from the very first request; an offline server just means offline mode.
  await ensureRemote();
  if (shuttingDown) {
    await shutdownPromise;
    return;
  }

  await server.connect(new StdioServerTransport());
  // connect() installs the Protocol's own transport.onclose, so hook the
  // Protocol-level callback (set after connect) rather than the transport's.
  server.onclose = () => {
    void shutdown("stdio client disconnected");
  };
  if (process.stdin.readableEnded || process.stdin.destroyed) {
    void shutdown("stdin already closed");
    return;
  }

  log(
    remote
      ? `bridging stdio <-> ${url}`
      : `serving in offline mode; retrying ${url} every ${Math.round(RETRY_MS / 1000)}s`
  );
}

main().catch((error) => {
  log(
    `fatal: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`
  );
  process.exit(1);
});
