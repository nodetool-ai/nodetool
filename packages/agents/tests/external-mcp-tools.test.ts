/**
 * External MCP servers on the belt: a real MCP server over an in-memory
 * transport, discovered and called through `McpClientPool`, and the guest
 * namespace their names graft onto.
 */

import { afterEach, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  CallToolRequestSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError
} from "@modelcontextprotocol/sdk/types.js";
import {
  mcpCredentialSecretName,
  mcpToolName,
  resolveSecretReferences,
  type McpServerConfig
} from "@nodetool-ai/protocol";
import type { ProcessingContext } from "@nodetool-ai/runtime";
import {
  ExternalMcpTool,
  McpClientPool,
  createOAuthFetch,
  getCachedExternalMcpTools,
  getExternalMcpTools,
  normalizeCallResult,
  type McpClientPoolOptions,
  inheritedChildEnv
} from "../src/tools/external-mcp-tools.js";
import { graftedModuleFor } from "../src/codeact/capability-modules.js";
import { IMAGE_CONTENTS_FIELD } from "../src/tools/image-injection.js";

const PNG_BYTE = "iVBORw0KGgo=";

function fakeServer(): { server: McpServer; calls: unknown[] } {
  const calls: unknown[] = [];
  const server = new McpServer({ name: "fake", version: "0.0.1" });
  server.registerTool(
    "render.scene",
    {
      description: "Render the current scene",
      inputSchema: { samples: z.number().int().optional() }
    },
    async (args) => {
      calls.push(args);
      return {
        content: [
          { type: "text", text: `rendered ${args.samples ?? 0}` },
          { type: "image", data: PNG_BYTE, mimeType: "image/png" }
        ]
      };
    }
  );
  server.registerTool(
    "fail",
    { description: "Always fails", inputSchema: {} },
    async () => ({ isError: true, content: [{ type: "text", text: "boom" }] })
  );
  return { server, calls };
}

const config: McpServerConfig = {
  id: "blender",
  name: "Blender",
  enabled: true,
  transport: { type: "stdio", command: "unused", args: [], env: {} }
};

let opened: Array<{ close(): Promise<void> }> = [];

function poolOver(server: McpServer): McpClientPool {
  return new McpClientPool({
    connect: async () => {
      const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: "test", version: "0" });
      await Promise.all([
        client.connect(clientSide),
        server.connect(serverSide)
      ]);
      opened.push(server);
      return client;
    }
  });
}

/**
 * A pool whose connection never opens: the server accepted the socket and
 * went quiet, the way an HTTP server does when it refuses the Streamable POST
 * and then opens an SSE stream with no `endpoint` event. Only cancellation
 * settles it — which is what a real transport's `close()` does.
 */
function hangingPool(overrides: Partial<McpClientPoolOptions> = {}): {
  pool: McpClientPool;
  cancelled: () => number;
} {
  let cancels = 0;
  const pool = new McpClientPool({
    ...overrides,
    connect: (_config, _secrets, signal) =>
      new Promise<Client>((_resolve, reject) => {
        signal.addEventListener(
          "abort",
          () => {
            cancels += 1;
            reject(
              signal.reason instanceof Error
                ? signal.reason
                : new Error("cancelled")
            );
          },
          { once: true }
        );
      })
  });
  return { pool, cancelled: () => cancels };
}

/** How long "the command did not run" waits before it believes itself. */
const NO_SPAWN_WINDOW_MS = 1_500;

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/** Milliseconds until `path` appeared, or null if it never did. */
async function waitForFile(
  path: string,
  timeoutMs: number
): Promise<number | null> {
  const started = Date.now();
  for (;;) {
    const elapsed = Date.now() - started;
    if (existsSync(path)) return elapsed;
    if (elapsed >= timeoutMs) return null;
    await new Promise((r) => setTimeout(r, 20));
  }
}

afterEach(async () => {
  await Promise.all(opened.map((s) => s.close()));
  opened = [];
});

describe("mcpToolName", () => {
  it("prefixes, normalizes to an identifier, and keeps the server on truncation", () => {
    expect(mcpToolName("blender", "render.scene")).toBe(
      "mcp_blender_render_scene"
    );
    expect(mcpToolName("hf", "__weird--name__")).toBe("mcp_hf_weird_name");
    const long = mcpToolName("hf", "a".repeat(100));
    expect(long).toHaveLength(64);
    expect(long.startsWith("mcp_hf_")).toBe(true);
    expect(/^[a-z][a-z0-9_]*$/.test(long)).toBe(true);
  });
});

