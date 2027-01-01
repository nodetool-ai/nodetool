// OAuth 2.0 + PKCE and manual API token sign-in flow for `nodetool.connect` via `pi.auth`.

import { createHash, randomBytes } from "node:crypto";
import { contribute, type FacetHost, type JsonValue, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import type { FlowName } from "@earendil-works/pi-roam/v1/auth";
import {
	type CredentialFlow,
	CredentialFlows,
	OAUTH_CALLBACK_PATH,
	type OAuthReturn,
	type OAuthReturnHandler,
	OAuthReturnReceiver,
} from "@earendil-works/pi-roam/v1/server/auth";
import {
	API_TOKEN_METHOD,
	type ConnectionId,
	ConnectionKind,
	DEFAULT_NODETOOL_ORIGIN,
	OAUTH_METHOD,
} from "../contract.ts";

/** `pi.auth` sign-in flow name for `ConnectionKind` (matches `flowOf(ConnectionKind)`). */
export const CONNECTION_SIGN_IN_FLOW = ConnectionKind.name as unknown as FlowName;

import { messages } from "../messages.ts";
import { connectPlugin } from "../plugin.ts";
import { parseNodeToolOrigin } from "./origin.ts";
import { ConnectStore } from "./store.ts";

/** Discovered RFC 8414 OAuth authorization server metadata. */
export interface NodeToolOAuthMetadata {
	readonly issuer: string;
	readonly authorizationEndpoint: string;
	readonly tokenEndpoint: string;
	readonly registrationEndpoint?: string;
	readonly scopesSupported?: readonly string[];
}

/** Credential JSON persisted in `pi.secrets` via `saveSignInCredential`. */
export interface StoredNodeToolCredential {
	readonly kind: "oauth" | "api_token";
	readonly accessToken: string;
	readonly refreshToken?: string;
	readonly expiresAt?: number;
	readonly tokenType?: string;
	readonly scope?: string;
}

/** PKCE S256 verifier and challenge pair. */
export interface PkcePair {
	readonly codeVerifier: string;
	readonly codeChallenge: string;
	readonly codeChallengeMethod: "S256";
}

/** Generates a cryptographically random PKCE S256 verifier/challenge pair. */
export function generatePkcePair(): PkcePair {
	const codeVerifier = randomBytes(32).toString("base64url");
	const codeChallenge = createHash("sha256").update(codeVerifier, "ascii").digest("base64url");
	return { codeVerifier, codeChallenge, codeChallengeMethod: "S256" };
}

/** Generates a cryptographically random OAuth `state` parameter. */
export function generateOAuthState(): string {
	return randomBytes(24).toString("base64url");
}

function isAllowedEndpointUrl(raw: unknown): raw is string {
	if (typeof raw !== "string" || raw.trim() === "") return false;
	try {
		const url = new URL(raw);
		if (url.protocol === "https:") return true;
		if (url.protocol === "http:") {
			return url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "::1";
		}
		return false;
	} catch {
		return false;
	}
}

async function fetchAuthServerMetadata(
	origin: string,
	fetchImpl: typeof fetch,
	signal?: AbortSignal,
): Promise<NodeToolOAuthMetadata | null> {
	const normalized = parseNodeToolOrigin(origin);
	const res = await fetchImpl(`${normalized}/.well-known/oauth-authorization-server`, {
		method: "GET",
		headers: { accept: "application/json" },
		signal,
	});
	if (!res.ok) return null;
	const doc = (await res.json()) as Record<string, unknown>;
	if (!isAllowedEndpointUrl(doc.authorization_endpoint) || !isAllowedEndpointUrl(doc.token_endpoint)) {
		throw new Error("NodeTool OAuth metadata is missing valid authorization or token endpoints.");
	}
	const registrationEndpoint = isAllowedEndpointUrl(doc.registration_endpoint) ? doc.registration_endpoint : undefined;
	const scopesSupported = Array.isArray(doc.scopes_supported)
		? doc.scopes_supported.filter((s): s is string => typeof s === "string")
		: undefined;
	return {
		issuer: typeof doc.issuer === "string" && doc.issuer.trim() !== "" ? doc.issuer : normalized,
		authorizationEndpoint: doc.authorization_endpoint,
		tokenEndpoint: doc.token_endpoint,
		...(registrationEndpoint ? { registrationEndpoint } : {}),
		...(scopesSupported ? { scopesSupported } : {}),
	};
}

/**
 * Discovers NodeTool OAuth 2.0 metadata from `/.well-known/oauth-authorization-server`,
 * falling back to `/.well-known/oauth-protected-resource` (RFC 9728).
 */
export async function discoverOAuthMetadata(
	baseUrl: string,
	fetchImpl: typeof fetch = fetch,
	signal?: AbortSignal,
): Promise<NodeToolOAuthMetadata> {
	const normalized = parseNodeToolOrigin(baseUrl);
	const direct = await fetchAuthServerMetadata(normalized, fetchImpl, signal);
	if (direct) return direct;

	const prmRes = await fetchImpl(`${normalized}/.well-known/oauth-protected-resource`, {
		method: "GET",
		headers: { accept: "application/json" },
		signal,
	});
	if (prmRes.ok) {
		const prm = (await prmRes.json()) as Record<string, unknown>;
		const servers = Array.isArray(prm.authorization_servers)
			? prm.authorization_servers.filter((s): s is string => typeof s === "string")
			: [];
		for (const server of servers) {
			if (!isAllowedEndpointUrl(server)) continue;
			const discovered = await fetchAuthServerMetadata(server, fetchImpl, signal);
			if (discovered) return discovered;
		}
	}

	throw new Error("This NodeTool server does not advertise OAuth sign-in metadata.");
}

/** Registers a public OAuth client via RFC 7591 dynamic client registration. */
export async function registerOAuthClient(
	registrationEndpoint: string,
	redirectUri: string,
	fetchImpl: typeof fetch = fetch,
	signal?: AbortSignal,
): Promise<{ readonly clientId: string }> {
	const res = await fetchImpl(registrationEndpoint, {
		method: "POST",
		headers: { "content-type": "application/json", accept: "application/json" },
		body: JSON.stringify({
			client_name: "Pi Roam NodeTool Connect",
			redirect_uris: [redirectUri],
			token_endpoint_auth_method: "none",
		}),
		signal,
	});
	if (!res.ok) {
		throw new Error(`NodeTool OAuth client registration failed (${res.status}).`);
	}
	const doc = (await res.json()) as Record<string, unknown>;
	if (typeof doc.client_id !== "string" || doc.client_id.trim() === "") {
		throw new Error("NodeTool OAuth client registration returned no client_id.");
	}
	return { clientId: doc.client_id };
}

/** Exchanges an authorization code + PKCE verifier for an OAuth access token. */
export async function exchangeAuthorizationCode(
	params: {
		readonly tokenEndpoint: string;
		readonly code: string;
		readonly redirectUri: string;
		readonly clientId: string;
		readonly codeVerifier: string;
	},
	fetchImpl: typeof fetch = fetch,
	signal?: AbortSignal,
): Promise<StoredNodeToolCredential> {
	const body = new URLSearchParams({
		grant_type: "authorization_code",
		code: params.code,
		redirect_uri: params.redirectUri,
		client_id: params.clientId,
		code_verifier: params.codeVerifier,
	});
	const res = await fetchImpl(params.tokenEndpoint, {
		method: "POST",
		headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
		body: body.toString(),
		signal,
	});
	if (!res.ok) {
		throw new Error(`NodeTool OAuth token exchange failed (${res.status}).`);
	}
	const doc = (await res.json()) as Record<string, unknown>;
	if (typeof doc.access_token !== "string" || doc.access_token.trim() === "") {
		throw new Error("NodeTool OAuth token exchange returned no access_token.");
	}
	const expiresIn = typeof doc.expires_in === "number" && Number.isFinite(doc.expires_in) ? doc.expires_in : undefined;
	return {
		kind: "oauth",
		accessToken: doc.access_token,
		...(typeof doc.refresh_token === "string" && doc.refresh_token !== "" ? { refreshToken: doc.refresh_token } : {}),
		...(expiresIn !== undefined ? { expiresAt: Date.now() + expiresIn * 1000 } : {}),
		...(typeof doc.token_type === "string" ? { tokenType: doc.token_type } : {}),
		...(typeof doc.scope === "string" ? { scope: doc.scope } : {}),
	};
}

/** Validates a credential object returned by `CredentialSignIns` before storing in `pi.secrets`. */
export function validateStoredCredential(credential: unknown): StoredNodeToolCredential {
	if (typeof credential !== "object" || credential === null) {
		throw new Error("Invalid NodeTool credential.");
	}
	const rec = credential as Record<string, unknown>;
	const kind = rec.kind === "oauth" || rec.kind === "api_token" ? rec.kind : null;
	if (!kind || typeof rec.accessToken !== "string" || rec.accessToken.trim() === "") {
		throw new Error("Invalid NodeTool credential.");
	}
	return {
		kind,
		accessToken: rec.accessToken.trim(),
		...(typeof rec.refreshToken === "string" && rec.refreshToken !== "" ? { refreshToken: rec.refreshToken } : {}),
		...(typeof rec.expiresAt === "number" && Number.isFinite(rec.expiresAt) ? { expiresAt: rec.expiresAt } : {}),
		...(typeof rec.tokenType === "string" ? { tokenType: rec.tokenType } : {}),
		...(typeof rec.scope === "string" ? { scope: rec.scope } : {}),
	};
}

/**
 * Decodes a stored `pi.secrets` payload into a bearer token string.
 * Supports both JSON `StoredNodeToolCredential` (written by `saveSignInCredential`)
 * and legacy raw UTF-8 token strings (written by `configure({ token })`).
 */
export function decodeStoredToken(bytes: Uint8Array): string {
	const text = new TextDecoder().decode(bytes).trim();
	if (text.startsWith("{")) {
		try {
			const parsed = JSON.parse(text) as Record<string, unknown>;
			if (typeof parsed.accessToken === "string" && parsed.accessToken.trim() !== "") {
				return parsed.accessToken.trim();
			}
		} catch {
			// Fall back to raw token string.
		}
	}
	return text;
}

function parsePastedReturn(raw: string, expectedState: string): OAuthReturn {
	const trimmed = raw.trim();
	if (trimmed === "") {
		throw new Error("Sign-in cancelled.");
	}
	let url: URL;
	try {
		url = new URL(trimmed);
	} catch {
		throw new Error("Paste the full address your browser ended on.");
	}
	const error = url.searchParams.get("error");
	if (error) {
		throw new Error("NodeTool sign-in was declined.");
	}
	const code = url.searchParams.get("code");
	const state = url.searchParams.get("state");
	if (!code) {
		throw new Error("That address did not include an authorization code.");
	}
	if (state !== expectedState) {
		throw new Error("That sign-in address does not match this attempt. Try again.");
	}
	const iss = url.searchParams.get("iss") ?? undefined;
	return { code, state, ...(iss ? { iss } : {}) };
}

/** Creates the `pi.auth` `CredentialFlow` for `ConnectionKind`. */
export function createConnectionSignInFlow(
	returns: () => OAuthReturnHandler | undefined,
	options?: { readonly fetch?: typeof fetch },
): CredentialFlow {
	const fetchImpl = options?.fetch ?? fetch;
	return {
		flow: CONNECTION_SIGN_IN_FLOW,
		failures: "own",
		methods: [
			{ method: OAUTH_METHOD, label: messages.message("signInOAuth"), browser: true },
			{ method: API_TOKEN_METHOD, label: messages.message("signInApiToken") },
		],
		run: async (interaction, { method, thing, browserOrigin }, ctx): Promise<JsonValue> => {
			if (method === API_TOKEN_METHOD) {
				const raw = await interaction.prompt({
					type: "secret",
					message: "Paste your NodeTool API token (ntk_...)",
					placeholder: "ntk_...",
					signal: interaction.signal,
				});
				const accessToken = raw.trim();
				if (accessToken === "") {
					throw new Error("API token cannot be empty.");
				}
				const credential: StoredNodeToolCredential = {
					kind: "api_token",
					accessToken,
				};
				return credential as unknown as JsonValue;
			}

			if (method !== OAUTH_METHOD) {
				throw new Error(`Unsupported sign-in method: ${method}`);
			}

			if (thing === null) {
				throw new Error("Sign in from the NodeTool Connection settings page.");
			}

			const store = await ctx.get(ConnectStore, {});
			const row = await store.getConnection({ connection: thing as ConnectionId }, ctx);
			const baseUrl = parseNodeToolOrigin(row?.baseUrl || DEFAULT_NODETOOL_ORIGIN);

			if (!browserOrigin) {
				throw new Error("Browser OAuth sign-in requires opening Pi Roam in a browser.");
			}
			const returnHandler = returns();
			if (!returnHandler) {
				throw new Error("Pi's OAuth callback handler is unavailable.");
			}

			const redirectUri = new URL(OAUTH_CALLBACK_PATH, browserOrigin).href;
			const metadata = await discoverOAuthMetadata(baseUrl, fetchImpl, interaction.signal);
			if (!metadata.registrationEndpoint) {
				throw new Error("This NodeTool server does not support dynamic OAuth client registration.");
			}
			const { clientId } = await registerOAuthClient(
				metadata.registrationEndpoint,
				redirectUri,
				fetchImpl,
				interaction.signal,
			);
			const pkce = generatePkcePair();
			const state = generateOAuthState();

			const authUrl = new URL(metadata.authorizationEndpoint);
			authUrl.searchParams.set("response_type", "code");
			authUrl.searchParams.set("client_id", clientId);
			authUrl.searchParams.set("redirect_uri", redirectUri);
			authUrl.searchParams.set("code_challenge", pkce.codeChallenge);
			authUrl.searchParams.set("code_challenge_method", pkce.codeChallengeMethod);
			authUrl.searchParams.set("state", state);

			const pending = returnHandler.expect({ state, redirectUrl: redirectUri }, interaction.signal);
			const answered = new AbortController();
			try {
				interaction.notify({
					type: "auth_url",
					url: authUrl.href,
					instructions:
						"Sign in on NodeTool and return to Pi. If the callback page cannot open, paste its address below.",
				});

				const pastedPromise = interaction
					.prompt({
						type: "manual_code",
						message: "Paste the address your browser ended on.",
						placeholder: redirectUri,
						signal: AbortSignal.any([interaction.signal, answered.signal]),
					})
					.then((raw) => parsePastedReturn(raw, state));

				const browserPromise = pending.response.then((ret) => {
					if (ret === null) {
						throw new Error("NodeTool sign-in was cancelled or denied.");
					}
					return ret;
				});

				const oauthReturn = await Promise.race([browserPromise, pastedPromise]);
				answered.abort();
				pending.close();

				interaction.notify({ type: "progress", message: "Finishing signing in…" });
				const credential = await exchangeAuthorizationCode(
					{
						tokenEndpoint: metadata.tokenEndpoint,
						code: oauthReturn.code,
						redirectUri,
						clientId,
						codeVerifier: pkce.codeVerifier,
					},
					fetchImpl,
					interaction.signal,
				);
				return credential as unknown as JsonValue;
			} finally {
				answered.abort();
				pending.close();
			}
		},
	};
}

/** Registers the NodeTool Connection `CredentialFlow` with `pi.auth`. */
export function serveConnectAuth(host: FacetHost<PiRoamPrincipal>): void {
	contribute(host, connectPlugin.id("oauth-sign-in"), (self) => {
		const receiver = self.registry(OAuthReturnReceiver);
		self.contribute(CredentialFlows, [createConnectionSignInFlow(() => receiver.value)]);
	});
}
