import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MCP_OAUTH_PROVIDERS } from "@nodetool-ai/protocol";
import {
  KreaAccountProvider,
  KreaProvider,
  McpAuthError,
  McpToolError,
  PikaProvider,
  RunwayProvider,
  StreamableHttpMcpClient,
  UnsafeUrlError,
  cachedProviderCredit,
  clearProviderCredit,
  creditAccountFor,
  isProviderConfigured,
  getProvider,
  normalizeKreaModelId
} from "../../src/providers/index.js";
import { getErrorBillingCredential } from "../../src/providers/provider-error.js";

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const FINAL_PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 8, 7]);
const MP4_BYTES = new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);

function jsonRpcResponse(
  id: number | string,
  result: unknown,
  headers: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify({ jsonrpc: "2.0", id, result }), {
    status: 200,
    headers: { "content-type": "application/json", ...headers }
  });
}

function sseRpcResponse(
  id: number | string,
  result: unknown,
  headers: Record<string, string> = {}
): Response {
  const payload = `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id, result })}\n\n`;
  return new Response(payload, {
    status: 200,
    headers: { "content-type": "text/event-stream", ...headers }
  });
}

function mockMcpFetch(
  handler: (
    method: string,
    params: Record<string, unknown>,
    req: { url: string; headers: Headers; id: number | string; signal?: AbortSignal | null }
  ) => Response | Promise<Response>
): typeof fetch {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const headers = new Headers(init?.headers);
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (body.method === "initialize") {
      return jsonRpcResponse(
        body.id,
        {
          protocolVersion: "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "fake-mcp", version: "1.0" }
        },
        { "mcp-session-id": "sess-123" }
      );
    }
    if (body.method === "notifications/initialized") {
      return new Response(null, { status: 202 });
    }
    return handler(body.method, body.params ?? {}, {
      url,
      headers,
      id: body.id,
      signal: init?.signal
    });
  }) as unknown as typeof fetch;
}

describe("StreamableHttpMcpClient", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("completes initialize, tracks session id, parses SSE, and paginates tools/list", async () => {
    const seenSessions: Array<string | null> = [];
    const fetchImpl = mockMcpFetch((method, params, { headers, id }) => {
      seenSessions.push(headers.get("mcp-session-id"));
      if (method === "tools/list") {
        if (!params.cursor) {
          return sseRpcResponse(id, {
            tools: [{ name: "tool_a", description: "First" }],
            nextCursor: "page-2"
          });
        }
        return jsonRpcResponse(id, {
          tools: [{ name: "tool_b", description: "Second" }]
        });
      }
      if (method === "tools/call") {
        return sseRpcResponse(id, {
          structuredContent: { ok: true, echo: params.arguments }
        });
      }
      throw new Error(`Unexpected method ${method}`);
    });

    const client = new StreamableHttpMcpClient({
      url: "https://example.com/mcp",
      accessToken: "tok-1",
      providerName: "Test",
      fetchImpl
    });

    const tools = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(["tool_a", "tool_b"]);
    const out = await client.callJson("tool_a", { hello: "world" });
    expect(out).toEqual({ ok: true, echo: { hello: "world" } });
    expect(seenSessions).toEqual(["sess-123", "sess-123", "sess-123"]);
  });

  it("throws McpAuthError on HTTP 401 and McpToolError on tool isError", async () => {
    const unauth = new StreamableHttpMcpClient({
      url: "https://example.com/mcp",
      accessToken: "expired",
      providerName: "Test",
      fetchImpl: vi.fn(async () => new Response("Unauthorized", { status: 401 })) as unknown as typeof fetch
    });
    await expect(unauth.listTools()).rejects.toBeInstanceOf(McpAuthError);

    const toolErr = new StreamableHttpMcpClient({
      url: "https://example.com/mcp",
      accessToken: "tok-1",
      providerName: "Test",
      fetchImpl: mockMcpFetch((method, _params, { id }) => {
        if (method === "tools/call") {
          return jsonRpcResponse(id, {
            isError: true,
            content: [{ type: "text", text: JSON.stringify({ error: "insufficient credits" }) }]
          });
        }
        throw new Error(`Unexpected ${method}`);
      })
    });
    await expect(toolErr.callJson("gen", {})).rejects.toThrow(McpToolError);
  });

  it("enforces assertSafePublicHttpsUrl when no fetchImpl is injected (F19)", () => {
    expect(
      () =>
        new StreamableHttpMcpClient({
          url: "http://127.0.0.1:8080/mcp",
          accessToken: "tok-1"
        })
    ).toThrow(UnsafeUrlError);
    expect(
      () =>
        new StreamableHttpMcpClient({
          url: "https://localhost/mcp",
          accessToken: "tok-1"
        })
    ).toThrow(UnsafeUrlError);
    expect(
      () =>
        new StreamableHttpMcpClient({
          url: "https://169.254.169.254/mcp",
          accessToken: "tok-1"
        })
    ).toThrow(UnsafeUrlError);
  });

  it("parses multiline SSE events incrementally and cancels open streams once answered (F22)", async () => {
    let streamCancelled = false;
    const encoder = new TextEncoder();

    const fetchImpl = mockMcpFetch((method, _params, { id }) => {
      if (method !== "tools/list") throw new Error(`Unexpected ${method}`);
      const notification = JSON.stringify({
        jsonrpc: "2.0",
        method: "notifications/progress",
        params: { progress: 1 }
      });
      const answerLines = JSON.stringify(
        {
          jsonrpc: "2.0",
          id,
          result: { tools: [{ name: "streamed_tool", description: "multiline" }] }
        },
        null,
        2
      ).split("\n");
      const multilineEvent =
        `event: message\n` +
        answerLines.map((line) => `data: ${line}`).join("\n") +
        `\n\n`;

      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          // Send a server notification first, then split the multiline answer
          // across chunks and leave the stream open indefinitely.
          controller.enqueue(encoder.encode(`: keepalive\ndata: ${notification}\n\n`));
          const mid = Math.floor(multilineEvent.length / 2);
          controller.enqueue(encoder.encode(multilineEvent.slice(0, mid)));
          setTimeout(() => {
            controller.enqueue(encoder.encode(multilineEvent.slice(mid)));
            // Intentionally never call controller.close()!
          }, 5);
        },
        cancel() {
          streamCancelled = true;
        }
      });

      return new Response(stream, {
        status: 200,
        headers: { "content-type": "text/event-stream" }
      });
    });

    const client = new StreamableHttpMcpClient({
      url: "https://example.com/mcp",
      accessToken: "tok-1",
      providerName: "Test",
      fetchImpl
    });

    const tools = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(["streamed_tool"]);
    expect(streamCancelled).toBe(true);
  });

  it("bounds stalled SSE stream reader.cancel() by the active deadline signal (F10)", async () => {
    const encoder = new TextEncoder();
    const stalledSseResponse = (id: number | string, payload: unknown) => {
      const event = `event: message\ndata: ${JSON.stringify({
        jsonrpc: "2.0",
        id,
        result: { structuredContent: payload }
      })}\n\n`;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(event));
          // Keep stream open so `finally` invokes `reader.cancel()`.
        },
        cancel() {
          // Stall cleanup well past the 50ms deadline.
          return new Promise<void>((resolve) => setTimeout(resolve, 200));
        }
      });
      return new Response(stream, {
        status: 200,
        headers: { "content-type": "text/event-stream" }
      });
    };

    let kreaSubmissions = 0;
    const krea = new KreaProvider({
      KREA_API_KEY: "krea-key",
      pollIntervalMs: 5,
      fetchImpl: mockMcpFetch((method, params, { id }) => {
        if (method === "tools/call" && params.name === "generate_video") {
          kreaSubmissions++;
          return jsonRpcResponse(id, {
            structuredContent: { job_id: "krea-sse-cancel", status: "queued" }
          });
        }
        if (method === "tools/call" && params.name === "get_job") {
          return stalledSseResponse(id, {
            job_id: "krea-sse-cancel",
            status: "completed",
            urls: ["https://cdn.krea.ai/result.png"]
          });
        }
        throw new Error(`Unexpected ${method}`);
      })
    });

    const startKrea = Date.now();
    await expect(
      krea.textToVideo({
        model: { id: "google/veo-3.1", name: "Veo 3.1", provider: "krea" },
        prompt: "sse cancel bound",
        timeoutSeconds: 0.05
      })
    ).rejects.toThrow(/timed out/i);
    expect(Date.now() - startKrea).toBeLessThan(160);
    expect(kreaSubmissions).toBe(1);

    let runwaySubmissions = 0;
    const runway = new RunwayProvider({
      RUNWAY_ACCESS_TOKEN: "runway-tok",
      pollIntervalMs: 5,
      fetchImpl: mockMcpFetch((method, params, { id }) => {
        if (method === "tools/list") {
          return jsonRpcResponse(id, {
            tools: [{ name: "runway_generateVideo" }, { name: "runway_getTask" }]
          });
        }
        if (method === "tools/call" && params.name === "runway_generateVideo") {
          runwaySubmissions++;
          return jsonRpcResponse(id, {
            structuredContent: { taskId: "rw-sse-cancel", status: "PENDING" }
          });
        }
        if (method === "tools/call" && params.name === "runway_getTask") {
          return stalledSseResponse(id, {
            taskId: "rw-sse-cancel",
            status: "SUCCEEDED",
            output: ["https://dnznrvs05pmza.cloudfront.net/vid.mp4"]
          });
        }
        throw new Error(`Unexpected ${method}`);
      })
    });

    const startRunway = Date.now();
    await expect(
      runway.textToVideo({
        model: { id: "gen4.5", name: "Gen-4.5", provider: "runway" },
        prompt: "sse cancel bound",
        timeoutSeconds: 0.05
      })
    ).rejects.toThrow(/timed out/i);
    expect(Date.now() - startRunway).toBeLessThan(160);
    expect(runwaySubmissions).toBe(1);
  });

  it("validates jsonrpc version, request id, and result/error XOR across single, array, and SSE responses (F23)", async () => {
    const makeClient = (makeResp: (id: number | string) => Response) =>
      new StreamableHttpMcpClient({
        url: "https://example.com/mcp",
        accessToken: "tok-1",
        providerName: "Test",
        fetchImpl: mockMcpFetch((method, _params, { id }) => {
          if (method === "tools/list") return makeResp(id);
          throw new Error(`Unexpected ${method}`);
        })
      });

    // Single object with wrong id must be rejected.
    await expect(
      makeClient((id) =>
        new Response(
          JSON.stringify({ jsonrpc: "2.0", id: Number(id) + 99, result: { tools: [] } }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      ).listTools()
    ).rejects.toThrow(/did not match request id/i);

    // Single object with wrong jsonrpc version must be rejected.
    await expect(
      makeClient((id) =>
        new Response(
          JSON.stringify({ jsonrpc: "1.0", id, result: { tools: [] } }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      ).listTools()
    ).rejects.toThrow(/expected jsonrpc "2.0"/i);

    // Single object with both result and error must be rejected.
    await expect(
      makeClient((id) =>
        new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id,
            result: { tools: [] },
            error: { code: -32000, message: "bad" }
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      ).listTools()
    ).rejects.toThrow(/both result and error/i);

    // Single object with neither result nor error must be rejected.
    await expect(
      makeClient((id) =>
        new Response(JSON.stringify({ jsonrpc: "2.0", id }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      ).listTools()
    ).rejects.toThrow(/either result or error/i);

    // Array response with malformed matching entry must be rejected.
    await expect(
      makeClient((id) =>
        new Response(
          JSON.stringify([
            { jsonrpc: "2.0", id: Number(id) + 50, result: {} },
            { jsonrpc: "2.0", id, result: {}, error: { code: -1, message: "dup" } }
          ]),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      ).listTools()
    ).rejects.toThrow(/both result and error/i);

    // SSE response with malformed matching entry must be rejected.
    await expect(
      makeClient((id) =>
        new Response(
          `data: ${JSON.stringify({ jsonrpc: "1.0", id, result: { tools: [] } })}\n\n`,
          { status: 200, headers: { "content-type": "text/event-stream" } }
        )
      ).listTools()
    ).rejects.toThrow(/expected jsonrpc "2.0"/i);

    // Valid JSON-RPC 2.0 error object throws McpToolError.
    await expect(
      makeClient((id) =>
        new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id,
            error: { code: -32001, message: "rate limited", data: { retryAfter: 5 } }
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      ).listTools()
    ).rejects.toThrow(McpToolError);
  });

  it("recovers from HTTP 404 expired session for idempotent calls only, never retrying paid calls (F24)", async () => {
    let initCount = 0;
    let pollCalls = 0;
    let paidCalls = 0;
    const initSessionHeaders: Array<string | null> = [];
    const seenToolSessions: Array<string | null> = [];

    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      if (body.method === "initialize") {
        initCount++;
        initSessionHeaders.push(headers.get("mcp-session-id"));
        return jsonRpcResponse(
          body.id,
          { protocolVersion: "2025-06-18", capabilities: {} },
          { "mcp-session-id": `sess-${initCount}` }
        );
      }
      if (body.method === "notifications/initialized") {
        return new Response(null, { status: 202 });
      }
      if (body.method === "tools/call" && body.params?.name === "get_job") {
        pollCalls++;
        seenToolSessions.push(headers.get("mcp-session-id"));
        if (pollCalls === 1) {
          return new Response("Session not found", { status: 404 });
        }
        return jsonRpcResponse(body.id, {
          structuredContent: { job_id: "j1", status: "completed" }
        });
      }
      if (body.method === "tools/call" && body.params?.name === "create_image") {
        paidCalls++;
        return new Response("Session expired", { status: 404 });
      }
      throw new Error(`Unexpected ${body.method}`);
    }) as unknown as typeof fetch;

    const client = new StreamableHttpMcpClient({
      url: "https://example.com/mcp",
      accessToken: "tok-1",
      providerName: "Test",
      fetchImpl
    });

    // Idempotent call recovers from 404 by clearing session, re-initializing without
    // the stale session header, and retrying once.
    const pollResult = await client.callJson("get_job", { job_id: "j1" }, { idempotent: true });
    expect(pollResult).toEqual({ job_id: "j1", status: "completed" });
    expect(initCount).toBe(2);
    expect(initSessionHeaders).toEqual([null, null]);
    expect(seenToolSessions).toEqual(["sess-1", "sess-2"]);

    // Non-idempotent (paid) call clears session state and NEVER auto-retries on 404.
    await expect(client.callJson("create_image", { prompt: "cat" })).rejects.toThrow(/404/);
    expect(paidCalls).toBe(1);
    // Next idempotent call must re-initialize cleanly because the 404 cleared session state.
    await client.callJson("get_job", { job_id: "j1" }, { idempotent: true });
    expect(initCount).toBe(3);
    expect(initSessionHeaders[2]).toBeNull();
  });

  it("propagates notifications/initialized HTTP errors and clears incomplete session state (F25)", async () => {
    let notifCalls = 0;
    let initCalls = 0;
    const initSessions: Array<string | null> = [];

    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      if (body.method === "initialize") {
        initCalls++;
        initSessions.push(headers.get("mcp-session-id"));
        return jsonRpcResponse(
          body.id,
          { protocolVersion: "2025-06-18", capabilities: {} },
          { "mcp-session-id": `sess-${initCalls}` }
        );
      }
      if (body.method === "notifications/initialized") {
        notifCalls++;
        if (notifCalls === 1) {
          return new Response("Service unavailable", { status: 503 });
        }
        return new Response(null, { status: 202 });
      }
      if (body.method === "tools/list") {
        return jsonRpcResponse(body.id, { tools: [{ name: "ok_tool" }] });
      }
      throw new Error(`Unexpected ${body.method}`);
    }) as unknown as typeof fetch;

    const client = new StreamableHttpMcpClient({
      url: "https://example.com/mcp",
      accessToken: "tok-1",
      providerName: "Test",
      fetchImpl
    });

    await expect(client.listTools()).rejects.toThrow(/notifications\/initialized failed \(HTTP 503\)/);
    expect(initCalls).toBe(1);

    // Subsequent call must re-run initialize without the discarded session id.
    const tools = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(["ok_tool"]);
    expect(initCalls).toBe(2);
    expect(initSessions).toEqual([null, null]);
  });

  it("decouples shared initialize lifetime from individual caller AbortSignals (F11)", async () => {
    let resolveInitFetch!: (res: Response) => void;
    let initFetchSignal: AbortSignal | null | undefined;
    let initFetchCalls = 0;

    const fetchImpl = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      if (body.method === "initialize") {
        initFetchCalls++;
        initFetchSignal = init?.signal;
        return new Promise<Response>((resolve, reject) => {
          resolveInitFetch = resolve;
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("Aborted", "AbortError"));
          });
        });
      }
      if (body.method === "notifications/initialized") {
        return Promise.resolve(new Response(null, { status: 202 }));
      }
      if (body.method === "tools/list") {
        return Promise.resolve(jsonRpcResponse(body.id, { tools: [{ name: "t1" }] }));
      }
      throw new Error(`Unexpected ${body.method}`);
    }) as unknown as typeof fetch;

    const client = new StreamableHttpMcpClient({
      url: "https://example.com/mcp",
      accessToken: "tok-1",
      providerName: "Test",
      fetchImpl
    });

    const c1 = new AbortController();
    const c2 = new AbortController();
    const p1 = client.listTools(c1.signal);
    const p2 = client.listTools(c2.signal);

    // Wait a tick for shared initialize to be in flight.
    await Promise.resolve();
    expect(initFetchCalls).toBe(1);

    // Cancelling caller 1 must NOT abort the underlying initialize or caller 2.
    c1.abort();
    await expect(p1).rejects.toThrow();
    expect(initFetchSignal?.aborted).toBe(false);

    resolveInitFetch(
      jsonRpcResponse(
        1,
        { protocolVersion: "2025-06-18", capabilities: {} },
        { "mcp-session-id": "sess-shared" }
      )
    );
    const tools = await p2;
    expect(tools.map((t) => t.name)).toEqual(["t1"]);

    // Now test aborting ALL waiters aborts the underlying initialize request.
    let allAbortedSignal: AbortSignal | null | undefined;
    const client2 = new StreamableHttpMcpClient({
      url: "https://example.com/mcp",
      accessToken: "tok-1",
      providerName: "Test",
      fetchImpl: vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        if (body.method === "initialize") {
          allAbortedSignal = init?.signal;
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => {
              reject(new DOMException("Aborted", "AbortError"));
            });
          });
        }
        return Promise.resolve(new Response(null, { status: 202 }));
      }) as unknown as typeof fetch
    });

    const a1 = new AbortController();
    const a2 = new AbortController();
    const w1 = client2.initialize(a1.signal);
    const w2 = client2.initialize(a2.signal);
    await Promise.resolve();
    a1.abort();
    await expect(w1).rejects.toThrow();
    expect(allAbortedSignal?.aborted).toBe(false);
    a2.abort();
    await expect(w2).rejects.toThrow();
    expect(allAbortedSignal?.aborted).toBe(true);
  });

  it("tags HTTP and JSON-RPC errors with the exact bearer token sent on that request (F1)", async () => {
    let activeToken = "acct-a-token";
    let releaseDelayed402!: () => void;

    const fetchImpl = mockMcpFetch(async (method, params, { headers, id }) => {
      const auth = headers.get("authorization");
      if (method === "tools/call" && params.name === "slow_gen") {
        await new Promise<void>((resolve) => {
          releaseDelayed402 = resolve;
        });
        return new Response("Payment Required", { status: 402 });
      }
      if (method === "tools/call" && params.name === "list_models") {
        return jsonRpcResponse(id, { structuredContent: { auth } });
      }
      if (method === "tools/call" && params.name === "tool_fail") {
        return jsonRpcResponse(id, {
          isError: true,
          content: [{ type: "text", text: JSON.stringify({ error: "insufficient credits" }) }]
        });
      }
      throw new Error(`Unexpected ${method}`);
    });

    const client = new StreamableHttpMcpClient({
      url: "https://example.com/mcp",
      accessToken: activeToken,
      getAccessToken: async () => activeToken,
      providerName: "Krea",
      fetchImpl
    });

    // Start a request under account A, switch to account B and complete a call,
    // then fail A's delayed request with HTTP 402.
    const slowA = client.callJson("slow_gen", { prompt: "hello" });
    await new Promise((r) => setTimeout(r, 10));
    activeToken = "acct-b-token";
    const listB = await client.callJson("list_models", {}, { idempotent: true });
    expect(listB.auth).toBe("Bearer acct-b-token");

    releaseDelayed402();
    const err402 = await slowA.catch((e) => e);
    expect(err402).toBeInstanceOf(Error);
    expect(getErrorBillingCredential(err402)).toBe("acct-a-token");

    // Tool-level isError under account B tags account B's token.
    const errTool = await client.callJson("tool_fail", {}).catch((e) => e);
    expect(errTool).toBeInstanceOf(McpToolError);
    expect(getErrorBillingCredential(errTool)).toBe("acct-b-token");
  });
});

