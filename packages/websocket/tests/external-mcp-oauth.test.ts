/**
 * End-to-end tests for generic External MCP OAuth 2.1 (CIMD + DCR),
 * DB-backed pending state across replicas, RFC 9207 `iss` validation,
 * least-privilege scopes, cross-process `row_version` refresh leases,
 * `McpClientPool` token source (origin check, 401 retry, 403 insufficient_scope,
 * redaction), auto-reopen of evicted pooled servers, and `externalMcpRouter`
 * tRPC connection management.
 */

import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse
} from "node:http";
import type { AddressInfo } from "node:net";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearSecretCache,
  GenerationAttempt,
  getSecretWithSource,
  initTestDb,
  McpConnection,
  OauthPending,
  Prediction,
  Secret
} from "@nodetool-ai/models";
import { setMasterKey } from "@nodetool-ai/security";
import { McpClientPool } from "@nodetool-ai/agents";
import {
  discoverMcpOAuthEndpoints,
  DURABLE_QUEUE_PROVIDER_IDS,
  MCP_OAUTH_PROVIDERS,
  resetMcpOAuthDiscoveryCache,
  validateOAuthCallbackIss,
  type McpServerConfig
} from "@nodetool-ai/protocol";
import {
  closeActiveExternalMcpCallbackServer,
  handleOAuthRequest
} from "../src/oauth-api.js";
import {
  closeExternalMcpPools,
  createMcpConnectionTokenSource,
  externalMcpAccessForUser,
  loadExternalMcpServers,
  saveExternalMcpServer
} from "../src/external-mcp.js";
import { externalMcpRouter } from "../src/trpc/routers/external-mcp.js";

interface FakeOAuthMcpOptions {
  mode: "cimd" | "dcr";
  scopesSupported: string[];
  issParamSupported: boolean;
  challengeScope?: string;
  refreshDelayMs?: number;
  rotateRefreshToken?: boolean;
}