describe("mcpCredentialSecretName", () => {
  it("keeps distinct (server, key) pairs apart", () => {
    const names = [
      mcpCredentialSecretName("a_b", "c"),
      mcpCredentialSecretName("a", "b_c"),
      mcpCredentialSecretName("a", "B_C"),
      mcpCredentialSecretName("a", "b-c")
    ];
    expect(new Set(names).size).toBe(names.length);
    expect(names[2]).toBe("MCP_A_0042005F0043");
    expect(mcpCredentialSecretName("a", "\ud800")).not.toBe(
      mcpCredentialSecretName("a", "\ud801")
    );
  });
});

describe("graftedModuleFor", () => {
  it("routes MCP names to the mcp namespace", () => {
    expect(graftedModuleFor("mcp_blender_render_scene")).toBe("mcp");
    expect(graftedModuleFor("ui_add_node")).toBe("ui");
    expect(graftedModuleFor("run_node")).toBe("session");
  });
});

describe("resolveSecretReferences", () => {
  it("replaces ${NAME} references inline and blanks unknown ones", async () => {
    const out = await resolveSecretReferences(
      {
        A: "${HF_TOKEN}",
        B: "literal",
        C: "${MISSING}",
        D: "Bearer ${HF_TOKEN}"
      },
      async (name) => (name === "HF_TOKEN" ? "tok" : null)
    );
    expect(out).toEqual({ A: "tok", B: "literal", C: "", D: "Bearer tok" });
  });

  it("resolves a reference whose secret is itself a template", async () => {
    const out = await resolveSecretReferences(
      { Authorization: "${MCP_HF_AUTH}" },
      async (name) =>
        name === "MCP_HF_AUTH" ? "Bearer ${HF_TOKEN}" : name === "HF_TOKEN" ? "tok" : null
    );
    expect(out).toEqual({ Authorization: "Bearer tok" });
  });

  it("reports every value an expansion produced, not just the finished one", async () => {
    const seen: string[] = [];
    await resolveSecretReferences(
      { Authorization: "${MCP_HF_AUTH}" },
      async (name) =>
        name === "MCP_HF_AUTH"
          ? "Bearer ${HF_TOKEN}"
          : name === "HF_TOKEN"
            ? "hf_secret_value"
            : null,
      (value) => seen.push(value)
    );
    expect(seen).toEqual(["hf_secret_value", "Bearer hf_secret_value"]);
  });
});

describe("normalizeCallResult", () => {
  it("flattens text, images and resources", () => {
    const out = normalizeCallResult({
      content: [
        { type: "text", text: "a" },
        { type: "image", data: PNG_BYTE, mimeType: "image/jpeg" },
        { type: "resource", resource: { uri: "file:///x", text: "b" } }
      ],
      structuredContent: { n: 1 }
    });
    expect(out.text).toBe("a\nb");
    expect(out.images).toEqual([{ data: PNG_BYTE, mimeType: "image/jpeg" }]);
    expect(out.structured).toEqual({ n: 1 });
    expect(out.isError).toBe(false);
    expect(out.links).toEqual([]);
  });

  it("keeps a resource_link, the only thing a file-producing tool returned", () => {
    const out = normalizeCallResult({
      content: [
        {
          type: "resource_link",
          uri: "https://example.com/render.glb",
          name: "render.glb",
          mimeType: "model/gltf-binary",
          description: "The finished render"
        }
      ]
    });
    expect(out.links).toEqual([
      {
        uri: "https://example.com/render.glb",
        name: "render.glb",
        mimeType: "model/gltf-binary",
        description: "The finished render"
      }
    ]);
    expect(out.text).toBe("[resource render.glb: https://example.com/render.glb]");
  });
});

