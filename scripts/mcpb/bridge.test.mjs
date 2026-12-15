import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import http from "node:http";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
  CallToolRequestSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError
} from "@modelcontextprotocol/sdk/types.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BRIDGE_PATH = path.join(__dirname, "bridge.mjs");

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function withTimeout(promise, ms, label) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`Timed out after ${ms}ms waiting for ${label}`)),
        ms
      );
    })
  ]).finally(() => clearTimeout(timer));
}

/**
 * Minimal controllable Streamable-HTTP MCP server for bridge integration tests.
 */
async function startControllableRemote(options = {}) {
  const { port = 0, onToolCall, onRequest } = options;
  const sessions = new Map();
  const deletedSessions = [];
  const createdSessions = [];

  const makeServer = () => {
    const remote = new Server(
      { name: "test-remote", version: "1.0.0" },
      { capabilities: { tools: {} } }
    );
    remote.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: [
        {
          name: "echo",
          description: "Echo input",
          inputSchema: {
            type: "object",
            properties: { text: { type: "string" } }
          }
        },
        {
          name: "slow",
          description: "Slow cancellable tool",
          inputSchema: { type: "object", properties: {} }
        },
        {
          name: "bad_params",
          description: "Throws InvalidParams",
          inputSchema: { type: "object", properties: {} }
        }
      ]
    }));
    remote.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
      if (onToolCall) {
        return onToolCall(request, extra);
      }
      if (request.params.name === "bad_params") {
        throw new McpError(ErrorCode.InvalidParams, "bad tool input");
      }
      const text = String(request.params.arguments?.text ?? "ok");
      return { content: [{ type: "text", text }] };
    });
    return remote;
  };

  let requestInterceptor = onRequest ?? null;

  const httpServer = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);

    if (req.method === "DELETE") {
      const sid = req.headers["mcp-session-id"];
      if (typeof sid === "string") {
        deletedSessions.push(sid);
      }
    }

    if (requestInterceptor) {
      const handled = await requestInterceptor({ req, res, body, sessions });
      if (handled) return;
    }

    const request = new Request(`http://127.0.0.1${req.url}`, {
      method: req.method,
      headers: req.headers,
      body: ["GET", "HEAD"].includes(req.method) ? undefined : body
    });

    const sessionId = req.headers["mcp-session-id"];
    let transport =
      typeof sessionId === "string" ? sessions.get(sessionId) : undefined;
    if (!transport) {
      if (typeof sessionId === "string") {
        res.writeHead(404, { "content-type": "text/plain" });
        res.end("Session not found");
        return;
      }
      transport = new WebStandardStreamableHTTPServerTransport({
        enableJsonResponse: true,
        sessionIdGenerator: () => crypto.randomUUID(),
        onsessioninitialized: (id) => {
          createdSessions.push(id);
          sessions.set(id, transport);
        }
      });
      await makeServer().connect(transport);
    }

    const response = await transport.handleRequest(request);
    if (req.method === "DELETE" && typeof sessionId === "string") {
      sessions.delete(sessionId);
    }
    res.writeHead(
      response.status,
      Object.fromEntries(response.headers.entries())
    );
    res.end(Buffer.from(await response.arrayBuffer()));
  });

  await new Promise((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(port, "127.0.0.1", resolve);
  });

  return {
    port: httpServer.address().port,
    sessions,
    createdSessions,
    deletedSessions,
    setRequestInterceptor(fn) {
      requestInterceptor = fn;
    },
    close() {
      return new Promise((resolve) => {
        httpServer.close(resolve);
        httpServer.closeAllConnections();
      });
    }
  };
}

/**
 * Spawn `scripts/mcpb/bridge.mjs` and expose raw JSON-RPC over stdio.
 */
function spawnBridge(url, extraEnv = {}) {
  const child = spawn(process.execPath, [BRIDGE_PATH], {
    env: {
      ...process.env,
      NODETOOL_MCP_URL: url,
      NODETOOL_MCP_RETRY_MS: "5000",
      ...extraEnv
    },
    stdio: ["pipe", "pipe", "pipe"]
  });

  const stderrChunks = [];
  child.stderr.on("data", (chunk) => stderrChunks.push(chunk));

  const pending = new Map();
  let buffer = "";
  child.stdout.on("data", (chunk) => {
    buffer += chunk.toString("utf8");
    for (;;) {
      const idx = buffer.indexOf("\n");
      if (idx === -1) break;
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.id !== undefined && pending.has(msg.id)) {
        const entry = pending.get(msg.id);
        pending.delete(msg.id);
        entry.resolve(msg);
      }
    }
  });

  const exitPromise = new Promise((resolve) => {
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });

  let nextId = 1;
  const sendRaw = (message) => {
    child.stdin.write(`${JSON.stringify(message)}\n`);
  };
  const request = (method, params = {}, explicitId) => {
    const id = explicitId ?? nextId++;
    const response = deferred();
    pending.set(id, response);
    sendRaw({ jsonrpc: "2.0", id, method, params });
    return { id, response: response.promise };
  };
  const notify = (method, params = {}) => {
    sendRaw({ jsonrpc: "2.0", method, params });
  };
  const initialize = async () => {
    const { response } = request("initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "bridge-test", version: "1.0.0" }
    });
    const initResp = await withTimeout(response, 5000, "initialize");
    assert.ok(initResp.result, `initialize failed: ${JSON.stringify(initResp)}`);
    notify("notifications/initialized");
    return initResp.result;
  };

  return {
    child,
    exitPromise,
    request,
    notify,
    initialize,
    stderr: () => Buffer.concat(stderrChunks).toString("utf8"),
    async killIfRunning() {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
        await exitPromise;
      }
    }
  };
}