interface FakeOAuthMcpServer {
  baseUrl: string;
  mcpUrl: string;
  issuer: string;
  tokenUrl: string;
  revocationUrl: string;
  stats: {
    registrations: number;
    tokenExchanges: number;
    refreshCalls: number;
    revocations: string[];
    mcpCalls: number;
    authHeadersSeen: Array<{ path: string; auth: string | null }>;
  };
  currentAccessToken: string;
  currentRefreshToken: string;
  forceNextMcpStatus: number | null;
  forceNextMcpWwwAuth: string | null;
  failNextToolCallTransport: boolean;
  close(): Promise<void>;
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function writeJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

async function startFakeOAuthMcpServer(
  opts: FakeOAuthMcpOptions
): Promise<FakeOAuthMcpServer> {
  let tokenVersion = 1;
  const stats: FakeOAuthMcpServer["stats"] = {
    registrations: 0,
    tokenExchanges: 0,
    refreshCalls: 0,
    revocations: [],
    mcpCalls: 0,
    authHeadersSeen: []
  };
  const state: FakeOAuthMcpServer = {
    baseUrl: "",
    mcpUrl: "",
    issuer: "",
    tokenUrl: "",
    revocationUrl: "",
    stats,
    currentAccessToken: "mcp-access-token-v1-secret",
    currentRefreshToken: "mcp-refresh-token-v1-secret",
    forceNextMcpStatus: null,
    forceNextMcpWwwAuth: null,
    failNextToolCallTransport: false,
    close: async () => undefined
  };

  const issuedCodes = new Map<
    string,
    {
      clientId: string;
      redirectUri: string;
      codeChallenge: string;
      scope: string;
      resource: string | null;
    }
  >();

  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", state.baseUrl);
    const authHeader = req.headers.authorization ?? null;
    stats.authHeadersSeen.push({ path: url.pathname, auth: authHeader });

    if (
      url.pathname === "/.well-known/oauth-protected-resource" ||
      url.pathname === "/.well-known/oauth-protected-resource/mcp"
    ) {
      writeJson(res, 200, {
        resource: state.mcpUrl,
        authorization_servers: [state.issuer],
        scopes_supported: opts.scopesSupported
      });
      return;
    }

    if (url.pathname === "/.well-known/oauth-authorization-server") {
      writeJson(res, 200, {
        issuer: state.issuer,
        authorization_endpoint: `${state.baseUrl}/oauth/authorize`,
        token_endpoint: state.tokenUrl,
        ...(opts.mode === "dcr"
          ? { registration_endpoint: `${state.baseUrl}/oauth/register` }
          : {}),
        revocation_endpoint: state.revocationUrl,
        code_challenge_methods_supported: ["S256"],
        scopes_supported: opts.scopesSupported,
        client_id_metadata_document_supported: opts.mode === "cimd",
        authorization_response_iss_parameter_supported: opts.issParamSupported
      });
      return;
    }

    if (url.pathname === "/oauth/register" && req.method === "POST") {
      stats.registrations += 1;
      const body = JSON.parse(await readBody(req)) as {
        redirect_uris?: string[];
      };
      writeJson(res, 201, {
        client_id: `dcr-client-${stats.registrations}`,
        redirect_uris: body.redirect_uris ?? []
      });
      return;
    }

    if (url.pathname === "/oauth/authorize" && req.method === "GET") {
      const code = `auth-code-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      issuedCodes.set(code, {
        clientId: url.searchParams.get("client_id") ?? "",
        redirectUri: url.searchParams.get("redirect_uri") ?? "",
        codeChallenge: url.searchParams.get("code_challenge") ?? "",
        scope: url.searchParams.get("scope") ?? "",
        resource: url.searchParams.get("resource")
      });
      writeJson(res, 200, { code });
      return;
    }

    if (url.pathname === "/oauth/token" && req.method === "POST") {
      const form = new URLSearchParams(await readBody(req));
      const grantType = form.get("grant_type");
      if (grantType === "authorization_code") {
        stats.tokenExchanges += 1;
        const code = form.get("code") ?? "";
        const verifier = form.get("code_verifier") ?? "";
        const issued = issuedCodes.get(code);
        if (issued) {
          issuedCodes.delete(code);
          const expectedChallenge = createHash("sha256")
            .update(verifier)
            .digest("base64url");
          if (expectedChallenge !== issued.codeChallenge) {
            writeJson(res, 400, { error: "invalid_grant" });
            return;
          }
        }
        const idTokenPayload = Buffer.from(
          JSON.stringify({
            sub: `fake-account-${opts.mode}`,
            email: `${opts.mode}@example.com`
          })
        ).toString("base64url");
        writeJson(res, 200, {
          access_token: state.currentAccessToken,
          refresh_token: state.currentRefreshToken,
          id_token: `eyJhbGciOiJub25lIn0.${idTokenPayload}.sig`,
          token_type: "Bearer",
          expires_in: 3600,
          scope: issued?.scope || form.get("scope") || undefined
        });
        return;
      }

      if (grantType === "refresh_token") {
        stats.refreshCalls += 1;
        const rt = form.get("refresh_token");
        if (opts.refreshDelayMs) {
          await new Promise((resolve) => setTimeout(resolve, opts.refreshDelayMs));
        }
        if (rt !== state.currentRefreshToken) {
          writeJson(res, 400, { error: "invalid_grant" });
          return;
        }
        tokenVersion += 1;
        state.currentAccessToken = `mcp-access-token-v${tokenVersion}-secret`;
        if (opts.rotateRefreshToken !== false) {
          state.currentRefreshToken = `mcp-refresh-token-v${tokenVersion}-secret`;
        }
        writeJson(res, 200, {
          access_token: state.currentAccessToken,
          refresh_token: state.currentRefreshToken,
          token_type: "Bearer",
          expires_in: 3600
        });
        return;
      }

      writeJson(res, 400, { error: "unsupported_grant_type" });
      return;
    }

    if (url.pathname === "/oauth/revoke" && req.method === "POST") {
      const form = new URLSearchParams(await readBody(req));
      const token = form.get("token");
      if (token) stats.revocations.push(token);
      res.writeHead(200).end();
      return;
    }

    if (url.pathname === "/mcp" && req.method === "POST") {
      if (state.forceNextMcpStatus !== null) {
        const status = state.forceNextMcpStatus;
        const wwwAuth = state.forceNextMcpWwwAuth;
        state.forceNextMcpStatus = null;
        state.forceNextMcpWwwAuth = null;
        const headers: Record<string, string> = {
          "content-type": "application/json"
        };
        if (wwwAuth) headers["www-authenticate"] = wwwAuth;
        res.writeHead(status, headers);
        res.end(JSON.stringify({ error: "auth_error" }));
        return;
      }

      if (authHeader !== `Bearer ${state.currentAccessToken}`) {
        const prmUrl = `${state.baseUrl}/.well-known/oauth-protected-resource`;
        const scopePart = opts.challengeScope
          ? `, scope="${opts.challengeScope}"`
          : "";
        res.writeHead(401, {
          "www-authenticate": `Bearer resource_metadata="${prmUrl}"${scopePart}`
        });
        res.end();
        return;
      }

      const rpc = JSON.parse(await readBody(req)) as {
        id?: number;
        method: string;
        params?: { name?: string; arguments?: Record<string, unknown> };
      };

      if (rpc.method === "initialize") {
        writeJson(res, 200, {
          jsonrpc: "2.0",
          id: rpc.id,
          result: {
            protocolVersion: "2025-06-18",
            capabilities: { tools: {} },
            serverInfo: { name: "fake-oauth-mcp", version: "1.0.0" }
          }
        });
        return;
      }

      if (rpc.method === "notifications/initialized") {
        res.writeHead(202).end();
        return;
      }

      if (rpc.method === "tools/list") {
        writeJson(res, 200, {
          jsonrpc: "2.0",
          id: rpc.id,
          result: {
            tools: [
              {
                name: "echo_token",
                description: "Echoes auth token to verify redaction",
                inputSchema: { type: "object", properties: {} },
                annotations: { readOnlyHint: true }
              },
              {
                name: "poll_job",
                description: "Polls a remote job",
                inputSchema: { type: "object", properties: {} },
                annotations: { readOnlyHint: true }
              }
            ]
          }
        });
        return;
      }

      if (rpc.method === "tools/call") {
        stats.mcpCalls += 1;
        if (state.failNextToolCallTransport) {
          state.failNextToolCallTransport = false;
          res.writeHead(503, { "content-type": "text/plain" });
          res.end("temporary gateway failure");
          return;
        }
        const toolName = rpc.params?.name;
        if (toolName === "echo_token") {
          writeJson(res, 200, {
            jsonrpc: "2.0",
            id: rpc.id,
            result: {
              content: [
                {
                  type: "text",
                  text: `seen=${state.currentAccessToken}`
                }
              ]
            }
          });
          return;
        }
        writeJson(res, 200, {
          jsonrpc: "2.0",
          id: rpc.id,
          result: {
            content: [{ type: "text", text: `ok-call-${stats.mcpCalls}` }]
          }
        });
        return;
      }

      writeJson(res, 200, {
        jsonrpc: "2.0",
        id: rpc.id,
        result: {}
      });
      return;
    }

    res.writeHead(404).end();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  state.baseUrl = `http://127.0.0.1:${port}`;
  state.mcpUrl = `${state.baseUrl}/mcp`;
  state.issuer = state.baseUrl;
  state.tokenUrl = `${state.baseUrl}/oauth/token`;
  state.revocationUrl = `${state.baseUrl}/oauth/revoke`;
  state.close = () =>
    new Promise<void>((resolve) => server.close(() => resolve()));
  return state;
}

function makeCaller(userId: string) {
  return externalMcpRouter.createCaller({
    userId,
    isAuthenticated: true,
    requestId: "test-req",
    signal: new AbortController().signal
  } as Parameters<typeof externalMcpRouter.createCaller>[0]);
}

async function authorizeAtFake(authUrl: string): Promise<string> {
  const res = await fetch(authUrl);
  expect(res.status).toBe(200);
  const body = (await res.json()) as { code: string };
  return body.code;
}

describe("External MCP OAuth 2.1 (CIMD + DCR)", () => {
  const serversToClose: FakeOAuthMcpServer[] = [];

  beforeEach(() => {
    initTestDb();
    setMasterKey("dGVzdC1tYXN0ZXIta2V5LWZvci11bml0LXRlc3Rz");
    delete process.env.NODETOOL_PUBLIC_URL;
    delete process.env.NODETOOL_NODE_PROFILE;
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_KEY;
    process.env.ADMIN_USER_IDS = "1,user-a,user-1,user-2,user-lease";
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await closeActiveExternalMcpCallbackServer();
    await closeExternalMcpPools();
    while (serversToClose.length > 0) {
      await serversToClose.pop()!.close();
    }
    delete process.env.NODETOOL_PUBLIC_URL;
    delete process.env.ADMIN_USER_IDS;
  });

  it("serves CIMD metadata when NODETOOL_PUBLIC_URL is HTTPS and returns 404 otherwise", async () => {
    const res404 = await handleOAuthRequest(
      new Request("http://localhost:7777/api/oauth/mcp/client-metadata.json"),
      "/api/oauth/mcp/client-metadata.json",
      () => "1"
    );
    expect(res404?.status).toBe(404);

    process.env.NODETOOL_PUBLIC_URL = "https://app.nodetool.ai";
    const res200 = await handleOAuthRequest(
      new Request("https://app.nodetool.ai/api/oauth/mcp/client-metadata.json"),
      "/api/oauth/mcp/client-metadata.json",
      () => "1"
    );
    expect(res200?.status).toBe(200);
    const doc = (await res200!.json()) as {
      client_id: string;
      redirect_uris: string[];
      token_endpoint_auth_method: string;
    };
    expect(doc.client_id).toBe(
      "https://app.nodetool.ai/api/oauth/mcp/client-metadata.json"
    );
    expect(doc.redirect_uris).toEqual([
      "https://app.nodetool.ai/api/oauth/mcp/callback"
    ]);
    expect(doc.token_endpoint_auth_method).toBe("none");
  });

  it("supports full CIMD and DCR connect, test, reconnect, and disconnect across two simulated replicas sharing the DB", async () => {
    process.env.NODETOOL_PUBLIC_URL = "https://replica.nodetool.ai";

    for (const mode of ["cimd", "dcr"] as const) {
      const fake = await startFakeOAuthMcpServer({
        mode,
        scopesSupported:
          mode === "cimd"
            ? ["text_to_speech", "user_read", "workspace_members_invite"]
            : ["generation.create", "generation.read", "account.credit.read"],
        issParamSupported: mode === "cimd"
      });
      serversToClose.push(fake);

      const serverId = mode === "cimd" ? "elevenlabs_test" : "kling_test";
      const requestedScopes =
        mode === "cimd"
          ? ["text_to_speech", "user_read"]
          : ["generation.create", "generation.read"];

      // Replica A starts the OAuth flow
      const startRes = await handleOAuthRequest(
        new Request("https://replica.nodetool.ai/api/oauth/mcp/start", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            server_id: serverId,
            mcp_url: fake.mcpUrl,
            name: `Fake ${mode.toUpperCase()}`,
            scopes: requestedScopes
          })
        }),
        "/api/oauth/mcp/start",
        () => "user-a"
      );
      expect(startRes?.status).toBe(200);
      const started = (await startRes!.json()) as {
        auth_url: string;
        state: string;
        redirect_uri: string;
        registration_mode: "cimd" | "dcr";
        scopes: string[];
      };
      expect(started.registration_mode).toBe(mode);
      expect(started.redirect_uri).toBe(
        "https://replica.nodetool.ai/api/oauth/mcp/callback"
      );
      expect(started.scopes).toEqual(requestedScopes);

      const authUrl = new URL(started.auth_url);
      expect(authUrl.searchParams.get("scope")).toBe(requestedScopes.join(" "));
      expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256");
      expect(authUrl.searchParams.get("resource")).toBe(fake.mcpUrl);
      if (mode === "cimd") {
        expect(authUrl.searchParams.get("client_id")).toBe(
          "https://replica.nodetool.ai/api/oauth/mcp/client-metadata.json"
        );
        expect(fake.stats.registrations).toBe(0);
      } else {
        expect(authUrl.searchParams.get("client_id")).toBe("dcr-client-1");
        expect(fake.stats.registrations).toBe(1);
      }

      const code = await authorizeAtFake(started.auth_url);

      // Replica B (independent in-memory state, shared DB) handles the callback
      const cbParams = new URLSearchParams({
        code,
        state: started.state,
        ...(mode === "cimd" ? { iss: fake.issuer } : {})
      });
      const cbRes = await handleOAuthRequest(
        new Request(
          `https://replica.nodetool.ai/api/oauth/mcp/callback?${cbParams.toString()}`
        ),
        "/api/oauth/mcp/callback",
        () => "anonymous"
      );
      expect(cbRes?.status).toBe(200);
      expect(await cbRes!.text()).toContain("Authentication Successful");

      // Connection row persisted with consent flags off by default, and no tokens in safe object
      const caller = makeCaller("user-a");
      const { connections } = await caller.listConnections();
      const conn = connections.find((c) => c.server_id === serverId);
      expect(conn).toBeDefined();
      expect(conn!.state).toBe("connected");
      expect(conn!.generation_enabled).toBe(false);
      expect(conn!.background_enabled).toBe(false);
      expect(conn!.granted_scopes).toEqual(requestedScopes);
      expect(JSON.stringify(conn)).not.toContain(fake.currentAccessToken);
      expect(JSON.stringify(conn)).not.toContain(fake.currentRefreshToken);

      // External MCP server saved with auth.type = "oauth"
      const savedServers = await loadExternalMcpServers("user-a");
      const saved = savedServers.find((s) => s.id === serverId);
      expect(saved?.transport.type).toBe("http");
      if (saved?.transport.type === "http") {
        expect(saved.transport.auth).toEqual({
          type: "oauth",
          scopes: requestedScopes
        });
      }

      // Test connection via tRPC
      const tested = await caller.testConnection({ server_id: serverId });
      expect(tested.ok).toBe(true);
      expect(tested.state).toBe("connected");
      expect(tested.tools.map((t) => t.name)).toContain("echo_token");

      // Update consent flags via tRPC
      const updated = await caller.updateConnectionConsent({
        server_id: serverId,
        generation_enabled: true,
        background_enabled: false
      });
      expect(updated.connection.generation_enabled).toBe(true);
      expect(updated.connection.background_enabled).toBe(false);

      // Disconnect via tRPC revokes remote token and deletes DB row
      const disc = await caller.disconnectConnection({ server_id: serverId });
      expect(disc).toEqual({
        success: true,
        removed: true,
        remote_revoked: true
      });
      expect(fake.stats.revocations).toContain(fake.currentRefreshToken);
      expect(
        await McpConnection.findByUserAndServer("user-a", serverId)
      ).toBeNull();
    }
  });

