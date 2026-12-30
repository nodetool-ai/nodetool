import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Command } from "commander";
import { registerMcpConnectionCommands } from "../src/commands/connections.js";

interface MockCall {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

function makeMockFetch(
  handler: (call: MockCall) => Response | Promise<Response>
): { fetchImpl: typeof fetch; calls: MockCall[] } {
  const calls: MockCall[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    const method = (init?.method ?? "GET").toUpperCase();
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => {
      headers[k] = v;
    });
    const body =
      typeof init?.body === "string" && init.body.length > 0
        ? JSON.parse(init.body)
        : undefined;
    const call: MockCall = { method, url, headers, body };
    calls.push(call);
    return handler(call);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" }
  });
}

describe("nodetool mcp connections CLI", () => {
  let stdoutLines: string[];
  let stderrLines: string[];

  beforeEach(() => {
    stdoutLines = [];
    stderrLines = [];
    vi.spyOn(console, "log").mockImplementation((...args) => {
      stdoutLines.push(args.map(String).join(" "));
    });
    vi.spyOn(console, "error").mockImplementation((...args) => {
      stderrLines.push(args.map(String).join(" "));
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = undefined;
  });

  async function runCli(
    argv: string[],
    fetchImpl: typeof fetch
  ): Promise<number | undefined> {
    const program = new Command();
    program.exitOverride();
    const mcp = program.command("mcp");
    registerMcpConnectionCommands(mcp, { fetchImpl });
    process.exitCode = undefined;
    await program.parseAsync(["mcp", ...argv], { from: "user" });
    const code = process.exitCode;
    process.exitCode = undefined;
    return code;
  }

  it("lists connections and presets as JSON and strips any sensitive token fields", async () => {
    const { fetchImpl, calls } = makeMockFetch((call) => {
      if (call.url.endsWith("/trpc/externalMcp.listConnections")) {
        return jsonResponse({
          result: {
            data: {
              connections: [
                {
                  id: "conn-1",
                  server_id: "kling_ai",
                  resource: "https://kling.ai/mcp",
                  issuer: "https://auth.kling.ai",
                  client_id: "client-1",
                  granted_scopes: ["generation.create", "generation.read"],
                  token_type: "Bearer",
                  expires_at: "2027-01-01T00:00:00.000Z",
                  account_ref: "acct-kling-1",
                  account_label: "alice@example.com",
                  state: "connected",
                  generation_enabled: true,
                  background_enabled: false,
                  // Defensive check: even if a misbehaving server returned a token, CLI strips it.
                  access_token: "LEAKED-TOKEN-DO-NOT-PRINT",
                  refresh_token: "LEAKED-REFRESH-DO-NOT-PRINT"
                }
              ]
            }
          }
        });
      }
      if (call.url.endsWith("/trpc/externalMcp.presets")) {
        return jsonResponse({
          result: {
            data: {
              presets: [
                {
                  id: "kling_ai",
                  service: "kling",
                  providerId: "kling_mcp",
                  displayName: "Kling AI",
                  mcpUrl: "https://kling.ai/mcp",
                  scopes: ["generation.create", "generation.read"]
                }
              ]
            }
          }
        });
      }
      return jsonResponse({ error: "unexpected" }, 404);
    });

    const code = await runCli(
      [
        "connections",
        "list",
        "--api-url",
        "http://127.0.0.1:8888",
        "--token",
        "cli-bearer-secret",
        "--json"
      ],
      fetchImpl
    );

    expect(code).toBeUndefined();
    expect(calls).toHaveLength(2);
    expect(calls[0]?.headers.authorization).toBe("Bearer cli-bearer-secret");

    const rawOut = stdoutLines.join("\n");
    expect(rawOut).not.toContain("LEAKED-TOKEN-DO-NOT-PRINT");
    expect(rawOut).not.toContain("LEAKED-REFRESH-DO-NOT-PRINT");
    expect(rawOut).not.toContain("cli-bearer-secret");

    const parsed = JSON.parse(rawOut);
    expect(parsed.connections).toHaveLength(1);
    expect(parsed.connections[0]).toMatchObject({
      server_id: "kling_ai",
      state: "connected",
      account_label: "alice@example.com",
      generation_enabled: true,
      background_enabled: false
    });
    expect(parsed.presets).toHaveLength(1);
  });

  it("starts and completes OAuth connect flow via /api/oauth/mcp/start and /complete", async () => {
    const { fetchImpl, calls } = makeMockFetch((call) => {
      if (call.url.endsWith("/api/oauth/mcp/start")) {
        return jsonResponse({
          auth_url: "https://auth.kling.ai/authorize?state=st-1",
          state: "st-1",
          redirect_uri: "http://127.0.0.1:7777/api/oauth/mcp/callback",
          manual: true,
          server_id: "kling_ai",
          registration_mode: "dcr",
          scopes: ["generation.create", "generation.read"]
        });
      }
      if (call.url.endsWith("/api/oauth/mcp/complete")) {
        return jsonResponse({
          success: true,
          server_id: "kling_ai",
          connection: {
            id: "conn-1",
            server_id: "kling_ai",
            resource: "https://kling.ai/mcp",
            issuer: "https://auth.kling.ai",
            client_id: "client-1",
            granted_scopes: ["generation.create"],
            token_type: "Bearer",
            expires_at: null,
            account_ref: "acct-1",
            account_label: "alice@example.com",
            state: "connected",
            generation_enabled: false,
            background_enabled: false
          },
          tools: [{ name: "text_to_video" }]
        });
      }
      return jsonResponse({ error: "unexpected" }, 404);
    });

    const startCode = await runCli(
      [
        "connections",
        "connect",
        "kling_ai",
        "--manual",
        "--scopes",
        "generation.create,generation.read",
        "--json"
      ],
      fetchImpl
    );
    expect(startCode).toBeUndefined();
    expect(calls[0]).toMatchObject({
      method: "POST",
      url: "http://127.0.0.1:7777/api/oauth/mcp/start",
      body: {
        server_id: "kling_ai",
        scopes: ["generation.create", "generation.read"],
        manual: true
      }
    });
    expect(JSON.parse(stdoutLines.join("\n"))).toMatchObject({
      server_id: "kling_ai",
      registration_mode: "dcr"
    });

    stdoutLines = [];
    const completeCode = await runCli(
      [
        "connections",
        "connect",
        "kling_ai",
        "--redirect-url",
        "http://127.0.0.1:7777/api/oauth/mcp/callback?code=abc&state=st-1&iss=https%3A%2F%2Fauth.kling.ai",
        "--json"
      ],
      fetchImpl
    );
    expect(completeCode).toBeUndefined();
    expect(calls[1]).toMatchObject({
      method: "POST",
      url: "http://127.0.0.1:7777/api/oauth/mcp/complete",
      body: {
        redirect_url:
          "http://127.0.0.1:7777/api/oauth/mcp/callback?code=abc&state=st-1&iss=https%3A%2F%2Fauth.kling.ai"
      }
    });
    expect(JSON.parse(stdoutLines.join("\n"))).toMatchObject({
      success: true,
      server_id: "kling_ai",
      tools: [{ name: "text_to_video" }]
    });
  });

  it("tests a connection and exits 1 when the server reports reconnect_required", async () => {
    const { fetchImpl } = makeMockFetch((call) => {
      const payload = call.body as { server_id?: string };
      if (payload.server_id === "kling_ai") {
        return jsonResponse({
          result: {
            data: {
              server_id: "kling_ai",
              ok: true,
              state: "connected",
              tools: [{ name: "text_to_image" }, { name: "text_to_video" }],
              error: null
            }
          }
        });
      }
      return jsonResponse({
        result: {
          data: {
            server_id: "elevenlabs",
            ok: false,
            state: "reconnect_required",
            tools: [],
            error: "Session expired. Reconnect ElevenLabs."
          }
        }
      });
    });

    const okCode = await runCli(
      ["connections", "test", "kling_ai", "--json"],
      fetchImpl
    );
    expect(okCode).toBeUndefined();
    expect(JSON.parse(stdoutLines.join("\n"))).toMatchObject({
      ok: true,
      state: "connected"
    });

    stdoutLines = [];
    const failCode = await runCli(
      ["connections", "test", "elevenlabs", "--json"],
      fetchImpl
    );
    expect(failCode).toBe(1);
    expect(JSON.parse(stdoutLines.join("\n"))).toMatchObject({
      ok: false,
      state: "reconnect_required"
    });
  });

  it("disconnects a connection via POST /api/oauth/mcp/disconnect", async () => {
    const { fetchImpl, calls } = makeMockFetch(() =>
      jsonResponse({
        success: true,
        removed: true,
        remote_revoked: true
      })
    );

    const code = await runCli(
      ["connections", "disconnect", "kling_ai", "--json"],
      fetchImpl
    );
    expect(code).toBeUndefined();
    expect(calls[0]).toMatchObject({
      method: "POST",
      url: "http://127.0.0.1:7777/api/oauth/mcp/disconnect",
      body: { server_id: "kling_ai" }
    });
    expect(JSON.parse(stdoutLines.join("\n"))).toEqual({
      success: true,
      removed: true,
      remote_revoked: true
    });
  });
});
