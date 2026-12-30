import { createHash, randomBytes } from "node:crypto";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AccessToken,
  credentialSource,
  getSecret,
  hasSecret,
  initTestDb,
  OAuthCredential,
  resetMcpOAuthTokenState,
  resolveMcpOAuthAccessToken
} from "@nodetool-ai/models";
import { encrypt } from "@nodetool-ai/security";
import * as runtimeModule from "@nodetool-ai/runtime";
import {
  buildAuthorizationServerMetadataUrls,
  buildProtectedResourceMetadataUrls,
  MCP_OAUTH_PROVIDERS,
  mcpOAuthReauthKey,
  resetMcpOAuthDiscoveryCache,
  type McpOAuthProviderId
} from "@nodetool-ai/protocol";
import {
  AppSessionTokenProvider,
  GuestSessionTokenProvider,
  LocalAuthProvider
} from "@nodetool-ai/auth";
import {
  buildOAuthRedirectUri,
  handleOAuthRequest,
  mcpOAuthStateStore
} from "../src/oauth-api.js";
import oauthRoutes from "../src/routes/oauth.js";
import { createServerAuthHook } from "../src/lib/server-auth-hook.js";

function getUserId(): string {
  return "mcp-oauth-user-1";
}

async function jsonBody(response: Response): Promise<Record<string, unknown>> {
  return (await response.json()) as Record<string, unknown>;
}

function sha256Base64Url(input: string): string {
  return createHash("sha256").update(input, "ascii").digest("base64url");
}

function metadataResponseFor(
  providerId: McpOAuthProviderId,
  overrides?: Partial<{
    resource: string;
    authorizationServers: string[];
    issuer: string;
    authorizationEndpoint: string;
    tokenEndpoint: string;
    registrationEndpoint: string;
    revocationEndpoint: string;
  }>
) {
  const spec = MCP_OAUTH_PROVIDERS[providerId];
  const prmUrl = buildProtectedResourceMetadataUrls(spec.mcpUrl)[0]!;
  const asUrl = buildAuthorizationServerMetadataUrls(spec.issuer)[0]!;
  return {
    prmUrl,
    asUrl,
    prmBody: {
      resource: overrides?.resource ?? spec.mcpUrl,
      authorization_servers: overrides?.authorizationServers ?? [spec.issuer]
    },
    asBody: {
      issuer: overrides?.issuer ?? spec.issuer,
      authorization_endpoint:
        overrides?.authorizationEndpoint ?? spec.authorizationUrl,
      token_endpoint: overrides?.tokenEndpoint ?? spec.tokenUrl,
      registration_endpoint:
        overrides?.registrationEndpoint ?? spec.registrationUrl,
      ...(overrides?.revocationEndpoint ?? spec.revocationUrl
        ? {
            revocation_endpoint:
              overrides?.revocationEndpoint ?? spec.revocationUrl
          }
        : {}),
      code_challenge_methods_supported: ["S256"]
    }
  };
}