describe("McpClientPool", () => {
  it("discovers tools, calls them, and reports images", async () => {
    const { server, calls } = fakeServer();
    const pool = poolOver(server);
    await pool.sync([config]);
    const tools = await getExternalMcpTools(pool);
    expect(tools.map((t) => t.name).sort()).toEqual([
      "mcp_blender_fail",
      "mcp_blender_render_scene"
    ]);
    const render = tools.find(
      (t) => t.name === "mcp_blender_render_scene"
    ) as ExternalMcpTool;
    expect(render.inputSchema).toMatchObject({ type: "object" });

    const result = (await render.process({} as ProcessingContext, {
      samples: 4
    })) as Record<string, unknown>;
    expect(calls).toEqual([{ samples: 4 }]);
    expect(result.text).toBe("rendered 4");
    expect(result[IMAGE_CONTENTS_FIELD]).toEqual([
      { data: PNG_BYTE, mimeType: "image/png" }
    ]);

    const failed = tools.find((t) => t.name === "mcp_blender_fail")!;
    expect(await failed.process({} as ProcessingContext, {})).toEqual({
      error: "mcp_tool_error",
      message: "boom"
    });

    // The cached belt matches the discovered one without I/O.
    expect(getCachedExternalMcpTools(pool).map((t) => t.name).sort()).toEqual(
      tools.map((t) => t.name).sort()
    );
    await pool.close();
  });

  it("skips a server that refuses to connect and retries on next sync", async () => {
    let attempts = 0;
    const pool = new McpClientPool({
      connect: async () => {
        attempts += 1;
        throw new Error("refused");
      }
    });
    await pool.sync([config]);
    const errors: string[] = [];
    const tools = await getExternalMcpTools(pool, (id, err) =>
      errors.push(`${id}:${err.message}`)
    );
    expect(tools).toEqual([]);
    expect(errors).toEqual(["blender:refused"]);
    expect(pool.serverIds()).toEqual([]);
    await pool.sync([config]);
    expect(pool.serverIds()).toEqual(["blender"]);
    expect(attempts).toBe(2);
    await pool.close();
  });

  it("numbers tools whose remote names normalize to one belt name", async () => {
    const server = new McpServer({ name: "dup", version: "0" });
    server.registerTool("render.scene", { inputSchema: {} }, async () => ({
      content: [{ type: "text", text: "dot" }]
    }));
    server.registerTool("render_scene", { inputSchema: {} }, async () => ({
      content: [{ type: "text", text: "underscore" }]
    }));
    const pool = poolOver(server);
    await pool.sync([config]);
    const tools = await getExternalMcpTools(pool);
    expect(tools.map((t) => t.name).sort()).toEqual([
      "mcp_blender_render_scene",
      "mcp_blender_render_scene_2"
    ]);
    // Names follow sorted remote names, so the mapping is the same every turn.
    const byRemote = new Map(
      tools.map((t) => [(t as ExternalMcpTool).remote.name, t.name])
    );
    expect(byRemote.get("render_scene")).toBe("mcp_blender_render_scene");
    expect(byRemote.get("render.scene")).toBe("mcp_blender_render_scene_2");
    const second = tools.find((t) => t.name.endsWith("_2"))!;
    expect(await second.process({} as ProcessingContext, {})).toEqual({
      text: "dot"
    });
    await pool.close();
  });

  it("redacts a resolved secret from the error it reports", async () => {
    const pool = new McpClientPool({
      connect: async (_config, secrets) => {
        secrets.add("s3cret-token");
        return {
          listTools: async () => {
            throw new Error("401 for s3cret-token from upstream");
          },
          close: async () => undefined
        } as unknown as Client;
      }
    });
    await pool.sync([config]);
    const errors: string[] = [];
    await getExternalMcpTools(pool, (_id, err) => errors.push(err.message));
    expect(errors).toEqual(["401 for [redacted] from upstream"]);
  });

  it("closes a client whose discovery failed", async () => {
    let closed = 0;
    const pool = new McpClientPool({
      connect: async () =>
        ({
          listTools: async () => {
            throw new Error("list failed");
          },
          close: async () => {
            closed += 1;
          }
        }) as unknown as Client
    });
    await pool.sync([config]);
    expect(await getExternalMcpTools(pool)).toEqual([]);
    expect(closed).toBe(1);
  });

  it("hands back a resource link as the tool's answer", async () => {
    const server = new McpServer({ name: "links", version: "0" });
    server.registerTool("export", { inputSchema: {} }, async () => ({
      content: [
        {
          type: "resource_link",
          uri: "https://example.com/render.glb",
          name: "render.glb",
          mimeType: "model/gltf-binary"
        }
      ]
    }));
    const pool = poolOver(server);
    await pool.sync([config]);
    const [tool] = await getExternalMcpTools(pool);
    const out = (await tool.process({} as ProcessingContext, {})) as Record<
      string,
      unknown
    >;
    expect(out.resource_links).toEqual([
      {
        uri: "https://example.com/render.glb",
        name: "render.glb",
        mimeType: "model/gltf-binary"
      }
    ]);
    await pool.close();
  });

  it("gives up on a server that accepts the connection and never answers", async () => {
    const { pool } = hangingPool({ connectTimeoutMs: 50 });
    await pool.sync([config]);
    const errors: string[] = [];
    const tools = await getExternalMcpTools(pool, (id, err) =>
      errors.push(`${id}:${err.message}`)
    );
    expect(tools).toEqual([]);
    expect(errors[0]).toContain("did not answer within 50ms");
    expect(pool.serverIds()).toEqual([]);
    await pool.close();
  });

  it("lets a removal cancel a connection discovery is still waiting on", async () => {
    const { pool, cancelled } = hangingPool({ connectTimeoutMs: 60_000 });
    await pool.sync([config]);
    // The turn's belt is blocked on the server that never answers.
    const discovery = getExternalMcpTools(pool);
    // The user disables it in Settings. Without cancellation this waits out
    // the full deadline behind the discovery holding the pool's queue.
    await pool.sync([{ ...config, enabled: false }]);
    expect(pool.serverIds()).toEqual([]);
    expect(await discovery).toEqual([]);
    expect(cancelled()).toBe(1);
    await pool.close();
  });

  it("does not spawn a removed server's command when its secret arrives late", async () => {
    const dir = await mkdtemp(join(tmpdir(), "nodetool-mcp-"));
    const marker = join(dir, "spawned");
    // A real stdio server: the command writes a file the moment it runs, so
    // the file is the ground truth for whether the transport started.
    const spawning: McpServerConfig = {
      ...config,
      transport: {
        type: "stdio",
        command: process.execPath,
        args: [
          "-e",
          "require('node:fs').writeFileSync(process.env.MCP_TEST_MARKER, 'x')"
        ],
        env: { MCP_TEST_MARKER: marker, TOKEN: "${MCP_TOKEN}" }
      }
    };

    const held = deferred<string>();
    const cancelled = new McpClientPool({
      getSecret: () => held.promise,
      connectTimeoutMs: 60_000
    });
    await cancelled.sync([spawning]);
    // The user deletes the server while `connect()` is parked on the secret.
    await cancelled.sync([]);
    expect(cancelled.serverIds()).toEqual([]);
    held.resolve("token-value");
    expect(await waitForFile(marker, NO_SPAWN_WINDOW_MS)).toBeNull();
    await cancelled.close();

    // The same setup, uncancelled: the command does run, and it runs well
    // inside the window the assertion above waited out — so that assertion
    // cannot pass by watching a machine too slow to have spawned yet.
    const live = new McpClientPool({
      getSecret: async () => "token-value",
      connectTimeoutMs: 5_000
    });
    await live.sync([spawning]);
    const spawnMs = await waitForFile(marker, 10_000);
    expect(spawnMs).not.toBeNull();
    expect(spawnMs).toBeLessThan(NO_SPAWN_WINDOW_MS);
    await live.close();
    await rm(dir, { recursive: true, force: true });
  });

  it("drops disabled and removed servers, reconnects on a changed config", async () => {
    const { server } = fakeServer();
    let connects = 0;
    const pool = new McpClientPool({
      connect: async () => {
        connects += 1;
        const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
        const client = new Client({ name: "test", version: "0" });
        await Promise.all([
          client.connect(clientSide),
          server.connect(serverSide)
        ]);
        opened.push(server);
        return client;
      }
    });
    await pool.sync([config]);
    await pool.sync([config]);
    expect(connects).toBe(1);
    await pool.sync([{ ...config, name: "Blender 4" }]);
    expect(connects).toBe(2);
    await pool.sync([{ ...config, enabled: false }]);
    expect(pool.serverIds()).toEqual([]);
    await pool.close();
  });

  it("keeps healthy sibling calls alive when one call returns a JSON-RPC application error (F39)", async () => {
    const slowStarted = deferred<void>();
    const releaseSlow = deferred<void>();
    let slowAborted = false;
    let connects = 0;

    const server = new Server(
      { name: "concurrent-app-error", version: "0.0.1" },
      { capabilities: { tools: {} } }
    );
    server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: [
        { name: "slow", inputSchema: { type: "object", properties: {} } },
        { name: "bad", inputSchema: { type: "object", properties: {} } }
      ]
    }));
    server.setRequestHandler(CallToolRequestSchema, async (req, extra) => {
      if (req.params.name === "slow") {
        extra.signal.addEventListener("abort", () => {
          slowAborted = true;
        });
        slowStarted.resolve();
        await releaseSlow.promise;
        return { content: [{ type: "text", text: "slow-ok" }] };
      }
      if (req.params.name === "bad") {
        throw new McpError(ErrorCode.InvalidParams, "invalid tool argument");
      }
      throw new McpError(ErrorCode.MethodNotFound, "unknown");
    });

    const pool = new McpClientPool({
      connect: async () => {
        connects += 1;
        const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
        const client = new Client({ name: "test", version: "0" });
        await Promise.all([
          client.connect(clientSide),
          server.connect(serverSide)
        ]);
        opened.push(server);
        return client;
      }
    });

    await pool.sync([config]);
    await pool.discover();

    const slowCall = pool.call("blender", "slow", {});
    await slowStarted.promise;

    await expect(pool.call("blender", "bad", {})).rejects.toThrow(
      "invalid tool argument"
    );
    // The pooled connection must still be registered and open.
    expect(pool.serverIds()).toEqual(["blender"]);
    expect(slowAborted).toBe(false);

    releaseSlow.resolve();
    expect((await slowCall).text).toBe("slow-ok");

    // Follow-up call reuses the same connection without reconnecting.
    const followUp = await pool.call("blender", "slow", {});
    expect(followUp.text).toBe("slow-ok");
    expect(connects).toBe(1);
    await pool.close();
  });

  it("evicts the pooled client on connection-level call failures (F39)", async () => {
    let serverSideTransport: InMemoryTransport | null = null;
    const server = new Server(
      { name: "drop-mid-call", version: "0.0.1" },
      { capabilities: { tools: {} } }
    );
    server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: [{ name: "hang", inputSchema: { type: "object", properties: {} } }]
    }));
    server.setRequestHandler(CallToolRequestSchema, async () => {
      await serverSideTransport?.close();
      return { content: [{ type: "text", text: "unreachable" }] };
    });

    const pool = new McpClientPool({
      connect: async () => {
        const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
        serverSideTransport = serverSide;
        const client = new Client({ name: "test", version: "0" });
        await Promise.all([
          client.connect(clientSide),
          server.connect(serverSide)
        ]);
        opened.push(server);
        return client;
      }
    });

    await pool.sync([config]);
    await expect(pool.call("blender", "hang", {})).rejects.toThrow();
    expect(pool.serverIds()).toEqual([]);
    await pool.close();

    // HTTP 503 outage also evicts the entry.
    let closed = 0;
    const httpPool = new McpClientPool({
      connect: async () =>
        ({
          listTools: async () => ({ tools: [] }),
          callTool: async () => {
            throw new StreamableHTTPError(503, "Service unavailable");
          },
          close: async () => {
            closed += 1;
          }
        }) as unknown as Client
    });
    await httpPool.sync([config]);
    await expect(httpPool.call("blender", "anything", {})).rejects.toThrow(
      "Service unavailable"
    );
    expect(httpPool.serverIds()).toEqual([]);
    expect(closed).toBe(1);
    await httpPool.close();
  });

  it("rejects repeated tools/list cursors and releases the pool queue (F40)", async () => {
    let listCalls = 0;
    const server = new Server(
      { name: "cursor-loop", version: "0.0.1" },
      { capabilities: { tools: {} } }
    );
    server.setRequestHandler(ListToolsRequestSchema, async () => {
      listCalls += 1;
      return {
        tools: [{ name: "loop_tool", inputSchema: { type: "object", properties: {} } }],
        nextCursor: "stuck-cursor"
      };
    });

    const pool = new McpClientPool({
      connect: async () => {
        const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
        const client = new Client({ name: "test", version: "0" });
        await Promise.all([
          client.connect(clientSide),
          server.connect(serverSide)
        ]);
        opened.push(server);
        return client;
      }
    });

    await pool.sync([config]);
    const errors: string[] = [];
    const tools = await getExternalMcpTools(pool, (id, err) =>
      errors.push(`${id}:${err.message}`)
    );
    expect(tools).toEqual([]);
    expect(listCalls).toBe(2);
    expect(errors[0]).toMatch(/repeated.*cursor/i);
    expect(pool.serverIds()).toEqual([]);

    // Queue is released so subsequent sync completes immediately.
    await pool.sync([]);
    await pool.close();
  });

  it("collects multi-page tools/list results with distinct cursors (F40)", async () => {
    const server = new Server(
      { name: "paged", version: "0.0.1" },
      { capabilities: { tools: {} } }
    );
    server.setRequestHandler(ListToolsRequestSchema, async (req) => {
      if (!req.params?.cursor) {
        return {
          tools: [{ name: "page_one", inputSchema: { type: "object", properties: {} } }],
          nextCursor: "page-2"
        };
      }
      return {
        tools: [{ name: "page_two", inputSchema: { type: "object", properties: {} } }]
      };
    });

    const pool = new McpClientPool({
      connect: async () => {
        const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
        const client = new Client({ name: "test", version: "0" });
        await Promise.all([
          client.connect(clientSide),
          server.connect(serverSide)
        ]);
        opened.push(server);
        return client;
      }
    });

    await pool.sync([config]);
    const tools = await getExternalMcpTools(pool);
    expect(tools.map((t) => t.name).sort()).toEqual([
      "mcp_blender_page_one",
      "mcp_blender_page_two"
    ]);
    await pool.close();
  });

  it("bounds hanging tools/list discovery by deadline and allows sync cancellation (F40)", async () => {
    // 1. Discovery deadline expires after connect succeeds.
    const timedOutServer = new Server(
      { name: "slow-list", version: "0.0.1" },
      { capabilities: { tools: {} } }
    );
    timedOutServer.setRequestHandler(
      ListToolsRequestSchema,
      () => new Promise(() => {})
    );

    const deadlinePool = new McpClientPool({
      connectTimeoutMs: 5_000,
      discoverTimeoutMs: 60,
      connect: async () => {
        const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
        const client = new Client({ name: "test", version: "0" });
        await Promise.all([
          client.connect(clientSide),
          timedOutServer.connect(serverSide)
        ]);
        opened.push(timedOutServer);
        return client;
      }
    });

    await deadlinePool.sync([config]);
    const errors: string[] = [];
    const discovered = await getExternalMcpTools(deadlinePool, (id, err) =>
      errors.push(`${id}:${err.message}`)
    );
    expect(discovered).toEqual([]);
    expect(errors[0]).toContain("did not finish tool discovery within 60ms");
    expect(deadlinePool.serverIds()).toEqual([]);
    await deadlinePool.sync([]);
    await deadlinePool.close();

    // 2. Removing the server while tools/list is pending cancels discovery
    // and unblocks the serialized queue immediately.
    const listEntered = deferred<void>();
    const cancelServer = new Server(
      { name: "cancel-list", version: "0.0.1" },
      { capabilities: { tools: {} } }
    );
    cancelServer.setRequestHandler(ListToolsRequestSchema, () => {
      listEntered.resolve();
      return new Promise(() => {});
    });

    const cancelPool = new McpClientPool({
      connectTimeoutMs: 60_000,
      discoverTimeoutMs: 60_000,
      connect: async () => {
        const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
        const client = new Client({ name: "test", version: "0" });
        await Promise.all([
          client.connect(clientSide),
          cancelServer.connect(serverSide)
        ]);
        opened.push(cancelServer);
        return client;
      }
    });

    await cancelPool.sync([config]);
    const discoveryPromise = getExternalMcpTools(cancelPool);
    await listEntered.promise;
    await cancelPool.sync([{ ...config, enabled: false }]);
    expect(cancelPool.serverIds()).toEqual([]);
    expect(await discoveryPromise).toEqual([]);
    await cancelPool.close();
  });
});