test("F36: stdin EOF sends HTTP DELETE to terminate remote session before exiting", async () => {
  const remote = await startControllableRemote();
  const bridge = spawnBridge(`http://127.0.0.1:${remote.port}/mcp`);
  try {
    await bridge.initialize();
    const { response } = bridge.request("tools/list");
    const listed = await withTimeout(response, 5000, "tools/list");
    assert.ok(listed.result.tools.some((t) => t.name === "echo"));
    assert.equal(remote.createdSessions.length, 1);

    // Close stdin cleanly (EOF) — bridge must terminate the HTTP session before exiting.
    bridge.child.stdin.end();
    const exit = await withTimeout(bridge.exitPromise, 5000, "bridge exit");
    assert.equal(exit.code, 0, `unexpected exit: ${JSON.stringify(exit)}\n${bridge.stderr()}`);
    assert.deepEqual(remote.deletedSessions, remote.createdSessions);
  } finally {
    await bridge.killIfRunning();
    await remote.close();
  }
});

test("F36: hung DELETE during shutdown is bounded and still exits cleanly", async () => {
  const deleteReceived = deferred();
  const remote = await startControllableRemote({
    onRequest: async ({ req }) => {
      if (req.method === "DELETE") {
        deleteReceived.resolve();
        // Intentionally never respond so the bridge's terminate timeout must fire.
        return true;
      }
      return false;
    }
  });
  const bridge = spawnBridge(`http://127.0.0.1:${remote.port}/mcp`, {
    NODETOOL_MCP_SHUTDOWN_TIMEOUT_MS: "150"
  });
  try {
    await bridge.initialize();
    assert.equal(remote.createdSessions.length, 1);

    const started = Date.now();
    bridge.child.stdin.end();
    await withTimeout(deleteReceived.promise, 3000, "DELETE request");
    const exit = await withTimeout(bridge.exitPromise, 3000, "bounded exit");
    const elapsed = Date.now() - started;

    assert.equal(exit.code, 0, `unexpected exit: ${JSON.stringify(exit)}\n${bridge.stderr()}`);
    assert.ok(elapsed < 2500, `shutdown took too long: ${elapsed}ms`);
  } finally {
    await bridge.killIfRunning();
    await remote.close();
  }
});

test("F37: HTTP 503 with plain body switches nodetool_status to offline, while JSON-RPC errors keep session live", async () => {
  const remote = await startControllableRemote();
  const bridge = spawnBridge(`http://127.0.0.1:${remote.port}/mcp`);
  try {
    await bridge.initialize();

    // A live JSON-RPC application error (InvalidParams) must propagate without dropping the session.
    const badCall = await withTimeout(
      bridge.request("tools/call", { name: "bad_params", arguments: {} }).response,
      5000,
      "bad_params"
    );
    assert.equal(badCall.error?.code, ErrorCode.InvalidParams);

    const stillOnline = await withTimeout(
      bridge.request("tools/call", { name: "echo", arguments: { text: "alive" } }).response,
      5000,
      "echo after InvalidParams"
    );
    assert.equal(stillOnline.result?.content?.[0]?.text, "alive");
    assert.equal(remote.createdSessions.length, 1);

    // Now simulate an HTTP 503 outage with a body that does NOT contain "HTTP 503".
    remote.setRequestInterceptor(async ({ req, res }) => {
      if (req.method === "POST") {
        res.writeHead(503, { "content-type": "text/plain" });
        res.end("Service unavailable");
        return true;
      }
      return false;
    });

    const status = await withTimeout(
      bridge.request("tools/call", { name: "nodetool_status", arguments: {} }).response,
      5000,
      "nodetool_status on 503"
    );
    const statusText = status.result?.content?.[0]?.text ?? "";
    assert.match(statusText, /not reachable/i);
    assert.doesNotMatch(statusText, /NodeTool server is running/i);
  } finally {
    await bridge.killIfRunning();
    await remote.close();
  }
});

