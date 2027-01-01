import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";
import type { Ctx, PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import type { CredentialInteraction, OAuthReturn, OAuthReturnHandler } from "@earendil-works/pi-roam/v1/server/auth";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { API_TOKEN_METHOD, ConnectionKind, OAUTH_METHOD } from "../contract.ts";
import {
	createConnectionSignInFlow,
	decodeStoredToken,
	discoverOAuthMetadata,
	exchangeAuthorizationCode,
	generatePkcePair,
	registerOAuthClient,
	validateStoredCredential,
} from "../server/auth.ts";

describe("nodetool.connect OAuth + PKCE auth helpers", () => {
	it("generates RFC 7636 S256 PKCE verifier and challenge", () => {
		const pair = generatePkcePair();
		assert.equal(pair.codeChallengeMethod, "S256");
		assert.ok(pair.codeVerifier.length >= 43);
		const expected = createHash("sha256").update(pair.codeVerifier, "ascii").digest("base64url");
		assert.equal(pair.codeChallenge, expected);
	});

	it("discovers OAuth metadata directly and via protected-resource fallback", async () => {
		const directFetch = (async (input: string | URL | Request) => {
			const url = String(input);
			if (url === "http://127.0.0.1:7777/.well-known/oauth-authorization-server") {
				return new Response(
					JSON.stringify({
						issuer: "http://127.0.0.1:7777",
						authorization_endpoint: "http://127.0.0.1:7777/oauth/authorize",
						token_endpoint: "http://127.0.0.1:7777/oauth/token",
						registration_endpoint: "http://127.0.0.1:7777/oauth/register",
						scopes_supported: ["mcp"],
					}),
					{ status: 200, headers: { "content-type": "application/json" } },
				);
			}
			return new Response("not found", { status: 404 });
		}) as typeof fetch;

		const direct = await discoverOAuthMetadata("http://127.0.0.1:7777", directFetch);
		assert.equal(direct.authorizationEndpoint, "http://127.0.0.1:7777/oauth/authorize");
		assert.equal(direct.tokenEndpoint, "http://127.0.0.1:7777/oauth/token");
		assert.equal(direct.registrationEndpoint, "http://127.0.0.1:7777/oauth/register");

		const fallbackFetch = (async (input: string | URL | Request) => {
			const url = String(input);
			if (url === "http://127.0.0.1:7777/.well-known/oauth-authorization-server") {
				return new Response("not found", { status: 404 });
			}
			if (url === "http://127.0.0.1:7777/.well-known/oauth-protected-resource") {
				return new Response(
					JSON.stringify({
						resource: "http://127.0.0.1:7777/mcp",
						authorization_servers: ["https://auth.nodetool.example"],
					}),
					{ status: 200, headers: { "content-type": "application/json" } },
				);
			}
			if (url === "https://auth.nodetool.example/.well-known/oauth-authorization-server") {
				return new Response(
					JSON.stringify({
						issuer: "https://auth.nodetool.example",
						authorization_endpoint: "https://auth.nodetool.example/oauth/authorize",
						token_endpoint: "https://auth.nodetool.example/oauth/token",
					}),
					{ status: 200, headers: { "content-type": "application/json" } },
				);
			}
			return new Response("not found", { status: 404 });
		}) as typeof fetch;

		const fallback = await discoverOAuthMetadata("http://127.0.0.1:7777", fallbackFetch);
		assert.equal(fallback.issuer, "https://auth.nodetool.example");
		assert.equal(fallback.tokenEndpoint, "https://auth.nodetool.example/oauth/token");
	});

	it("registers a public client and exchanges code + PKCE verifier for tokens", async () => {
		let seenTokenBody = "";
		const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
			const url = String(input);
			if (url === "http://127.0.0.1:7777/oauth/register") {
				const parsed = JSON.parse(String(init?.body)) as Record<string, unknown>;
				assert.equal(parsed.token_endpoint_auth_method, "none");
				assert.deepEqual(parsed.redirect_uris, ["http://127.0.0.1:3000/x/pi.auth/callback"]);
				return new Response(JSON.stringify({ client_id: "ntc_test_client" }), {
					status: 201,
					headers: { "content-type": "application/json" },
				});
			}
			if (url === "http://127.0.0.1:7777/oauth/token") {
				seenTokenBody = String(init?.body);
				return new Response(
					JSON.stringify({
						access_token: "ntk_oauth_access",
						refresh_token: "ntk_oauth_refresh",
						token_type: "Bearer",
						expires_in: 3600,
						scope: "mcp",
					}),
					{ status: 200, headers: { "content-type": "application/json" } },
				);
			}
			return new Response("not found", { status: 404 });
		}) as typeof fetch;

		const reg = await registerOAuthClient(
			"http://127.0.0.1:7777/oauth/register",
			"http://127.0.0.1:3000/x/pi.auth/callback",
			mockFetch,
		);
		assert.equal(reg.clientId, "ntc_test_client");

		const cred = await exchangeAuthorizationCode(
			{
				tokenEndpoint: "http://127.0.0.1:7777/oauth/token",
				code: "auth_code_123",
				redirectUri: "http://127.0.0.1:3000/x/pi.auth/callback",
				clientId: reg.clientId,
				codeVerifier: "verifier_abc",
			},
			mockFetch,
		);
		assert.equal(cred.kind, "oauth");
		assert.equal(cred.accessToken, "ntk_oauth_access");
		assert.equal(cred.refreshToken, "ntk_oauth_refresh");
		assert.ok(seenTokenBody.includes("code_verifier=verifier_abc"));
		assert.ok(seenTokenBody.includes("code=auth_code_123"));
	});

	it("decodes both JSON credentials and legacy raw token bytes", () => {
		const validated = validateStoredCredential({ kind: "oauth", accessToken: "  ntk_json_token  " });
		assert.equal(validated.accessToken, "ntk_json_token");
		const jsonBytes = new TextEncoder().encode(JSON.stringify(validated));
		assert.equal(decodeStoredToken(jsonBytes), "ntk_json_token");

		const rawBytes = new TextEncoder().encode("ntk_legacy_raw");
		assert.equal(decodeStoredToken(rawBytes), "ntk_legacy_raw");
	});

	it("runs both manual API token and browser OAuth PKCE methods through CredentialFlow", async () => {
		const conn = ids.thing("c-oauth", ConnectionKind);
		const mockCtx = {
			get: async () => ({
				getConnection: async () => ({ baseUrl: "http://127.0.0.1:7777" }),
			}),
		} as unknown as Ctx<PiRoamPrincipal>;

		// 1. Secondary method: manual API token
		const apiFlow = createConnectionSignInFlow(() => undefined);
		const apiInteraction: CredentialInteraction = {
			signal: new AbortController().signal,
			notify: () => {},
			prompt: async () => "ntk_manual_secret",
		};
		const apiCred = await apiFlow.run(apiInteraction, { method: API_TOKEN_METHOD, thing: conn }, mockCtx);
		assert.deepEqual(apiCred, { kind: "api_token", accessToken: "ntk_manual_secret" });

		// 2. Primary method: browser OAuth 2.0 + PKCE via OAuthReturnReceiver
		let capturedAuthUrl = "";
		let resolveReturn: ((ret: OAuthReturn | null) => void) | undefined;
		const mockReturnHandler: OAuthReturnHandler = {
			expect: () => ({
				response: new Promise<OAuthReturn | null>((resolve) => {
					resolveReturn = resolve;
				}),
				close: () => {},
			}),
			receive: () => "received",
		};
		const mockFetch = (async (input: string | URL | Request) => {
			const url = String(input);
			if (url.endsWith("/.well-known/oauth-authorization-server")) {
				return new Response(
					JSON.stringify({
						issuer: "http://127.0.0.1:7777",
						authorization_endpoint: "http://127.0.0.1:7777/oauth/authorize",
						token_endpoint: "http://127.0.0.1:7777/oauth/token",
						registration_endpoint: "http://127.0.0.1:7777/oauth/register",
					}),
					{ status: 200, headers: { "content-type": "application/json" } },
				);
			}
			if (url.endsWith("/oauth/register")) {
				return new Response(JSON.stringify({ client_id: "ntc_flow_client" }), {
					status: 201,
					headers: { "content-type": "application/json" },
				});
			}
			if (url.endsWith("/oauth/token")) {
				return new Response(
					JSON.stringify({
						access_token: "ntk_flow_oauth_token",
						token_type: "Bearer",
						expires_in: 1800,
					}),
					{ status: 200, headers: { "content-type": "application/json" } },
				);
			}
			return new Response("not found", { status: 404 });
		}) as typeof fetch;

		const oauthFlow = createConnectionSignInFlow(() => mockReturnHandler, { fetch: mockFetch });
		const oauthInteraction: CredentialInteraction = {
			signal: new AbortController().signal,
			notify: (event) => {
				if (event.type === "auth_url") {
					capturedAuthUrl = event.url;
					const parsed = new URL(event.url);
					const state = parsed.searchParams.get("state") ?? "";
					resolveReturn?.({ code: "code_from_callback", state });
				}
			},
			prompt: () => new Promise(() => {}),
		};
		const oauthCred = (await oauthFlow.run(
			oauthInteraction,
			{ method: OAUTH_METHOD, thing: conn, browserOrigin: "http://127.0.0.1:3000" },
			mockCtx,
		)) as Record<string, unknown>;

		assert.ok(capturedAuthUrl.startsWith("http://127.0.0.1:7777/oauth/authorize?"));
		const parsedAuth = new URL(capturedAuthUrl);
		assert.equal(parsedAuth.searchParams.get("code_challenge_method"), "S256");
		assert.equal(parsedAuth.searchParams.get("client_id"), "ntc_flow_client");
		assert.equal(oauthCred.kind, "oauth");
		assert.equal(oauthCred.accessToken, "ntk_flow_oauth_token");
	});
});