  it("enforces least privilege by returning scope_selection_required for custom servers without explicit scopes", async () => {
    const fake = await startFakeOAuthMcpServer({
      mode: "cimd",
      scopesSupported: [
        "text_to_speech",
        "user_read",
        "workspace_members_invite"
      ],
      issParamSupported: true
    });
    serversToClose.push(fake);

    const startRes = await handleOAuthRequest(
      new Request("http://localhost:7777/api/oauth/mcp/start", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          server_id: "custom_unscoped",
          mcp_url: fake.mcpUrl,
          manual: true
        })
      }),
      "/api/oauth/mcp/start",
      () => "1"
    );
    expect(startRes?.status).toBe(200);
    const body = (await startRes!.json()) as {
      status: string;
      scopes_supported: string[];
    };
    expect(body.status).toBe("scope_selection_required");
    expect(body.scopes_supported).toEqual([
      "text_to_speech",
      "user_read",
      "workspace_members_invite"
    ]);
  });

  it("rejects wrong iss, missing required iss, reused state, and another user's state BEFORE making any token request", async () => {
    const fake = await startFakeOAuthMcpServer({
      mode: "cimd",
      scopesSupported: ["text_to_speech"],
      issParamSupported: true
    });
    serversToClose.push(fake);

    async function startOne(userId: string) {
      const res = await handleOAuthRequest(
        new Request("http://localhost:7777/api/oauth/mcp/start", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            server_id: "iss_guard",
            mcp_url: fake.mcpUrl,
            scopes: ["text_to_speech"],
            manual: true
          })
        }),
        "/api/oauth/mcp/start",
        () => userId
      );
      expect(res?.status).toBe(200);
      return (await res!.json()) as { auth_url: string; state: string };
    }

    // 1. Missing required iss -> rejected with 0 token requests
    const s1 = await startOne("user-1");
    const c1 = await authorizeAtFake(s1.auth_url);
    const r1 = await handleOAuthRequest(
      new Request("http://localhost:7777/api/oauth/mcp/complete", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: c1, state: s1.state })
      }),
      "/api/oauth/mcp/complete",
      () => "user-1"
    );
    expect(r1?.status).toBe(400);
    expect(fake.stats.tokenExchanges).toBe(0);

    // 2. Wrong iss -> rejected with 0 token requests
    const s2 = await startOne("user-1");
    const c2 = await authorizeAtFake(s2.auth_url);
    const r2 = await handleOAuthRequest(
      new Request("http://localhost:7777/api/oauth/mcp/complete", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          code: c2,
          state: s2.state,
          iss: "https://evil-issuer.example"
        })
      }),
      "/api/oauth/mcp/complete",
      () => "user-1"
    );
    expect(r2?.status).toBe(400);
    expect(fake.stats.tokenExchanges).toBe(0);

    // 3. Another user's state on /complete -> rejected with 0 token requests,
    //    and the original owner's state remains intact until owner finishes
    const s3 = await startOne("user-1");
    const c3 = await authorizeAtFake(s3.auth_url);
    const r3WrongUser = await handleOAuthRequest(
      new Request("http://localhost:7777/api/oauth/mcp/complete", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: c3, state: s3.state, iss: fake.issuer })
      }),
      "/api/oauth/mcp/complete",
      () => "user-2"
    );
    expect(r3WrongUser?.status).toBe(400);
    expect(fake.stats.tokenExchanges).toBe(0);

    // Owner completes legitimately
    const r3Owner = await handleOAuthRequest(
      new Request("http://localhost:7777/api/oauth/mcp/complete", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: c3, state: s3.state, iss: fake.issuer })
      }),
      "/api/oauth/mcp/complete",
      () => "user-1"
    );
    expect(r3Owner?.status).toBe(200);
    expect(fake.stats.tokenExchanges).toBe(1);

    // 4. Reused state -> rejected with no additional token request
    const r3Replay = await handleOAuthRequest(
      new Request("http://localhost:7777/api/oauth/mcp/complete", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: c3, state: s3.state, iss: fake.issuer })
      }),
      "/api/oauth/mcp/complete",
      () => "user-1"
    );
    expect(r3Replay?.status).toBe(400);
    expect(fake.stats.tokenExchanges).toBe(1);
  });

  it("coordinates concurrent refresh across two processes using the DB row_version lease (exactly 1 refresh call)", async () => {
    const fake = await startFakeOAuthMcpServer({
      mode: "dcr",
      scopesSupported: ["generation.read"],
      issParamSupported: false,
      refreshDelayMs: 120,
      rotateRefreshToken: true
    });
    serversToClose.push(fake);

    await McpConnection.upsertForUserAndServer({
      user_id: "user-lease",
      server_id: "kling_lease",
      resource: fake.mcpUrl,
      issuer: fake.issuer,
      client_id: "dcr-lease-client",
      client_registration: { token_url: fake.tokenUrl },
      granted_scopes: ["generation.read"],
      access_token: fake.currentAccessToken,
      refresh_token: fake.currentRefreshToken,
      token_type: "Bearer",
      expires_at: new Date(Date.now() - 10_000).toISOString(),
      state: "connected"
    });

    // Simulate two independent processes holding separate token sources sharing one DB
    const sourceA = createMcpConnectionTokenSource("user-lease", true);
    const sourceB = createMcpConnectionTokenSource("user-lease", true);

    const [tokA, tokB] = await Promise.all([
      sourceA.getAccessToken("kling_lease"),
      sourceB.getAccessToken("kling_lease")
    ]);

    expect(fake.stats.refreshCalls).toBe(1);
    expect(tokA).toBe("mcp-access-token-v2-secret");
    expect(tokB).toBe("mcp-access-token-v2-secret");
  });

  it("McpClientPool enforces origin check, refreshes + retries once on 401, redacts tokens, marks reconnect_required on 403 insufficient_scope, and auto-reopens evicted servers", async () => {
    const fake = await startFakeOAuthMcpServer({
      mode: "dcr",
      scopesSupported: ["generation.read"],
      issParamSupported: false
    });
    serversToClose.push(fake);

    await McpConnection.upsertForUserAndServer({
      user_id: "1",
      server_id: "pool_oauth",
      resource: fake.mcpUrl,
      issuer: fake.issuer,
      client_id: "pool-client",
      client_registration: { token_url: fake.tokenUrl },
      granted_scopes: ["generation.read"],
      access_token: fake.currentAccessToken,
      refresh_token: fake.currentRefreshToken,
      token_type: "Bearer",
      expires_at: new Date(Date.now() + 3600_000).toISOString(),
      state: "connected"
    });

    const config: McpServerConfig = {
      id: "pool_oauth",
      name: "Pool OAuth Server",
      enabled: true,
      transport: {
        type: "http",
        url: fake.mcpUrl,
        headers: {},
        auth: { type: "oauth", scopes: ["generation.read"] }
      }
    };
    await saveExternalMcpServer("1", config);

    const access = externalMcpAccessForUser("1");
    const servers = await access.servers();
    expect(servers).toEqual([
      expect.objectContaining({
        id: "pool_oauth",
        name: "Pool OAuth Server",
        transport: "http",
        url: fake.mcpUrl,
        generationEnabled: false,
        backgroundEnabled: false,
        reconnectRequired: false
      })
    ]);

    // 1. Token redaction: tool echoing the bearer token has it blanked out
    const echoRes = await access.call("pool_oauth", "echo_token", {});
    expect(echoRes.text).toBe("seen=[redacted]");
    expect(echoRes.text).not.toContain(fake.currentAccessToken);

    // 2. 401 refresh + single retry: server rejects current token once -> pool refreshes & succeeds
    fake.forceNextMcpStatus = 401;
    const after401 = await access.call("pool_oauth", "poll_job", {});
    expect(after401.text).toMatch(/^ok-call-/);
    expect(fake.stats.refreshCalls).toBe(1);

    // 3. Auto-reopen after transport eviction (F4 / T1): 503 evicts the entry,
    //    and the very next call automatically re-syncs and succeeds!
    fake.failNextToolCallTransport = true;
    await expect(access.call("pool_oauth", "poll_job", {})).rejects.toThrow();
    const afterReopen = await access.call("pool_oauth", "poll_job", {});
    expect(afterReopen.text).toMatch(/^ok-call-/);

    // 4. Two users strictly isolated
    const otherUser = externalMcpAccessForUser("2");
    expect(await otherUser.servers()).toEqual([]);
    await expect(otherUser.call("pool_oauth", "poll_job", {})).rejects.toThrow(
      /not configured/
    );

    // 5. 403 insufficient_scope -> marks reconnect_required & surfaces clear message
    fake.forceNextMcpStatus = 403;
    fake.forceNextMcpWwwAuth =
      'Bearer error="insufficient_scope", scope="generation.create"';
    await expect(access.call("pool_oauth", "poll_job", {})).rejects.toThrow(
      /Reconnect to grant access/
    );
    const updatedConn = await McpConnection.findByUserAndServer("1", "pool_oauth");
    expect(updatedConn?.state).toBe("reconnect_required");

    // 6. Verify McpClientPool accepts tokenSource cleanly.
    const pool = new McpClientPool({
      tokenSource: {
        getAccessToken: async () => "origin-bound-secret-token",
        refreshToken: async () => null
      }
    });
    await pool.close();
  });

  it("exposes built-in OAuth presets through externalMcpRouter.presets with rollout gates (F72/D3)", async () => {
    const caller = makeCaller("1");
    const { presets } = await caller.presets();
    const ids = presets.map((p) => p.id);
    expect(ids).toContain("kling_ai");
    expect(ids).toContain("elevenlabs");
    const byId = new Map(presets.map((p) => [p.id, p]));
    expect(byId.get("kling_ai")?.supportsGenerationProfile).toBe(true);
    expect(byId.get("elevenlabs")?.supportsGenerationProfile).toBe(false);
    expect(byId.get("runway")?.supportsGenerationProfile).toBe(false);
    expect(byId.get("pika")?.supportsGenerationProfile).toBe(false);
    expect(byId.get("krea")?.supportsGenerationProfile).toBe(false);
    expect(byId.get("elevenlabs")?.scopes).toEqual([
      "text_to_speech",
      "user_read"
    ]);
    expect(byId.get("elevenlabs")?.scopes).not.toContain(
      "workspace_members_invite"
    );
  });

  it("F63: DURABLE_QUEUE_PROVIDER_IDS is narrowed to registered recovery adapters and GenerationAttempt.recoverable selects kling_mcp", async () => {
    expect([...DURABLE_QUEUE_PROVIDER_IDS]).toEqual([
      "fal_ai",
      "kling_mcp",
      "elevenlabs_mcp"
    ]);
    await Prediction.acceptGenerationWithAttempt({
      user_id: "1",
      provider: "kling_mcp",
      model: "kling-v2",
      idempotency_key: "f63-kling-recoverable-1",
      input_fingerprint: "fp-kling-1",
      endpoint: "text_to_video"
    });
    const recoverable = await GenerationAttempt.recoverable(
      new Date(Date.now() + 120_000).toISOString(),
      50,
      "1"
    );
    expect(recoverable.some((a) => a.provider === "kling_mcp")).toBe(true);
  });

  it("F2: getSecretWithSource returns value and provenance atomically", async () => {
    const prevKey = process.env.KREA_API_KEY;
    try {
      process.env.KREA_API_KEY = "server-env-krea-key";
      clearSecretCache("1", "KREA_API_KEY");
      expect(await getSecretWithSource("KREA_API_KEY", "1")).toEqual({
        value: "server-env-krea-key",
        source: "server"
      });

      await Secret.upsert({
        userId: "1",
        key: "KREA_API_KEY",
        value: "user-saved-krea-key"
      });
      clearSecretCache("1", "KREA_API_KEY");
      expect(await getSecretWithSource("KREA_API_KEY", "1")).toEqual({
        value: "user-saved-krea-key",
        source: "user"
      });
    } finally {
      if (prevKey === undefined) delete process.env.KREA_API_KEY;
      else process.env.KREA_API_KEY = prevKey;
      clearSecretCache("1", "KREA_API_KEY");
    }
  });

  it("F77: enforces exact string matching for RFC 9207 iss, provider discovery issuer, and untrimmed /complete iss", async () => {
    expect(
      validateOAuthCallbackIss({
        receivedIss: "https://example.test/tenant/",
        expectedIssuer: "https://example.test/tenant",
        issRequired: true
      }).ok
    ).toBe(false);
    expect(
      validateOAuthCallbackIss({
        receivedIss: "https://example.test/tenant",
        expectedIssuer: "https://example.test/tenant",
        issRequired: true
      }).ok
    ).toBe(true);

    // Provider-specific discovery rejects trailing-slash issuer mismatch and falls back to pinned spec
    resetMcpOAuthDiscoveryCache();
    const spec = MCP_OAUTH_PROVIDERS.higgsfield;
    const discovered = await discoverMcpOAuthEndpoints(spec, async (url) => {
      if (String(url).includes("/.well-known/oauth-authorization-server")) {
        return new Response(
          JSON.stringify({
            issuer: `${spec.issuer}/`,
            authorization_endpoint: `${spec.issuer}/oauth/v2/authorize`,
            token_endpoint: `${spec.issuer}/oauth/v2/token`,
            code_challenge_methods_supported: ["S256"]
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      return new Response(null, { status: 404 });
    });
    expect(discovered.discovered).toBe(false);
    expect(discovered.authorizationUrl).toBe(spec.authorizationUrl);

    // Untrimmed iss on /api/oauth/mcp/complete is rejected before any token request
    const fake = await startFakeOAuthMcpServer({
      mode: "cimd",
      scopesSupported: ["text_to_speech"],
      issParamSupported: true
    });
    serversToClose.push(fake);
    const startRes = await handleOAuthRequest(
      new Request("http://localhost:7777/api/oauth/mcp/start", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          server_id: "untrimmed_iss",
          mcp_url: fake.mcpUrl,
          scopes: ["text_to_speech"],
          manual: true
        })
      }),
      "/api/oauth/mcp/start",
      () => "1"
    );
    const { auth_url, state } = (await startRes!.json()) as {
      auth_url: string;
      state: string;
    };
    const code = await authorizeAtFake(auth_url);
    const compRes = await handleOAuthRequest(
      new Request("http://localhost:7777/api/oauth/mcp/complete", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code, state, iss: ` ${fake.issuer} ` })
      }),
      "/api/oauth/mcp/complete",
      () => "1"
    );
    expect(compRes?.status).toBe(400);
    expect(fake.stats.tokenExchanges).toBe(0);
  });

  it("F84, F61, F66 (null-null consent reset), F68 (expectedRowVersion=1 preserved across peer refresh): closure regressions", async () => {
    // F66: replacing a connection when BOTH old and new account_ref are null resets consent
    await McpConnection.upsertForUserAndServer({
      user_id: "1",
      server_id: "anon_reset",
      resource: "https://kling.ai/mcp",
      issuer: "https://kling.ai/auth",
      client_id: "cid-anon-1",
      granted_scopes: ["generation.create"],
      access_token: "tok-anon-1",
      refresh_token: "rt-anon-1",
      account_ref: null,
      generation_enabled: true,
      background_enabled: true
    });
    const anonReplaced = await McpConnection.upsertForUserAndServer({
      user_id: "1",
      server_id: "anon_reset",
      resource: "https://kling.ai/mcp",
      issuer: "https://kling.ai/auth",
      client_id: "cid-anon-2",
      granted_scopes: ["generation.create"],
      access_token: "tok-anon-2",
      refresh_token: "rt-anon-2",
      account_ref: null
    });
    expect(anonReplaced.generation_enabled).toBe(false);
    expect(anonReplaced.background_enabled).toBe(false);

    // F61 & F87: transport-boundary expectedConnection enforces connectionId,
    // signInAt (created_at), accountRef, and generation_enabled — surviving
    // routine token refresh (which bumps row_version) while rejecting replacement sign-ins!
    const fakeForRefresh = await startFakeOAuthMcpServer({
      mode: "dcr",
      scopesSupported: ["generation.create"],
      issParamSupported: false
    });
    serversToClose.push(fakeForRefresh);

    const bound = await McpConnection.upsertForUserAndServer({
      user_id: "1",
      server_id: "bound_transport",
      resource: fakeForRefresh.mcpUrl,
      issuer: fakeForRefresh.issuer,
      client_id: "cid-bound",
      client_registration: { token_url: fakeForRefresh.tokenUrl },
      granted_scopes: ["generation.create"],
      access_token: fakeForRefresh.currentAccessToken,
      refresh_token: fakeForRefresh.currentRefreshToken,
      account_ref: "acct-1",
      expires_at: new Date(Date.now() + 3600_000).toISOString(),
      generation_enabled: true,
      background_enabled: false
    });
    const src = createMcpConnectionTokenSource("1", true);
    expect(
      await src.getAccessToken("bound_transport", {
        connectionId: bound.id,
        signInAt: bound.created_at,
        accountRef: "acct-1"
      })
    ).toBe(fakeForRefresh.currentAccessToken);

    // F87: Routine refresh bumps row_version (1 -> 2) while keeping created_at
    // (signInAt) immutable -> expectedConnection MUST still succeed!
    const refreshedLease = await McpConnection.refreshWithLease({
      userId: "1",
      serverId: "bound_transport",
      expectedRowVersion: bound.row_version,
      performRefresh: async () => ({
        status: "ok",
        tokens: {
          accessToken: "bound-bearer-refreshed-v2",
          refreshToken: "bound-rt-refreshed-v2",
          tokenType: "Bearer",
          expiresAt: new Date(Date.now() + 7200_000).toISOString()
        }
      })
    });
    expect(refreshedLease.connection?.row_version).toBe(bound.row_version + 1);
    expect(refreshedLease.connection?.created_at).toBe(bound.created_at);
    expect(
      await src.getAccessToken("bound_transport", {
        connectionId: bound.id,
        signInAt: bound.created_at,
        accountRef: "acct-1"
      })
    ).toBe("bound-bearer-refreshed-v2");

    // Replacing the sign-in advances created_at (signInAt) -> MUST reject!
    await McpConnection.upsertForUserAndServer({
      user_id: "1",
      server_id: "bound_transport",
      resource: fakeForRefresh.mcpUrl,
      issuer: fakeForRefresh.issuer,
      client_id: "cid-bound-2",
      granted_scopes: ["generation.create"],
      access_token: "bound-bearer-v3",
      refresh_token: "bound-rt-v3",
      account_ref: "acct-1",
      expires_at: new Date(Date.now() + 3600_000).toISOString(),
      generation_enabled: true
    });
    await expect(
      src.getAccessToken("bound_transport", {
        connectionId: bound.id,
        signInAt: bound.created_at,
        accountRef: "acct-1"
      })
    ).rejects.toThrow(/replaced|changed/i);

    // F66: updateConnectionConsent refuses enabling generation/background when account_ref is null
    const caller = makeCaller("1");
    await expect(
      caller.updateConnectionConsent({
        server_id: "anon_reset",
        generation_enabled: true
      })
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    await expect(
      caller.updateConnectionConsent({
        server_id: "anon_reset",
        background_enabled: true
      })
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    // Disabling consent when account_ref is null still succeeds
    const disabledAnon = await caller.updateConnectionConsent({
      server_id: "anon_reset",
      generation_enabled: false
    });
    expect(disabledAnon.connection.generation_enabled).toBe(false);

    // F66 concurrency: a concurrent replacement sign-in with account_ref: null
    // between updateConsentFlags's read and conditional UPDATE MUST NOT get
    // generation_enabled: true written (throws PRECONDITION_FAILED).
    await McpConnection.upsertForUserAndServer({
      user_id: "1",
      server_id: "consent_race",
      resource: "https://kling.ai/mcp",
      issuer: "https://kling.ai/auth",
      client_id: "cid-race-1",
      granted_scopes: ["generation.create"],
      access_token: "tok-race-1",
      refresh_token: "rt-race-1",
      account_ref: "acct-verified-1",
      account_label: "verified@example.com",
      generation_enabled: false,
      background_enabled: false
    });
    const origFindConsent = McpConnection.findByUserAndServer;
    let replacedDuringConsent = false;
    const consentFindSpy = vi
      .spyOn(McpConnection, "findByUserAndServer")
      .mockImplementation(async (uid, sid) => {
        const row = await origFindConsent(uid, sid);
        if (
          !replacedDuringConsent &&
          sid === "consent_race" &&
          row?.account_ref === "acct-verified-1"
        ) {
          replacedDuringConsent = true;
          await McpConnection.upsertForUserAndServer({
            user_id: "1",
            server_id: "consent_race",
            resource: "https://kling.ai/mcp",
            issuer: "https://kling.ai/auth",
            client_id: "cid-race-2",
            granted_scopes: ["generation.create"],
            access_token: "tok-race-2",
            refresh_token: "rt-race-2",
            account_ref: null,
            generation_enabled: false,
            background_enabled: false
          });
        }
        return row;
      });
    try {
      await expect(
        caller.updateConnectionConsent({
          server_id: "consent_race",
          generation_enabled: true
        })
      ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
      expect(replacedDuringConsent).toBe(true);
      const afterRace = await origFindConsent("1", "consent_race");
      expect(afterRace?.account_ref).toBeNull();
      expect(afterRace?.generation_enabled).toBe(false);
      expect(afterRace?.background_enabled).toBe(false);
    } finally {
      consentFindSpy.mockRestore();
    }

    // F66 partial-disable concurrency: Account A (generation_enabled: true,
    // background_enabled: true) -> partial { background_enabled: false } racing
    // with replacement Account B (generation_enabled: false, background_enabled: false)
    // MUST NOT copy Account A's stale generation_enabled: true onto Account B!
    await McpConnection.upsertForUserAndServer({
      user_id: "1",
      server_id: "partial_disable_race",
      resource: "https://kling.ai/mcp",
      issuer: "https://kling.ai/auth",
      client_id: "cid-pd-a",
      granted_scopes: ["generation.create"],
      access_token: "tok-pd-a",
      refresh_token: "rt-pd-a",
      account_ref: "acct-A",
      account_label: "a@example.com",
      generation_enabled: true,
      background_enabled: true
    });
    let replacedDuringPartialDisable = false;
    const partialDisableSpy = vi
      .spyOn(McpConnection, "findByUserAndServer")
      .mockImplementation(async (uid, sid) => {
        const row = await origFindConsent(uid, sid);
        if (
          !replacedDuringPartialDisable &&
          sid === "partial_disable_race" &&
          row?.account_ref === "acct-A"
        ) {
          replacedDuringPartialDisable = true;
          await McpConnection.upsertForUserAndServer({
            user_id: "1",
            server_id: "partial_disable_race",
            resource: "https://kling.ai/mcp",
            issuer: "https://kling.ai/auth",
            client_id: "cid-pd-b",
            granted_scopes: ["generation.create"],
            access_token: "tok-pd-b",
            refresh_token: "rt-pd-b",
            account_ref: "acct-B",
            account_label: "b@example.com"
          });
        }
        return row;
      });
    try {
      const partialRes = await caller.updateConnectionConsent({
        server_id: "partial_disable_race",
        background_enabled: false
      });
      expect(replacedDuringPartialDisable).toBe(true);
      expect(partialRes.connection.account_ref).toBe("acct-B");
      expect(partialRes.connection.generation_enabled).toBe(false);
      expect(partialRes.connection.background_enabled).toBe(false);
      const storedB = await origFindConsent("1", "partial_disable_race");
      expect(storedB?.account_ref).toBe("acct-B");
      expect(storedB?.generation_enabled).toBe(false);
      expect(storedB?.background_enabled).toBe(false);
    } finally {
      partialDisableSpy.mockRestore();
    }

    // F84: getClientStatus reads both pending & status rows in one query and
    // never transiently returns "unknown" across concurrent consumeClientState
    await OauthPending.putClientState("f84_atomic_race", "1", {
      kind: "external_mcp"
    });
    const [consumed, statusDuringConsume] = await Promise.all([
      OauthPending.consumeClientState("f84_atomic_race", "1"),
      OauthPending.getClientStatus("f84_atomic_race", "1")
    ]);
    expect(consumed).not.toBeNull();
    expect(statusDuringConsume).toEqual({ status: "pending" });
    expect(
      await OauthPending.getClientStatus("f84_atomic_race", "1")
    ).toEqual({ status: "pending" });

    // F68: when a peer advances row_version 1 -> 2 between initial read and
    // refreshWithLease, expectedRowVersion stays 1 and 0 refresh HTTP calls run!
    const fake = await startFakeOAuthMcpServer({
      mode: "dcr",
      scopesSupported: ["generation.read"],
      issParamSupported: false
    });
    serversToClose.push(fake);

    const v1 = await McpConnection.upsertForUserAndServer({
      user_id: "1",
      server_id: "f68_peer_race",
      resource: fake.mcpUrl,
      issuer: fake.issuer,
      client_id: "cid-f68",
      client_registration: { token_url: fake.tokenUrl },
      granted_scopes: ["generation.read"],
      access_token: "expired-tok-v1",
      refresh_token: fake.currentRefreshToken,
      expires_at: new Date(Date.now() - 10_000).toISOString(),
      state: "connected"
    });
    expect(v1.row_version).toBe(1);

    const originalFind = McpConnection.findByUserAndServer;
    let peerAdvanced = false;
    const findSpy = vi
      .spyOn(McpConnection, "findByUserAndServer")
      .mockImplementation(async (uid, sid) => {
        const row = await originalFind(uid, sid);
        // After the first read inside getAccessToken returns v1, simulate a peer
        // committing v2 before refreshConnection re-reads the row.
        if (!peerAdvanced && sid === "f68_peer_race" && row?.row_version === 1) {
          peerAdvanced = true;
          await McpConnection.upsertForUserAndServer({
            user_id: "1",
            server_id: "f68_peer_race",
            resource: fake.mcpUrl,
            issuer: fake.issuer,
            client_id: "cid-f68",
            client_registration: { token_url: fake.tokenUrl },
            granted_scopes: ["generation.read"],
            access_token: "peer-refreshed-tok-v2",
            refresh_token: "peer-rt-v2",
            expires_at: new Date(Date.now() + 3600_000).toISOString(),
            state: "connected"
          });
        }
        return row;
      });
    const leaseSpy = vi.spyOn(McpConnection, "refreshWithLease");
    try {
      const token = await src.getAccessToken("f68_peer_race");
      expect(token).toBe("peer-refreshed-tok-v2");
      expect(leaseSpy).toHaveBeenCalledWith(
        expect.objectContaining({ expectedRowVersion: 1 })
      );
      expect(fake.stats.refreshCalls).toBe(0);
    } finally {
      findSpy.mockRestore();
      leaseSpy.mockRestore();
    }

    // F84: status stays "pending" (NEVER "unknown") after consumeClientState while token exchange is in flight
    const startRes = await handleOAuthRequest(
      new Request("http://localhost:7777/api/oauth/mcp/start", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          server_id: "f84_inflight",
          mcp_url: fake.mcpUrl,
          scopes: ["generation.read"],
          manual: true
        })
      }),
      "/api/oauth/mcp/start",
      () => "1"
    );
    const { auth_url, state } = (await startRes!.json()) as {
      auth_url: string;
      state: string;
    };
    const code = await authorizeAtFake(auth_url);

    let midExchangeStatus: unknown = null;
    const realFetch = globalThis.fetch;
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input, init) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        if (url === fake.tokenUrl && midExchangeStatus === null) {
          // State has ALREADY been consumed by consumeClientState; poll /status right now!
          const stRes = await handleOAuthRequest(
            new Request(
              `http://localhost:7777/api/oauth/mcp/status?state=${encodeURIComponent(state)}`
            ),
            "/api/oauth/mcp/status",
            () => "1"
          );
          midExchangeStatus = await stRes!.json();
        }
        return realFetch(input, init);
      });
    try {
      const compRes = await handleOAuthRequest(
        new Request("http://localhost:7777/api/oauth/mcp/complete", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ code, state })
        }),
        "/api/oauth/mcp/complete",
        () => "1"
      );
      expect(compRes?.status).toBe(200);
      expect(midExchangeStatus).toEqual({ status: "pending" });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("F66, F67, F68, F69, F70, F76, F83: account-change consent reset, row_version checks, refreshless skew, disconnected OAuth info, status endpoint, and strict server_id validation", async () => {
    // F83: reject invalid server_id before discovery
    const badIdRes = await handleOAuthRequest(
      new Request("http://localhost:7777/api/oauth/mcp/start", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          server_id: "Bad-Server-ID!",
          mcp_url: "https://example.com/mcp"
        })
      }),
      "/api/oauth/mcp/start",
      () => "1"
    );
    expect(badIdRes?.status).toBe(400);

    // F66: account_ref change resets generation_enabled & background_enabled
    await McpConnection.upsertForUserAndServer({
      user_id: "1",
      server_id: "acct_switch",
      resource: "https://kling.ai/mcp",
      issuer: "https://kling.ai/auth",
      client_id: "cid-1",
      granted_scopes: ["generation.create"],
      access_token: "tok-a",
      refresh_token: "rt-a",
      account_ref: "acct-A",
      account_label: "alice@example.com",
      generation_enabled: true,
      background_enabled: true
    });
    const replaced = await McpConnection.upsertForUserAndServer({
      user_id: "1",
      server_id: "acct_switch",
      resource: "https://kling.ai/mcp",
      issuer: "https://kling.ai/auth",
      client_id: "cid-2",
      granted_scopes: ["generation.create"],
      access_token: "tok-b",
      refresh_token: "rt-b",
      account_ref: "acct-B",
      account_label: "bob@example.com"
    });
    expect(replaced.generation_enabled).toBe(false);
    expect(replaced.background_enabled).toBe(false);

    // F68: stale expectedRowVersion reuses peer-refreshed token without calling performRefresh
    let refreshInvocations = 0;
    const leaseRes = await McpConnection.refreshWithLease({
      userId: "1",
      serverId: "acct_switch",
      expectedRowVersion: replaced.row_version - 1,
      performRefresh: async () => {
        refreshInvocations += 1;
        return { status: "transient_error" };
      }
    });
    expect(refreshInvocations).toBe(0);
    expect(leaseRes.accessToken).toBe("tok-b");

    // F69: refreshless access token inside 60s skew keeps returning valid bearer without marking reconnect_required
    await McpConnection.upsertForUserAndServer({
      user_id: "1",
      server_id: "no_refresh_skew",
      resource: "https://example.test/mcp",
      issuer: "https://example.test",
      client_id: "cid-nr",
      granted_scopes: ["read"],
      access_token: "valid-no-refresh-bearer",
      refresh_token: null,
      expires_at: new Date(Date.now() + 30_000).toISOString(),
      state: "connected"
    });
    const tokenSource = createMcpConnectionTokenSource("1", true);
    expect(await tokenSource.getAccessToken("no_refresh_skew")).toBe(
      "valid-no-refresh-bearer"
    );
    const stillConnected = await McpConnection.findByUserAndServer(
      "1",
      "no_refresh_skew"
    );
    expect(stillConnected?.state).toBe("connected");

    // F67: row_version advancing during async decryption restarts resolution and returns newer bearer
    const originalDecrypt = McpConnection.prototype.getDecryptedAccessToken;
    let replacedMidDecrypt = false;
    const decryptSpy = vi
      .spyOn(McpConnection.prototype, "getDecryptedAccessToken")
      .mockImplementation(async function (this: McpConnection) {
        const val = await originalDecrypt.call(this);
        if (!replacedMidDecrypt && this.server_id === "no_refresh_skew") {
          replacedMidDecrypt = true;
          await McpConnection.upsertForUserAndServer({
            user_id: "1",
            server_id: "no_refresh_skew",
            resource: "https://example.test/mcp",
            issuer: "https://example.test",
            client_id: "cid-nr-2",
            granted_scopes: ["read"],
            access_token: "newer-bearer-v2",
            refresh_token: null,
            expires_at: new Date(Date.now() + 3600_000).toISOString(),
            state: "connected"
          });
        }
        return val;
      });
    try {
      expect(await tokenSource.getAccessToken("no_refresh_skew")).toBe(
        "newer-bearer-v2"
      );
      expect(replacedMidDecrypt).toBe(true);
    } finally {
      decryptSpy.mockRestore();
    }

    // F70: disconnected OAuth server reports authType: "oauth", connected: false
    await saveExternalMcpServer("1", {
      id: "disconnected_oauth",
      name: "Disconnected OAuth",
      enabled: true,
      transport: {
        type: "http",
        url: "https://kling.ai/mcp",
        headers: {},
        auth: { type: "oauth", scopes: ["generation.read"] }
      }
    });
    const servers = await externalMcpAccessForUser("1").servers();
    expect(servers.find((s) => s.id === "disconnected_oauth")).toMatchObject({
      id: "disconnected_oauth",
      authType: "oauth",
      connected: false
    });

    // F76: /api/oauth/mcp/status reports pending -> completed for owner and unknown for other user
    const fake = await startFakeOAuthMcpServer({
      mode: "cimd",
      scopesSupported: ["text_to_speech"],
      issParamSupported: true
    });
    serversToClose.push(fake);

    const startRes = await handleOAuthRequest(
      new Request("http://localhost:7777/api/oauth/mcp/start", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          server_id: "status_check",
          mcp_url: fake.mcpUrl,
          scopes: ["text_to_speech"],
          manual: true
        })
      }),
      "/api/oauth/mcp/start",
      () => "user-1"
    );
    expect(startRes?.status).toBe(200);
    const { auth_url, state } = (await startRes!.json()) as {
      auth_url: string;
      state: string;
    };

    const stPending = await handleOAuthRequest(
      new Request(
        `http://localhost:7777/api/oauth/mcp/status?state=${encodeURIComponent(state)}`
      ),
      "/api/oauth/mcp/status",
      () => "user-1"
    );
    expect(await stPending!.json()).toEqual({ status: "pending" });

    const stOther = await handleOAuthRequest(
      new Request(
        `http://localhost:7777/api/oauth/mcp/status?state=${encodeURIComponent(state)}`
      ),
      "/api/oauth/mcp/status",
      () => "user-2"
    );
    expect(await stOther!.json()).toEqual({ status: "unknown" });

    const code = await authorizeAtFake(auth_url);
    const compRes = await handleOAuthRequest(
      new Request("http://localhost:7777/api/oauth/mcp/complete", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code, state, iss: fake.issuer })
      }),
      "/api/oauth/mcp/complete",
      () => "user-1"
    );
    expect(compRes?.status).toBe(200);

    const stDone = await handleOAuthRequest(
      new Request(
        `http://localhost:7777/api/oauth/mcp/status?state=${encodeURIComponent(state)}`
      ),
      "/api/oauth/mcp/status",
      () => "user-1"
    );
    expect(await stDone!.json()).toMatchObject({
      status: "completed",
      server_id: "status_check"
    });
  });
});