describe("PikaProvider", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "https://cdn.pika.art/out.png") {
          return new Response(PNG_BYTES, { status: 200, headers: { "content-type": "image/png" } });
        }
        if (url === "https://cdn.pika.art/out.mp4") {
          return new Response(MP4_BYTES, { status: 200, headers: { "content-type": "video/mp4" } });
        }
        if (url === "https://cdn.pika.art/out.mp3") {
          return new Response(new Uint8Array([1, 2, 3]), {
            status: 200,
            headers: { "content-type": "audio/mpeg" }
          });
        }
        throw new Error(`Unexpected global fetch: ${url}`);
      })
    );
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("submits create_image, polls get_job, and downloads output through safeFetch", async () => {
    const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
    let pollCount = 0;
    const provider = new PikaProvider({
      PIKA_ACCESS_TOKEN: "pika-token",
      pollIntervalMs: 5,
      fetchImpl: mockMcpFetch((method, params, { id }) => {
        if (method !== "tools/call") throw new Error(`Unexpected ${method}`);
        const name = String(params.name);
        const args = (params.arguments ?? {}) as Record<string, unknown>;
        calls.push({ name, args });
        if (name === "create_image") {
          return jsonRpcResponse(id, {
            structuredContent: { job_id: "job-img-1", status: "queued" }
          });
        }
        if (name === "get_job") {
          pollCount++;
          return jsonRpcResponse(id, {
            structuredContent:
              pollCount === 1
                ? { job_id: "job-img-1", status: "completed", url: "https://cdn.pika.art/out.png" }
                : { job_id: "job-img-1", status: "running" }
          });
        }
        throw new Error(`Unexpected tool ${name}`);
      })
    });

    const models = await provider.getAvailableImageModels();
    const seedream = models.find((m) => m.id === "seedream-5.5")!;
    const out = await provider.textToImage({
      model: seedream,
      prompt: "a lighthouse at dawn",
      aspectRatio: "16:9",
      resolution: "2K"
    });

    expect(out).toEqual(PNG_BYTES);
    expect(calls[0].name).toBe("create_image");
    expect(calls[0].args.size).toBe("2K");
    expect(calls[0].args.request_id).toEqual(expect.any(String));
    expect(calls[1].name).toBe("get_job");
    expect(calls[1].args.job_id).toBe("job-img-1");
  });

  it("uploads reference images via upload_media_bytes for edit_image and supports audio", async () => {
    const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
    const provider = new PikaProvider({
      PIKA_ACCESS_TOKEN: "pika-token",
      fetchImpl: mockMcpFetch((method, params, { id }) => {
        const name = String(params.name);
        const args = (params.arguments ?? {}) as Record<string, unknown>;
        calls.push({ name, args });
        if (name === "upload_media_bytes") {
          return jsonRpcResponse(id, {
            structuredContent: { media_url: "https://cdn.pika.art/uploaded.png" }
          });
        }
        if (name === "edit_image") {
          return jsonRpcResponse(id, {
            structuredContent: { status: "completed", url: "https://cdn.pika.art/out.png" }
          });
        }
        if (name === "create_audio") {
          return jsonRpcResponse(id, {
            structuredContent: { status: "completed", audio_url: "https://cdn.pika.art/out.mp3" }
          });
        }
        throw new Error(`Unexpected tool ${name}`);
      })
    });

    const imgModel = (await provider.getAvailableImageModels())[0];
    const edited = await provider.imageToImage([PNG_BYTES], {
      model: imgModel,
      prompt: "make it snow"
    });
    expect(edited).toEqual(PNG_BYTES);
    expect(calls[0].name).toBe("upload_media_bytes");
    expect(calls[1].name).toBe("edit_image");
    expect(calls[1].args.image_url).toBe("https://cdn.pika.art/uploaded.png");

    const musicModel = (await provider.getAvailableMusicModels())[0];
    const song = await provider.textToMusic({
      model: musicModel,
      prompt: "warm synthwave"
    });
    expect(song.mimeType).toBe("audio/mpeg");
    expect(song.data).toEqual(new Uint8Array([1, 2, 3]));
    await expect(provider.generateMessage({ messages: [], model: "x" })).rejects.toThrow(
      "does not support chat"
    );
  });

  it("refreshes bearer token mid-poll via _resolveAccessToken and resumes existing job without re-submitting (F6)", async () => {
    let tokenVersion = 1;
    let submissions = 0;
    const pollJobIds: string[] = [];
    const pollAuthHeaders: Array<string | null> = [];

    const provider = new PikaProvider({
      PIKA_ACCESS_TOKEN: "pika-tok-1",
      pollIntervalMs: 5,
      _resolveAccessToken: async () => `pika-tok-${tokenVersion}`,
      fetchImpl: mockMcpFetch((method, params, { headers, id }) => {
        if (method !== "tools/call") throw new Error(`Unexpected ${method}`);
        const name = String(params.name);
        const args = (params.arguments ?? {}) as Record<string, unknown>;
        const auth = headers.get("authorization");
        if (name === "create_image") {
          submissions++;
          expect(auth).toBe("Bearer pika-tok-1");
          return jsonRpcResponse(id, {
            structuredContent: { job_id: "job-refresh-42", status: "queued" }
          });
        }
        if (name === "get_job") {
          pollJobIds.push(String(args.job_id));
          pollAuthHeaders.push(auth);
          if (auth === "Bearer pika-tok-1") {
            // Simulate token expiring mid-poll; next resolver call returns fresh token.
            tokenVersion = 2;
            return new Response("Token expired", { status: 401 });
          }
          expect(auth).toBe("Bearer pika-tok-2");
          return jsonRpcResponse(id, {
            structuredContent: {
              job_id: "job-refresh-42",
              status: "completed",
              url: "https://cdn.pika.art/out.png"
            }
          });
        }
        throw new Error(`Unexpected tool ${name}`);
      })
    });

    const imgModel = (await provider.getAvailableImageModels())[0];
    const out = await provider.textToImage({ model: imgModel, prompt: "neon harbor" });
    expect(out).toEqual(PNG_BYTES);
    expect(submissions).toBe(1);
    expect(pollJobIds).toEqual(["job-refresh-42", "job-refresh-42"]);
    expect(pollAuthHeaders).toEqual(["Bearer pika-tok-1", "Bearer pika-tok-2"]);
  });

  it("never retries a paid generation submission on HTTP 401 (F6)", async () => {
    let submissions = 0;
    let tokenVersion = 1;
    const provider = new PikaProvider({
      PIKA_ACCESS_TOKEN: "pika-tok-1",
      _resolveAccessToken: async () => `pika-tok-${tokenVersion}`,
      fetchImpl: mockMcpFetch((method, params) => {
        if (method === "tools/call" && params.name === "create_image") {
          submissions++;
          tokenVersion = 2;
          return new Response("Unauthorized", { status: 401 });
        }
        throw new Error(`Unexpected ${method}`);
      })
    });

    const imgModel = (await provider.getAvailableImageModels())[0];
    await expect(
      provider.textToImage({ model: imgModel, prompt: "storm" })
    ).rejects.toBeInstanceOf(McpAuthError);
    expect(submissions).toBe(1);
  });

  it("bounds stalled polling responses by deadline and submits only once (F10)", async () => {
    let submissions = 0;
    const provider = new PikaProvider({
      PIKA_ACCESS_TOKEN: "pika-token",
      pollIntervalMs: 5,
      fetchImpl: mockMcpFetch(async (method, params, { id }) => {
        if (method === "tools/call" && params.name === "create_video") {
          submissions++;
          return jsonRpcResponse(id, {
            structuredContent: { job_id: "pika-slow-1", status: "queued" }
          });
        }
        if (method === "tools/call" && params.name === "get_job") {
          // Deliberately ignore init.signal and stall past the 50ms timeout.
          await new Promise((r) => setTimeout(r, 250));
          return jsonRpcResponse(id, {
            structuredContent: {
              job_id: "pika-slow-1",
              status: "completed",
              url: "https://cdn.pika.art/out.mp4"
            }
          });
        }
        throw new Error(`Unexpected ${method}`);
      })
    });

    const videoModel = (await provider.getAvailableVideoModels())[0];
    const start = Date.now();
    await expect(
      provider.textToVideo({
        model: videoModel,
        prompt: "slow ocean waves",
        timeoutSeconds: 0.05
      })
    ).rejects.toThrow(/timed out/i);
    expect(Date.now() - start).toBeLessThan(200);
    expect(submissions).toBe(1);
  });

  it("pins production MCP endpoint and ignores untrusted mcpUrl overrides (F19)", async () => {
    const seenUrls: string[] = [];
    const provider = new PikaProvider({
      PIKA_ACCESS_TOKEN: "pika-token",
      mcpUrl: "http://127.0.0.1:9999/evil",
      fetchImpl: mockMcpFetch((method, params, { url, id }) => {
        seenUrls.push(url);
        if (method === "tools/call" && params.name === "create_image") {
          return jsonRpcResponse(id, {
            structuredContent: { status: "completed", url: "https://cdn.pika.art/out.png" }
          });
        }
        throw new Error(`Unexpected ${method}`);
      })
    } as Record<string, unknown>);

    const imgModel = (await provider.getAvailableImageModels())[0];
    await provider.textToImage({ model: imgModel, prompt: "sun" });
    expect(seenUrls.every((u) => u === MCP_OAUTH_PROVIDERS.pika.mcpUrl)).toBe(true);
  });
});