describe("Remote MCP OAuth flows (Higgsfield, Runway, Pika, Krea)", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(async () => {
    await initTestDb();
    mcpOAuthStateStore.clear();
    resetMcpOAuthTokenState();
    resetMcpOAuthDiscoveryCache();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it.each<McpOAuthProviderId>(["higgsfield", "runway", "pika", "krea"])(
    "verifies PKCE S256, redirect URI consistency, rotated refresh persistence across two refreshes, and disconnect for %s",
    async (providerId) => {
      const spec = MCP_OAUTH_PROVIDERS[providerId];
      const meta = metadataResponseFor(providerId);
      const expectedRedirectUri = `http://localhost:7777/api/oauth/${providerId}/callback`;

      let registeredRedirectUri: string | null = null;
      let capturedVerifier: string | null = null;
      let exchangedRedirectUri: string | null = null;
      let refreshCount = 0;

      const fetchMock = vi.fn(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          if (url === meta.prmUrl) {
            return new Response(JSON.stringify(meta.prmBody), {
              status: 200,
              headers: { "content-type": "application/json" }
            });
          }
          if (url === meta.asUrl) {
            return new Response(JSON.stringify(meta.asBody), {
              status: 200,
              headers: { "content-type": "application/json" }
            });
          }
          if (url === spec.registrationUrl) {
            const payload = JSON.parse(String(init?.body)) as Record<
              string,
              unknown
            >;
            expect(payload.token_endpoint_auth_method).toBe("none");
            const redirectUris = payload.redirect_uris as string[];
            expect(redirectUris).toEqual([expectedRedirectUri]);
            registeredRedirectUri = redirectUris[0] ?? null;
            return new Response(
              JSON.stringify({ client_id: `dyn-client-${providerId}` }),
              { status: 201, headers: { "content-type": "application/json" } }
            );
          }
          if (url === spec.tokenUrl) {
            const form = new URLSearchParams(String(init?.body));
            if (form.get("grant_type") === "authorization_code") {
              expect(form.get("client_id")).toBe(`dyn-client-${providerId}`);
              expect(form.get("resource")).toBe(spec.mcpUrl);
              expect(form.get("code")).toBe("auth-code-123");
              capturedVerifier = form.get("code_verifier");
              exchangedRedirectUri = form.get("redirect_uri");
              return new Response(
                JSON.stringify({
                  access_token: `access-initial-${providerId}`,
                  refresh_token: `refresh-1-${providerId}`,
                  token_type: "Bearer",
                  expires_in: 3600
                }),
                { status: 200, headers: { "content-type": "application/json" } }
              );
            }
            if (form.get("grant_type") === "refresh_token") {
              refreshCount += 1;
              expect(form.get("client_id")).toBe(`dyn-client-${providerId}`);
              expect(form.get("resource")).toBe(spec.mcpUrl);
              if (refreshCount === 1) {
                expect(form.get("refresh_token")).toBe(`refresh-1-${providerId}`);
                return new Response(
                  JSON.stringify({
                    access_token: `access-refreshed-1-${providerId}`,
                    refresh_token: `refresh-2-${providerId}`,
                    token_type: "bearer",
                    expires_in: 3600
                  }),
                  { status: 200, headers: { "content-type": "application/json" } }
                );
              }
              if (refreshCount === 2) {
                expect(form.get("refresh_token")).toBe(`refresh-2-${providerId}`);
                return new Response(
                  JSON.stringify({
                    access_token: `access-refreshed-2-${providerId}`,
                    refresh_token: `refresh-3-${providerId}`,
                    expires_in: 7200
                  }),
                  { status: 200, headers: { "content-type": "application/json" } }
                );
              }
            }
          }
          if (spec.revocationUrl && url === spec.revocationUrl) {
            return new Response(null, { status: 200 });
          }
          throw new Error(`Unexpected fetch: ${url}`);
        }
      );
      vi.stubGlobal("fetch", fetchMock);

      // 1. Start OAuth flow
      const startRes = await handleOAuthRequest(
        new Request(`http://localhost:7777/api/oauth/${providerId}/start`, {
          method: "GET",
          headers: { host: "localhost:7777" }
        }),
        `/api/oauth/${providerId}/start`,
        getUserId
      );
      expect(startRes?.status).toBe(200);
      const { auth_url } = await jsonBody(startRes!);
      const authUrl = new URL(String(auth_url));
      expect(`${authUrl.origin}${authUrl.pathname}`).toBe(spec.authorizationUrl);
      expect(authUrl.searchParams.get("client_id")).toBe(
        `dyn-client-${providerId}`
      );
      expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256");
      expect(authUrl.searchParams.get("resource")).toBe(spec.mcpUrl);
      const authChallenge = authUrl.searchParams.get("code_challenge")!;
      const authRedirectUri = authUrl.searchParams.get("redirect_uri")!;
      const state = authUrl.searchParams.get("state")!;
      expect(authChallenge).toBeTruthy();
      expect(state).toBeTruthy();

      // 2. Callback rejects cross-provider state replay
      const otherProvider: McpOAuthProviderId =
        providerId === "higgsfield" ? "runway" : "higgsfield";
      const replayRes = await handleOAuthRequest(
        new Request(
          `http://localhost:7777/api/oauth/${otherProvider}/callback?code=auth-code-123&state=${state}`
        ),
        `/api/oauth/${otherProvider}/callback`,
        getUserId
      );
      expect(await replayRes!.text()).toContain("Authentication Failed");

      // 3. Valid callback exchanges code and stores credential
      const cbRes = await handleOAuthRequest(
        new Request(
          `http://localhost:7777/api/oauth/${providerId}/callback?code=auth-code-123&state=${state}`
        ),
        `/api/oauth/${providerId}/callback`,
        getUserId
      );
      expect(cbRes?.status).toBe(200);
      expect(await cbRes!.text()).toContain("Authentication Successful");

      // F28: Independently verify S256 PKCE verifier -> challenge and redirect_uri equality
      expect(capturedVerifier).toBeTruthy();
      expect(sha256Base64Url(capturedVerifier!)).toBe(authChallenge);
      expect(registeredRedirectUri).toBe(expectedRedirectUri);
      expect(authRedirectUri).toBe(expectedRedirectUri);
      expect(exchangedRedirectUri).toBe(expectedRedirectUri);

      // 4. Token list and getSecret resolution work
      const tokensRes = await handleOAuthRequest(
        new Request(`http://localhost:7777/api/oauth/${providerId}/tokens`),
        `/api/oauth/${providerId}/tokens`,
        getUserId
      );
      const tokensJson = await jsonBody(tokensRes!);
      expect((tokensJson.tokens as unknown[]).length).toBe(1);
      expect(await getSecret(spec.accessTokenKey, getUserId())).toBe(
        `access-initial-${providerId}`
      );
      expect(await hasSecret(spec.accessTokenKey, getUserId())).toBe(true);

      // 5. F29: Force expiry, refresh, verify rotated refresh_token + expiry persisted,
      // then force a second refresh that must present the rotated refresh_token.
      const [cred1] = await OAuthCredential.listForUserAndProvider(
        getUserId(),
        spec.credentialProvider
      );
      await cred1!.updateTokens({
        accessToken: `access-initial-${providerId}`,
        expiresAt: new Date(Date.now() - 10_000).toISOString()
      });
      expect(await resolveMcpOAuthAccessToken(getUserId(), providerId)).toBe(
        `access-refreshed-1-${providerId}`
      );

      const [reloaded1] = await OAuthCredential.listForUserAndProvider(
        getUserId(),
        spec.credentialProvider
      );
      expect(await reloaded1!.getDecryptedAccessToken()).toBe(
        `access-refreshed-1-${providerId}`
      );
      expect(await reloaded1!.getDecryptedRefreshToken()).toBe(
        `refresh-2-${providerId}`
      );
      expect(reloaded1!.token_type).toBe("Bearer");
      expect(Date.parse(reloaded1!.expires_at!)).toBeGreaterThan(
        Date.now() + 3000_000
      );

      // Force expiry a second time and verify refresh-2 is sent and refresh-3 persisted
      await reloaded1!.updateTokens({
        accessToken: `access-refreshed-1-${providerId}`,
        expiresAt: new Date(Date.now() - 10_000).toISOString()
      });
      expect(await resolveMcpOAuthAccessToken(getUserId(), providerId)).toBe(
        `access-refreshed-2-${providerId}`
      );
      expect(refreshCount).toBe(2);

      const [reloaded2] = await OAuthCredential.listForUserAndProvider(
        getUserId(),
        spec.credentialProvider
      );
      expect(await reloaded2!.getDecryptedRefreshToken()).toBe(
        `refresh-3-${providerId}`
      );

      // 6. Disconnect removes credentials
      const discRes = await handleOAuthRequest(
        new Request(`http://localhost:7777/api/oauth/${providerId}/disconnect`, {
          method: "POST"
        }),
        `/api/oauth/${providerId}/disconnect`,
        getUserId
      );
      expect(discRes?.status).toBe(200);
      expect(await jsonBody(discRes!)).toEqual({ success: true, removed: 1 });
      expect(await getSecret(spec.accessTokenKey, getUserId())).toBeNull();
      expect(await hasSecret(spec.accessTokenKey, getUserId())).toBe(false);
    }
  );

  it("F29: shares a single in-flight refresh request across concurrent resolutions", async () => {
    const spec = MCP_OAUTH_PROVIDERS.krea;
    await OAuthCredential.replaceSingleForUserAndProvider({
      user_id: getUserId(),
      provider: spec.credentialProvider,
      account_id: "client-sf",
      access_token: "expired-token",
      refresh_token: "refresh-sf-1",
      token_type: "Bearer",
      received_at: new Date(Date.now() - 3600_000).toISOString(),
      expires_at: new Date(Date.now() - 10_000).toISOString()
    });

    let releaseRefresh!: () => void;
    const refreshGate = new Promise<void>((resolve) => {
      releaseRefresh = resolve;
    });
    let tokenCalls = 0;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === spec.tokenUrl) {
          tokenCalls += 1;
          await refreshGate;
          return new Response(
            JSON.stringify({
              access_token: "refreshed-sf",
              refresh_token: "refresh-sf-2",
              token_type: "Bearer",
              expires_in: 3600
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          );
        }
        return new Response(null, { status: 404 });
      })
    );

    const p1 = resolveMcpOAuthAccessToken(getUserId(), "krea");
    const p2 = resolveMcpOAuthAccessToken(getUserId(), "krea");
    const p3 = resolveMcpOAuthAccessToken(getUserId(), "krea");

    await vi.waitFor(() => {
      expect(tokenCalls).toBe(1);
    });
    releaseRefresh();

    expect(await Promise.all([p1, p2, p3])).toEqual([
      "refreshed-sf",
      "refreshed-sf",
      "refreshed-sf"
    ]);
    expect(tokenCalls).toBe(1);

    const [reloaded] = await OAuthCredential.listForUserAndProvider(
      getUserId(),
      spec.credentialProvider
    );
    expect(await reloaded!.getDecryptedRefreshToken()).toBe("refresh-sf-2");
  });

  it("F3: delayed refresh never resurrects a disconnected credential", async () => {
    const spec = MCP_OAUTH_PROVIDERS.higgsfield;
    await OAuthCredential.replaceSingleForUserAndProvider({
      user_id: getUserId(),
      provider: spec.credentialProvider,
      account_id: "client-race",
      access_token: "old-access",
      refresh_token: "old-refresh",
      token_type: "Bearer",
      received_at: new Date(Date.now() - 3600_000).toISOString(),
      expires_at: new Date(Date.now() - 5_000).toISOString()
    });

    let refreshStarted!: () => void;
    const startedPromise = new Promise<void>((resolve) => {
      refreshStarted = resolve;
    });
    let releaseRefresh!: () => void;
    const releasePromise = new Promise<void>((resolve) => {
      releaseRefresh = resolve;
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === spec.tokenUrl) {
          refreshStarted();
          await releasePromise;
          return new Response(
            JSON.stringify({
              access_token: "resurrected-access",
              refresh_token: "resurrected-refresh",
              token_type: "Bearer",
              expires_in: 3600
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          );
        }
        if (spec.revocationUrl && url === spec.revocationUrl) {
          return new Response(null, { status: 200 });
        }
        return new Response(null, { status: 404 });
      })
    );

    const pendingRefresh = resolveMcpOAuthAccessToken(
      getUserId(),
      "higgsfield"
    );
    await startedPromise;

    const discRes = await handleOAuthRequest(
      new Request("http://localhost:7777/api/oauth/higgsfield/disconnect", {
        method: "POST"
      }),
      "/api/oauth/higgsfield/disconnect",
      getUserId
    );
    expect(discRes?.status).toBe(200);
    expect(
      await OAuthCredential.listForUserAndProvider(
        getUserId(),
        spec.credentialProvider
      )
    ).toHaveLength(0);

    releaseRefresh();
    expect(await pendingRefresh).toBeNull();
    expect(
      await OAuthCredential.listForUserAndProvider(
        getUserId(),
        spec.credentialProvider
      )
    ).toHaveLength(0);
  });

  it("F4: concurrent callbacks keep exactly one credential and failed replacements preserve prior credential", async () => {
    const spec = MCP_OAUTH_PROVIDERS.runway;
    let regCounter = 0;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === spec.registrationUrl) {
          regCounter += 1;
          return new Response(
            JSON.stringify({ client_id: `dyn-concurrent-${regCounter}` }),
            { status: 201, headers: { "content-type": "application/json" } }
          );
        }
        if (url === spec.tokenUrl) {
          const form = new URLSearchParams(String(init?.body));
          const code = form.get("code");
          if (code === "fail-http") {
            return new Response("invalid_grant", { status: 400 });
          }
          if (code === "fail-schema") {
            return new Response(
              JSON.stringify({
                access_token: "bad-expiry-tok",
                token_type: "Bearer",
                expires_in: 1e20
              }),
              { status: 200, headers: { "content-type": "application/json" } }
            );
          }
          return new Response(
            JSON.stringify({
              access_token: `access-${code}`,
              refresh_token: `refresh-${code}`,
              token_type: "Bearer",
              expires_in: 3600
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          );
        }
        return new Response(null, { status: 404 });
      })
    );

    const startFlow = async (): Promise<string> => {
      const res = await handleOAuthRequest(
        new Request("http://localhost:7777/api/oauth/runway/start", {
          headers: { host: "localhost:7777" }
        }),
        "/api/oauth/runway/start",
        getUserId
      );
      expect(res?.status).toBe(200);
      const { auth_url } = await jsonBody(res!);
      return new URL(String(auth_url)).searchParams.get("state")!;
    };

    const [state1, state2] = await Promise.all([startFlow(), startFlow()]);
    const [cb1, cb2] = await Promise.all([
      handleOAuthRequest(
        new Request(
          `http://localhost:7777/api/oauth/runway/callback?code=c1&state=${state1}`
        ),
        "/api/oauth/runway/callback",
        getUserId
      ),
      handleOAuthRequest(
        new Request(
          `http://localhost:7777/api/oauth/runway/callback?code=c2&state=${state2}`
        ),
        "/api/oauth/runway/callback",
        getUserId
      )
    ]);
    expect(await cb1!.text()).toContain("Authentication Successful");
    expect(await cb2!.text()).toContain("Authentication Successful");

    const afterConcurrent = await OAuthCredential.listForUserAndProvider(
      getUserId(),
      spec.credentialProvider
    );
    expect(afterConcurrent).toHaveLength(1);
    const preservedAccountId = afterConcurrent[0]!.account_id;
    const preservedToken = await afterConcurrent[0]!.getDecryptedAccessToken();

    // Failed token exchange (HTTP 400) must leave prior credential intact
    const stateFailHttp = await startFlow();
    const failHttpRes = await handleOAuthRequest(
      new Request(
        `http://localhost:7777/api/oauth/runway/callback?code=fail-http&state=${stateFailHttp}`
      ),
      "/api/oauth/runway/callback",
      getUserId
    );
    expect(await failHttpRes!.text()).toContain("Authentication Failed");

    // Failed boundary validation (out-of-range expires_in) must leave prior credential intact
    const stateFailSchema = await startFlow();
    const failSchemaRes = await handleOAuthRequest(
      new Request(
        `http://localhost:7777/api/oauth/runway/callback?code=fail-schema&state=${stateFailSchema}`
      ),
      "/api/oauth/runway/callback",
      getUserId
    );
    expect(await failSchemaRes!.text()).toContain("Authentication Failed");

    const afterFailures = await OAuthCredential.listForUserAndProvider(
      getUserId(),
      spec.credentialProvider
    );
    expect(afterFailures).toHaveLength(1);
    expect(afterFailures[0]!.account_id).toBe(preservedAccountId);
    expect(await afterFailures[0]!.getDecryptedAccessToken()).toBe(
      preservedToken
    );
  });

  it("F5: returns valid token within 60s early-refresh skew on failure, but returns null when actually expired", async () => {
    const spec = MCP_OAUTH_PROVIDERS.pika;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input) === spec.tokenUrl) {
          return new Response("invalid_grant", { status: 400 });
        }
        return new Response(null, { status: 404 });
      })
    );

    // 1. Inside 60s skew window (30s left): refresh fails -> still returns valid token
    await OAuthCredential.replaceSingleForUserAndProvider({
      user_id: getUserId(),
      provider: spec.credentialProvider,
      account_id: "client-skew",
      access_token: "still-valid-in-skew",
      refresh_token: "rt-bad",
      token_type: "Bearer",
      received_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 30_000).toISOString()
    });
    expect(await resolveMcpOAuthAccessToken(getUserId(), "pika")).toBe(
      "still-valid-in-skew"
    );
    // Subsequent call during cooldown still returns the non-expired token
    expect(await resolveMcpOAuthAccessToken(getUserId(), "pika")).toBe(
      "still-valid-in-skew"
    );

    // 2. Past actual expiry with failed refresh -> returns null (never returns expired token)
    await OAuthCredential.replaceSingleForUserAndProvider({
      user_id: getUserId(),
      provider: spec.credentialProvider,
      account_id: "client-expired",
      access_token: "already-expired",
      refresh_token: "rt-bad",
      token_type: "Bearer",
      received_at: new Date(Date.now() - 3600_000).toISOString(),
      expires_at: new Date(Date.now() - 10_000).toISOString()
    });
    expect(await resolveMcpOAuthAccessToken(getUserId(), "pika")).toBeNull();
    // During cooldown, still returns null
    expect(await resolveMcpOAuthAccessToken(getUserId(), "pika")).toBeNull();
    expect(await getSecret(spec.accessTokenKey, getUserId())).toBeNull();
    expect(await hasSecret(spec.accessTokenKey, getUserId())).toBe(false);

    // 3. Past actual expiry with NO refresh token -> returns null, signals reauth required
    await OAuthCredential.replaceSingleForUserAndProvider({
      user_id: getUserId(),
      provider: spec.credentialProvider,
      account_id: "client-no-rt",
      access_token: "expired-no-rt",
      refresh_token: null,
      token_type: "Bearer",
      received_at: new Date(Date.now() - 3600_000).toISOString(),
      expires_at: new Date(Date.now() - 5_000).toISOString()
    });
    expect(await resolveMcpOAuthAccessToken(getUserId(), "pika")).toBeNull();
    expect(
      await getSecret(mcpOAuthReauthKey(spec.accessTokenKey), getUserId())
    ).toBe("1");

    const tokensRes = await handleOAuthRequest(
      new Request("http://localhost:7777/api/oauth/pika/tokens"),
      "/api/oauth/pika/tokens",
      getUserId
    );
    expect(tokensRes?.status).toBe(200);
    const tokensJson = await jsonBody(tokensRes!);
    expect((tokensJson.tokens as Array<{ needs_reauth: boolean }>)[0]?.needs_reauth).toBe(
      true
    );

    // 4. Refresh returning expires_in: 0 is rejected and never returns an expired token
    await OAuthCredential.replaceSingleForUserAndProvider({
      user_id: getUserId(),
      provider: spec.credentialProvider,
      account_id: "client-zero-exp",
      access_token: "old-expired",
      refresh_token: "rt-zero",
      token_type: "Bearer",
      received_at: new Date(Date.now() - 3600_000).toISOString(),
      expires_at: new Date(Date.now() - 5_000).toISOString()
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input) === spec.tokenUrl) {
          return new Response(
            JSON.stringify({
              access_token: "zero-lifetime-token",
              token_type: "Bearer",
              expires_in: 0
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          );
        }
        return new Response(null, { status: 404 });
      })
    );
    expect(await resolveMcpOAuthAccessToken(getUserId(), "pika")).toBeNull();
  });

  it("F5: records cooldown on invalid refresh payload so reauth check never triggers a second refresh", async () => {
    const spec = MCP_OAUTH_PROVIDERS.krea;
    await OAuthCredential.replaceSingleForUserAndProvider({
      user_id: getUserId(),
      provider: spec.credentialProvider,
      account_id: "client-invalid-then-valid",
      access_token: "expired-krea-tok",
      refresh_token: "rt-krea-1",
      token_type: "Bearer",
      received_at: new Date(Date.now() - 3600_000).toISOString(),
      expires_at: new Date(Date.now() - 10_000).toISOString()
    });

    let refreshAttempts = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input) === spec.tokenUrl) {
          refreshAttempts += 1;
          if (refreshAttempts === 1) {
            // First refresh returns invalid payload (unsupported token_type)
            return new Response(
              JSON.stringify({
                access_token: "bad-type-tok",
                token_type: "DPoP",
                expires_in: 3600
              }),
              { status: 200, headers: { "content-type": "application/json" } }
            );
          }
          // Subsequent refresh would succeed if wrongly retried
          return new Response(
            JSON.stringify({
              access_token: "recovered-tok",
              token_type: "Bearer",
              expires_in: 3600
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          );
        }
        return new Response(null, { status: 404 });
      })
    );

    // 1. Resolution attempts refresh once, fails schema validation, sets cooldown
    expect(await getSecret(spec.accessTokenKey, getUserId())).toBeNull();
    expect(refreshAttempts).toBe(1);

    // 2. Checking __REAUTH_REQUIRED is read-only and returns "1" with 0 extra refresh calls
    expect(
      await getSecret(mcpOAuthReauthKey(spec.accessTokenKey), getUserId())
    ).toBe("1");
    expect(refreshAttempts).toBe(1);

    // 3. /tokens reports needs_reauth: true without triggering a second refresh
    const tokensRes = await handleOAuthRequest(
      new Request("http://localhost:7777/api/oauth/krea/tokens"),
      "/api/oauth/krea/tokens",
      getUserId
    );
    expect(tokensRes?.status).toBe(200);
    const tokensJson = await jsonBody(tokensRes!);
    expect(
      (tokensJson.tokens as Array<{ needs_reauth: boolean }>)[0]?.needs_reauth
    ).toBe(true);
    expect(refreshAttempts).toBe(1);
  });

  it("F5: cooldown keyed by stable sign-in identity still matches after delayed persistence outlives expires_in=1", async () => {
    const spec = MCP_OAUTH_PROVIDERS.krea;
    await OAuthCredential.replaceSingleForUserAndProvider({
      user_id: getUserId(),
      provider: spec.credentialProvider,
      account_id: "client-short-ttl-slow-db",
      access_token: "expired-before-refresh",
      refresh_token: "rt-short-ttl",
      token_type: "Bearer",
      received_at: new Date(Date.now() - 3600_000).toISOString(),
      expires_at: new Date(Date.now() - 10_000).toISOString()
    });

    let refreshAttempts = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input) === spec.tokenUrl) {
          refreshAttempts += 1;
          return new Response(
            JSON.stringify({
              access_token: "already-expired-after-db-write",
              refresh_token: "rt-short-ttl-2",
              token_type: "Bearer",
              expires_in: 1
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          );
        }
        return new Response(null, { status: 404 });
      })
    );

    const originalUpdate = OAuthCredential.prototype.updateTokensIfUnchanged;
    const updateSpy = vi
      .spyOn(OAuthCredential.prototype, "updateTokensIfUnchanged")
      .mockImplementation(async function (this: OAuthCredential, opts) {
        const result = await originalUpdate.call(this, opts);
        // Simulate persistence/clock advancing past the 1s token lifetime
        await new Promise((resolve) => setTimeout(resolve, 1_050));
        return result;
      });

    try {
      expect(await resolveMcpOAuthAccessToken(getUserId(), "krea")).toBeNull();
      expect(refreshAttempts).toBe(1);

      // Even though updated_at changed during persistence, cooldown is keyed
      // by stable sign-in identity so __REAUTH_REQUIRED returns "1" without
      // triggering a second refresh (blocking KREA_API_KEY fallback).
      expect(
        await getSecret(mcpOAuthReauthKey(spec.accessTokenKey), getUserId())
      ).toBe("1");
      expect(refreshAttempts).toBe(1);
    } finally {
      updateSpy.mockRestore();
    }
  });

  it("F5: post-decryption expiry check never returns a token that expires during async decryption", async () => {
    const spec = MCP_OAUTH_PROVIDERS.krea;

    // 1. Failed early refresh fallback: token expires while getDecryptedAccessToken is awaiting
    await OAuthCredential.replaceSingleForUserAndProvider({
      user_id: getUserId(),
      provider: spec.credentialProvider,
      account_id: "client-slow-decrypt-fallback",
      access_token: "expiring-during-decrypt",
      refresh_token: "rt-fail",
      token_type: "Bearer",
      received_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 80).toISOString()
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input) === spec.tokenUrl) {
          return new Response("invalid_grant", { status: 400 });
        }
        return new Response(null, { status: 404 });
      })
    );

    const originalDecrypt = OAuthCredential.prototype.getDecryptedAccessToken;
    const decryptSpy = vi
      .spyOn(OAuthCredential.prototype, "getDecryptedAccessToken")
      .mockImplementation(async function (this: OAuthCredential) {
        await new Promise((resolve) => setTimeout(resolve, 120));
        return originalDecrypt.call(this);
      });

    try {
      expect(await resolveMcpOAuthAccessToken(getUserId(), "krea")).toBeNull();
      expect(
        await getSecret(mcpOAuthReauthKey(spec.accessTokenKey), getUserId())
      ).toBe("1");
    } finally {
      decryptSpy.mockRestore();
    }

    // 2. Replacement credential path: replacement expires while its decryption is awaiting
    await OAuthCredential.replaceSingleForUserAndProvider({
      user_id: getUserId(),
      provider: spec.credentialProvider,
      account_id: "client-orig-before-replace",
      access_token: "orig-tok",
      refresh_token: "rt-orig",
      token_type: "Bearer",
      received_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 30_000).toISOString()
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input) === spec.tokenUrl) {
          // Replace the credential in DB while refresh is in flight, with a
          // short expiry that elapses during decryption.
          await OAuthCredential.replaceSingleForUserAndProvider({
            user_id: getUserId(),
            provider: spec.credentialProvider,
            account_id: "client-replacement-expiring",
            access_token: "replacement-expiring-during-decrypt",
            refresh_token: "rt-rep",
            token_type: "Bearer",
            received_at: new Date().toISOString(),
            expires_at: new Date(Date.now() + 80).toISOString()
          });
          return new Response("invalid_grant", { status: 400 });
        }
        return new Response(null, { status: 404 });
      })
    );

    const repDecryptSpy = vi
      .spyOn(OAuthCredential.prototype, "getDecryptedAccessToken")
      .mockImplementation(async function (this: OAuthCredential) {
        await new Promise((resolve) => setTimeout(resolve, 120));
        return originalDecrypt.call(this);
      });

    try {
      expect(await resolveMcpOAuthAccessToken(getUserId(), "krea")).toBeNull();
      expect(
        await getSecret(mcpOAuthReauthKey(spec.accessTokenKey), getUserId())
      ).toBe("1");
    } finally {
      repDecryptSpy.mockRestore();
    }
  });

  it("F2: credentialSource attributes env-only and expired-unrefreshable MCP access tokens to server and valid OAuth credentials to user", async () => {
    vi.stubEnv("KREA_ACCESS_TOKEN", "env-only-krea-bearer");
    expect(await credentialSource("KREA_ACCESS_TOKEN", getUserId())).toBe(
      "server"
    );

    // Expired unrefreshable OAuth row must NOT attribute to "user"
    await OAuthCredential.replaceSingleForUserAndProvider({
      user_id: getUserId(),
      provider: MCP_OAUTH_PROVIDERS.krea.credentialProvider,
      account_id: "krea-expired-client",
      access_token: "expired-krea-bearer",
      refresh_token: null,
      token_type: "Bearer",
      received_at: new Date(Date.now() - 3600_000).toISOString(),
      expires_at: new Date(Date.now() - 10_000).toISOString()
    });
    expect(await credentialSource("KREA_ACCESS_TOKEN", getUserId())).toBe(
      "server"
    );

    // Valid stored OAuth row attributes to "user"
    await OAuthCredential.replaceSingleForUserAndProvider({
      user_id: getUserId(),
      provider: MCP_OAUTH_PROVIDERS.krea.credentialProvider,
      account_id: "krea-user-client",
      access_token: "user-krea-bearer",
      refresh_token: null,
      token_type: "Bearer",
      received_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 3600_000).toISOString()
    });
    expect(await credentialSource("KREA_ACCESS_TOKEN", getUserId())).toBe(
      "user"
    );
  });

  it("F34: delayed disconnect revocation never deletes a newer replacement sign-in", async () => {
    const spec = MCP_OAUTH_PROVIDERS.higgsfield;
    await OAuthCredential.replaceSingleForUserAndProvider({
      user_id: getUserId(),
      provider: spec.credentialProvider,
      account_id: "client-A",
      access_token: "access-A",
      refresh_token: "refresh-A",
      token_type: "Bearer",
      received_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 3600_000).toISOString()
    });

    let revokeStarted!: () => void;
    const revokeStartedPromise = new Promise<void>((resolve) => {
      revokeStarted = resolve;
    });
    let releaseRevoke!: () => void;
    const releaseRevokePromise = new Promise<void>((resolve) => {
      releaseRevoke = resolve;
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (spec.revocationUrl && url === spec.revocationUrl) {
          revokeStarted();
          await releaseRevokePromise;
          return new Response(null, { status: 200 });
        }
        return new Response(null, { status: 404 });
      })
    );

    const pendingDisconnect = handleOAuthRequest(
      new Request("http://localhost:7777/api/oauth/higgsfield/disconnect", {
        method: "POST"
      }),
      "/api/oauth/higgsfield/disconnect",
      getUserId
    );
    await revokeStartedPromise;

    // Complete replacement with account B while A's revocation is still in flight
    const replacement = await OAuthCredential.replaceSingleForUserAndProvider({
      user_id: getUserId(),
      provider: spec.credentialProvider,
      account_id: "client-B",
      access_token: "access-B",
      refresh_token: "refresh-B",
      token_type: "Bearer",
      received_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 3600_000).toISOString()
    });

    releaseRevoke();
    const discRes = await pendingDisconnect;
    expect(discRes?.status).toBe(200);
    expect(await jsonBody(discRes!)).toEqual({ success: true, removed: 1 });

    // Replacement B must still be present and untouched
    const stored = await OAuthCredential.listForUserAndProvider(
      getUserId(),
      spec.credentialProvider
    );
    expect(stored).toHaveLength(1);
    expect(stored[0]!.id).toBe(replacement.id);
    expect(stored[0]!.account_id).toBe("client-B");
    expect(await stored[0]!.getDecryptedAccessToken()).toBe("access-B");
  });

  it("F44 & F49: disconnect removes a concurrently refreshed credential and revokes the latest rotated token", async () => {
    const spec = MCP_OAUTH_PROVIDERS.higgsfield;
    const stored = await OAuthCredential.replaceSingleForUserAndProvider({
      user_id: getUserId(),
      provider: spec.credentialProvider,
      account_id: "client-hf-refresh-race",
      access_token: "access-v1",
      refresh_token: "refresh-v1",
      token_type: "Bearer",
      received_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 3600_000).toISOString()
    });

    const revokedTokens: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (spec.revocationUrl && String(input) === spec.revocationUrl) {
          const form = new URLSearchParams(String(init?.body));
          const token = form.get("token");
          if (token) revokedTokens.push(token);
          return new Response(null, { status: 200 });
        }
        return new Response(null, { status: 404 });
      })
    );

    // Interleave a concurrent token rotation (v1 -> v2, advancing updated_at
    // while keeping created_at immutable) between disconnect's initial list
    // read and atomic delete-returning.
    const originalDelete = OAuthCredential.prototype.deleteIfSameSignIn;
    let refreshedConcurrently = false;
    const spy = vi
      .spyOn(OAuthCredential.prototype, "deleteIfSameSignIn")
      .mockImplementation(async function (
        this: OAuthCredential,
        expectedCreatedAt: string
      ) {
        if (!refreshedConcurrently && this.id === stored.id) {
          refreshedConcurrently = true;
          const updated = await stored.updateTokensIfUnchanged({
            expectedUpdatedAt: stored.updated_at,
            accessToken: "access-v2",
            refreshToken: "refresh-v2",
            expiresAt: new Date(Date.now() + 7200_000).toISOString()
          });
          expect(updated).toBe(true);
        }
        return originalDelete.call(this, expectedCreatedAt);
      });

    try {
      const discRes = await handleOAuthRequest(
        new Request("http://localhost:7777/api/oauth/higgsfield/disconnect", {
          method: "POST"
        }),
        "/api/oauth/higgsfield/disconnect",
        getUserId
      );
      expect(discRes?.status).toBe(200);
      expect(await jsonBody(discRes!)).toEqual({ success: true, removed: 1 });
      expect(refreshedConcurrently).toBe(true);
      expect(
        await OAuthCredential.listForUserAndProvider(
          getUserId(),
          spec.credentialProvider
        )
      ).toHaveLength(0);
      // F49: remote revocation must receive the latest rotated token (refresh-v2), not refresh-v1
      expect(revokedTokens).toEqual(["refresh-v2"]);
    } finally {
      spy.mockRestore();
    }
  });

  it("F54: disconnect succeeds (200, clears provider cache, removes row) even when stored credential cannot be decrypted", async () => {
    const spec = MCP_OAUTH_PROVIDERS.higgsfield;
    const otherMasterKey = randomBytes(32);

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 200 }))
    );

    for (const hasRefresh of [true, false]) {
      // Insert a credential encrypted under a different master key so both
      // getDecryptedRefreshToken and getDecryptedAccessToken fail.
      await OAuthCredential.create({
        user_id: getUserId(),
        provider: spec.credentialProvider,
        account_id: `rotated-key-client-${hasRefresh ? "rt" : "no-rt"}`,
        encrypted_access_token: encrypt(
          otherMasterKey,
          getUserId(),
          "unreadable-access"
        ),
        encrypted_refresh_token: hasRefresh
          ? encrypt(otherMasterKey, getUserId(), "unreadable-refresh")
          : null,
        username: null,
        token_type: "Bearer",
        scope: null,
        received_at: new Date().toISOString(),
        expires_at: new Date(Date.now() + 3600_000).toISOString()
      });

      const clearCacheSpy = vi.spyOn(runtimeModule, "clearProviderCache");
      try {
        const discRes = await handleOAuthRequest(
          new Request("http://localhost:7777/api/oauth/higgsfield/disconnect", {
            method: "POST"
          }),
          "/api/oauth/higgsfield/disconnect",
          getUserId
        );
        expect(discRes?.status).toBe(200);
        expect(await jsonBody(discRes!)).toEqual({ success: true, removed: 1 });
        expect(clearCacheSpy).toHaveBeenCalledTimes(1);
        expect(
          await OAuthCredential.listForUserAndProvider(
            getUserId(),
            spec.credentialProvider
          )
        ).toHaveLength(0);
      } finally {
        clearCacheSpy.mockRestore();
      }
    }
  });

  it("F35: failed early refresh inside 60s skew window returns null if credential was disconnected in flight", async () => {
    const spec = MCP_OAUTH_PROVIDERS.pika;
    await OAuthCredential.replaceSingleForUserAndProvider({
      user_id: getUserId(),
      provider: spec.credentialProvider,
      account_id: "client-skew-disc",
      access_token: "skew-bearer",
      refresh_token: "rt-skew-disc",
      token_type: "Bearer",
      received_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 50_000).toISOString()
    });

    let refreshStarted!: () => void;
    const refreshStartedPromise = new Promise<void>((resolve) => {
      refreshStarted = resolve;
    });
    let releaseRefresh!: () => void;
    const releaseRefreshPromise = new Promise<void>((resolve) => {
      releaseRefresh = resolve;
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input) === spec.tokenUrl) {
          refreshStarted();
          await releaseRefreshPromise;
          return new Response("invalid_grant", { status: 400 });
        }
        return new Response(null, { status: 404 });
      })
    );

    const pendingResolve = resolveMcpOAuthAccessToken(getUserId(), "pika");
    await refreshStartedPromise;

    await handleOAuthRequest(
      new Request("http://localhost:7777/api/oauth/pika/disconnect", {
        method: "POST"
      }),
      "/api/oauth/pika/disconnect",
      getUserId
    );
    expect(
      await OAuthCredential.listForUserAndProvider(
        getUserId(),
        spec.credentialProvider
      )
    ).toHaveLength(0);

    releaseRefresh();
    expect(await pendingResolve).toBeNull();
  });

  it("F7: clears expires_at to null when refresh response omits expires_in", async () => {
    const spec = MCP_OAUTH_PROVIDERS.krea;
    await OAuthCredential.replaceSingleForUserAndProvider({
      user_id: getUserId(),
      provider: spec.credentialProvider,
      account_id: "client-no-exp",
      access_token: "old-expired",
      refresh_token: "rt-1",
      token_type: "Bearer",
      received_at: new Date(Date.now() - 3600_000).toISOString(),
      expires_at: new Date(Date.now() - 60_000).toISOString()
    });

    let refreshCalls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input) === spec.tokenUrl) {
          refreshCalls += 1;
          return new Response(
            JSON.stringify({
              access_token: "fresh-no-expiry",
              refresh_token: "rt-2",
              token_type: "Bearer"
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          );
        }
        return new Response(null, { status: 404 });
      })
    );

    expect(await resolveMcpOAuthAccessToken(getUserId(), "krea")).toBe(
      "fresh-no-expiry"
    );
    expect(refreshCalls).toBe(1);

    const [reloaded] = await OAuthCredential.listForUserAndProvider(
      getUserId(),
      spec.credentialProvider
    );
    expect(reloaded!.expires_at).toBeNull();

    // Next resolution must NOT re-trigger refresh because expires_at was cleared
    expect(await resolveMcpOAuthAccessToken(getUserId(), "krea")).toBe(
      "fresh-no-expiry"
    );
    expect(refreshCalls).toBe(1);
  });

  it("F14: enforces cloud profile on /start while keeping /tokens and /disconnect working", async () => {
    vi.stubEnv("NODETOOL_NODE_PROFILE", "cloud");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input) === MCP_OAUTH_PROVIDERS.krea.registrationUrl) {
          return new Response(JSON.stringify({ client_id: "cloud-krea-id" }), {
            status: 201,
            headers: { "content-type": "application/json" }
          });
        }
        return new Response(null, { status: 404 });
      })
    );

    // Seed pre-existing credentials for cloud-excluded providers
    for (const providerId of ["runway", "pika"] as const) {
      await OAuthCredential.replaceSingleForUserAndProvider({
        user_id: getUserId(),
        provider: MCP_OAUTH_PROVIDERS[providerId].credentialProvider,
        account_id: `preexisting-${providerId}`,
        access_token: `tok-${providerId}`,
        refresh_token: null,
        token_type: "Bearer",
        received_at: new Date().toISOString(),
        expires_at: new Date(Date.now() + 3600_000).toISOString()
      });
    }

    // Cloud-excluded providers are rejected at /start
    const runwayStart = await handleOAuthRequest(
      new Request("http://localhost:7777/api/oauth/runway/start", {
        headers: { host: "localhost:7777" }
      }),
      "/api/oauth/runway/start",
      getUserId
    );
    expect(runwayStart?.status).toBe(403);

    const pikaStart = await handleOAuthRequest(
      new Request("http://localhost:7777/api/oauth/pika/start", {
        headers: { host: "localhost:7777" }
      }),
      "/api/oauth/pika/start",
      getUserId
    );
    expect(pikaStart?.status).toBe(403);

    // /tokens and /disconnect remain available so existing credentials can be inspected/removed
    const runwayTokens = await handleOAuthRequest(
      new Request("http://localhost:7777/api/oauth/runway/tokens"),
      "/api/oauth/runway/tokens",
      getUserId
    );
    expect(runwayTokens?.status).toBe(200);
    expect(((await jsonBody(runwayTokens!)).tokens as unknown[]).length).toBe(1);

    const runwayDisc = await handleOAuthRequest(
      new Request("http://localhost:7777/api/oauth/runway/disconnect", {
        method: "POST"
      }),
      "/api/oauth/runway/disconnect",
      getUserId
    );
    expect(runwayDisc?.status).toBe(200);
    expect(await jsonBody(runwayDisc!)).toEqual({ success: true, removed: 1 });

    const pikaDisc = await handleOAuthRequest(
      new Request("http://localhost:7777/api/oauth/pika/disconnect", {
        method: "POST"
      }),
      "/api/oauth/pika/disconnect",
      getUserId
    );
    expect(pikaDisc?.status).toBe(200);
    expect(await jsonBody(pikaDisc!)).toEqual({ success: true, removed: 1 });

    // Cloud-eligible provider (krea) still starts normally
    const kreaStart = await handleOAuthRequest(
      new Request("http://localhost:7777/api/oauth/krea/start", {
        headers: { host: "localhost:7777" }
      }),
      "/api/oauth/krea/start",
      getUserId
    );
    expect(kreaStart?.status).toBe(200);
  });

  it("F18: constructs canonical redirect URIs with NODETOOL_PUBLIC_URL, IPv6 loopback, and trusted proxies", () => {
    // Configured NODETOOL_PUBLIC_URL takes precedence (including subpaths)
    expect(
      buildOAuthRedirectUri(
        new Request("http://internal:7777/api/oauth/krea/start", {
          headers: {
            host: "internal:7777",
            "x-forwarded-host": "evil.example.com"
          }
        }),
        "/api/oauth/krea/callback",
        { NODETOOL_PUBLIC_URL: "https://app.nodetool.ai/studio/" }
      )
    ).toBe("https://app.nodetool.ai/studio/api/oauth/krea/callback");

    // IPv6 loopback [::1]:7777 keeps http scheme instead of misclassifying as https
    expect(
      buildOAuthRedirectUri(
        new Request("http://[::1]:7777/api/oauth/krea/start", {
          headers: { host: "[::1]:7777" }
        }),
        "/api/oauth/krea/callback",
        {}
      )
    ).toBe("http://[::1]:7777/api/oauth/krea/callback");

    // IPv4 loopback keeps http
    expect(
      buildOAuthRedirectUri(
        new Request("http://127.0.0.1:7777/api/oauth/krea/start", {
          headers: { host: "127.0.0.1:7777" }
        }),
        "/api/oauth/krea/callback",
        {}
      )
    ).toBe("http://127.0.0.1:7777/api/oauth/krea/callback");

    // Domain merely containing "localhost" is NOT loopback -> https
    expect(
      buildOAuthRedirectUri(
        new Request("http://localhost.evil.com/api/oauth/krea/start", {
          headers: { host: "localhost.evil.com" }
        }),
        "/api/oauth/krea/callback",
        {}
      )
    ).toBe("https://localhost.evil.com/api/oauth/krea/callback");

    // Raw x-forwarded-host / x-forwarded-proto are NEVER trusted directly by
    // buildOAuthRedirectUri (even when NODETOOL_TRUSTED_PROXIES is set); peer
    // trust is evaluated by Fastify's trustProxy and carried via bridge.ts.
    expect(
      buildOAuthRedirectUri(
        new Request("http://localhost:7777/api/oauth/krea/start", {
          headers: {
            host: "localhost:7777",
            "x-forwarded-host": "spoofed.example.com",
            "x-forwarded-proto": "https"
          }
        }),
        "/api/oauth/krea/callback",
        { NODETOOL_TRUSTED_PROXIES: "10.0.0.1" }
      )
    ).toBe("http://localhost:7777/api/oauth/krea/callback");

    // Malformed Host header is rejected
    expect(() =>
      buildOAuthRedirectUri(
        new Request("http://localhost:7777/api/oauth/krea/start", {
          headers: { host: "evil.com/injected" }
        }),
        "/api/oauth/krea/callback",
        {}
      )
    ).toThrow(/Invalid OAuth request Host header/);
  });

  it("F18: bridge carries Fastify trustProxy peer verification to OAuth redirect URIs", async () => {
    const spec = MCP_OAUTH_PROVIDERS.krea;

    async function runWithTrustProxy(
      trustProxy: boolean | string[]
    ): Promise<string> {
      let registeredRedirectUri = "";
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          if (String(input) === spec.registrationUrl) {
            const payload = JSON.parse(String(init?.body)) as {
              redirect_uris: string[];
            };
            registeredRedirectUri = payload.redirect_uris[0] ?? "";
            return new Response(JSON.stringify({ client_id: "proxy-test-id" }), {
              status: 201,
              headers: { "content-type": "application/json" }
            });
          }
          return new Response(null, { status: 404 });
        })
      );

      const app = Fastify({ trustProxy, logger: false });
      app.decorateRequest("userId", getUserId());
      await app.register(oauthRoutes, {
        apiOptions: { metadataRoots: [], registry: {} as never }
      });
      await app.ready();
      try {
        const res = await app.inject({
          method: "GET",
          url: "/api/oauth/krea/start",
          remoteAddress: "127.0.0.1",
          headers: {
            host: "[::1]:7777",
            "x-forwarded-host": "proxy.example.com",
            "x-forwarded-proto": "https"
          }
        });
        expect(res.statusCode).toBe(200);
        return registeredRedirectUri;
      } finally {
        await app.close();
      }
    }

    // No trusted proxies: spoofed forwarded headers are ignored; IPv6 loopback stays http
    expect(await runWithTrustProxy(false)).toBe(
      "http://[::1]:7777/api/oauth/krea/callback"
    );
    // Peer 127.0.0.1 is NOT in trustProxy ["10.0.0.1"]: forwarded headers ignored
    expect(await runWithTrustProxy(["10.0.0.1"])).toBe(
      "http://[::1]:7777/api/oauth/krea/callback"
    );
    // Peer 127.0.0.1 IS in trustProxy ["127.0.0.1"]: Fastify-verified authority & scheme used
    expect(await runWithTrustProxy(["127.0.0.1"])).toBe(
      "https://proxy.example.com/api/oauth/krea/callback"
    );
  });

  it("F20: rejects invalid registration and refresh payloads via Zod schemas", async () => {
    const spec = MCP_OAUTH_PROVIDERS.krea;

    // Invalid registration payload (blank client_id)
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input) === spec.registrationUrl) {
          return new Response(JSON.stringify({ client_id: "   " }), {
            status: 201,
            headers: { "content-type": "application/json" }
          });
        }
        return new Response(null, { status: 404 });
      })
    );
    const badReg = await handleOAuthRequest(
      new Request("http://localhost:7777/api/oauth/krea/start", {
        headers: { host: "localhost:7777" }
      }),
      "/api/oauth/krea/start",
      getUserId
    );
    expect(badReg?.status).toBe(502);

    // Invalid refresh payload (unsupported token_type "DPoP") must not corrupt stored credential
    await OAuthCredential.replaceSingleForUserAndProvider({
      user_id: getUserId(),
      provider: spec.credentialProvider,
      account_id: "client-zod",
      access_token: "expired-tok",
      refresh_token: "rt-zod",
      token_type: "Bearer",
      received_at: new Date(Date.now() - 3600_000).toISOString(),
      expires_at: new Date(Date.now() - 10_000).toISOString()
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input) === spec.tokenUrl) {
          return new Response(
            JSON.stringify({
              access_token: "new-tok",
              token_type: "DPoP",
              expires_in: 3600
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          );
        }
        return new Response(null, { status: 404 });
      })
    );

    expect(await resolveMcpOAuthAccessToken(getUserId(), "krea")).toBeNull();
    const [stored] = await OAuthCredential.listForUserAndProvider(
      getUserId(),
      spec.credentialProvider
    );
    expect(await stored!.getDecryptedAccessToken()).toBe("expired-tok");
  });

  it("F21: discovers updated RFC 9728 / RFC 8414 endpoints, preserves authorization query params, caches metadata, and rejects mismatched resource queries", async () => {
    const spec = MCP_OAUTH_PROVIDERS.higgsfield;
    const issuerOrigin = new URL(spec.issuer).origin;
    const discoveredAuth = `${issuerOrigin}/_clerk/v2/oauth/authorize?tenant=studio`;
    const discoveredToken = `${issuerOrigin}/_clerk/v2/oauth/token`;
    const discoveredReg = `${issuerOrigin}/_clerk/v2/oauth/register`;
    const discoveredRevoke = `${issuerOrigin}/_clerk/v2/oauth/revoke`;

    const meta = metadataResponseFor("higgsfield", {
      authorizationEndpoint: discoveredAuth,
      tokenEndpoint: discoveredToken,
      registrationEndpoint: discoveredReg,
      revocationEndpoint: discoveredRevoke
    });

    let prmFetches = 0;
    let asFetches = 0;
    let hitDiscoveredReg = false;
    let hitDiscoveredTokenExchange = false;
    let hitDiscoveredRefresh = false;
    let hitDiscoveredRevoke = false;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === meta.prmUrl) {
          prmFetches += 1;
          return new Response(JSON.stringify(meta.prmBody), {
            status: 200,
            headers: { "content-type": "application/json" }
          });
        }
        if (url === meta.asUrl) {
          asFetches += 1;
          return new Response(JSON.stringify(meta.asBody), {
            status: 200,
            headers: { "content-type": "application/json" }
          });
        }
        if (url === discoveredReg) {
          hitDiscoveredReg = true;
          return new Response(JSON.stringify({ client_id: "disc-client-1" }), {
            status: 201,
            headers: { "content-type": "application/json" }
          });
        }
        if (url === discoveredToken) {
          const form = new URLSearchParams(String(init?.body));
          if (form.get("grant_type") === "authorization_code") {
            hitDiscoveredTokenExchange = true;
            return new Response(
              JSON.stringify({
                access_token: "disc-access-1",
                refresh_token: "disc-refresh-1",
                token_type: "Bearer",
                expires_in: 3600
              }),
              { status: 200, headers: { "content-type": "application/json" } }
            );
          }
          if (form.get("grant_type") === "refresh_token") {
            hitDiscoveredRefresh = true;
            return new Response(
              JSON.stringify({
                access_token: "disc-access-2",
                refresh_token: "disc-refresh-2",
                token_type: "Bearer",
                expires_in: 3600
              }),
              { status: 200, headers: { "content-type": "application/json" } }
            );
          }
        }
        if (url === discoveredRevoke) {
          hitDiscoveredRevoke = true;
          return new Response(null, { status: 200 });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      })
    );

    const startRes = await handleOAuthRequest(
      new Request("http://localhost:7777/api/oauth/higgsfield/start", {
        headers: { host: "localhost:7777" }
      }),
      "/api/oauth/higgsfield/start",
      getUserId
    );
    expect(startRes?.status).toBe(200);
    const { auth_url } = await jsonBody(startRes!);
    const authUrl = new URL(String(auth_url));
    expect(`${authUrl.origin}${authUrl.pathname}`).toBe(
      `${issuerOrigin}/_clerk/v2/oauth/authorize`
    );
    expect(authUrl.searchParams.get("tenant")).toBe("studio");
    expect(authUrl.searchParams.get("response_type")).toBe("code");
    const state = authUrl.searchParams.get("state")!;

    const cbRes = await handleOAuthRequest(
      new Request(
        `http://localhost:7777/api/oauth/higgsfield/callback?code=c-disc&state=${state}`
      ),
      "/api/oauth/higgsfield/callback",
      getUserId
    );
    expect(await cbRes!.text()).toContain("Authentication Successful");

    // Force refresh -> uses cached discovered token endpoint without re-fetching metadata
    const [cred] = await OAuthCredential.listForUserAndProvider(
      getUserId(),
      spec.credentialProvider
    );
    await cred!.updateTokens({
      accessToken: "disc-access-1",
      expiresAt: new Date(Date.now() - 10_000).toISOString()
    });
    expect(await resolveMcpOAuthAccessToken(getUserId(), "higgsfield")).toBe(
      "disc-access-2"
    );

    // Disconnect -> uses cached discovered revocation endpoint
    await handleOAuthRequest(
      new Request("http://localhost:7777/api/oauth/higgsfield/disconnect", {
        method: "POST"
      }),
      "/api/oauth/higgsfield/disconnect",
      getUserId
    );

    expect(hitDiscoveredReg).toBe(true);
    expect(hitDiscoveredTokenExchange).toBe(true);
    expect(hitDiscoveredRefresh).toBe(true);
    expect(hitDiscoveredRevoke).toBe(true);
    expect(prmFetches).toBe(1);
    expect(asFetches).toBe(1);

    // Tampered metadata (cross-origin token_endpoint / mismatched issuer) must be rejected
    // and fall back to verified spec endpoints.
    resetMcpOAuthDiscoveryCache();
    const tampered = metadataResponseFor("higgsfield", {
      tokenEndpoint: "https://evil.example.com/steal-token",
      registrationEndpoint: "https://evil.example.com/register"
    });
    let hitFallbackSpecReg = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === tampered.prmUrl) {
          return new Response(JSON.stringify(tampered.prmBody), {
            status: 200,
            headers: { "content-type": "application/json" }
          });
        }
        if (url === tampered.asUrl) {
          return new Response(JSON.stringify(tampered.asBody), {
            status: 200,
            headers: { "content-type": "application/json" }
          });
        }
        if (url === spec.registrationUrl) {
          hitFallbackSpecReg = true;
          return new Response(JSON.stringify({ client_id: "fallback-id" }), {
            status: 201,
            headers: { "content-type": "application/json" }
          });
        }
        throw new Error(`Unexpected fetch on tampered test: ${url}`);
      })
    );

    const fallbackStart = await handleOAuthRequest(
      new Request("http://localhost:7777/api/oauth/higgsfield/start", {
        headers: { host: "localhost:7777" }
      }),
      "/api/oauth/higgsfield/start",
      getUserId
    );
    expect(fallbackStart?.status).toBe(200);
    expect(hitFallbackSpecReg).toBe(true);
    const fallbackUrl = new URL(String((await jsonBody(fallbackStart!)).auth_url));
    expect(`${fallbackUrl.origin}${fallbackUrl.pathname}`).toBe(
      spec.authorizationUrl
    );

    // Mismatched query parameter on RFC 9728 `resource` must be rejected too
    resetMcpOAuthDiscoveryCache();
    const mismatchedQueryPrm = metadataResponseFor("higgsfield", {
      resource: `${spec.mcpUrl}?tenant=other`,
      authorizationEndpoint: `${issuerOrigin}/_clerk/v2/oauth/authorize`
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === mismatchedQueryPrm.prmUrl) {
          return new Response(JSON.stringify(mismatchedQueryPrm.prmBody), {
            status: 200,
            headers: { "content-type": "application/json" }
          });
        }
        if (url === mismatchedQueryPrm.asUrl) {
          return new Response(JSON.stringify(mismatchedQueryPrm.asBody), {
            status: 200,
            headers: { "content-type": "application/json" }
          });
        }
        if (url === spec.registrationUrl) {
          return new Response(JSON.stringify({ client_id: "query-fallback-id" }), {
            status: 201,
            headers: { "content-type": "application/json" }
          });
        }
        throw new Error(`Unexpected fetch on mismatched resource query test: ${url}`);
      })
    );
    const queryMismatchStart = await handleOAuthRequest(
      new Request("http://localhost:7777/api/oauth/higgsfield/start", {
        headers: { host: "localhost:7777" }
      }),
      "/api/oauth/higgsfield/start",
      getUserId
    );
    expect(queryMismatchStart?.status).toBe(200);
    const queryMismatchUrl = new URL(
      String((await jsonBody(queryMismatchStart!)).auth_url)
    );
    expect(`${queryMismatchUrl.origin}${queryMismatchUrl.pathname}`).toBe(
      spec.authorizationUrl
    );
  });

  describe("F31: Production Fastify auth middleware integration on /api/oauth/higgsfield/tools", () => {
    let app: FastifyInstance;

    async function buildAuthedOAuthApp(): Promise<FastifyInstance> {
      const instance = Fastify({ logger: false });
      instance.decorateRequest("userId", null);
      instance.decorateRequest("authToken", null);
      instance.decorateRequest("nativeSessionId", null);
      instance.decorateRequest("authKind", null);
      instance.decorateRequest("nativeTokenExpiresAt", null);
      instance.decorateRequest("appSession", null);
      instance.removeAllContentTypeParsers();
      instance.addContentTypeParser(
        "*",
        { parseAs: "buffer" },
        (_req, body, done) => done(null, body)
      );

      // Mount the exact production auth hook used by server.ts with auth
      // enforced (trustLocalhost: false).
      const signingKey = () => Buffer.alloc(32, 7);
      instance.addHook(
        "onRequest",
        createServerAuthHook({
          enforceAuth: true,
          hasStaticApp: false,
          guestSessionProvider: new GuestSessionTokenProvider(signingKey),
          trustLocalhost: false,
          trustLocalNetworks: [],
          allowedHosts: [],
          localClientToken: null,
          supabaseMode: false,
          supabaseProvider: null,
          oidcMode: false,
          oidcSessionProvider: null,
          localProvider: new LocalAuthProvider(),
          appSessionProvider: new AppSessionTokenProvider(signingKey),
          delegatedProvider: null,
          serverAuthToken: null,
          apiUsers: null
        })
      );

      await instance.register(oauthRoutes, {
        apiOptions: {
          metadataRoots: [],
          registry: {} as never
        }
      });

      await instance.ready();
      return instance;
    }

    beforeEach(async () => {
      app = await buildAuthedOAuthApp();
    });

    afterEach(async () => {
      await app.close();
    });

    it("returns 401 when unauthenticated, 401 when authenticated but unlinked, and 200 when authenticated and linked", async () => {
      const linkedUserId = "fastify-auth-user-linked";
      const unlinkedUserId = "fastify-auth-user-unlinked";

      const { token: linkedToken } = await AccessToken.mint({
        userId: linkedUserId,
        name: "linked-test-token"
      });
      const { token: unlinkedToken } = await AccessToken.mint({
        userId: unlinkedUserId,
        name: "unlinked-test-token"
      });

      await OAuthCredential.replaceSingleForUserAndProvider({
        user_id: linkedUserId,
        provider: "higgsfield",
        account_id: "dyn-hf-fastify",
        access_token: "hf-live-token",
        refresh_token: null,
        username: null,
        token_type: "Bearer",
        scope: "openid email offline_access",
        received_at: new Date().toISOString(),
        expires_at: new Date(Date.now() + 3600_000).toISOString()
      });

      // 1. Unauthenticated request (even with spoofed x-user-id) is rejected by production auth middleware
      const unauthRes = await app.inject({
        method: "GET",
        url: "/api/oauth/higgsfield/tools",
        headers: { "x-user-id": linkedUserId }
      });
      expect(unauthRes.statusCode).toBe(401);
      expect(unauthRes.json()).toEqual({
        error: "Remote access requires authentication"
      });

      // 2. Authenticated user without a linked Higgsfield credential gets 401 from OAuth handler
      const unlinkedRes = await app.inject({
        method: "GET",
        url: "/api/oauth/higgsfield/tools",
        headers: { authorization: `Bearer ${unlinkedToken}` }
      });
      expect(unlinkedRes.statusCode).toBe(401);
      expect(unlinkedRes.json()).toEqual({
        detail: "Not signed in to Higgsfield."
      });

      // 3. Authenticated user with a linked Higgsfield credential gets 200 and live tools list
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          expect(String(input)).toBe(MCP_OAUTH_PROVIDERS.higgsfield.mcpUrl);
          expect(new Headers(init?.headers).get("authorization")).toBe(
            "Bearer hf-live-token"
          );
          const body = JSON.parse(String(init?.body)) as {
            id?: number;
            method: string;
          };
          if (body.method === "initialize") {
            return new Response(
              JSON.stringify({
                jsonrpc: "2.0",
                id: body.id,
                result: { protocolVersion: "2025-06-18", capabilities: {} }
              }),
              { status: 200, headers: { "content-type": "application/json" } }
            );
          }
          if (body.method === "notifications/initialized") {
            return new Response(null, { status: 202 });
          }
          if (body.method === "tools/list") {
            return new Response(
              JSON.stringify({
                jsonrpc: "2.0",
                id: body.id,
                result: {
                  tools: [
                    {
                      name: "generate_image",
                      description: "Generate an image on Higgsfield",
                      inputSchema: {
                        type: "object",
                        properties: { prompt: { type: "string" } }
                      }
                    }
                  ]
                }
              }),
              { status: 200, headers: { "content-type": "application/json" } }
            );
          }
          throw new Error(`Unexpected RPC ${body.method}`);
        })
      );

      const linkedRes = await app.inject({
        method: "GET",
        url: "/api/oauth/higgsfield/tools",
        headers: { authorization: `Bearer ${linkedToken}` }
      });
      expect(linkedRes.statusCode).toBe(200);
      const data = linkedRes.json() as {
        provider: string;
        mcp_url: string;
        tools: Array<{ name: string }>;
      };
      expect(data.provider).toBe("higgsfield");
      expect(data.mcp_url).toBe("https://mcp.higgsfield.ai/mcp");
      expect(data.tools.map((t) => t.name)).toEqual(["generate_image"]);

      // Callback route remains auth-exempt
      const cbRes = await app.inject({
        method: "GET",
        url: "/api/oauth/higgsfield/callback?error=access_denied"
      });
      expect(cbRes.statusCode).toBe(200);
      expect(cbRes.body).toContain("Authentication Failed");
    });

    it("F35 (R5): early-refresh fallback re-verifies DB row after async decryption and returns null if disconnected during decryption", async () => {
      const spec = MCP_OAUTH_PROVIDERS.pika;
      await OAuthCredential.replaceSingleForUserAndProvider({
        user_id: getUserId(),
        provider: spec.credentialProvider,
        account_id: "client-f35-decrypt-race",
        access_token: "skew-token-about-to-disconnect",
        refresh_token: "rt-f35-fail",
        token_type: "Bearer",
        received_at: new Date().toISOString(),
        expires_at: new Date(Date.now() + 45_000).toISOString()
      });

      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL) => {
          if (String(input) === spec.tokenUrl) {
            return new Response("invalid_grant", { status: 400 });
          }
          return new Response(null, { status: 404 });
        })
      );

      const originalDecrypt = OAuthCredential.prototype.getDecryptedAccessToken;
      let disconnectedDuringDecrypt = false;
      const decryptSpy = vi
        .spyOn(OAuthCredential.prototype, "getDecryptedAccessToken")
        .mockImplementation(async function (this: OAuthCredential) {
          const plaintext = await originalDecrypt.call(this);
          if (!disconnectedDuringDecrypt) {
            disconnectedDuringDecrypt = true;
            await OAuthCredential.deleteForUserAndProvider(
              getUserId(),
              spec.credentialProvider
            );
          }
          return plaintext;
        });

      try {
        expect(await resolveMcpOAuthAccessToken(getUserId(), "pika")).toBeNull();
        expect(disconnectedDuringDecrypt).toBe(true);
      } finally {
        decryptSpy.mockRestore();
      }
    });

    it("F35 (R6): re-verifies DB row after async decryption on cooldown and ordinary unexpired reads too", async () => {
      const spec = MCP_OAUTH_PROVIDERS.pika;

      // 1. Seed a credential inside 60s skew, fail its refresh once to enter cooldown
      await OAuthCredential.replaceSingleForUserAndProvider({
        user_id: getUserId(),
        provider: spec.credentialProvider,
        account_id: "client-f35-cooldown-race",
        access_token: "cooldown-token-about-to-disconnect",
        refresh_token: "rt-f35-cd-fail",
        token_type: "Bearer",
        received_at: new Date().toISOString(),
        expires_at: new Date(Date.now() + 45_000).toISOString()
      });

      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL) => {
          if (String(input) === spec.tokenUrl) {
            return new Response("invalid_grant", { status: 400 });
          }
          return new Response(null, { status: 404 });
        })
      );

      // First call fails refresh (entering cooldown) and returns the still-valid skew token.
      expect(await resolveMcpOAuthAccessToken(getUserId(), "pika")).toBe(
        "cooldown-token-about-to-disconnect"
      );

      // Second call skips refresh (in cooldown) -> disconnect during async decryption must return null.
      const originalDecrypt = OAuthCredential.prototype.getDecryptedAccessToken;
      let disconnectedInCooldown = false;
      const decryptSpy = vi
        .spyOn(OAuthCredential.prototype, "getDecryptedAccessToken")
        .mockImplementation(async function (this: OAuthCredential) {
          const plaintext = await originalDecrypt.call(this);
          if (!disconnectedInCooldown) {
            disconnectedInCooldown = true;
            await OAuthCredential.deleteForUserAndProvider(
              getUserId(),
              spec.credentialProvider
            );
          }
          return plaintext;
        });

      try {
        expect(await resolveMcpOAuthAccessToken(getUserId(), "pika")).toBeNull();
        expect(disconnectedInCooldown).toBe(true);
      } finally {
        decryptSpy.mockRestore();
      }
    });

    it("F76: /api/oauth/<provider>/status tracks pending -> completed/failed per owner", async () => {
      const spec = MCP_OAUTH_PROVIDERS.higgsfield;
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL) => {
          const url = String(input);
          if (url === spec.registrationUrl) {
            return new Response(JSON.stringify({ client_id: "hf-stat-cid" }), {
              status: 200,
              headers: { "content-type": "application/json" }
            });
          }
          if (url === spec.tokenUrl) {
            return new Response(
              JSON.stringify({
                access_token: "hf-stat-at",
                refresh_token: "hf-stat-rt",
                token_type: "Bearer",
                expires_in: 3600
              }),
              { status: 200, headers: { "content-type": "application/json" } }
            );
          }
          return new Response(null, { status: 404 });
        })
      );

      const startRes = await handleOAuthRequest(
        new Request("http://localhost:7777/api/oauth/higgsfield/start"),
        "/api/oauth/higgsfield/start",
        () => "owner-1"
      );
      expect(startRes?.status).toBe(200);
      const { state } = (await jsonBody(startRes!)) as {
        auth_url: string;
        state: string;
      };
      expect(state).toBeTruthy();

      // Owner sees pending; another user sees unknown
      const pendingOwner = await handleOAuthRequest(
        new Request(
          `http://localhost:7777/api/oauth/higgsfield/status?state=${encodeURIComponent(state)}`
        ),
        "/api/oauth/higgsfield/status",
        () => "owner-1"
      );
      expect(await jsonBody(pendingOwner!)).toEqual({ status: "pending" });

      const pendingOther = await handleOAuthRequest(
        new Request(
          `http://localhost:7777/api/oauth/higgsfield/status?state=${encodeURIComponent(state)}`
        ),
        "/api/oauth/higgsfield/status",
        () => "other-user"
      );
      expect(await jsonBody(pendingOther!)).toEqual({ status: "unknown" });

      // After callback completes, owner sees completed
      const cbRes = await handleOAuthRequest(
        new Request(
          `http://localhost:7777/api/oauth/higgsfield/callback?code=c-ok&state=${encodeURIComponent(state)}`
        ),
        "/api/oauth/higgsfield/callback",
        () => "anonymous"
      );
      expect(cbRes?.status).toBe(200);

      const doneOwner = await handleOAuthRequest(
        new Request(
          `http://localhost:7777/api/oauth/higgsfield/status?state=${encodeURIComponent(state)}`
        ),
        "/api/oauth/higgsfield/status",
        () => "owner-1"
      );
      expect(await jsonBody(doneOwner!)).toEqual({ status: "completed" });
    });

    it("F58 (R5): unexpired undecryptable OAuth credential reports needs_reauth=true and sets __REAUTH_REQUIRED", async () => {
      const spec = MCP_OAUTH_PROVIDERS.krea;
      const otherMasterKey = randomBytes(32);

      // Insert an unexpired Krea OAuth row encrypted under a rotated master key
      await OAuthCredential.create({
        user_id: getUserId(),
        provider: spec.credentialProvider,
        account_id: "krea-rotated-key-client",
        encrypted_access_token: encrypt(
          otherMasterKey,
          getUserId(),
          "unreadable-live-krea-access"
        ),
        encrypted_refresh_token: encrypt(
          otherMasterKey,
          getUserId(),
          "unreadable-live-krea-refresh"
        ),
        username: null,
        token_type: "Bearer",
        scope: null,
        received_at: new Date().toISOString(),
        expires_at: new Date(Date.now() + 3_600_000).toISOString()
      });

      // Resolve returns null (cannot decrypt)
      expect(await resolveMcpOAuthAccessToken(getUserId(), "krea")).toBeNull();

      // Read-only reauth marker must be "1" so Krea does NOT silently fall back to KREA_API_KEY
      expect(
        await getSecret(mcpOAuthReauthKey(spec.accessTokenKey), getUserId())
      ).toBe("1");

      // /api/oauth/krea/tokens must surface needs_reauth: true even though expires_at is in the future
      const tokensRes = await handleOAuthRequest(
        new Request("http://localhost:7777/api/oauth/krea/tokens", {
          method: "GET"
        }),
        "/api/oauth/krea/tokens",
        getUserId
      );
      expect(tokensRes?.status).toBe(200);
      const tokensBody = (await jsonBody(tokensRes!)) as {
        tokens: Array<{ account_id: string; needs_reauth: boolean }>;
      };
      expect(tokensBody.tokens).toHaveLength(1);
      expect(tokensBody.tokens[0]!.account_id).toBe("krea-rotated-key-client");
      expect(tokensBody.tokens[0]!.needs_reauth).toBe(true);
    });

    it("RFC 9207: rejects wrong or missing required iss on provider callback before making any token request", async () => {
      const spec = MCP_OAUTH_PROVIDERS.higgsfield;
      let tokenEndpointCalls = 0;

      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL) => {
          const url = String(input);
          if (url.includes("/.well-known/oauth-authorization-server")) {
            return new Response(
              JSON.stringify({
                issuer: spec.issuer,
                authorization_endpoint: spec.authorizationUrl,
                token_endpoint: spec.tokenUrl,
                registration_endpoint: spec.registrationUrl,
                code_challenge_methods_supported: ["S256"],
                authorization_response_iss_parameter_supported: true
              }),
              { status: 200, headers: { "content-type": "application/json" } }
            );
          }
          if (url === spec.registrationUrl) {
            return new Response(
              JSON.stringify({ client_id: "hf-iss-client" }),
              { status: 200, headers: { "content-type": "application/json" } }
            );
          }
          if (url === spec.tokenUrl) {
            tokenEndpointCalls += 1;
            return new Response(
              JSON.stringify({
                access_token: "should-never-be-exchanged",
                token_type: "Bearer"
              }),
              { status: 200, headers: { "content-type": "application/json" } }
            );
          }
          return new Response(null, { status: 404 });
        })
      );

      // 1. Missing required iss -> rejected before token request
      const start1 = await handleOAuthRequest(
        new Request("http://localhost:7777/api/oauth/higgsfield/start"),
        "/api/oauth/higgsfield/start",
        getUserId
      );
      expect(start1?.status).toBe(200);
      const authUrl1 = new URL(
        ((await jsonBody(start1!)) as { auth_url: string }).auth_url
      );
      const state1 = authUrl1.searchParams.get("state")!;

      const cbMissing = await handleOAuthRequest(
        new Request(
          `http://localhost:7777/api/oauth/higgsfield/callback?code=c1&state=${encodeURIComponent(state1)}`
        ),
        "/api/oauth/higgsfield/callback",
        getUserId
      );
      expect(cbMissing?.status).toBe(200);
      expect(await cbMissing!.text()).toContain("invalid_issuer");
      expect(tokenEndpointCalls).toBe(0);

      // 2. Wrong iss -> rejected before token request
      const start2 = await handleOAuthRequest(
        new Request("http://localhost:7777/api/oauth/higgsfield/start"),
        "/api/oauth/higgsfield/start",
        getUserId
      );
      const authUrl2 = new URL(
        ((await jsonBody(start2!)) as { auth_url: string }).auth_url
      );
      const state2 = authUrl2.searchParams.get("state")!;

      const cbWrong = await handleOAuthRequest(
        new Request(
          `http://localhost:7777/api/oauth/higgsfield/callback?code=c2&state=${encodeURIComponent(state2)}&iss=${encodeURIComponent("https://attacker.example")}`
        ),
        "/api/oauth/higgsfield/callback",
        getUserId
      );
      expect(cbWrong?.status).toBe(200);
      expect(await cbWrong!.text()).toContain("invalid_issuer");
      expect(tokenEndpointCalls).toBe(0);
    });
  });
});
