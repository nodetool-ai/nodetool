import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  initTestDb,
  OAuthCredential,
  resolveSunoAccessToken
} from "@nodetool-ai/models";
import {
  SUNO_MCP_URL,
  SUNO_OAUTH_REGISTRATION_URL,
  SUNO_OAUTH_TOKEN_URL
} from "@nodetool-ai/protocol";
import { handleOAuthRequest, sunoOAuthStateStore } from "../src/oauth-api.js";

const userId = (): string => "suno-user";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" }
  });
}

describe("OAuth API: Suno endpoints", () => {
  const requests: Array<{ url: string; body: string }> = [];

  beforeEach(() => {
    initTestDb();
    sunoOAuthStateStore.clear();
    requests.length = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        const body =
          typeof init?.body === "string" ? init.body : String(init?.body ?? "");
        requests.push({ url, body });
        if (url === SUNO_OAUTH_REGISTRATION_URL) {
          return jsonResponse({ client_id: "client-abc" }, 201);
        }
        if (url === SUNO_OAUTH_TOKEN_URL) {
          const form = new URLSearchParams(body);
          if (form.get("grant_type") === "refresh_token") {
            return jsonResponse({ access_token: "access-2", expires_in: 3600 });
          }
          return jsonResponse({
            access_token: "access-1",
            refresh_token: "refresh-1",
            token_type: "Bearer",
            expires_in: 3600,
            scope: "api:v0 download"
          });
        }
        return new Response("unexpected", { status: 500 });
      })
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function startLogin(): Promise<URL> {
    const res = await handleOAuthRequest(
      new Request("http://localhost:7777/api/oauth/suno/start", {
        headers: { host: "localhost:7777" }
      }),
      "/api/oauth/suno/start",
      userId
    );
    expect(res?.status).toBe(200);
    const body = (await res!.json()) as { auth_url: string };
    return new URL(body.auth_url);
  }

  it("registers a public client and asks for the MCP resource", async () => {
    const authUrl = await startLogin();
    const registration = JSON.parse(requests[0].body) as Record<
      string,
      unknown
    >;
    expect(requests[0].url).toBe(SUNO_OAUTH_REGISTRATION_URL);
    expect(registration).toMatchObject({
      redirect_uris: ["http://localhost:7777/api/oauth/suno/callback"],
      token_endpoint_auth_method: "none"
    });
    expect(authUrl.origin + authUrl.pathname).toBe(
      "https://studio-api-prod.suno.com/api/v2/external/oauth/authorize/"
    );
    expect(authUrl.searchParams.get("client_id")).toBe("client-abc");
    expect(authUrl.searchParams.get("resource")).toBe(SUNO_MCP_URL);
    expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authUrl.searchParams.get("scope")).toContain("offline_access");
    expect(sunoOAuthStateStore.size).toBe(1);
  });

  it("stores the tokens under the registered client and serves them as SUNO_ACCESS_TOKEN", async () => {
    const authUrl = await startLogin();
    const state = authUrl.searchParams.get("state") ?? "";
    const callback = await handleOAuthRequest(
      new Request(
        `http://localhost:7777/api/oauth/suno/callback?code=code-1&state=${state}`
      ),
      "/api/oauth/suno/callback",
      userId
    );
    expect(callback?.status).toBe(200);
    expect(await callback!.text()).toContain("OAuth Success");

    const exchange = new URLSearchParams(requests[1].body);
    expect(exchange.get("client_id")).toBe("client-abc");
    expect(exchange.get("code_verifier")).toBeTruthy();
    expect(exchange.get("resource")).toBe(SUNO_MCP_URL);

    const [credential] = await OAuthCredential.listForUserAndProvider(
      "suno-user",
      "suno"
    );
    expect(credential.account_id).toBe("client-abc");
    expect(await resolveSunoAccessToken("suno-user")).toBe("access-1");

    const tokens = await handleOAuthRequest(
      new Request("http://localhost:7777/api/oauth/suno/tokens"),
      "/api/oauth/suno/tokens",
      userId
    );
    const listed = (await tokens!.json()) as { tokens: unknown[] };
    expect(listed.tokens).toHaveLength(1);

    // An expired token refreshes against the same client.
    await credential.updateTokens({
      accessToken: "access-1",
      expiresAt: new Date(Date.now() - 1000).toISOString()
    });
    expect(await resolveSunoAccessToken("suno-user")).toBe("access-2");
    const refresh = new URLSearchParams(requests.at(-1)?.body ?? "");
    expect(refresh.get("grant_type")).toBe("refresh_token");
    expect(refresh.get("client_id")).toBe("client-abc");
    expect(refresh.get("refresh_token")).toBe("refresh-1");

    const disconnect = await handleOAuthRequest(
      new Request("http://localhost:7777/api/oauth/suno/disconnect", {
        method: "POST"
      }),
      "/api/oauth/suno/disconnect",
      userId
    );
    expect(((await disconnect!.json()) as { removed: number }).removed).toBe(1);
    expect(await resolveSunoAccessToken("suno-user")).toBeNull();
  });

  it("refuses a callback with an unknown state", async () => {
    const res = await handleOAuthRequest(
      new Request(
        "http://localhost:7777/api/oauth/suno/callback?code=x&state=nope"
      ),
      "/api/oauth/suno/callback",
      userId
    );
    expect(await res!.text()).toContain("invalid_state");
    expect(requests).toHaveLength(0);
  });
});