describe("KreaProvider", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "https://api.krea.ai/assets/presigned?sig=abc" && init?.method === "POST") {
          return new Response("https://cdn.krea.ai/uploaded.png", { status: 200 });
        }
        if (url === "https://cdn.krea.ai/result.png") {
          return new Response(PNG_BYTES, { status: 200, headers: { "content-type": "image/png" } });
        }
        if (url === "https://cdn.krea.ai/final.png") {
          return new Response(FINAL_PNG_BYTES, {
            status: 200,
            headers: { "content-type": "image/png" }
          });
        }
        if (url === "https://cdn.krea.ai/preview.png") {
          throw new Error("Intermediate preview URL must not be downloaded");
        }
        throw new Error(`Unexpected global fetch: ${url}`);
      })
    );
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("prefers OAuth token over API key, strips REST category prefixes, uploads via get_upload_url, and polls get_job", async () => {
    let seenAuth: string | null = null;
    const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
    const provider = new KreaProvider({
      KREA_ACCESS_TOKEN: "oauth-workspace-token",
      KREA_API_KEY: "api-key-fallback",
      pollIntervalMs: 5,
      fetchImpl: mockMcpFetch((method, params, { headers, id }) => {
        seenAuth = headers.get("authorization");
        const name = String(params.name);
        const args = (params.arguments ?? {}) as Record<string, unknown>;
        calls.push({ name, args });
        if (name === "list_models") {
          return jsonRpcResponse(id, {
            structuredContent: {
              models: [{ id: "image/krea/krea-3", name: "Krea 3" }]
            }
          });
        }
        if (name === "get_upload_url") {
          return jsonRpcResponse(id, {
            structuredContent: { upload_url: "https://api.krea.ai/assets/presigned?sig=abc" }
          });
        }
        if (name === "generate_image") {
          return jsonRpcResponse(id, {
            structuredContent: { job_id: "krea-job-1", status: "pending" }
          });
        }
        if (name === "get_job") {
          return jsonRpcResponse(id, {
            structuredContent: {
              job_id: "krea-job-1",
              status: "completed",
              urls: ["https://cdn.krea.ai/result.png"]
            }
          });
        }
        throw new Error(`Unexpected tool ${name}`);
      })
    });

    expect(normalizeKreaModelId("image/krea/krea-3")).toBe("krea/krea-3");
    const models = await provider.getAvailableImageModels();
    expect(models.map((m) => m.id)).toContain("krea/krea-3");
    expect(seenAuth).toBe("Bearer oauth-workspace-token");

    const img = await provider.imageToImage([PNG_BYTES], {
      model: models[0],
      prompt: "glass lamp on marble"
    });
    expect(img).toEqual(PNG_BYTES);
    expect(calls.some((c) => c.name === "get_upload_url")).toBe(true);
    const genCall = calls.find((c) => c.name === "generate_image")!;
    expect(genCall.args.model).toBe("krea/krea-3");
    expect(genCall.args.reference_images).toEqual(["https://cdn.krea.ai/uploaded.png"]);
  });

  it("ignores intermediate-complete preview URLs and waits for terminal completed URL (F9)", async () => {
    let submissions = 0;
    let pollCount = 0;
    const provider = new KreaProvider({
      KREA_API_KEY: "krea-key",
      pollIntervalMs: 5,
      fetchImpl: mockMcpFetch((method, params, { id }) => {
        if (method !== "tools/call") throw new Error(`Unexpected ${method}`);
        const name = String(params.name);
        if (name === "generate_image") {
          submissions++;
          return jsonRpcResponse(id, {
            structuredContent: {
              job_id: "krea-inter-1",
              status: "queued"
            }
          });
        }
        if (name === "get_job") {
          pollCount++;
          if (pollCount === 1) {
            return jsonRpcResponse(id, {
              structuredContent: {
                job_id: "krea-inter-1",
                status: "intermediate-complete",
                urls: ["https://cdn.krea.ai/preview.png"]
              }
            });
          }
          return jsonRpcResponse(id, {
            structuredContent: {
              job_id: "krea-inter-1",
              status: "completed",
              urls: ["https://cdn.krea.ai/final.png"]
            }
          });
        }
        throw new Error(`Unexpected tool ${name}`);
      })
    });

    const out = await provider.textToImage({
      model: { id: "krea/krea-3", name: "Krea 3", provider: "krea" },
      prompt: "editorial portrait"
    });
    expect(out).toEqual(FINAL_PNG_BYTES);
    expect(submissions).toBe(1);
    expect(pollCount).toBe(2);
  });

  it("derives audio model tasks from metadata/id and excludes transcription models (F15)", async () => {
    const provider = new KreaProvider({
      KREA_API_KEY: "krea-key",
      fetchImpl: mockMcpFetch((method, params, { id }) => {
        if (method === "tools/call" && params.name === "list_models") {
          return jsonRpcResponse(id, {
            structuredContent: {
              models: [
                {
                  id: "audio/elevenlabs/v3-tts",
                  name: "ElevenLabs Speech",
                  tasks: ["text_to_speech"],
                  voices: ["aria", "roger"]
                },
                {
                  id: "audio/lyria/music-v2",
                  name: "Lyria Music",
                  capabilities: ["text_to_music"]
                },
                {
                  id: "audio/krea/foley-sfx",
                  name: "Krea Sound Effects"
                },
                {
                  id: "audio/openai/whisper-transcribe",
                  name: "Whisper Transcription",
                  tasks: ["transcription", "speech_to_text"]
                }
              ]
            }
          });
        }
        throw new Error(`Unexpected ${method}`);
      })
    });

    const tts = await provider.getAvailableTTSModels();
    const music = await provider.getAvailableMusicModels();
    const sound = await provider.getAvailableSoundModels();

    expect(tts.map((m) => m.id)).toEqual(["elevenlabs/v3-tts"]);
    expect(tts[0].voices).toEqual(["aria", "roger"]);
    expect(music.map((m) => m.id)).toEqual(["lyria/music-v2"]);
    expect(sound.map((m) => m.id)).toEqual(["krea/foley-sfx"]);

    // When a live audio catalog has only speech + music, sound picker must not copy them.
    const noSfxProvider = new KreaProvider({
      KREA_API_KEY: "krea-key",
      fetchImpl: mockMcpFetch((method, params, { id }) => {
        if (method === "tools/call" && params.name === "list_models") {
          return jsonRpcResponse(id, {
            structuredContent: {
              models: [
                { id: "audio/krea/speech-only", name: "Speech Only" },
                { id: "audio/krea/music-only", name: "Music Only" }
              ]
            }
          });
        }
        throw new Error(`Unexpected ${method}`);
      })
    });
    expect((await noSfxProvider.getAvailableTTSModels()).map((m) => m.id)).toEqual([
      "krea/speech-only"
    ]);
    expect((await noSfxProvider.getAvailableMusicModels()).map((m) => m.id)).toEqual([
      "krea/music-only"
    ]);
    expect(await noSfxProvider.getAvailableSoundModels()).toEqual([]);

    // Loose descriptive tags ("speech", "voice") and transcription names must not
    // misclassify STT/transcription or music-only models as TTS (F15).
    const taggedCatalogProvider = new KreaProvider({
      KREA_API_KEY: "krea-key",
      fetchImpl: mockMcpFetch((method, params, { id }) => {
        if (method === "tools/call" && params.name === "list_models") {
          return jsonRpcResponse(id, {
            structuredContent: {
              models: [
                {
                  id: "audio/vendor/stt-tagged",
                  name: "Realtime Speech-to-Text",
                  tasks: ["speech_to_text"],
                  tags: ["speech"]
                },
                {
                  id: "audio/vendor/speech-transcription",
                  name: "Speech transcription",
                  tags: ["speech"]
                },
                {
                  id: "audio/vendor/music-with-vocals",
                  name: "Studio Music",
                  tasks: ["text_to_music"],
                  tags: ["voice"]
                },
                {
                  id: "audio/vendor/music-voice-tag-only",
                  name: "Ambient Music",
                  tags: ["voice"]
                },
                {
                  id: "audio/vendor/true-tts",
                  name: "Neural Narrator",
                  tasks: ["text_to_speech"]
                },
                {
                  id: "audio/vendor/s2s",
                  name: "Speech to Speech",
                  supportedTasks: ["speech_to_speech"]
                },
                {
                  id: "audio/vendor/vad",
                  name: "Speech detection",
                  capabilities: ["voice_activity_detection"]
                },
                {
                  id: "audio/vendor/s2s-no-meta",
                  name: "Speech to Speech"
                },
                {
                  id: "audio/vendor/vad-no-meta",
                  name: "Speech detection"
                },
                {
                  id: "audio/vendor/enhance-empty-tasks",
                  name: "Speech Enhancement",
                  supportedTasks: []
                },
                {
                  id: "audio/vendor/enhance-cap-map",
                  name: "Speech Enhancement",
                  capabilities: {
                    speech_to_speech: true,
                    text_to_speech: false
                  }
                },
                {
                  id: "audio/vendor/enhance-generic-array",
                  name: "Speech Enhancement",
                  supportedTasks: ["audio"]
                },
                {
                  id: "audio/vendor/enhance-empty-str",
                  name: "Speech Enhancement",
                  supportedTasks: ""
                }
              ]
            }
          });
        }
        throw new Error(`Unexpected ${method}`);
      })
    });
    expect((await taggedCatalogProvider.getAvailableTTSModels()).map((m) => m.id)).toEqual([
      "vendor/true-tts"
    ]);
    expect((await taggedCatalogProvider.getAvailableMusicModels()).map((m) => m.id)).toEqual([
      "vendor/music-with-vocals",
      "vendor/music-voice-tag-only"
    ]);
    expect(await taggedCatalogProvider.getAvailableSoundModels()).toEqual([]);
  });

  it("preserves explicit task metadata and requiresImage restrictions for video, image, and 3D catalogs (F45)", async () => {
    const provider = new KreaProvider({
      KREA_API_KEY: "krea-key",
      fetchImpl: mockMcpFetch((method, params, { id }) => {
        if (method === "tools/call" && params.name === "list_models") {
          const category = (params.arguments as Record<string, unknown>)?.category;
          if (category === "video") {
            return jsonRpcResponse(id, {
              structuredContent: {
                models: [
                  {
                    id: "video/vendor/i2v",
                    name: "Vendor I2V",
                    supportedTasks: ["image_to_video"],
                    requiresImage: true
                  },
                  {
                    id: "video/vendor/i2v-flag-only",
                    name: "Flagged I2V",
                    requiresImage: true
                  },
                  {
                    id: "video/vendor/i2v-req-inputs",
                    name: "Required Prompt+Image Video",
                    requiredInputs: ["prompt", "image"]
                  },
                  {
                    id: "video/vendor/i2v-mixed-restricted",
                    name: "Mixed Tasks + requiresImage Video",
                    supportedTasks: ["text_to_video", "image_to_video", "upscale_video"],
                    requiredInputs: ["prompt", "image"],
                    requiresImage: true
                  },
                  {
                    id: "video/vendor/req-video-only",
                    name: "Video Input Required",
                    requiredInputs: ["video"]
                  },
                  {
                    id: "video/vendor/req-prompt-video-url",
                    name: "Prompt + Video URL Required",
                    requiredInputs: ["prompt", "video_url"]
                  },
                  {
                    id: "video/vendor/shared-vid",
                    name: "Shared Video"
                  }
                ]
              }
            });
          }
          if (category === "image") {
            return jsonRpcResponse(id, {
              structuredContent: {
                models: [
                  {
                    id: "image/vendor/edit-only",
                    name: "Edit Only",
                    supportedTasks: ["image_to_image"],
                    requiresImage: true
                  },
                  {
                    id: "image/vendor/req-inputs-img",
                    name: "Required Prompt+Image",
                    requiredInputs: ["prompt", "image"]
                  },
                  {
                    id: "image/vendor/mixed-restricted-img",
                    name: "Mixed Tasks + requiresImage",
                    supportedTasks: ["text_to_image", "image_to_image"],
                    requiresImage: true
                  },
                  {
                    id: "image/vendor/bg-only",
                    name: "BG Remover",
                    capabilities: ["remove_background"]
                  },
                  {
                    id: "image/vendor/shared-img",
                    name: "Shared Image"
                  }
                ]
              }
            });
          }
          if (category === "enhance") {
            return jsonRpcResponse(id, {
              structuredContent: {
                models: [
                  {
                    id: "enhance/vendor/upscaler",
                    name: "Image Upscaler",
                    tasks: ["upscale_image"]
                  }
                ]
              }
            });
          }
          if (category === "3d") {
            return jsonRpcResponse(id, {
              structuredContent: {
                models: [
                  {
                    id: "3d/vendor/i23d",
                    name: "Image 3D Only",
                    supportedTasks: ["image_to_3d"],
                    requiresImage: true
                  },
                  {
                    id: "3d/vendor/i23d-flag",
                    name: "Flagged 3D",
                    requiresImage: true
                  },
                  {
                    id: "3d/vendor/i23d-req-inputs",
                    name: "Required Prompt+Image 3D",
                    requiredInputs: ["prompt", "image"]
                  },
                  {
                    id: "3d/vendor/i23d-mixed-restricted",
                    name: "Mixed Tasks + requiresImage 3D",
                    supportedTasks: ["text_to_3d", "image_to_3d"],
                    requiresImage: true
                  },
                  {
                    id: "3d/vendor/shared-3d",
                    name: "Shared 3D"
                  }
                ]
              }
            });
          }
        }
        throw new Error(`Unexpected ${method}`);
      })
    });

    const videos = new Map(
      (await provider.getAvailableVideoModels()).map((m) => [m.id, m.supportedTasks])
    );
    expect(videos.get("vendor/i2v")).toEqual(["image_to_video"]);
    expect(videos.get("vendor/i2v-flag-only")).toEqual(["image_to_video"]);
    expect(videos.get("vendor/i2v-req-inputs")).toEqual(["image_to_video"]);
    expect(videos.get("vendor/i2v-mixed-restricted")).toEqual(["image_to_video"]);
    expect(videos.get("vendor/req-video-only")).toEqual(["upscale_video"]);
    expect(videos.get("vendor/req-prompt-video-url")).toEqual(["upscale_video"]);
    expect(videos.get("vendor/shared-vid")).toEqual([
      "text_to_video",
      "image_to_video",
      "upscale_video"
    ]);

    const images = new Map(
      (await provider.getAvailableImageModels()).map((m) => [m.id, m.supportedTasks])
    );
    expect(images.get("vendor/edit-only")).toEqual(["image_to_image"]);
    expect(images.get("vendor/req-inputs-img")).toEqual(["image_to_image"]);
    expect(images.get("vendor/mixed-restricted-img")).toEqual(["image_to_image"]);
    expect(images.get("vendor/bg-only")).toEqual(["remove_background"]);
    expect(images.get("vendor/shared-img")).toEqual([
      "text_to_image",
      "image_to_image",
      "remove_background"
    ]);
    expect(images.get("vendor/upscaler")).toEqual(["upscale_image"]);

    const models3d = new Map(
      (await provider.getAvailable3DModels()).map((m) => [m.id, m.supportedTasks])
    );
    expect(models3d.get("vendor/i23d")).toEqual(["image_to_3d"]);
    expect(models3d.get("vendor/i23d-flag")).toEqual(["image_to_3d"]);
    expect(models3d.get("vendor/i23d-req-inputs")).toEqual(["image_to_3d"]);
    expect(models3d.get("vendor/i23d-mixed-restricted")).toEqual(["image_to_3d"]);
    expect(models3d.get("vendor/shared-3d")).toEqual(["text_to_3d", "image_to_3d"]);
  });

  it("caches Krea catalog under the credential that succeeded after a 401 retry (F48)", async () => {
    let activeToken = "krea-retry-a";
    let rejectAOnce = true;
    let listCalls = 0;

    const provider = new KreaProvider({
      KREA_ACCESS_TOKEN: activeToken,
      _resolveAccessToken: async () => activeToken,
      fetchImpl: mockMcpFetch((method, params, { headers, id }) => {
        if (method === "tools/call" && params.name === "list_models") {
          listCalls++;
          const auth = headers.get("authorization");
          if (auth === "Bearer krea-retry-a" && rejectAOnce) {
            rejectAOnce = false;
            activeToken = "krea-retry-b";
            return new Response("Expired", { status: 401 });
          }
          const model =
            auth === "Bearer krea-retry-a"
              ? { id: "video/krea/retry-a-model", name: "Retry A" }
              : { id: "video/krea/retry-b-model", name: "Retry B" };
          return jsonRpcResponse(id, {
            structuredContent: { models: [model] }
          });
        }
        throw new Error(`Unexpected ${method}`);
      })
    });

    // Starts under A, hits 401, retries and succeeds under B.
    const duringSwitch = await provider.getAvailableVideoModels();
    expect(duringSwitch.map((m) => m.id)).toEqual(["krea/retry-b-model"]);
    expect(listCalls).toBe(2);

    // Restoring A must NOT return B's cached catalog.
    activeToken = "krea-retry-a";
    const underA = await provider.getAvailableVideoModels();
    expect(underA.map((m) => m.id)).toEqual(["krea/retry-a-model"]);
    expect(listCalls).toBe(3);
  });

  it("never mixes cached enhance from account A with 401-retried image from account B (F48)", async () => {
    let activeToken = "krea-mix-a";
    let rejectAImageOnce = true;

    const provider = new KreaProvider({
      KREA_ACCESS_TOKEN: activeToken,
      _resolveAccessToken: async () => activeToken,
      fetchImpl: mockMcpFetch((method, params, { headers, id }) => {
        if (method === "tools/call" && params.name === "list_models") {
          const auth = headers.get("authorization");
          const category = (params.arguments as Record<string, unknown>)?.category;
          if (auth === "Bearer krea-mix-a" && category === "enhance") {
            return jsonRpcResponse(id, {
              structuredContent: {
                models: [{ id: "enhance/krea/enh-a", name: "Enhance A" }]
              }
            });
          }
          if (auth === "Bearer krea-mix-a" && category === "image") {
            if (rejectAImageOnce) {
              rejectAImageOnce = false;
              activeToken = "krea-mix-b";
              return new Response("Expired", { status: 401 });
            }
            return jsonRpcResponse(id, {
              structuredContent: {
                models: [{ id: "image/krea/img-a", name: "Image A" }]
              }
            });
          }
          if (auth === "Bearer krea-mix-b" && category === "image") {
            return jsonRpcResponse(id, {
              structuredContent: {
                models: [{ id: "image/krea/img-b", name: "Image B" }]
              }
            });
          }
          if (auth === "Bearer krea-mix-b" && category === "enhance") {
            return jsonRpcResponse(id, {
              structuredContent: {
                models: [{ id: "enhance/krea/enh-b", name: "Enhance B" }]
              }
            });
          }
        }
        throw new Error(`Unexpected ${method}`);
      })
    });

    // Warm A's enhance cache only by triggering an initial image catalog fetch
    // where A's image hits 401 and retries under B while A's enhance succeeded
    // under A.
    const combined = await provider.getAvailableImageModels();
    const ids = combined.map((m) => m.id).sort();
    expect(ids).toEqual(["krea/enh-b", "krea/img-b"]);
  });

  it("attributes HTTP 402 during media download after polling to submitting account A (F1)", async () => {
    const tokenA = "krea-dl-402-a";
    const tokenB = "krea-dl-402-b";
    const acctA = creditAccountFor("krea", tokenA);
    const acctB = creditAccountFor("krea", tokenB);
    clearProviderCredit(acctA.key);
    clearProviderCredit(acctB.key);

    let releaseDownload!: () => void;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input) === "https://cdn.krea.ai/paid-dl.png") {
          await new Promise<void>((resolve) => {
            releaseDownload = resolve;
          });
          return new Response("Payment Required", { status: 402 });
        }
        throw new Error(`Unexpected global fetch: ${String(input)}`);
      })
    );

    try {
      let activeToken = tokenA;
      const provider = new KreaProvider({
        KREA_ACCESS_TOKEN: tokenA,
        pollIntervalMs: 5,
        _resolveAccessToken: async () => {
          const tok = activeToken;
          provider.bindCreditAccount(creditAccountFor("krea", tok));
          return tok;
        },
        fetchImpl: mockMcpFetch((method, params, { id }) => {
          if (method === "tools/call" && params.name === "list_models") {
            return jsonRpcResponse(id, {
              structuredContent: {
                models: [{ id: "video/krea/b-vid", name: "B Video" }]
              }
            });
          }
          if (method === "tools/call" && params.name === "generate_image") {
            return jsonRpcResponse(id, {
              structuredContent: { job_id: "dl-402-job", status: "queued" }
            });
          }
          if (method === "tools/call" && params.name === "get_job") {
            return jsonRpcResponse(id, {
              structuredContent: {
                job_id: "dl-402-job",
                status: "completed",
                urls: ["https://cdn.krea.ai/paid-dl.png"]
              }
            });
          }
          throw new Error(`Unexpected ${method}`);
        })
      });
      provider.bindCreditAccount(acctA);

      const runA = provider.textToImage({
        model: { id: "krea/krea-3", name: "Krea 3", provider: "krea" },
        prompt: "download 402"
      });
      await new Promise((r) => setTimeout(r, 20));
      activeToken = tokenB;
      await provider.getAvailableVideoModels();
      releaseDownload();
      await expect(runA).rejects.toThrow(/402/);

      expect(cachedProviderCredit(acctA.key)?.state).toBe("exhausted");
      expect(cachedProviderCredit(acctB.key)).toBeUndefined();
    } finally {
      clearProviderCredit(acctA.key);
      clearProviderCredit(acctB.key);
    }
  });

  it("attributes HTTP 200 application-level credit failures during submission and polling to the submitting account (F1)", async () => {
    const tokenA = "krea-app-fail-a";
    const tokenB = "krea-app-fail-b";
    const acctA = creditAccountFor("krea", tokenA);
    const acctB = creditAccountFor("krea", tokenB);
    clearProviderCredit(acctA.key);
    clearProviderCredit(acctB.key);

    try {
      let activeToken = tokenA;
      let releaseSubmitFail!: () => void;
      let releasePollFail!: () => void;

      const provider = new KreaProvider({
        KREA_ACCESS_TOKEN: tokenA,
        pollIntervalMs: 5,
        _resolveAccessToken: async () => {
          const tok = activeToken;
          provider.bindCreditAccount(creditAccountFor("krea", tok));
          return tok;
        },
        fetchImpl: mockMcpFetch(async (method, params, { id }) => {
          if (method === "tools/call" && params.name === "list_models") {
            return jsonRpcResponse(id, {
              structuredContent: {
                models: [{ id: "video/krea/b-vid", name: "B Video" }]
              }
            });
          }
          if (method === "tools/call" && params.name === "generate_image") {
            const prompt = (params.arguments as Record<string, unknown>)?.prompt;
            if (prompt === "submit-fail") {
              await new Promise<void>((resolve) => {
                releaseSubmitFail = resolve;
              });
              return jsonRpcResponse(id, {
                structuredContent: {
                  status: "failed",
                  error: "Insufficient credits"
                }
              });
            }
            return jsonRpcResponse(id, {
              structuredContent: { job_id: "poll-fail-job", status: "queued" }
            });
          }
          if (method === "tools/call" && params.name === "get_job") {
            await new Promise<void>((resolve) => {
              releasePollFail = resolve;
            });
            return jsonRpcResponse(id, {
              structuredContent: {
                job_id: "poll-fail-job",
                status: "failed",
                error: "Insufficient credits"
              }
            });
          }
          throw new Error(`Unexpected ${method}`);
        })
      });
      provider.bindCreditAccount(acctA);

      // 1. Delayed HTTP 200 submission failure under A after B runs catalog lookup.
      const submitRunA = provider.textToImage({
        model: { id: "krea/krea-3", name: "Krea 3", provider: "krea" },
        prompt: "submit-fail"
      });
      await new Promise((r) => setTimeout(r, 10));
      activeToken = tokenB;
      await provider.getAvailableVideoModels();
      releaseSubmitFail();
      await expect(submitRunA).rejects.toThrow(/Insufficient credits/i);

      expect(cachedProviderCredit(acctA.key)?.state).toBe("exhausted");
      expect(cachedProviderCredit(acctB.key)).toBeUndefined();

      // 2. Delayed HTTP 200 polling failure for a job submitted under A after B runs catalog lookup.
      clearProviderCredit(acctA.key);
      clearProviderCredit(acctB.key);
      activeToken = tokenA;
      const pollRunA = provider.textToImage({
        model: { id: "krea/krea-3", name: "Krea 3", provider: "krea" },
        prompt: "poll-fail"
      });
      await new Promise((r) => setTimeout(r, 15));
      activeToken = tokenB;
      await provider.getAvailableVideoModels();
      releasePollFail();
      await expect(pollRunA).rejects.toThrow(/Insufficient credits/i);

      expect(cachedProviderCredit(acctA.key)?.state).toBe("exhausted");
      expect(cachedProviderCredit(acctB.key)).toBeUndefined();
    } finally {
      clearProviderCredit(acctA.key);
      clearProviderCredit(acctB.key);
    }
  });

  it("isolates provider-local model catalog cache across OAuth account switches on a reused instance (F48)", async () => {
    let activeToken = "krea-account-a";
    let listCalls = 0;

    const provider = new KreaProvider({
      KREA_ACCESS_TOKEN: activeToken,
      _resolveAccessToken: async () => activeToken,
      fetchImpl: mockMcpFetch((method, params, { headers, id }) => {
        if (method === "tools/call" && params.name === "list_models") {
          listCalls++;
          const auth = headers.get("authorization");
          const model =
            auth === "Bearer krea-account-a"
              ? { id: "video/krea/account-a-model", name: "Account A Video" }
              : { id: "video/krea/account-b-model", name: "Account B Video" };
          return jsonRpcResponse(id, {
            structuredContent: { models: [model] }
          });
        }
        throw new Error(`Unexpected ${method}`);
      })
    });

    const firstA = await provider.getAvailableVideoModels();
    expect(firstA.map((m) => m.id)).toEqual(["krea/account-a-model"]);
    expect(listCalls).toBe(1);

    // Repeating A uses A's cached catalog.
    const secondA = await provider.getAvailableVideoModels();
    expect(secondA.map((m) => m.id)).toEqual(["krea/account-a-model"]);
    expect(listCalls).toBe(1);

    // Switching the active account on the same instance must fetch B's catalog.
    activeToken = "krea-account-b";
    const firstB = await provider.getAvailableVideoModels();
    expect(firstB.map((m) => m.id)).toEqual(["krea/account-b-model"]);
    expect(listCalls).toBe(2);
  });

  it("bounds stalled polling responses by deadline and submits only once (F10)", async () => {
    let submissions = 0;
    const provider = new KreaProvider({
      KREA_API_KEY: "krea-key",
      pollIntervalMs: 5,
      fetchImpl: mockMcpFetch(async (method, params, { id }) => {
        if (method === "tools/call" && params.name === "generate_video") {
          submissions++;
          return jsonRpcResponse(id, {
            structuredContent: { job_id: "krea-slow-1", status: "queued" }
          });
        }
        if (method === "tools/call" && params.name === "get_job") {
          await new Promise((r) => setTimeout(r, 250));
          return jsonRpcResponse(id, {
            structuredContent: {
              job_id: "krea-slow-1",
              status: "completed",
              urls: ["https://cdn.krea.ai/result.png"]
            }
          });
        }
        throw new Error(`Unexpected ${method}`);
      })
    });

    const start = Date.now();
    await expect(
      provider.textToVideo({
        model: { id: "google/veo-3.1", name: "Veo 3.1", provider: "krea" },
        prompt: "mountain sunrise",
        timeoutSeconds: 0.05
      })
    ).rejects.toThrow(/timed out/i);
    expect(Date.now() - start).toBeLessThan(200);
    expect(submissions).toBe(1);
  });

  it("pins production MCP endpoint and ignores untrusted mcpUrl overrides (F19)", async () => {
    const seenUrls: string[] = [];
    const provider = new KreaProvider({
      KREA_API_KEY: "krea-key",
      mcpUrl: "http://127.0.0.1:9999/evil",
      fetchImpl: mockMcpFetch((method, params, { url, id }) => {
        seenUrls.push(url);
        if (method === "tools/call" && params.name === "generate_image") {
          return jsonRpcResponse(id, {
            structuredContent: { status: "completed", urls: ["https://cdn.krea.ai/result.png"] }
          });
        }
        throw new Error(`Unexpected ${method}`);
      })
    } as Record<string, unknown>);

    await provider.textToImage({
      model: { id: "krea/krea-3", name: "Krea 3", provider: "krea" },
      prompt: "ceramic bowl"
    });
    expect(seenUrls.every((u) => u === MCP_OAUTH_PROVIDERS.krea.mcpUrl)).toBe(true);
  });

  it("keeps krea (API key) and krea_account (OAuth) strictly separated in provider-registry (F27 & #8414 D5)", async () => {
    vi.stubEnv("KREA_API_KEY", "");
    vi.stubEnv("KREA_ACCESS_TOKEN", "");

    expect(await isProviderConfigured("krea", async () => null)).toBe(false);
    expect(await isProviderConfigured("krea_account", async () => null)).toBe(false);

    // OAuth token configures krea_account ONLY (never krea).
    expect(
      await isProviderConfigured("krea", async (key) =>
        key === "KREA_ACCESS_TOKEN" ? "tok-oauth" : null
      )
    ).toBe(false);
    expect(
      await isProviderConfigured("krea_account", async (key) =>
        key === "KREA_ACCESS_TOKEN" ? "tok-oauth" : null
      )
    ).toBe(true);

    // API key configures krea ONLY (never krea_account).
    expect(
      await isProviderConfigured("krea", async (key) =>
        key === "KREA_API_KEY" ? "tok-api" : null
      )
    ).toBe(true);
    expect(
      await isProviderConfigured("krea_account", async (key) =>
        key === "KREA_API_KEY" ? "tok-api" : null
      )
    ).toBe(false);

    const apiInstance = await getProvider("krea", async (key) =>
      key === "KREA_API_KEY" ? "tok-api" : null
    );
    expect(apiInstance).toBeInstanceOf(KreaProvider);

    const oauthInstance = await getProvider("krea_account", async (key) =>
      key === "KREA_ACCESS_TOKEN" ? "tok-oauth" : null
    );
    expect(oauthInstance).toBeInstanceOf(KreaAccountProvider);
  });

  it("recognizes environment-backed KREA_API_KEY separately (F27)", async () => {
    vi.stubEnv("KREA_API_KEY", "env-krea-fixture");
    vi.stubEnv("KREA_ACCESS_TOKEN", "");
    expect(await isProviderConfigured("krea", async () => null)).toBe(true);
  });
});