test("F37: two simultaneous 404 session-not-found responses both return offline fallback", async () => {
  const remote = await startControllableRemote();
  const bridge = spawnBridge(`http://127.0.0.1:${remote.port}/mcp`);
  try {
    await bridge.initialize();

    const bothArrived = deferred();
    const heldResponses = [];
    remote.setRequestInterceptor(async ({ req, res, body }) => {
      if (req.method === "POST" && body.toString("utf8").includes('"tools/call"')) {
        heldResponses.push(res);
        if (heldResponses.length === 2) {
          bothArrived.resolve();
        }
        await bothArrived.promise;
        res.writeHead(404, { "content-type": "text/plain" });
        res.end("Unknown session");
        return true;
      }
      return false;
    });

    const call1 = bridge.request("tools/call", { name: "echo", arguments: { text: "one" } });
    const call2 = bridge.request("tools/call", { name: "echo", arguments: { text: "two" } });

    const [resp1, resp2] = await withTimeout(
      Promise.all([call1.response, call2.response]),
      5000,
      "concurrent 404 responses"
    );

    for (const [label, resp] of [
      ["first", resp1],
      ["second", resp2]
    ]) {
      assert.equal(resp.error, undefined, `${label} request surfaced raw error: ${JSON.stringify(resp)}`);
      assert.equal(resp.result?.isError, true, `${label} expected offline isError`);
      assert.match(resp.result?.content?.[0]?.text ?? "", /not reachable/i);
    }
  } finally {
    await bridge.killIfRunning();
    await remote.close();
  }
});

test("F38: notifications/cancelled propagates abort signal to remote tool handler", async () => {
  const toolStarted = deferred();
  const toolAborted = deferred();

  const remote = await startControllableRemote({
    onToolCall: async (request, extra) => {
      if (request.params.name === "slow") {
        extra.signal.addEventListener("abort", () => {
          toolAborted.resolve(true);
        });
        toolStarted.resolve();
        await new Promise((resolve) => {
          extra.signal.addEventListener("abort", resolve, { once: true });
        });
        return { content: [{ type: "text", text: "cancelled" }] };
      }
      return { content: [{ type: "text", text: "ok" }] };
    }
  });
  const bridge = spawnBridge(`http://127.0.0.1:${remote.port}/mcp`);
  try {
    await bridge.initialize();

    const slow = bridge.request("tools/call", { name: "slow", arguments: {} });
    await withTimeout(toolStarted.promise, 5000, "remote slow tool start");

    bridge.notify("notifications/cancelled", {
      requestId: slow.id,
      reason: "user cancelled"
    });

    assert.equal(
      await withTimeout(toolAborted.promise, 5000, "remote abort signal"),
      true
    );
  } finally {
    await bridge.killIfRunning();
    await remote.close();
  }
});

test("F38: request cancelled while waiting to connect is suppressed and never dispatched", async () => {
  // Reserve a closed port so the bridge boots in offline mode.
  const probe = await startControllableRemote();
  const port = probe.port;
  await probe.close();

  const bridge = spawnBridge(`http://127.0.0.1:${port}/mcp`, {
    NODETOOL_MCP_RETRY_MS: "60000"
  });
  let remote = null;
  try {
    await bridge.initialize();

    const initArrived = deferred();
    const releaseInit = deferred();
    const invokedTags = [];

    remote = await startControllableRemote({
      port,
      onRequest: async ({ req, body }) => {
        if (req.method === "POST" && body.toString("utf8").includes('"initialize"')) {
          initArrived.resolve();
          await releaseInit.promise;
        }
        return false;
      },
      onToolCall: async (request) => {
        const tag = String(request.params.arguments?.text ?? "");
        invokedTags.push(tag);
        return { content: [{ type: "text", text: tag }] };
      }
    });

    // Send a request while offline: bridge starts ensureRemote() and waits on initialize.
    const cancelledCall = bridge.request("tools/call", {
      name: "echo",
      arguments: { text: "must-not-run" }
    });
    await withTimeout(initArrived.promise, 5000, "remote initialize");

    // Cancel the pending request before initialize finishes.
    bridge.notify("notifications/cancelled", {
      requestId: cancelledCall.id,
      reason: "cancelled before dispatch"
    });
    // Give the bridge event loop a moment to process the cancellation notification.
    await new Promise((resolve) => setTimeout(resolve, 100));

    releaseInit.resolve();

    // Send a second normal request to verify the bridge connected and dispatches new calls.
    const liveCall = bridge.request("tools/call", {
      name: "echo",
      arguments: { text: "should-run" }
    });
    const liveResp = await withTimeout(liveCall.response, 5000, "live follow-up call");
    assert.equal(liveResp.result?.content?.[0]?.text, "should-run");
    assert.deepEqual(invokedTags, ["should-run"]);
  } finally {
    await bridge.killIfRunning();
    await remote?.close();
  }
});