describe("inheritedChildEnv", () => {
  it("keeps the launcher environment and drops the server's credentials", () => {
    const env = inheritedChildEnv({
      PATH: "/usr/bin",
      HOME: "/home/u",
      HTTPS_PROXY: "http://proxy:8080",
      OPENAI_API_KEY: "sk-1",
      SERVER_AUTH_TOKEN: "t",
      SECRETS_MASTER_KEY: "m",
      SUPABASE_URL: "https://x.supabase.co",
      DATABASE_URL: "postgres://u:p@db/n",
      DIRECT_URL: "postgres://u:p@db/n",
      AWS_REGION: "us-east-1",
      DB_PASSWORD: "p"
    });
    expect(env).toEqual({
      PATH: "/usr/bin",
      HOME: "/home/u",
      HTTPS_PROXY: "http://proxy:8080"
    });
  });
});

describe("createOAuthFetch", () => {
  it("injects bearer token only on the matching MCP resource origin and tracks secrets for redaction", async () => {
    const seen: Array<{ url: string; auth: string | null }> = [];
    const secrets = new Set<string>();
    const oauthFetch = createOAuthFetch(
      "kling_ai",
      "https://kling.ai",
      {
        getAccessToken: async () => "tok-origin-secret-1234",
        refreshToken: async () => null
      },
      secrets,
      async (input, init) => {
        const url = typeof input === "string" ? input : String(input);
        seen.push({
          url,
          auth: new Headers(init?.headers).get("authorization")
        });
        return new Response("ok", { status: 200 });
      }
    );

    await oauthFetch("https://kling.ai/mcp");
    await oauthFetch("https://evil.example/steal");

    expect(seen).toEqual([
      { url: "https://kling.ai/mcp", auth: "Bearer tok-origin-secret-1234" },
      { url: "https://evil.example/steal", auth: null }
    ]);
    expect(secrets.has("tok-origin-secret-1234")).toBe(true);
    expect(secrets.has("Bearer tok-origin-secret-1234")).toBe(true);
  });

  it("refreshes and retries once on 401 and converts 403 insufficient_scope into a reconnect error", async () => {
    let calls = 0;
    let markedScope: string | undefined;
    const secrets = new Set<string>();
    const oauthFetch = createOAuthFetch(
      "elevenlabs",
      "https://api.elevenlabs.io",
      {
        getAccessToken: async () => "tok-initial-1111",
        refreshToken: async () => "tok-refreshed-2222",
        markInsufficientScope: async (_serverId, scope) => {
          markedScope = scope;
        }
      },
      secrets,
      async (_input, init) => {
        calls += 1;
        const auth = new Headers(init?.headers).get("authorization");
        if (calls === 1) {
          expect(auth).toBe("Bearer tok-initial-1111");
          return new Response("unauthorized", { status: 401 });
        }
        if (calls === 2) {
          expect(auth).toBe("Bearer tok-refreshed-2222");
          return new Response("ok", { status: 200 });
        }
        return new Response("forbidden", {
          status: 403,
          headers: {
            "www-authenticate":
              'Bearer error="insufficient_scope", scope="text_to_speech"'
          }
        });
      }
    );

    const okRes = await oauthFetch("https://api.elevenlabs.io/v1/mcp");
    expect(okRes.status).toBe(200);
    expect(calls).toBe(2);
    expect(secrets.has("tok-refreshed-2222")).toBe(true);

    await expect(
      oauthFetch("https://api.elevenlabs.io/v1/mcp")
    ).rejects.toThrow(/Reconnect to grant access/);
    expect(markedScope).toBe("text_to_speech");
  });

  it("D9: McpClientPool.call enforces optional timeoutMs without evicting healthy connections", async () => {
    const server = new Server(
      { name: "slow-tool", version: "0.0.1" },
      { capabilities: { tools: {} } }
    );
    server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: [
        { name: "hang", inputSchema: { type: "object", properties: {} } },
        { name: "fast", inputSchema: { type: "object", properties: {} } }
      ]
    }));
    server.setRequestHandler(CallToolRequestSchema, async (req) => {
      if (req.params.name === "hang") {
        await new Promise((resolve) => setTimeout(resolve, 1_000));
      }
      return { content: [{ type: "text", text: "fast-ok" }] };
    });

    const pool = new McpClientPool({
      connect: async () => {
        const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
        const client = new Client({ name: "test", version: "0" });
        await Promise.all([
          client.connect(clientSide),
          server.connect(serverSide)
        ]);
        return client;
      }
    });

    const cfg: McpServerConfig = {
      id: "timed",
      name: "Timed",
      enabled: true,
      transport: { type: "stdio", command: "unused", args: [], env: {} }
    };
    await pool.sync([cfg]);

    await expect(
      pool.call("timed", "hang", {}, undefined, 50)
    ).rejects.toThrow();
    // Connection remains alive for subsequent calls after a per-call timeout.
    expect(pool.serverIds()).toContain("timed");
    const fastRes = await pool.call("timed", "fast", {}, undefined, 5_000);
    expect(fastRes.text).toBe("fast-ok");
    await pool.close();
    await server.close();
  });
});