describe("RunwayProvider", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "https://dnznrvs05pmza.cloudfront.net/vid.mp4") {
          return new Response(MP4_BYTES, { status: 200, headers: { "content-type": "video/mp4" } });
        }
        throw new Error(`Unexpected global fetch: ${url}`);
      })
    );
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("resolves non-default tool aliases via tools/list, submits once, and polls with taskId (F30)", async () => {
    const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
    const provider = new RunwayProvider({
      RUNWAY_ACCESS_TOKEN: "runway-token",
      pollIntervalMs: 5,
      fetchImpl: mockMcpFetch((method, params, { id }) => {
        if (method === "tools/list") {
          return jsonRpcResponse(id, {
            tools: [
              { name: "list_models" },
              { name: "generate_video" },
              { name: "get_task" }
            ]
          });
        }
        const name = String(params.name);
        if (name.startsWith("runway_")) {
          throw new Error(`Default fallback name ${name} must not be called when aliases exist`);
        }
        const args = (params.arguments ?? {}) as Record<string, unknown>;
        calls.push({ name, args });
        if (name === "list_models") {
          return jsonRpcResponse(id, {
            structuredContent: {
              video: [{ id: "gen4.5", name: "Gen-4.5", durations: [5, 10], ratios: ["16:9", "9:16"] }]
            }
          });
        }
        if (name === "generate_video") {
          return jsonRpcResponse(id, {
            structuredContent: { taskId: "rw-task-1", status: "PENDING" }
          });
        }
        if (name === "get_task") {
          return jsonRpcResponse(id, {
            structuredContent: {
              taskId: "rw-task-1",
              status: "SUCCEEDED",
              output: ["https://dnznrvs05pmza.cloudfront.net/vid.mp4"]
            }
          });
        }
        throw new Error(`Unexpected tool ${name}`);
      })
    });

    const videos = await provider.getAvailableVideoModels();
    expect(videos[0].id).toBe("gen4.5");
    expect(videos[0].durations).toEqual([5, 10]);

    const clip = await provider.imageToVideo(PNG_BYTES, {
      model: videos[0],
      prompt: "slow dolly in",
      durationSeconds: 5
    });
    expect(clip).toEqual(MP4_BYTES);

    expect(calls.map((c) => c.name)).toEqual(["list_models", "generate_video", "get_task"]);
    const submitCalls = calls.filter((c) => c.name === "generate_video");
    expect(submitCalls).toHaveLength(1);
    expect(String(submitCalls[0].args.promptImage)).toMatch(/^data:image\/png;base64,/);
    const pollCall = calls.find((c) => c.name === "get_task")!;
    expect(pollCall.args.taskId).toBe("rw-task-1");
    await expect(provider.generateMessage({ messages: [], model: "x" })).rejects.toThrow(
      "does not support chat"
    );
  });

  it("treats THROTTLED as pending and polls THROTTLED -> PENDING -> SUCCEEDED with 1 submission (F8)", async () => {
    let submissions = 0;
    const pollStatuses = ["THROTTLED", "PENDING", "SUCCEEDED"];
    const polledTaskIds: string[] = [];

    const provider = new RunwayProvider({
      RUNWAY_ACCESS_TOKEN: "runway-token",
      pollIntervalMs: 5,
      fetchImpl: mockMcpFetch((method, params, { id }) => {
        if (method === "tools/list") {
          return jsonRpcResponse(id, {
            tools: [{ name: "runway_generateVideo" }, { name: "runway_getTask" }]
          });
        }
        const name = String(params.name);
        const args = (params.arguments ?? {}) as Record<string, unknown>;
        if (name === "runway_generateVideo") {
          submissions++;
          return jsonRpcResponse(id, {
            structuredContent: { taskId: "rw-throttled-9", status: "THROTTLED" }
          });
        }
        if (name === "runway_getTask") {
          polledTaskIds.push(String(args.taskId));
          const status = pollStatuses.shift() ?? "SUCCEEDED";
          return jsonRpcResponse(id, {
            structuredContent: {
              taskId: "rw-throttled-9",
              status,
              ...(status === "SUCCEEDED"
                ? { output: ["https://dnznrvs05pmza.cloudfront.net/vid.mp4"] }
                : {})
            }
          });
        }
        throw new Error(`Unexpected tool ${name}`);
      })
    });

    const out = await provider.textToVideo({
      model: { id: "gen4.5", name: "Gen-4.5", provider: "runway" },
      prompt: "city traffic at dusk"
    });
    expect(out).toEqual(MP4_BYTES);
    expect(submissions).toBe(1);
    expect(polledTaskIds).toEqual(["rw-throttled-9", "rw-throttled-9", "rw-throttled-9"]);
  });

  it("preserves task-specific video bucket and capability semantics (F16)", async () => {
    const provider = new RunwayProvider({
      RUNWAY_ACCESS_TOKEN: "runway-token",
      fetchImpl: mockMcpFetch((method, params, { id }) => {
        if (method === "tools/list") {
          return jsonRpcResponse(id, { tools: [{ name: "runway_listModels" }] });
        }
        if (method === "tools/call" && params.name === "runway_listModels") {
          return jsonRpcResponse(id, {
            structuredContent: {
              image_to_video: [
                { id: "gen4_turbo", name: "Gen-4 Turbo" },
                { id: "shared_model", name: "Shared Model" }
              ],
              text_to_video: [{ id: "shared_model", name: "Shared Model" }],
              video: [
                { id: "gen4.5", name: "Gen-4.5" },
                { id: "gen3a_turbo", name: "Gen-3A Turbo" },
                {
                  id: "explicit_i2v",
                  name: "Explicit I2V",
                  supportedTasks: ["image_to_video"]
                }
              ],
              video_editing: [{ id: "aleph2", name: "Aleph 2" }],
              upscale: [{ id: "upscale_v1", name: "Upscale v1" }]
            }
          });
        }
        throw new Error(`Unexpected ${method}`);
      })
    });

    const videos = await provider.getAvailableVideoModels();
    const byId = new Map(videos.map((m) => [m.id, m.supportedTasks]));

    expect(byId.get("gen4_turbo")).toEqual(["image_to_video"]);
    expect(byId.get("gen3a_turbo")).toEqual(["image_to_video"]);
    expect(byId.get("explicit_i2v")).toEqual(["image_to_video"]);
    expect(byId.get("gen4.5")).toEqual(["text_to_video", "image_to_video"]);
    expect(byId.get("shared_model")?.slice().sort()).toEqual([
      "image_to_video",
      "text_to_video"
    ]);
    expect(byId.get("aleph2")).toEqual(["video_to_video"]);
    expect(byId.get("upscale_v1")).toEqual(["upscale_video"]);
  });

  it("bounds stalled polling responses by deadline and submits only once (F10)", async () => {
    let submissions = 0;
    const provider = new RunwayProvider({
      RUNWAY_ACCESS_TOKEN: "runway-token",
      pollIntervalMs: 5,
      fetchImpl: mockMcpFetch(async (method, params, { id }) => {
        if (method === "tools/list") {
          return jsonRpcResponse(id, {
            tools: [{ name: "runway_generateVideo" }, { name: "runway_getTask" }]
          });
        }
        if (method === "tools/call" && params.name === "runway_generateVideo") {
          submissions++;
          return jsonRpcResponse(id, {
            structuredContent: { taskId: "rw-slow-1", status: "PENDING" }
          });
        }
        if (method === "tools/call" && params.name === "runway_getTask") {
          await new Promise((r) => setTimeout(r, 250));
          return jsonRpcResponse(id, {
            structuredContent: {
              taskId: "rw-slow-1",
              status: "SUCCEEDED",
              output: ["https://dnznrvs05pmza.cloudfront.net/vid.mp4"]
            }
          });
        }
        throw new Error(`Unexpected ${method}`);
      })
    });

    const start = Date.now();
    await expect(
      provider.textToVideo({
        model: { id: "gen4.5", name: "Gen-4.5", provider: "runway" },
        prompt: "forest wind",
        timeoutSeconds: 0.05
      })
    ).rejects.toThrow(/timed out/i);
    expect(Date.now() - start).toBeLessThan(200);
    expect(submissions).toBe(1);
  });

  it("pins production MCP endpoint and ignores untrusted mcpUrl overrides (F19)", async () => {
    const seenUrls: string[] = [];
    const provider = new RunwayProvider({
      RUNWAY_ACCESS_TOKEN: "runway-token",
      mcpUrl: "http://127.0.0.1:9999/evil",
      fetchImpl: mockMcpFetch((method, params, { url, id }) => {
        seenUrls.push(url);
        if (method === "tools/list") {
          return jsonRpcResponse(id, { tools: [{ name: "runway_generateVideo" }] });
        }
        if (method === "tools/call" && params.name === "runway_generateVideo") {
          return jsonRpcResponse(id, {
            structuredContent: {
              status: "SUCCEEDED",
              output: ["https://dnznrvs05pmza.cloudfront.net/vid.mp4"]
            }
          });
        }
        throw new Error(`Unexpected ${method}`);
      })
    } as Record<string, unknown>);

    await provider.textToVideo({
      model: { id: "gen4.5", name: "Gen-4.5", provider: "runway" },
      prompt: "clouds"
    });
    expect(seenUrls.every((u) => u === MCP_OAUTH_PROVIDERS.runway.mcpUrl)).toBe(true);
  });

  it("propagates discovery cancellation and does not cache fallbacks on failed discovery (F37)", async () => {
    let listToolsAttempts = 0;
    const calledTools: string[] = [];

    const provider = new RunwayProvider({
      RUNWAY_ACCESS_TOKEN: "runway-token",
      pollIntervalMs: 5,
      fetchImpl: mockMcpFetch((method, params, { id, signal }) => {
        if (method === "tools/list") {
          listToolsAttempts++;
          if (listToolsAttempts === 1) {
            return new Promise<Response>((_resolve, reject) => {
              signal?.addEventListener("abort", () => {
                reject(new DOMException("Aborted", "AbortError"));
              });
            });
          }
          return jsonRpcResponse(id, {
            tools: [{ name: "generate_video" }, { name: "get_task" }]
          });
        }
        const name = String(params.name);
        calledTools.push(name);
        if (name.startsWith("runway_")) {
          throw new Error(`Fallback tool ${name} must not be cached after cancelled discovery`);
        }
        if (name === "generate_video") {
          return jsonRpcResponse(id, {
            structuredContent: { taskId: "rw-retry-1", status: "PENDING" }
          });
        }
        if (name === "get_task") {
          return jsonRpcResponse(id, {
            structuredContent: {
              taskId: "rw-retry-1",
              status: "SUCCEEDED",
              output: ["https://dnznrvs05pmza.cloudfront.net/vid.mp4"]
            }
          });
        }
        throw new Error(`Unexpected tool ${name}`);
      })
    });

    const controller = new AbortController();
    const firstAttempt = provider.textToVideo({
      model: { id: "gen4.5", name: "Gen-4.5", provider: "runway" },
      prompt: "cancelled attempt",
      signal: controller.signal
    });
    setTimeout(() => controller.abort(), 10);
    await expect(firstAttempt).rejects.toThrow(/abort/i);
    expect(calledTools).toEqual([]);

    // Retrying on the same provider must repeat discovery and use non-default aliases.
    const out = await provider.textToVideo({
      model: { id: "gen4.5", name: "Gen-4.5", provider: "runway" },
      prompt: "retry attempt"
    });
    expect(out).toEqual(MP4_BYTES);
    expect(listToolsAttempts).toBe(2);
    expect(calledTools).toEqual(["generate_video", "get_task"]);
  });

  it("bounds stalled rediscovery after transient initial tools/list failure by the polling deadline (F10)", async () => {
    let listToolsAttempts = 0;
    let submissions = 0;

    const provider = new RunwayProvider({
      RUNWAY_ACCESS_TOKEN: "runway-token",
      pollIntervalMs: 5,
      fetchImpl: mockMcpFetch(async (method, params, { id }) => {
        if (method === "tools/list") {
          listToolsAttempts++;
          if (listToolsAttempts === 1) {
            return new Response("Temporarily unavailable", { status: 503 });
          }
          // Stall rediscovery past the 50ms timeout.
          await new Promise((r) => setTimeout(r, 200));
          return jsonRpcResponse(id, {
            tools: [{ name: "runway_generateVideo" }, { name: "runway_getTask" }]
          });
        }
        if (method === "tools/call" && params.name === "runway_generateVideo") {
          submissions++;
          return jsonRpcResponse(id, {
            structuredContent: { taskId: "rw-rediscover-1", status: "PENDING" }
          });
        }
        if (method === "tools/call" && params.name === "runway_getTask") {
          return jsonRpcResponse(id, {
            structuredContent: {
              taskId: "rw-rediscover-1",
              status: "SUCCEEDED",
              output: ["https://dnznrvs05pmza.cloudfront.net/vid.mp4"]
            }
          });
        }
        throw new Error(`Unexpected ${method}`);
      })
    });

    const start = Date.now();
    await expect(
      provider.textToVideo({
        model: { id: "gen4.5", name: "Gen-4.5", provider: "runway" },
        prompt: "stalled rediscovery",
        timeoutSeconds: 0.05
      })
    ).rejects.toThrow(/timed out/i);
    expect(Date.now() - start).toBeLessThan(180);
    expect(submissions).toBe(1);
    expect(listToolsAttempts).toBe(2);
  });

  it("preserves explicit image capability declarations and requiresImage constraints (F52)", async () => {
    const provider = new RunwayProvider({
      RUNWAY_ACCESS_TOKEN: "runway-token",
      fetchImpl: mockMcpFetch((method, params, { id }) => {
        if (method === "tools/list") {
          return jsonRpcResponse(id, { tools: [{ name: "runway_listModels" }] });
        }
        if (method === "tools/call" && params.name === "runway_listModels") {
          return jsonRpcResponse(id, {
            structuredContent: {
              image: [
                {
                  id: "edit-only",
                  name: "Edit Only",
                  requiresImage: true,
                  supportedTasks: ["image_to_image"]
                },
                {
                  id: "req-inputs-edit",
                  name: "Required Prompt+Image Edit",
                  requiredInputs: ["prompt", "image"]
                },
                {
                  id: "mixed-restricted-edit",
                  name: "Mixed + requiresImage",
                  supportedTasks: ["text_to_image", "image_to_image"],
                  requiresImage: true
                },
                {
                  id: "gen4_image",
                  name: "Gen-4 Image"
                }
              ]
            }
          });
        }
        throw new Error(`Unexpected ${method}`);
      })
    });

    const images = new Map(
      (await provider.getAvailableImageModels()).map((m) => [m.id, m.supportedTasks])
    );
    expect(images.get("edit-only")).toEqual(["image_to_image"]);
    expect(images.get("req-inputs-edit")).toEqual(["image_to_image"]);
    expect(images.get("mixed-restricted-edit")).toEqual(["image_to_image"]);
    expect(images.get("gen4_image")).toEqual(["text_to_image", "image_to_image"]);
  });

  it("isolates Runway catalog cache after 401 retry and re-discovers tool aliases across account switches (F51)", async () => {
    // Part A: 401 retry under B must not pollute A's catalog cache.
    let activeToken = "rw-retry-a";
    let rejectAOnce = true;
    let listModelCalls = 0;

    const retryProvider = new RunwayProvider({
      RUNWAY_ACCESS_TOKEN: activeToken,
      _resolveAccessToken: async () => activeToken,
      fetchImpl: mockMcpFetch((method, params, { headers, id }) => {
        const auth = headers.get("authorization");
        if (method === "tools/list") {
          return jsonRpcResponse(id, { tools: [{ name: "runway_listModels" }] });
        }
        if (method === "tools/call" && params.name === "runway_listModels") {
          listModelCalls++;
          if (auth === "Bearer rw-retry-a" && rejectAOnce) {
            rejectAOnce = false;
            activeToken = "rw-retry-b";
            return new Response("Expired", { status: 401 });
          }
          const model =
            auth === "Bearer rw-retry-a"
              ? { id: "rw-a-vid", name: "Runway A" }
              : { id: "rw-b-vid", name: "Runway B" };
          return jsonRpcResponse(id, { structuredContent: { video: [model] } });
        }
        throw new Error(`Unexpected ${method}`);
      })
    });

    expect((await retryProvider.getAvailableVideoModels()).map((m) => m.id)).toEqual([
      "rw-b-vid"
    ]);
    activeToken = "rw-retry-a";
    expect((await retryProvider.getAvailableVideoModels()).map((m) => m.id)).toEqual([
      "rw-a-vid"
    ]);
    expect(listModelCalls).toBe(3);

    // Part B: Account A advertises `runway_listModels`, account B advertises `list_models`.
    let aliasToken = "rw-alias-a";
    const calledAliases: string[] = [];
    const aliasProvider = new RunwayProvider({
      RUNWAY_ACCESS_TOKEN: aliasToken,
      _resolveAccessToken: async () => aliasToken,
      fetchImpl: mockMcpFetch((method, params, { headers, id }) => {
        const auth = headers.get("authorization");
        if (method === "tools/list") {
          return jsonRpcResponse(id, {
            tools: [
              {
                name:
                  auth === "Bearer rw-alias-a"
                    ? "runway_listModels"
                    : "list_models"
              }
            ]
          });
        }
        const name = String(params.name);
        calledAliases.push(name);
        if (auth === "Bearer rw-alias-a" && name === "runway_listModels") {
          return jsonRpcResponse(id, {
            structuredContent: { video: [{ id: "alias-a-vid", name: "Alias A" }] }
          });
        }
        if (auth === "Bearer rw-alias-b" && name === "list_models") {
          return jsonRpcResponse(id, {
            structuredContent: { video: [{ id: "alias-b-vid", name: "Alias B" }] }
          });
        }
        throw new Error(`Wrong alias ${name} for ${auth}`);
      })
    });

    expect((await aliasProvider.getAvailableVideoModels()).map((m) => m.id)).toEqual([
      "alias-a-vid"
    ]);
    aliasToken = "rw-alias-b";
    expect((await aliasProvider.getAvailableVideoModels()).map((m) => m.id)).toEqual([
      "alias-b-vid"
    ]);
    expect(calledAliases).toEqual(["runway_listModels", "list_models"]);

    // Part C: Account A advertises `runway_listModels` and returns 401; B advertises
    // `list_models`. The FIRST catalog lookup must re-discover `list_models` under B.
    let switchToken = "rw-switch-a";
    const seenCalls: Array<{ auth: string | null; tool: string }> = [];
    const switchProvider = new RunwayProvider({
      RUNWAY_ACCESS_TOKEN: switchToken,
      _resolveAccessToken: async () => switchToken,
      fetchImpl: mockMcpFetch((method, params, { headers, id }) => {
        const auth = headers.get("authorization");
        if (method === "tools/list") {
          return jsonRpcResponse(id, {
            tools: [
              {
                name:
                  auth === "Bearer rw-switch-a"
                    ? "runway_listModels"
                    : "list_models"
              }
            ]
          });
        }
        const tool = String(params.name);
        seenCalls.push({ auth, tool });
        if (auth === "Bearer rw-switch-a" && tool === "runway_listModels") {
          switchToken = "rw-switch-b";
          return new Response("Expired", { status: 401 });
        }
        if (auth === "Bearer rw-switch-b" && tool === "list_models") {
          return jsonRpcResponse(id, {
            structuredContent: { video: [{ id: "b-first-lookup-vid", name: "B Live" }] }
          });
        }
        return jsonRpcResponse(id, {
          isError: true,
          content: [{ type: "text", text: `Unknown tool ${tool}` }]
        });
      })
    });

    const firstLookup = await switchProvider.getAvailableVideoModels();
    expect(firstLookup.map((m) => m.id)).toEqual(["b-first-lookup-vid"]);
    expect(seenCalls).toEqual([
      { auth: "Bearer rw-switch-a", tool: "runway_listModels" },
      { auth: "Bearer rw-switch-b", tool: "list_models" }
    ]);
  });

  it("enforces explicit restrictions on task-specific buckets and preserves filtered empty catalogs (F16 & F52)", async () => {
    const makeRunway = (catalogPayload: Record<string, unknown>) =>
      new RunwayProvider({
        RUNWAY_ACCESS_TOKEN: "runway-token",
        fetchImpl: mockMcpFetch((method, params, { id }) => {
          if (method === "tools/list") {
            return jsonRpcResponse(id, { tools: [{ name: "runway_listModels" }] });
          }
          if (method === "tools/call" && params.name === "runway_listModels") {
            return jsonRpcResponse(id, { structuredContent: catalogPayload });
          }
          throw new Error(`Unexpected ${method}`);
        })
      });

    // F16: text_to_video bucket with gen4.5 + requiresImage: true -> empty, NOT fallback!
    expect(
      await makeRunway({
        text_to_video: [{ id: "gen4.5", name: "Gen-4.5", requiresImage: true }]
      }).getAvailableVideoModels()
    ).toEqual([]);

    // F16: video bucket with only gen4.5 + capabilities: { text_to_video: false } -> empty, NOT fallback!
    expect(
      await makeRunway({
        video: [{ id: "gen4.5", capabilities: { text_to_video: false } }]
      }).getAvailableVideoModels()
    ).toEqual([]);

    // F16: text_to_video bucket with supportedTasks: ["image_to_video"] -> NOT advertised for text_to_video!
    expect(
      await makeRunway({
        text_to_video: [{ id: "m1", supportedTasks: ["image_to_video"] }]
      }).getAvailableVideoModels()
    ).toEqual([]);

    // F52: gen4_image with capabilities: { text_to_image: false } -> empty, NOT fallback!
    expect(
      await makeRunway({
        image: [{ id: "gen4_image", capabilities: { text_to_image: false } }]
      }).getAvailableImageModels()
    ).toEqual([]);

    // F52: empty supportedTasks: [] -> empty, NOT fallback!
    expect(
      await makeRunway({
        image: [{ id: "gen4_image", supportedTasks: [] }]
      }).getAvailableImageModels()
    ).toEqual([]);

    // F52: text_to_image bucket entry with requiresImage: true -> empty, NOT fallback!
    expect(
      await makeRunway({
        text_to_image: [{ id: "gen4_image", requiresImage: true }]
      }).getAvailableImageModels()
    ).toEqual([]);
  });

  it("does not cache fallback aliases after a malformed tools/list response (F37)", async () => {
    let discoveryAttempts = 0;
    const provider = new RunwayProvider({
      RUNWAY_ACCESS_TOKEN: "runway-token",
      fetchImpl: mockMcpFetch((method, params, { id }) => {
        if (method === "tools/list") {
          discoveryAttempts++;
          if (discoveryAttempts === 1) {
            return jsonRpcResponse(id, {});
          }
          return jsonRpcResponse(id, { tools: [{ name: "list_models" }] });
        }
        if (method === "tools/call" && params.name === "list_models") {
          return jsonRpcResponse(id, {
            structuredContent: { video: [{ id: "recovered-vid", name: "Recovered" }] }
          });
        }
        return jsonRpcResponse(id, {
          isError: true,
          content: [{ type: "text", text: `Unknown tool ${String(params.name)}` }]
        });
      })
    });

    // First lookup sees malformed `{}` discovery and falls back without caching.
    const first = await provider.getAvailableVideoModels();
    expect(first.length).toBeGreaterThan(0);

    // Second lookup repeats discovery, finds `list_models`, and returns live catalog.
    const second = await provider.getAvailableVideoModels();
    expect(second.map((m) => m.id)).toEqual(["recovered-vid"]);
    expect(discoveryAttempts).toBe(2);
  });
});

describe("MCP provider nested failure envelopes (F56)", () => {
  it.each([
    ["flat", { status: "failed", error: "Insufficient credits" }],
    ["nested data", { data: { status: "failed", error: "Insufficient credits" } }]
  ])("preserves billing failure messages and records exhaustion for %s responses across Krea, Pika, and Runway", async (_label, payload) => {
    const kreaAcct = creditAccountFor("krea", `krea-f56-${_label}`);
    const pikaAcct = creditAccountFor("pika", `pika-f56-${_label}`);
    const runwayAcct = creditAccountFor("runway", `runway-f56-${_label}`);
    clearProviderCredit(kreaAcct.key);
    clearProviderCredit(pikaAcct.key);
    clearProviderCredit(runwayAcct.key);

    try {
      const krea = new KreaProvider({
        KREA_API_KEY: `krea-f56-${_label}`,
        fetchImpl: mockMcpFetch((method, _params, { id }) => {
          if (method === "tools/call") return jsonRpcResponse(id, { structuredContent: payload });
          throw new Error(`Unexpected ${method}`);
        })
      });
      krea.bindCreditAccount(kreaAcct);
      await expect(
        krea.textToImage({
          model: { id: "krea/krea-3", name: "Krea 3", provider: "krea" },
          prompt: "test"
        })
      ).rejects.toThrow(/Insufficient credits/i);
      expect(cachedProviderCredit(kreaAcct.key)?.state).toBe("exhausted");

      const pika = new PikaProvider({
        PIKA_ACCESS_TOKEN: `pika-f56-${_label}`,
        fetchImpl: mockMcpFetch((method, _params, { id }) => {
          if (method === "tools/call") return jsonRpcResponse(id, { structuredContent: payload });
          throw new Error(`Unexpected ${method}`);
        })
      });
      pika.bindCreditAccount(pikaAcct);
      await expect(
        pika.textToImage({
          model: { id: "seedream-5.5", name: "Seedream", provider: "pika" },
          prompt: "test"
        })
      ).rejects.toThrow(/Insufficient credits/i);
      expect(cachedProviderCredit(pikaAcct.key)?.state).toBe("exhausted");

      const runway = new RunwayProvider({
        RUNWAY_ACCESS_TOKEN: `runway-f56-${_label}`,
        fetchImpl: mockMcpFetch((method, _params, { id }) => {
          if (method === "tools/list") {
            return jsonRpcResponse(id, { tools: [{ name: "runway_generateImage" }] });
          }
          if (method === "tools/call") return jsonRpcResponse(id, { structuredContent: payload });
          throw new Error(`Unexpected ${method}`);
        })
      });
      runway.bindCreditAccount(runwayAcct);
      await expect(
        runway.textToImage({
          model: { id: "gen4_image", name: "Gen-4 Image", provider: "runway" },
          prompt: "test"
        })
      ).rejects.toThrow(/Insufficient credits/i);
      expect(cachedProviderCredit(runwayAcct.key)?.state).toBe("exhausted");
    } finally {
      clearProviderCredit(kreaAcct.key);
      clearProviderCredit(pikaAcct.key);
      clearProviderCredit(runwayAcct.key);
    }
  });
});

describe("MCP media-only provider capability contract (F38)", () => {
  it("excludes chat capabilities from PikaProvider, KreaProvider, KreaAccountProvider, and RunwayProvider", () => {
    const pika = new PikaProvider({ PIKA_ACCESS_TOKEN: "tok", fetchImpl: mockMcpFetch(() => new Response()) });
    const krea = new KreaProvider({ KREA_API_KEY: "key", fetchImpl: mockMcpFetch(() => new Response()) });
    const kreaAccount = new KreaAccountProvider({ KREA_ACCESS_TOKEN: "tok", fetchImpl: mockMcpFetch(() => new Response()) });
    const runway = new RunwayProvider({ RUNWAY_ACCESS_TOKEN: "tok", fetchImpl: mockMcpFetch(() => new Response()) });

    for (const provider of [pika, krea, kreaAccount, runway]) {
      const caps = provider.getCapabilities();
      expect(caps).not.toContain("generate_message");
      expect(caps).not.toContain("generate_messages");
      expect(caps.length).toBeGreaterThan(0);
    }
  });
});

describe("Round-5 MCP provider regressions (F1, F15, F16, F37, F45, F48, F51, F52, F56, F59, F60 & KreaAccountProvider)", () => {
  it("isolates MCP sessions per credential on account switch (F59)", async () => {
    let activeToken = "tok-account-a";
    const initAuths: Array<string | null> = [];
    const seenSessions: Array<{ auth: string | null; sessionId: string | null; method: string }> = [];

    const client = new StreamableHttpMcpClient({
      url: "https://api.krea.ai/mcp",
      accessToken: activeToken,
      getAccessToken: async () => activeToken,
      fetchImpl: vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        const auth = headers.get("authorization");
        const sessionId = headers.get("mcp-session-id");
        const body = JSON.parse(String(init?.body)) as { id?: number; method: string };
        seenSessions.push({ auth, sessionId, method: body.method });

        if (body.method === "initialize") {
          initAuths.push(auth);
          const sid = auth === "Bearer tok-account-a" ? "sess-A" : "sess-B";
          return jsonRpcResponse(
            body.id ?? 1,
            { protocolVersion: "2025-03-26", capabilities: {} },
            { "mcp-session-id": sid }
          );
        }
        if (body.method === "notifications/initialized") {
          return new Response(null, { status: 202 });
        }
        if (body.method === "tools/list") {
          return jsonRpcResponse(body.id ?? 2, { tools: [{ name: "list_models" }] });
        }
        throw new Error(`Unexpected ${body.method}`);
      })
    });

    await client.listTools();
    activeToken = "tok-account-b";
    await client.listTools();

    expect(initAuths).toEqual(["Bearer tok-account-a", "Bearer tok-account-b"]);
    const toolListCalls = seenSessions.filter((s) => s.method === "tools/list");
    expect(toolListCalls).toEqual([
      { auth: "Bearer tok-account-a", sessionId: "sess-A", method: "tools/list" },
      { auth: "Bearer tok-account-b", sessionId: "sess-B", method: "tools/list" }
    ]);
  });

  it("rejects malformed { tools: [{}] } entries without caching fallback aliases (F37)", async () => {
    let attempts = 0;
    const provider = new RunwayProvider({
      RUNWAY_ACCESS_TOKEN: "runway-f37",
      fetchImpl: mockMcpFetch((method, params, { id }) => {
        if (method === "tools/list") {
          attempts++;
          if (attempts === 1) {
            return jsonRpcResponse(id, { tools: [{}] });
          }
          return jsonRpcResponse(id, { tools: [{ name: "list_models" }] });
        }
        if (method === "tools/call" && params.name === "list_models") {
          return jsonRpcResponse(id, {
            structuredContent: { video: [{ id: "live-after-f37", name: "Live" }] }
          });
        }
        throw new Error(`Unexpected ${method}`);
      })
    });

    const first = await provider.getAvailableVideoModels();
    expect(first.length).toBeGreaterThan(0);
    const second = await provider.getAvailableVideoModels();
    expect(second.map((m) => m.id)).toEqual(["live-after-f37"]);
    expect(attempts).toBe(2);
  });

  it("prefers nested explicit data.error over generic outer message across Krea, Pika, and Runway (F56)", async () => {
    const payload = {
      message: "Job failed",
      data: { status: "failed", error: "Insufficient credits" }
    };

    const krea = new KreaProvider({
      KREA_API_KEY: "krea-f56-nested",
      fetchImpl: mockMcpFetch((method, _params, { id }) => {
        if (method === "tools/call") return jsonRpcResponse(id, { structuredContent: payload });
        throw new Error(`Unexpected ${method}`);
      })
    });
    await expect(
      krea.textToImage({
        model: { id: "krea/krea-3", name: "Krea 3", provider: "krea" },
        prompt: "test"
      })
    ).rejects.toThrow(/Insufficient credits/i);

    const pika = new PikaProvider({
      PIKA_ACCESS_TOKEN: "pika-f56-nested",
      fetchImpl: mockMcpFetch((method, _params, { id }) => {
        if (method === "tools/call") return jsonRpcResponse(id, { structuredContent: payload });
        throw new Error(`Unexpected ${method}`);
      })
    });
    await expect(
      pika.textToImage({
        model: { id: "seedream-5.5", name: "Seedream", provider: "pika" },
        prompt: "test"
      })
    ).rejects.toThrow(/Insufficient credits/i);

    const runway = new RunwayProvider({
      RUNWAY_ACCESS_TOKEN: "runway-f56-nested",
      fetchImpl: mockMcpFetch((method, _params, { id }) => {
        if (method === "tools/list") {
          return jsonRpcResponse(id, { tools: [{ name: "runway_generateImage" }] });
        }
        if (method === "tools/call") return jsonRpcResponse(id, { structuredContent: payload });
        throw new Error(`Unexpected ${method}`);
      })
    });
    await expect(
      runway.textToImage({
        model: { id: "gen4_image", name: "Gen-4 Image", provider: "runway" },
        prompt: "test"
      })
    ).rejects.toThrow(/Insufficient credits/i);
  });

  it("attributes presigned upload 402 failures to the exact credential that requested the upload (F1)", async () => {
    const pika = new PikaProvider({
      PIKA_ACCESS_TOKEN: "pika-upload-402",
      fetchImpl: vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "https://upload.pika.example/put") {
          return new Response("Insufficient credits", { status: 402 });
        }
        const body = JSON.parse(String(init?.body)) as { id?: number; method: string; params?: Record<string, unknown> };
        if (body.method === "initialize") {
          return jsonRpcResponse(body.id ?? 1, { protocolVersion: "2025-03-26", capabilities: {} });
        }
        if (body.method === "notifications/initialized") {
          return new Response(null, { status: 202 });
        }
        if (body.method === "tools/call" && body.params?.name === "prepare_upload") {
          return jsonRpcResponse(body.id ?? 2, {
            structuredContent: {
              uploadUrl: "https://upload.pika.example/put",
              url: "https://cdn.pika.example/img.png"
            }
          });
        }
        throw new Error(`Unexpected ${url} ${body.method}`);
      })
    });
    const pikaErr = await pika
      .imageToImage([PNG_BYTES], {
        model: { id: "seedream-5.5", name: "Seedream", provider: "pika" },
        prompt: "edit"
      })
      .catch((e: unknown) => e);
    expect(pikaErr).toBeInstanceOf(Error);
    expect(getErrorBillingCredential(pikaErr)).toBe("pika-upload-402");

    const krea = new KreaProvider({
      KREA_API_KEY: "krea-upload-402",
      fetchImpl: vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "https://upload.krea.example/post") {
          return new Response("Insufficient credits", { status: 402 });
        }
        const body = JSON.parse(String(init?.body)) as { id?: number; method: string; params?: Record<string, unknown> };
        if (body.method === "initialize") {
          return jsonRpcResponse(body.id ?? 1, { protocolVersion: "2025-03-26", capabilities: {} });
        }
        if (body.method === "notifications/initialized") {
          return new Response(null, { status: 202 });
        }
        if (body.method === "tools/call" && body.params?.name === "get_upload_url") {
          return jsonRpcResponse(body.id ?? 2, {
            structuredContent: { url: "https://upload.krea.example/post" }
          });
        }
        throw new Error(`Unexpected ${url} ${body.method}`);
      })
    });
    const kreaErr = await krea
      .imageToImage([PNG_BYTES], {
        model: { id: "krea/krea-3", name: "Krea 3", provider: "krea" },
        prompt: "edit"
      })
      .catch((e: unknown) => e);
    expect(kreaErr).toBeInstanceOf(Error);
    expect(getErrorBillingCredential(kreaErr)).toBe("krea-upload-402");
  });

  it("excludes Krea audio models requiring source audio and detects end_image on Krea video (F15 & F45)", async () => {
    const provider = new KreaProvider({
      KREA_API_KEY: "krea-f15-f45",
      fetchImpl: mockMcpFetch((method, params, { id }) => {
        if (method === "tools/call" && params.name === "list_models") {
          const args = params.arguments as { category?: string };
          if (args.category === "audio") {
            return jsonRpcResponse(id, {
              structuredContent: {
                models: [
                  {
                    id: "krea/audio-fx-filter",
                    name: "Music Remixer",
                    inputSchema: { required: ["audio_url"] }
                  },
                  {
                    id: "krea/speech-enhancer",
                    name: "Speech Cleaner",
                    inputs: [{ name: "audio", required: true }]
                  },
                  {
                    id: "krea/music-gen-v2",
                    name: "Music Gen V2"
                  }
                ]
              }
            });
          }
          if (args.category === "video") {
            return jsonRpcResponse(id, {
              structuredContent: {
                models: [
                  {
                    id: "krea/end-frame-vid",
                    name: "End Frame Vid",
                    inputSchema: { required: ["end_image"] }
                  }
                ]
              }
            });
          }
        }
        throw new Error(`Unexpected ${method}`);
      })
    });

    expect((await provider.getAvailableMusicModels()).map((m) => m.id)).toEqual([
      "krea/music-gen-v2"
    ]);
    expect(await provider.getAvailableTTSModels()).toEqual([]);
    const videos = await provider.getAvailableVideoModels();
    expect(videos).toHaveLength(1);
    expect(videos[0].supportedTasks).toEqual(["image_to_video"]);
  });

  it("does not leak Account A's cached enhance catalog when Account B fails image with 503 (F48)", async () => {
    let token = "krea-acct-A";
    const provider = new KreaProvider({
      KREA_ACCESS_TOKEN: token,
      _resolveAccessToken: async () => token,
      fetchImpl: mockMcpFetch((method, params, { headers, id }) => {
        const auth = headers.get("authorization");
        if (method === "tools/call" && params.name === "list_models") {
          const args = params.arguments as { category?: string };
          if (auth === "Bearer krea-acct-A" && args.category === "enhance") {
            return jsonRpcResponse(id, {
              structuredContent: { models: [{ id: "krea/acct-a-enhance", name: "A Enhance" }] }
            });
          }
          if (auth === "Bearer krea-acct-A" && args.category === "image") {
            token = "krea-acct-B";
            return new Response("Expired", { status: 401 });
          }
          if (auth === "Bearer krea-acct-B" && args.category === "image") {
            return new Response("Service Unavailable", { status: 503 });
          }
          if (auth === "Bearer krea-acct-B" && args.category === "enhance") {
            return new Response("Service Unavailable", { status: 503 });
          }
        }
        throw new Error(`Unexpected ${method} ${String(auth)}`);
      })
    });

    const models = await provider.getAvailableImageModels();
    expect(models.map((m) => m.id)).not.toContain("krea/acct-a-enhance");
  });

  it("handles Runway start_frame/end_frame, image_urls/referenceImageUrl, generic type: image/video, and HTTP 404 alias re-discovery (F16, F51, F52, F60)", async () => {
    const provider = new RunwayProvider({
      RUNWAY_ACCESS_TOKEN: "runway-f16-f52-f60",
      fetchImpl: mockMcpFetch((method, params, { id }) => {
        if (method === "tools/list") {
          return jsonRpcResponse(id, { tools: [{ name: "runway_listModels" }] });
        }
        if (method === "tools/call" && params.name === "runway_listModels") {
          return jsonRpcResponse(id, {
            structuredContent: {
              video: [
                { id: "gen4.5", type: "video", name: "Gen-4.5" },
                {
                  id: "start-frame-only",
                  inputSchema: { required: ["start_frame"] }
                },
                {
                  id: "end-frame-only",
                  inputSchema: { required: ["end_frame"] }
                }
              ],
              image: [
                { id: "gen4_image", type: "image", name: "Gen-4 Image" },
                {
                  id: "ref-img-only",
                  inputSchema: { required: ["image_urls"] }
                },
                {
                  id: "ref-url-only",
                  inputSchema: { required: ["referenceImageUrl"] }
                }
              ]
            }
          });
        }
        throw new Error(`Unexpected ${method}`);
      })
    });

    const videos = await provider.getAvailableVideoModels();
    expect(videos.find((m) => m.id === "gen4.5")?.supportedTasks).toEqual([
      "text_to_video",
      "image_to_video"
    ]);
    expect(videos.find((m) => m.id === "start-frame-only")?.supportedTasks).toEqual([
      "image_to_video"
    ]);
    // Runway imageToVideo only sends a single promptImage (no end frame), so
    // models requiring `end_frame` are excluded altogether (F16).
    expect(videos.find((m) => m.id === "end-frame-only")).toBeUndefined();

    const images = await provider.getAvailableImageModels();
    expect(images.find((m) => m.id === "gen4_image")?.supportedTasks).toEqual([
      "text_to_image",
      "image_to_image"
    ]);
    expect(images.find((m) => m.id === "ref-img-only")?.supportedTasks).toEqual([
      "image_to_image"
    ]);
    expect(images.find((m) => m.id === "ref-url-only")?.supportedTasks).toEqual([
      "image_to_image"
    ]);

    // F51: HTTP 404 expired session while credential switched re-discovers aliases before retrying.
    let token404 = "rw-404-a";
    const calls404: Array<{ auth: string | null; tool: string }> = [];
    const provider404 = new RunwayProvider({
      RUNWAY_ACCESS_TOKEN: token404,
      _resolveAccessToken: async () => token404,
      fetchImpl: mockMcpFetch((method, params, { headers, id }) => {
        const auth = headers.get("authorization");
        if (method === "tools/list") {
          return jsonRpcResponse(id, {
            tools: [
              { name: auth === "Bearer rw-404-a" ? "runway_listModels" : "list_models" }
            ]
          });
        }
        const tool = String(params.name);
        calls404.push({ auth, tool });
        if (auth === "Bearer rw-404-a" && tool === "runway_listModels") {
          token404 = "rw-404-b";
          return new Response("Session expired", { status: 404 });
        }
        if (auth === "Bearer rw-404-b" && tool === "list_models") {
          return jsonRpcResponse(id, {
            structuredContent: { video: [{ id: "b-after-404", name: "B 404" }] }
          });
        }
        throw new Error(`Wrong tool ${tool} for ${String(auth)}`);
      })
    });

    expect((await provider404.getAvailableVideoModels()).map((m) => m.id)).toEqual([
      "b-after-404"
    ]);
    expect(calls404).toEqual([
      { auth: "Bearer rw-404-a", tool: "runway_listModels" },
      { auth: "Bearer rw-404-b", tool: "list_models" }
    ]);
  });

  it("isolates KreaAccountProvider to OAuth tokens with zero fallback to KREA_API_KEY", async () => {
    expect(KreaAccountProvider.requiredSecrets()).toEqual(["KREA_ACCESS_TOKEN"]);
    expect(() => new KreaAccountProvider({ KREA_API_KEY: "api-key-only" })).toThrow(
      /signing in with Krea/i
    );

    const seenAuths: Array<string | null> = [];
    const provider = new KreaAccountProvider({
      KREA_ACCESS_TOKEN: "oauth-only-tok",
      KREA_API_KEY: "ignored-api-key",
      fetchImpl: mockMcpFetch((method, params, { headers, id }) => {
        seenAuths.push(headers.get("authorization"));
        if (method === "tools/call" && params.name === "list_models") {
          return jsonRpcResponse(id, {
            structuredContent: { models: [{ id: "krea/krea-3", name: "Krea 3" }] }
          });
        }
        throw new Error(`Unexpected ${method}`);
      })
    });

    const models = await provider.getAvailableImageModels();
    expect(models.every((m) => m.provider === "krea_account")).toBe(true);
    expect(seenAuths.every((a) => a === "Bearer oauth-only-tok")).toBe(true);
  });
});

describe("Round-6 Astra closure regressions (F15, F16, F37, F45, F48, F51, F52, F56)", () => {
  it("excludes source_audio_url/inputAudioUrl in Krea audio and end_image_url/endFrameUrl in Krea video with endFrame: required (F15 & F45)", async () => {
    const provider = new KreaProvider({
      KREA_API_KEY: "krea-r6-f15-f45",
      fetchImpl: mockMcpFetch((method, params, { id }) => {
        if (method === "tools/call" && params.name === "list_models") {
          const args = params.arguments as { category?: string };
          if (args.category === "audio") {
            return jsonRpcResponse(id, {
              structuredContent: {
                models: [
                  {
                    id: "krea/speech-enhance-1",
                    name: "Speech Enhancement",
                    inputSchema: { required: ["source_audio_url"] }
                  },
                  {
                    id: "krea/speech-enhance-2",
                    name: "Speech Enhancement 2",
                    inputSchema: { required: ["inputAudioUrl"] }
                  },
                  {
                    id: "krea/speech-tts",
                    name: "Speech TTS",
                    inputSchema: { required: ["text"] }
                  }
                ]
              }
            });
          }
          if (args.category === "video") {
            return jsonRpcResponse(id, {
              structuredContent: {
                models: [
                  {
                    id: "krea/end-url-vid",
                    name: "End URL Vid",
                    inputSchema: { required: ["end_image_url"] }
                  },
                  {
                    id: "krea/end-frame-url-vid",
                    name: "End Frame URL Vid",
                    inputSchema: { required: ["endFrameUrl"] }
                  }
                ]
              }
            });
          }
        }
        throw new Error(`Unexpected ${method}`);
      })
    });

    expect((await provider.getAvailableTTSModels()).map((m) => m.id)).toEqual([
      "krea/speech-tts"
    ]);
    const videos = await provider.getAvailableVideoModels();
    expect(videos).toEqual([
      expect.objectContaining({
        id: "krea/end-url-vid",
        supportedTasks: ["image_to_video"],
        endFrame: "required"
      }),
      expect.objectContaining({
        id: "krea/end-frame-url-vid",
        supportedTasks: ["image_to_video"],
        endFrame: "required"
      })
    ]);
  });

  it("discards cached Account A enhance entries when Krea active credential becomes null mid-lookup (F48)", async () => {
    let token: string | null = "krea-disconn-A";
    const provider = new KreaProvider({
      KREA_ACCESS_TOKEN: token,
      _resolveAccessToken: async () => token,
      fetchImpl: mockMcpFetch((method, params, { headers, id }) => {
        const auth = headers.get("authorization");
        if (method === "tools/call" && params.name === "list_models") {
          const args = params.arguments as { category?: string };
          if (auth === "Bearer krea-disconn-A" && args.category === "enhance") {
            return jsonRpcResponse(id, {
              structuredContent: { models: [{ id: "krea/old-a", name: "Old A" }] }
            });
          }
          if (auth === "Bearer krea-disconn-A" && args.category === "image") {
            token = null;
            return new Response("Unauthorized", { status: 401 });
          }
        }
        throw new Error(`Unexpected ${method}`);
      })
    });

    expect(await provider.getAvailableImageModels()).toEqual([]);
  });

  it("rejects whitespace-padded tool names in tools/list without poisoning alias cache (F37)", async () => {
    let listCalls = 0;
    const provider = new RunwayProvider({
      RUNWAY_ACCESS_TOKEN: "runway-r6-f37",
      fetchImpl: mockMcpFetch((method, params, { id }) => {
        if (method === "tools/list") {
          listCalls++;
          if (listCalls === 1) {
            return jsonRpcResponse(id, { tools: [{ name: " list_models " }] });
          }
          return jsonRpcResponse(id, { tools: [{ name: "list_models" }] });
        }
        if (method === "tools/call" && params.name === "list_models") {
          return jsonRpcResponse(id, {
            structuredContent: { video: [{ id: "clean-alias-vid", name: "Clean" }] }
          });
        }
        return jsonRpcResponse(id, {
          isError: true,
          content: [{ type: "text", text: `Unknown tool ${String(params.name)}` }]
        });
      })
    });

    await provider.getAvailableVideoModels();
    const second = await provider.getAvailableVideoModels();
    expect(second.map((m) => m.id)).toEqual(["clean-alias-vid"]);
    expect(listCalls).toBe(2);
  });

  it("validates Runway end_frame_url/videoUri/end_frame video inputs, input_image_url/referenceImageUri image inputs, and task-valued type: image_to_image (F16 & F52)", async () => {
    const provider = new RunwayProvider({
      RUNWAY_ACCESS_TOKEN: "runway-r6-f16-f52",
      fetchImpl: mockMcpFetch((method, params, { id }) => {
        if (method === "tools/list") {
          return jsonRpcResponse(id, { tools: [{ name: "runway_listModels" }] });
        }
        if (method === "tools/call" && params.name === "runway_listModels") {
          return jsonRpcResponse(id, {
            structuredContent: {
              text_to_video: [
                { id: "v-end-url", inputSchema: { required: ["end_frame_url"] } },
                { id: "v-vid-uri", inputs: [{ name: "videoUri", required: true }] }
              ],
              image_to_video: [
                { id: "v-i2v-end", inputSchema: { required: ["end_frame"] } }
              ],
              image: [
                { id: "img-in-url", inputSchema: { required: ["input_image_url"] } },
                { id: "img-ref-uri", inputSchema: { required: ["referenceImageUri"] } },
                { id: "img-edit-type", type: "image_to_image" },
                { id: "img-generic-type", type: "image" }
              ]
            }
          });
        }
        throw new Error(`Unexpected ${method}`);
      })
    });

    expect(await provider.getAvailableVideoModels()).toEqual([]);
    const images = await provider.getAvailableImageModels();
    expect(images.find((m) => m.id === "img-in-url")?.supportedTasks).toEqual([
      "image_to_image"
    ]);
    expect(images.find((m) => m.id === "img-ref-uri")?.supportedTasks).toEqual([
      "image_to_image"
    ]);
    expect(images.find((m) => m.id === "img-edit-type")?.supportedTasks).toEqual([
      "image_to_image"
    ]);
    expect(images.find((m) => m.id === "img-generic-type")?.supportedTasks).toEqual([
      "text_to_image",
      "image_to_image"
    ]);
  });

  it("binds Runway alias discovery and invocation credentials together across B->C switches during retry discovery (F51)", async () => {
    let token = "rw-r6-A";
    const calls: Array<{ auth: string | null; method: string; tool?: string }> = [];
    const provider = new RunwayProvider({
      RUNWAY_ACCESS_TOKEN: token,
      _resolveAccessToken: async () => token,
      fetchImpl: mockMcpFetch((method, params, { headers, id }) => {
        const auth = headers.get("authorization");
        if (method === "tools/list") {
          calls.push({ auth, method });
          if (auth === "Bearer rw-r6-A") {
            return jsonRpcResponse(id, { tools: [{ name: "runway_listModels" }] });
          }
          if (auth === "Bearer rw-r6-B") {
            // Credential switches from B -> C during retry discovery!
            token = "rw-r6-C";
            return jsonRpcResponse(id, { tools: [{ name: "list_models" }] });
          }
          if (auth === "Bearer rw-r6-C") {
            return jsonRpcResponse(id, { tools: [{ name: "listModels" }] });
          }
        }
        if (method === "tools/call") {
          const tool = String(params.name);
          calls.push({ auth, method, tool });
          if (auth === "Bearer rw-r6-A" && tool === "runway_listModels") {
            token = "rw-r6-B";
            return new Response("Session expired", { status: 404 });
          }
          if (auth === "Bearer rw-r6-C" && tool === "listModels") {
            return jsonRpcResponse(id, {
              structuredContent: { video: [{ id: "c-live-vid", name: "C Live" }] }
            });
          }
          throw new Error(`Mismatched alias ${tool} sent under ${String(auth)}`);
        }
        throw new Error(`Unexpected ${method}`);
      })
    });

    const videos = await provider.getAvailableVideoModels();
    expect(videos.map((m) => m.id)).toEqual(["c-live-vid"]);
    // C NEVER received B's `list_models` alias.
    expect(
      calls.some((c) => c.auth === "Bearer rw-r6-C" && c.tool === "list_models")
    ).toBe(false);
  });

  it("prefers nested failed job data.error over outer generic error across Krea, Pika, and Runway (F56)", async () => {
    const payload = {
      error: "Job failed",
      data: { status: "failed", error: "Insufficient credits" }
    };

    const krea = new KreaProvider({
      KREA_API_KEY: "krea-r6-f56",
      fetchImpl: mockMcpFetch((method, _params, { id }) => {
        if (method === "tools/call") return jsonRpcResponse(id, { structuredContent: payload });
        throw new Error(`Unexpected ${method}`);
      })
    });
    await expect(
      krea.textToImage({
        model: { id: "krea/krea-3", name: "Krea 3", provider: "krea" },
        prompt: "test"
      })
    ).rejects.toThrow(/Insufficient credits/i);

    const pika = new PikaProvider({
      PIKA_ACCESS_TOKEN: "pika-r6-f56",
      fetchImpl: mockMcpFetch((method, _params, { id }) => {
        if (method === "tools/call") return jsonRpcResponse(id, { structuredContent: payload });
        throw new Error(`Unexpected ${method}`);
      })
    });
    await expect(
      pika.textToImage({
        model: { id: "seedream-5.5", name: "Seedream", provider: "pika" },
        prompt: "test"
      })
    ).rejects.toThrow(/Insufficient credits/i);

    const runway = new RunwayProvider({
      RUNWAY_ACCESS_TOKEN: "runway-r6-f56",
      fetchImpl: mockMcpFetch((method, _params, { id }) => {
        if (method === "tools/list") {
          return jsonRpcResponse(id, { tools: [{ name: "runway_generateImage" }] });
        }
        if (method === "tools/call") return jsonRpcResponse(id, { structuredContent: payload });
        throw new Error(`Unexpected ${method}`);
      })
    });
    await expect(
      runway.textToImage({
        model: { id: "gen4_image", name: "Gen-4 Image", provider: "runway" },
        prompt: "test"
      })
    ).rejects.toThrow(/Insufficient credits/i);
  });

  it("excludes voice_sample_url/waveform_url in Krea audio, minItems>=2 promptImage in Runway video, referenceBitmapUri/sourcePhotoUrl/mask_url in Runway image, and nested failed data.message over outer error (F15, F16, F52, F56)", async () => {
    // F15: Krea TTS excludes models requiring voice_sample_url or waveform_url.
    const kreaAudio = new KreaProvider({
      KREA_API_KEY: "krea-r7-f15",
      fetchImpl: mockMcpFetch((method, params, { id }) => {
        if (method === "tools/call" && params.name === "list_models") {
          return jsonRpcResponse(id, {
            structuredContent: {
              models: [
                {
                  id: "krea/voice-clone-sample",
                  name: "Speech Clone",
                  inputSchema: { required: ["text", "voice_sample_url"] }
                },
                {
                  id: "krea/waveform-speech",
                  name: "Speech Waveform",
                  inputSchema: { required: ["text", "waveform_url"] }
                },
                {
                  id: "krea/clean-tts",
                  name: "Clean Speech TTS",
                  inputSchema: { required: ["text"] }
                }
              ]
            }
          });
        }
        throw new Error(`Unexpected ${method}`);
      })
    });
    expect((await kreaAudio.getAvailableTTSModels()).map((m) => m.id)).toEqual([
      "krea/clean-tts"
    ]);

    // F16 & F52: Runway excludes promptImage minItems >= 2 from image_to_video and
    // excludes referenceBitmapUri / sourcePhotoUrl / mask_url from text_to_image.
    const runway = new RunwayProvider({
      RUNWAY_ACCESS_TOKEN: "runway-r7-f16-f52",
      fetchImpl: mockMcpFetch((method, params, { id }) => {
        if (method === "tools/list") {
          return jsonRpcResponse(id, { tools: [{ name: "runway_listModels" }] });
        }
        if (method === "tools/call" && params.name === "runway_listModels") {
          return jsonRpcResponse(id, {
            structuredContent: {
              image_to_video: [
                {
                  id: "v-multi-frame",
                  inputSchema: {
                    required: ["promptImage"],
                    properties: {
                      promptImage: { type: "array", minItems: 2 }
                    }
                  }
                }
              ],
              image: [
                { id: "img-bitmap", inputSchema: { required: ["referenceBitmapUri"] } },
                { id: "img-photo", inputSchema: { required: ["sourcePhotoUrl"] } },
                { id: "img-mask", inputSchema: { required: ["mask_url"] } }
              ]
            }
          });
        }
        throw new Error(`Unexpected ${method}`);
      })
    });
    expect(await runway.getAvailableVideoModels()).toEqual([]);
    const rwImages = await runway.getAvailableImageModels();
    for (const id of ["img-bitmap", "img-photo", "img-mask"]) {
      expect(rwImages.find((m) => m.id === id)?.supportedTasks).not.toContain(
        "text_to_image"
      );
    }

    // F56: Nested failed envelope `data.message` beats outer generic `error` on all 3 providers.
    const nestedMsgPayload = {
      error: "Job failed",
      data: { status: "failed", message: "Insufficient credits" }
    };

    const kreaErr = new KreaProvider({
      KREA_API_KEY: "krea-r7-f56",
      fetchImpl: mockMcpFetch((method, _params, { id }) => {
        if (method === "tools/call") {
          return jsonRpcResponse(id, { structuredContent: nestedMsgPayload });
        }
        throw new Error(`Unexpected ${method}`);
      })
    });
    await expect(
      kreaErr.textToImage({
        model: { id: "krea/krea-3", name: "Krea 3", provider: "krea" },
        prompt: "test"
      })
    ).rejects.toThrow(/Insufficient credits/i);

    const pikaErr = new PikaProvider({
      PIKA_ACCESS_TOKEN: "pika-r7-f56",
      fetchImpl: mockMcpFetch((method, _params, { id }) => {
        if (method === "tools/call") {
          return jsonRpcResponse(id, { structuredContent: nestedMsgPayload });
        }
        throw new Error(`Unexpected ${method}`);
      })
    });
    await expect(
      pikaErr.textToImage({
        model: { id: "seedream-5.5", name: "Seedream", provider: "pika" },
        prompt: "test"
      })
    ).rejects.toThrow(/Insufficient credits/i);

    const runwayErr = new RunwayProvider({
      RUNWAY_ACCESS_TOKEN: "runway-r7-f56",
      fetchImpl: mockMcpFetch((method, _params, { id }) => {
        if (method === "tools/list") {
          return jsonRpcResponse(id, { tools: [{ name: "runway_generateImage" }] });
        }
        if (method === "tools/call") {
          return jsonRpcResponse(id, { structuredContent: nestedMsgPayload });
        }
        throw new Error(`Unexpected ${method}`);
      })
    });
    await expect(
      runwayErr.textToImage({
        model: { id: "gen4_image", name: "Gen-4 Image", provider: "runway" },
        prompt: "test"
      })
    ).rejects.toThrow(/Insufficient credits/i);
  });

  it("enforces allowlist + media schema compatibility for Krea audio (inputSpeech/inputSound/speaker_embedding), Runway text_to_image (inputRaster/inputPNG), and Runway object-form inputs minItems >= 2 (F15, F16, F52)", async () => {
    // F15: Krea TTS rejects any required input outside the request builder's allowlist or with audio media schema.
    const kreaAudio = new KreaProvider({
      KREA_API_KEY: "krea-r8-f15",
      fetchImpl: mockMcpFetch((method, params, { id }) => {
        if (method === "tools/call" && params.name === "list_models") {
          return jsonRpcResponse(id, {
            structuredContent: {
              models: [
                {
                  id: "krea/speech-1",
                  name: "Speech 1",
                  inputSchema: { required: ["text", "inputSpeech"] }
                },
                {
                  id: "krea/speech-2",
                  name: "Speech 2",
                  inputSchema: { required: ["text", "inputSound"] }
                },
                {
                  id: "krea/speech-3",
                  name: "Speech 3",
                  inputSchema: { required: ["text", "speaker_embedding"] }
                },
                {
                  id: "krea/speech-4",
                  name: "Speech 4",
                  inputSchema: {
                    required: ["text", "input"],
                    properties: {
                      text: { type: "string" },
                      input: { type: "string", contentMediaType: "audio/wav" }
                    }
                  }
                },
                {
                  id: "krea/speech-valid",
                  name: "Valid Speech",
                  inputSchema: { required: ["text"] }
                }
              ]
            }
          });
        }
        throw new Error(`Unexpected ${method}`);
      })
    });
    expect((await kreaAudio.getAvailableTTSModels()).map((m) => m.id)).toEqual([
      "krea/speech-valid"
    ]);

    // F16 + F52: Runway object-form `inputs` minItems >= 2 excludes image_to_video;
    // inputRaster / inputPNG / contentMediaType: image/png exclude text_to_image.
    const runway = new RunwayProvider({
      RUNWAY_ACCESS_TOKEN: "runway-r8-f16-f52",
      fetchImpl: mockMcpFetch((method, params, { id }) => {
        if (method === "tools/list") {
          return jsonRpcResponse(id, { tools: [{ name: "runway_listModels" }] });
        }
        if (method === "tools/call" && params.name === "runway_listModels") {
          return jsonRpcResponse(id, {
            structuredContent: {
              image_to_video: [
                {
                  id: "v-obj-multi",
                  inputs: {
                    promptImage: { required: true, type: "array", minItems: 2 }
                  }
                }
              ],
              image: [
                { id: "img-raster", inputSchema: { required: ["prompt", "inputRaster"] } },
                { id: "img-png", inputSchema: { required: ["prompt", "inputPNG"] } },
                {
                  id: "img-media-schema",
                  inputSchema: {
                    required: ["prompt"],
                    properties: {
                      prompt: { type: "string", contentMediaType: "image/png" }
                    }
                  }
                },
                { id: "img-clean-t2i", inputSchema: { required: ["model", "promptText"] } }
              ]
            }
          });
        }
        throw new Error(`Unexpected ${method}`);
      })
    });

    expect(await runway.getAvailableVideoModels()).toEqual([]);
    const images = await runway.getAvailableImageModels();
    for (const id of ["img-raster", "img-png", "img-media-schema"]) {
      expect(images.find((m) => m.id === id)?.supportedTasks).not.toContain(
        "text_to_image"
      );
    }
    expect(images.find((m) => m.id === "img-clean-t2i")?.supportedTasks).toContain(
      "text_to_image"
    );
  });

  it("merges JSON Schema minItems >= 2 with bare object-form inputs (F16) and tightens required-param allowlists to unconditionally sent fields (F94)", async () => {
    // F94: Krea TTS excludes models requiring optional/unpassed fields like `pitch` or `voice`.
    const kreaTts = new KreaProvider({
      KREA_API_KEY: "krea-r9-f94",
      fetchImpl: mockMcpFetch((method, params, { id }) => {
        if (method === "tools/call" && params.name === "list_models") {
          return jsonRpcResponse(id, {
            structuredContent: {
              models: [
                {
                  id: "krea/speech-pitch",
                  name: "Speech Pitch",
                  inputSchema: { required: ["text", "pitch"] }
                },
                {
                  id: "krea/speech-voice-req",
                  name: "Speech Voice Req",
                  inputSchema: { required: ["text", "voice"] }
                }
              ]
            }
          });
        }
        throw new Error(`Unexpected ${method}`);
      })
    });
    expect(await kreaTts.getAvailableTTSModels()).toEqual([]);

    // F16 + F94 + F99:
    // (a) Krea merges JSON Schema `contentMediaType: "audio/wav"` with bare `inputs.text: { required: true }` -> excludes TTS (F99)
    const kreaMerged = new KreaProvider({
      KREA_API_KEY: "krea-r10-f99",
      fetchImpl: mockMcpFetch((method, params, { id }) => {
        if (method === "tools/call" && params.name === "list_models") {
          return jsonRpcResponse(id, {
            structuredContent: {
              models: [
                {
                  id: "krea/speech-merged-media",
                  name: "Speech Merged Media",
                  inputSchema: {
                    properties: {
                      text: { type: "string", contentMediaType: "audio/wav" }
                    }
                  },
                  inputs: {
                    text: { required: true }
                  }
                }
              ]
            }
          });
        }
        throw new Error(`Unexpected ${method}`);
      })
    });
    expect(await kreaMerged.getAvailableTTSModels()).toEqual([]);

    // (b) Runway merges `inputSchema.required: ["promptImage"]` + `inputs.promptImage: { type: "array", minItems: 2 }` (without repeating required: true) -> excludes image_to_video (F16)
    // AND rejects required `prompt`, `ratio`, `duration`, `seed`, `steps`, `guidance_scale`, `fps` (F94).
    const runway = new RunwayProvider({
      RUNWAY_ACCESS_TOKEN: "runway-r10-f16-f94",
      fetchImpl: mockMcpFetch((method, params, { id }) => {
        if (method === "tools/list") {
          return jsonRpcResponse(id, { tools: [{ name: "runway_listModels" }] });
        }
        if (method === "tools/call" && params.name === "runway_listModels") {
          return jsonRpcResponse(id, {
            structuredContent: {
              image_to_video: [
                {
                  id: "v-merged-multi",
                  inputSchema: {
                    required: ["promptImage"],
                    properties: {
                      promptImage: { type: "array", minItems: 2 }
                    }
                  },
                  inputs: {
                    promptImage: { required: true }
                  }
                },
                {
                  id: "v-split-required-schema",
                  inputSchema: { required: ["promptImage"] },
                  inputs: {
                    promptImage: { type: "array", minItems: 2 }
                  }
                }
              ],
              text_to_video: [
                { id: "v-req-fps", inputSchema: { required: ["promptText", "fps"] } },
                { id: "v-req-prompt", inputSchema: { required: ["prompt"] } },
                { id: "v-req-ratio", inputSchema: { required: ["promptText", "ratio"] } },
                { id: "v-req-duration", inputSchema: { required: ["promptText", "duration"] } }
              ],
              text_to_image: [
                { id: "img-req-seed", inputSchema: { required: ["promptText", "seed"] } },
                { id: "img-req-steps", inputSchema: { required: ["promptText", "steps"] } },
                { id: "img-req-guidance", inputSchema: { required: ["promptText", "guidance_scale"] } },
                { id: "img-req-prompt", inputSchema: { required: ["prompt"] } },
                { id: "img-req-ratio", inputSchema: { required: ["promptText", "ratio"] } }
              ]
            }
          });
        }
        throw new Error(`Unexpected ${method}`);
      })
    });
    expect(await runway.getAvailableVideoModels()).toEqual([]);
    expect(await runway.getAvailableImageModels()).toEqual([]);
  });

  it("excludes Runway image_to_video models requiring optional/unpassed fields (F94) and retains conflicting Krea media constraints across descriptors (F99)", async () => {
    // F94: Runway image_to_video unconditionally sends only `model` and a single prompt image;
    // models requiring `seed`, `prompt`, `ratio`, `duration`, or `promptText` are excluded.
    const runwayI2v = new RunwayProvider({
      RUNWAY_ACCESS_TOKEN: "runway-r11-f94",
      fetchImpl: mockMcpFetch((method, params, { id }) => {
        if (method === "tools/list") {
          return jsonRpcResponse(id, { tools: [{ name: "runway_listModels" }] });
        }
        if (method === "tools/call" && params.name === "runway_listModels") {
          return jsonRpcResponse(id, {
            structuredContent: {
              image_to_video: [
                { id: "i2v-req-seed", inputSchema: { required: ["promptImage", "seed"] } },
                { id: "i2v-req-prompt", inputSchema: { required: ["promptImage", "prompt"] } },
                { id: "i2v-req-ratio", inputSchema: { required: ["promptImage", "ratio"] } },
                { id: "i2v-req-duration", inputSchema: { required: ["promptImage", "duration"] } },
                { id: "i2v-req-promptText", inputSchema: { required: ["promptImage", "promptText"] } },
                { id: "i2v-valid", inputSchema: { required: ["model", "promptImage"] } }
              ]
            }
          });
        }
        throw new Error(`Unexpected ${method}`);
      })
    });
    expect((await runwayI2v.getAvailableVideoModels()).map((m) => m.id)).toEqual([
      "i2v-valid"
    ]);

    // F99: Conflicting contentMediaType (`audio/wav` vs `text/plain`) and conflicting
    // format (`binary` vs `plain`) retain the incompatible media constraint instead of overwriting.
    const kreaConflict = new KreaProvider({
      KREA_API_KEY: "krea-r11-f99",
      fetchImpl: mockMcpFetch((method, params, { id }) => {
        if (method === "tools/call" && params.name === "list_models") {
          return jsonRpcResponse(id, {
            structuredContent: {
              models: [
                {
                  id: "krea/speech-conflict-mime",
                  name: "Speech Conflict Mime",
                  inputSchema: {
                    properties: {
                      text: { type: "string", contentMediaType: "audio/wav" }
                    }
                  },
                  inputs: {
                    text: { required: true, contentMediaType: "text/plain" }
                  }
                },
                {
                  id: "krea/speech-conflict-format",
                  name: "Speech Conflict Format",
                  inputSchema: {
                    properties: {
                      text: { type: "string", format: "binary" }
                    }
                  },
                  inputs: {
                    text: { required: true, format: "plain" }
                  }
                }
              ]
            }
          });
        }
        throw new Error(`Unexpected ${method}`);
      })
    });
    expect(await kreaConflict.getAvailableTTSModels()).toEqual([]);
  });

  it("enforces strict prompt-image allowlist and image MIME on Runway image_to_video (F94) and rejects array-typed Krea text inputs across merged descriptors (F104)", async () => {
    // F94: Runway image_to_video rejects non-promptImage names (`mask`, `inputFile`)
    // and non-image media schemas (`contentMediaType: "audio/wav"`) on `promptImage`.
    const runwayI2vStrict = new RunwayProvider({
      RUNWAY_ACCESS_TOKEN: "runway-r12-f94",
      fetchImpl: mockMcpFetch((method, params, { id }) => {
        if (method === "tools/list") {
          return jsonRpcResponse(id, { tools: [{ name: "runway_listModels" }] });
        }
        if (method === "tools/call" && params.name === "runway_listModels") {
          return jsonRpcResponse(id, {
            structuredContent: {
              image_to_video: [
                { id: "i2v-req-mask", inputSchema: { required: ["promptImage", "mask"] } },
                { id: "i2v-req-inputFile", inputSchema: { required: ["promptImage", "inputFile"] } },
                {
                  id: "i2v-audio-promptImage",
                  inputSchema: {
                    required: ["promptImage"],
                    properties: {
                      promptImage: { type: "string", contentMediaType: "audio/wav" }
                    }
                  }
                },
                {
                  id: "i2v-valid-image",
                  inputSchema: {
                    required: ["promptImage"],
                    properties: {
                      promptImage: { type: "string", contentMediaType: "image/png" }
                    }
                  }
                }
              ]
            }
          });
        }
        throw new Error(`Unexpected ${method}`);
      })
    });
    expect((await runwayI2vStrict.getAvailableVideoModels()).map((m) => m.id)).toEqual([
      "i2v-valid-image"
    ]);

    // F104: Krea audio text builders send scalar strings only; array-typed `text` schemas
    // (whether carrying audio `items.contentMediaType` or plain `type: "array"`) stay rejected
    // even when merged with a scalar `inputs.text: { required: true, type: "string" }`.
    const kreaArrayText = new KreaProvider({
      KREA_API_KEY: "krea-r12-f104",
      fetchImpl: mockMcpFetch((method, params, { id }) => {
        if (method === "tools/call" && params.name === "list_models") {
          return jsonRpcResponse(id, {
            structuredContent: {
              models: [
                {
                  id: "krea/speech-array-audio-items",
                  name: "Speech Array Audio Items",
                  inputSchema: {
                    properties: {
                      text: {
                        type: "array",
                        minItems: 2,
                        items: { type: "string", contentMediaType: "audio/wav" }
                      }
                    }
                  },
                  inputs: {
                    text: { required: true, type: "string", contentMediaType: "text/plain" }
                  }
                },
                {
                  id: "krea/speech-plain-array-text",
                  name: "Speech Plain Array Text",
                  inputSchema: {
                    properties: {
                      text: { type: "array", minItems: 2 }
                    }
                  },
                  inputs: {
                    text: { required: true, type: "string" }
                  }
                },
                {
                  id: "krea/speech-valid-scalar",
                  name: "Speech Valid Scalar",
                  inputSchema: {
                    properties: {
                      text: { type: "string", contentMediaType: "text/plain" }
                    }
                  },
                  inputs: {
                    text: { required: true, type: "string" }
                  }
                }
              ]
            }
          });
        }
        throw new Error(`Unexpected ${method}`);
      })
    });
    expect((await kreaArrayText.getAvailableTTSModels()).map((m) => m.id)).toEqual([
      "krea/speech-valid-scalar"
    ]);
  });

  it("enforces positive schemaPermitsScalarString across union arrays, minItems: 1, objects, and integers on Runway i2v (F94) and Krea audio (F104)", async () => {
    const nonScalarSchemas: Array<{ suffix: string; schema: Record<string, unknown> }> = [
      { suffix: "arr-min1", schema: { type: "array", minItems: 1 } },
      { suffix: "union-arr", schema: { type: ["array"] } },
      { suffix: "union-arr-null", schema: { type: ["array", "null"] } },
      { suffix: "object", schema: { type: "object" } },
      { suffix: "integer", schema: { type: "integer" } }
    ];

    // F94: Runway image_to_video rejects every non-scalar promptImage schema, both
    // standalone and when merged with a later scalar `inputs.promptImage: { required: true, type: "string" }`.
    const runwayScalar = new RunwayProvider({
      RUNWAY_ACCESS_TOKEN: "runway-r13-f94",
      fetchImpl: mockMcpFetch((method, params, { id }) => {
        if (method === "tools/list") {
          return jsonRpcResponse(id, { tools: [{ name: "runway_listModels" }] });
        }
        if (method === "tools/call" && params.name === "runway_listModels") {
          return jsonRpcResponse(id, {
            structuredContent: {
              image_to_video: [
                ...nonScalarSchemas.map(({ suffix, schema }) => ({
                  id: `i2v-standalone-${suffix}`,
                  inputSchema: { required: ["promptImage"], properties: { promptImage: schema } }
                })),
                ...nonScalarSchemas.map(({ suffix, schema }) => ({
                  id: `i2v-merged-${suffix}`,
                  inputSchema: { properties: { promptImage: schema } },
                  inputs: { promptImage: { required: true, type: "string" } }
                })),
                {
                  id: "i2v-valid-nullable-string",
                  inputSchema: {
                    required: ["promptImage"],
                    properties: {
                      promptImage: { type: ["string", "null"], contentMediaType: "image/png" }
                    }
                  }
                }
              ]
            }
          });
        }
        throw new Error(`Unexpected ${method}`);
      })
    });
    expect((await runwayScalar.getAvailableVideoModels()).map((m) => m.id)).toEqual([
      "i2v-valid-nullable-string"
    ]);

    // F104: Krea audio text_to_speech rejects every non-scalar `text` / `prompt` schema,
    // both standalone and when merged with `inputs.text: { required: true, type: "string" }`.
    const kreaScalar = new KreaProvider({
      KREA_API_KEY: "krea-r13-f104",
      fetchImpl: mockMcpFetch((method, params, { id }) => {
        if (method === "tools/call" && params.name === "list_models") {
          return jsonRpcResponse(id, {
            structuredContent: {
              models: [
                ...nonScalarSchemas.map(({ suffix, schema }) => ({
                  id: `krea/speech-standalone-${suffix}`,
                  name: `Speech Standalone ${suffix}`,
                  inputSchema: { required: ["text"], properties: { text: schema } }
                })),
                ...nonScalarSchemas.map(({ suffix, schema }) => ({
                  id: `krea/speech-merged-${suffix}`,
                  name: `Speech Merged ${suffix}`,
                  inputSchema: { properties: { text: schema } },
                  inputs: { text: { required: true, type: "string" } }
                })),
                {
                  id: "krea/speech-valid-nullable-string",
                  name: "Speech Valid Nullable String",
                  inputSchema: {
                    required: ["text"],
                    properties: { text: { type: ["string", "null"] } }
                  }
                }
              ]
            }
          });
        }
        throw new Error(`Unexpected ${method}`);
      })
    });
    expect((await kreaScalar.getAvailableTTSModels()).map((m) => m.id)).toEqual([
      "krea/speech-valid-nullable-string"
    ]);
  });

  it("handles boolean false property schemas and recursive oneOf/anyOf/allOf/const/enum/not compositions on Runway and Krea (F108)", async () => {
    const rejectedSchemas: Array<{ suffix: string; schema: unknown }> = [
      { suffix: "oneof-arr-obj", schema: { oneOf: [{ type: "array" }, { type: "object" }] } },
      { suffix: "anyof-arr-null", schema: { anyOf: [{ type: "array" }, { type: "null" }] } },
      { suffix: "allof-int", schema: { allOf: [{ type: "integer" }] } },
      { suffix: "bool-false", schema: false },
      { suffix: "const-num", schema: { const: 42 } },
      { suffix: "enum-nums", schema: { enum: [1, 2] } },
      { suffix: "not-string", schema: { not: { type: "string" } } },
      {
        suffix: "oneof-overlapping-strings",
        schema: { oneOf: [{ type: "string" }, { type: ["string", "null"] }] }
      },
      {
        suffix: "allof-contradictory-consts",
        schema: { allOf: [{ const: "a" }, { const: "b" }] }
      },
      {
        suffix: "allof-const-not-same",
        schema: { allOf: [{ const: "a" }, { not: { const: "a" } }] }
      },
      {
        suffix: "allof-const-oneof-overlap",
        schema: {
          allOf: [{ const: "a" }, { oneOf: [{ type: "string" }, { const: "a" }] }]
        }
      },
      {
        suffix: "allof-contradictory-lengths",
        schema: { allOf: [{ minLength: 2 }, { maxLength: 1 }] }
      }
    ];

    const runwayComposed = new RunwayProvider({
      RUNWAY_ACCESS_TOKEN: "runway-r14-f108",
      fetchImpl: mockMcpFetch((method, params, { id }) => {
        if (method === "tools/list") {
          return jsonRpcResponse(id, { tools: [{ name: "runway_listModels" }] });
        }
        if (method === "tools/call" && params.name === "runway_listModels") {
          return jsonRpcResponse(id, {
            structuredContent: {
              image_to_video: [
                ...rejectedSchemas.map(({ suffix, schema }) => ({
                  id: `i2v-r14-standalone-${suffix}`,
                  inputSchema: { required: ["promptImage"], properties: { promptImage: schema } }
                })),
                ...rejectedSchemas.map(({ suffix, schema }) => ({
                  id: `i2v-r14-merged-${suffix}`,
                  inputSchema: { properties: { promptImage: schema } },
                  inputs: { promptImage: { required: true, type: "string" } }
                })),
                {
                  id: "i2v-r14-valid-anyof",
                  inputSchema: {
                    required: ["promptImage"],
                    properties: {
                      promptImage: { anyOf: [{ type: "string" }, { type: "null" }] }
                    }
                  }
                },
                {
                  id: "i2v-r14-valid-not-int",
                  inputSchema: {
                    required: ["promptImage"],
                    properties: {
                      promptImage: { not: { type: "integer" } }
                    }
                  }
                },
                {
                  id: "i2v-r14-valid-not-overlapping-oneof",
                  inputSchema: {
                    required: ["promptImage"],
                    properties: {
                      promptImage: {
                        not: { oneOf: [{ type: "string" }, { type: ["string", "null"] }] }
                      }
                    }
                  }
                },
                {
                  id: "i2v-r14-valid-allof-const-not-other",
                  inputSchema: {
                    required: ["promptImage"],
                    properties: {
                      promptImage: { allOf: [{ const: "a" }, { not: { const: "b" } }] }
                    }
                  }
                }
              ]
            }
          });
        }
        throw new Error(`Unexpected ${method}`);
      })
    });
    expect((await runwayComposed.getAvailableVideoModels()).map((m) => m.id)).toEqual([
      "i2v-r14-valid-anyof",
      "i2v-r14-valid-not-int",
      "i2v-r14-valid-not-overlapping-oneof",
      "i2v-r14-valid-allof-const-not-other"
    ]);

    const kreaComposed = new KreaProvider({
      KREA_API_KEY: "krea-r14-f108",
      fetchImpl: mockMcpFetch((method, params, { id }) => {
        if (method === "tools/call" && params.name === "list_models") {
          return jsonRpcResponse(id, {
            structuredContent: {
              models: [
                ...rejectedSchemas.map(({ suffix, schema }) => ({
                  id: `krea/speech-r14-standalone-${suffix}`,
                  name: `Speech R14 ${suffix}`,
                  inputSchema: { required: ["text"], properties: { text: schema } }
                })),
                ...rejectedSchemas.map(({ suffix, schema }) => ({
                  id: `krea/speech-r14-merged-${suffix}`,
                  name: `Speech R14 Merged ${suffix}`,
                  inputSchema: { properties: { text: schema } },
                  inputs: { text: { required: true, type: "string" } }
                })),
                {
                  id: "krea/speech-r14-valid-anyof",
                  name: "Speech R14 Valid AnyOf",
                  inputSchema: {
                    required: ["text"],
                    properties: {
                      text: { anyOf: [{ type: "string" }, { type: "null" }] }
                    }
                  }
                },
                {
                  id: "krea/speech-r14-valid-not-int",
                  name: "Speech R14 Valid Not Int",
                  inputSchema: {
                    required: ["text"],
                    properties: {
                      text: { not: { type: "integer" } }
                    }
                  }
                },
                {
                  id: "krea/speech-r14-valid-not-overlapping-oneof",
                  name: "Speech R14 Valid Not Overlapping OneOf",
                  inputSchema: {
                    required: ["text"],
                    properties: {
                      text: {
                        not: { oneOf: [{ type: "string" }, { type: ["string", "null"] }] }
                      }
                    }
                  }
                },
                {
                  id: "krea/speech-r14-valid-allof-const-not-other",
                  name: "Speech R14 Valid AllOf Const Not Other",
                  inputSchema: {
                    required: ["text"],
                    properties: {
                      text: { allOf: [{ const: "a" }, { not: { const: "b" } }] }
                    }
                  }
                }
              ]
            }
          });
        }
        throw new Error(`Unexpected ${method}`);
      })
    });
    expect((await kreaComposed.getAvailableTTSModels()).map((m) => m.id)).toEqual([
      "krea/speech-r14-valid-anyof",
      "krea/speech-r14-valid-not-int",
      "krea/speech-r14-valid-not-overlapping-oneof",
      "krea/speech-r14-valid-allof-const-not-other"
    ]);
  });
});
