/**
 * OAuth API handler – third-party service authentication via OAuth 2.0 PKCE.
 *
 * Port of Python's `nodetool.api.oauth`.
 *
 * Supports HuggingFace and GitHub OAuth flows with PKCE.
 */

import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import {
  createLogger,
  isAuthEnforced,
  isGoogleWorkspaceEnabled
} from "@nodetool-ai/config";
import {
  getSecret,
  McpConnection,
  OAuthCredential,
  OauthPending,
  resolveMcpOAuthAccessToken,
  storeGoogleCredential,
  deleteGoogleCredentials,
  GOOGLE_CREDENTIAL_PROVIDER
} from "@nodetool-ai/models";
import {
  buildMcpClientMetadataDocument,
  computeOAuthExpiresAt,
  DEFAULT_DESKTOP_MCP_CLIENT_METADATA_URL,
  discoverExternalMcpOAuthMetadata,
  discoverMcpOAuthEndpoints,
  EXTERNAL_MCP_LOOPBACK_PATH,
  EXTERNAL_MCP_LOOPBACK_PORT,
  EXTERNAL_MCP_LOOPBACK_REDIRECT_URI,
  getMcpOAuthPreset,
  getMcpOAuthProvider,
  isCloudProvider,
  MCP_SERVER_ID_PATTERN,
  mcpOAuthClientRegistrationResponseSchema,
  mcpOAuthReauthKey,
  mcpOAuthTokenResponseSchema,
  McpServerConfigSchema,
  validateOAuthCallbackIss,
  type McpOAuthProviderId,
  type McpOAuthProviderSpec
} from "@nodetool-ai/protocol";
import {
  OAuthClient,
  LocalCallbackServer,
  ClaudeCodeLogin,
  extractChatGptAccountId,
  CODEX_OAUTH_CLIENT_ID,
  CODEX_CALLBACK_PORT,
  CODEX_CALLBACK_PATH,
  DEFAULT_CODEX_OAUTH_CONFIG,
  type OAuthTokens,
  type PendingClaudeCodeLogin
} from "@nodetool-ai/runtime/oauth";
import {
  clearMcpGenerationCatalogCache,
  clearProviderCache,
  McpAuthError,
  StreamableHttpMcpClient
} from "@nodetool-ai/runtime";
import {
  disconnectExternalMcpConnection,
  externalMcpOAuthFetch,
  extractAccountFromJwtToken,
  invalidateExternalMcpPool,
  isLocalMcpAllowedFor,
  isLoopbackUrl,
  loadExternalMcpServers,
  probeExternalMcpServer,
  resolveAndPersistProfileAccount,
  saveExternalMcpServer,
  type StoredMcpClientRegistration
} from "./external-mcp.js";
import { isAdmin } from "./lib/admin.js";
import { isCloudProfile } from "./lib/cloud-profile.js";
import {
  isFiniteNumber,
  isNonEmptyString,
  isString
} from "./lib/wire-values.js";

const logger = createLogger("nodetool.websocket.oauth");

// ── Constants ────────────────────────────────────────────────────────

const HF_AUTHORIZATION_URL = "https://huggingface.co/oauth/authorize";
const HF_TOKEN_URL = "https://huggingface.co/oauth/token";
const HF_WHOAMI_URL = "https://huggingface.co/api/whoami-v2";
const HF_CLIENT_ID = "54d170bb-b441-445b-a167-56935d718d4e";
const HF_SCOPES = ["openid", "read-repos", "inference-api"];

const GITHUB_AUTHORIZATION_URL = "https://github.com/login/oauth/authorize";
const GITHUB_TOKEN_URL = "https://github.com/login/oauth/access_token";
const GITHUB_USER_URL = "https://api.github.com/user";
const GITHUB_SCOPES = ["user:email", "read:user"];

// OpenAI OAuth uses the public Codex CLI client (no client secret, no
// per-deployment registration). The authorization server only accepts the
// Codex-registered loopback redirect (http://localhost:1455/auth/callback), so
// the browser is redirected to a local single-shot listener rather than back to
// a server route. `localhost` resolves in the *browser's* machine, so binding
// that port here only receives the code when the browser runs on this machine
// too. On a shared server it does not, and the browser lands on its own
// localhost with the code sitting in the address bar — so that host skips the
// listener and the user pastes the address back instead.
const OPENAI_USERINFO_URL =
  process.env.OPENAI_OAUTH_USERINFO_URL ?? "https://auth.openai.com/userinfo";

/** The Codex-registered loopback redirect the client id is bound to. */
const CODEX_REDIRECT_URI = `http://localhost:${CODEX_CALLBACK_PORT}${CODEX_CALLBACK_PATH}`;

const STATE_TTL_MS = 5 * 60 * 1000; // 5 minutes

// ── PKCE Utilities ───────────────────────────────────────────────────

export function generatePkcePair() {
  const codeVerifier = randomBytes(96).toString("base64url");
  const codeChallenge = createHash("sha256")
    .update(codeVerifier)
    .digest("base64url");
  return { codeVerifier, codeChallenge };
}

export function generateState(): string {
  return randomBytes(32).toString("base64url");
}

// ── In-memory State Store ────────────────────────────────────────────

interface OAuthStateData {
  userId: string;
  codeVerifier: string;
  redirectUri: string;
  createdAt: number;
}

export const oauthStateStore = new Map<string, OAuthStateData>();

/** Remove expired entries from the state store. */
function pruneExpiredStates(): void {
  const now = Date.now();
  for (const [key, data] of oauthStateStore) {
    if (now - data.createdAt > STATE_TTL_MS) {
      oauthStateStore.delete(key);
    }
  }
}

// ── HTML Sanitization ────────────────────────────────────────────────

/** Escape HTML special characters to prevent XSS. */
function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#x27;");
}

// ── Response Helpers ─────────────────────────────────────────────────

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" }
  });
}

function errorResponse(status: number, detail: string): Response {
  return jsonResponse({ detail }, status);
}

function htmlResponse(html: string, status = 200): Response {
  return new Response(html, {
    status,
    headers: { "content-type": "text/html; charset=utf-8" }
  });
}

function oauthHtmlResponse(opts: {
  title: string;
  success: boolean;
  username?: string | null;
  error?: string | null;
  errorDescription?: string | null;
  autoClose?: boolean;
}): Response {
  const successColor = "#22C55E";
  const errorColor = "#EF4444";
  const primaryColor = "#FFD21E";

  const icon = opts.success ? "\u2713" : "\u2717";
  const iconColor = opts.success ? successColor : errorColor;

  let heading: string;
  let message: string;
  let details: string;

  if (opts.success) {
    heading = "Authentication Successful";
    message = "Your account has been connected successfully.";
    details = opts.username
      ? `<strong>Username:</strong> ${escapeHtml(opts.username)}`
      : "";
  } else {
    heading = "Authentication Failed";
    message = escapeHtml(
      opts.errorDescription || "An error occurred during authentication."
    );
    details = opts.error
      ? `<strong>Error:</strong> ${escapeHtml(opts.error)}`
      : "";
  }

  const autoCloseScript = opts.autoClose
    ? `<script>setTimeout(function(){ window.close(); }, 5000);</script>`
    : "";

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(opts.title)}</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', 'Roboto', sans-serif; background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 20px; }
    .container { background: white; border-radius: 16px; box-shadow: 0 20px 60px rgba(0,0,0,0.3); padding: 48px; max-width: 500px; width: 100%; text-align: center; }
    .icon { font-size: 64px; color: ${iconColor}; margin-bottom: 24px; }
    h1 { font-size: 28px; font-weight: 600; color: #1a1a1a; margin-bottom: 16px; }
    .message { font-size: 16px; color: #4a4a4a; margin-bottom: 24px; line-height: 1.5; }
    .details { background: #f5f5f5; padding: 16px; border-radius: 8px; margin: 24px 0; font-size: 14px; color: #666; }
    .close-hint { margin-top: 24px; font-size: 14px; color: #888; }
    .logo { margin-top: 32px; font-size: 14px; color: #999; }
    .close-button { background: ${primaryColor}; color: #1a1a1a; border: none; padding: 12px 24px; border-radius: 8px; font-size: 16px; font-weight: 500; cursor: pointer; margin-top: 24px; }
  </style>
</head>
<body>
  <div class="container">
    <div class="icon">${icon}</div>
    <h1>${heading}</h1>
    <p class="message">${message}</p>
    ${details ? `<div class="details">${details}</div>` : ""}
    <button class="close-button" onclick="window.close()">Close Window</button>
    <div class="close-hint">You can also close this window manually</div>
    <div class="logo">Powered by NodeTool</div>
  </div>
  ${autoCloseScript}
</body>
</html>`;

  return htmlResponse(html);
}

// ── Token metadata helper ────────────────────────────────────────────

function toTokenMetadata(cred: OAuthCredential) {
  return {
    id: cred.id,
    provider: cred.provider,
    account_id: cred.account_id,
    username: cred.username,
    token_type: cred.token_type,
    scope: cred.scope,
    received_at: cred.received_at,
    expires_at: cred.expires_at,
    created_at: cred.created_at,
    updated_at: cred.updated_at
  };
}

// ── HuggingFace Endpoints ────────────────────────────────────────────

async function handleHfStart(
  request: Request,
  getUserId: () => string
): Promise<Response> {
  if (request.method !== "GET") return errorResponse(405, "Method not allowed");

  const userId = getUserId();
  const { codeVerifier, codeChallenge } = generatePkcePair();
  const state = generateState();

  // Determine redirect URI from request host
  let host = request.headers.get("host") ?? "localhost:7777";
  if (host.includes("://")) {
    host = host.split("://")[1];
  }
  if (host.startsWith("127.0.0.1")) {
    host = host.replace("127.0.0.1", "localhost");
  }
  const scheme = host.includes("localhost") ? "http" : "https";
  const redirectUri = `${scheme}://${host}/api/oauth/hf/callback`;

  // Store state
  pruneExpiredStates();
  oauthStateStore.set(state, {
    userId,
    codeVerifier,
    redirectUri,
    createdAt: Date.now()
  });

  const params = new URLSearchParams({
    client_id: HF_CLIENT_ID,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: HF_SCOPES.join(" "),
    state,
    code_challenge: codeChallenge,
    code_challenge_method: "S256"
  });

  return jsonResponse({ auth_url: `${HF_AUTHORIZATION_URL}?${params}` });
}

async function handleHfCallback(request: Request): Promise<Response> {
  if (request.method !== "GET") return errorResponse(405, "Method not allowed");

  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const error = url.searchParams.get("error");
  const errorDescription = url.searchParams.get("error_description");

  if (error) {
    return oauthHtmlResponse({
      title: "OAuth Error",
      success: false,
      error,
      errorDescription: errorDescription || "No description provided"
    });
  }

  if (!code || !state) {
    return oauthHtmlResponse({
      title: "OAuth Error",
      success: false,
      error: "invalid_request",
      errorDescription: "Missing required parameters (code or state)."
    });
  }

  const stateData = oauthStateStore.get(state);
  if (!stateData) {
    return oauthHtmlResponse({
      title: "OAuth Error",
      success: false,
      error: "invalid_state",
      errorDescription:
        "The authentication request has expired or is invalid. Please try again."
    });
  }

  // Check TTL
  if (Date.now() - stateData.createdAt > STATE_TTL_MS) {
    oauthStateStore.delete(state);
    return oauthHtmlResponse({
      title: "OAuth Error",
      success: false,
      error: "invalid_state",
      errorDescription:
        "The authentication request has expired. Please try again."
    });
  }

  const { userId, codeVerifier, redirectUri } = stateData;
  oauthStateStore.delete(state);

  try {
    // Exchange code for tokens
    const tokenRes = await fetch(HF_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
        client_id: HF_CLIENT_ID,
        code_verifier: codeVerifier
      })
    });

    if (!tokenRes.ok) {
      const text = await tokenRes.text();
      return oauthHtmlResponse({
        title: "OAuth Error",
        success: false,
        error: "token_exchange_failed",
        errorDescription: `Failed to exchange authorization code for tokens: ${text}`
      });
    }

    const tokenData = (await tokenRes.json()) as Record<string, unknown>;
    const accessToken = tokenData.access_token as string | undefined;
    const refreshToken = (tokenData.refresh_token as string) ?? null;
    const tokenType = (tokenData.token_type as string) ?? "Bearer";
    const scope = (tokenData.scope as string) ?? null;
    const expiresIn = tokenData.expires_in as number | undefined;

    if (!accessToken) {
      return oauthHtmlResponse({
        title: "OAuth Error",
        success: false,
        error: "token_exchange_failed",
        errorDescription: "No access token received from Hugging Face."
      });
    }

    // Get user info
    const whoamiRes = await fetch(HF_WHOAMI_URL, {
      headers: { Authorization: `${tokenType} ${accessToken}` }
    });

    let username: string | null = null;
    let accountId: string;

    if (whoamiRes.ok) {
      const userInfo = (await whoamiRes.json()) as Record<string, unknown>;
      username = (userInfo.name as string) ?? (userInfo.id as string) ?? null;
      accountId = (userInfo.id as string) ?? accessToken.slice(0, 16);
    } else {
      accountId = accessToken.slice(0, 16);
    }

    const now = new Date().toISOString();
    let expiresAt: string | null = null;
    if (expiresIn) {
      expiresAt = new Date(Date.now() + expiresIn * 1000).toISOString();
    }

    await OAuthCredential.upsert({
      user_id: userId,
      provider: "huggingface",
      account_id: accountId,
      access_token: accessToken,
      refresh_token: refreshToken,
      username,
      token_type: tokenType,
      scope,
      received_at: now,
      expires_at: expiresAt
    });

    return oauthHtmlResponse({
      title: "OAuth Success",
      success: true,
      username,
      autoClose: true
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return oauthHtmlResponse({
      title: "OAuth Error",
      success: false,
      error: "internal_error",
      errorDescription: `An unexpected error occurred: ${message}`
    });
  }
}

async function handleHfTokens(getUserId: () => string): Promise<Response> {
  const userId = getUserId();
  const credentials = await OAuthCredential.listForUserAndProvider(
    userId,
    "huggingface"
  );
  return jsonResponse({
    tokens: credentials.map(toTokenMetadata)
  });
}

async function handleHfRefresh(
  request: Request,
  getUserId: () => string
): Promise<Response> {
  if (request.method !== "POST")
    return errorResponse(405, "Method not allowed");

  const url = new URL(request.url);
  const accountId = url.searchParams.get("account_id");
  if (!accountId) return errorResponse(400, "Missing account_id parameter");

  const userId = getUserId();
  const credential = await OAuthCredential.findByAccount(
    userId,
    "huggingface",
    accountId
  );

  if (!credential) {
    return errorResponse(
      404,
      `No credential found for account_id: ${accountId}`
    );
  }

  if (!credential.encrypted_refresh_token) {
    return errorResponse(
      400,
      "No refresh token available. Please re-authenticate."
    );
  }

  try {
    // Send the decrypted refresh token, not the at-rest ciphertext.
    const currentRefreshToken = await credential.getDecryptedRefreshToken();
    if (!currentRefreshToken) {
      return errorResponse(
        400,
        "No refresh token available. Please re-authenticate."
      );
    }
    const tokenRes = await fetch(HF_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: currentRefreshToken,
        client_id: HF_CLIENT_ID
      })
    });

    if (!tokenRes.ok) {
      const text = await tokenRes.text();
      return errorResponse(400, `Failed to refresh token: ${text}`);
    }

    const tokenData = (await tokenRes.json()) as Record<string, unknown>;
    const accessToken = tokenData.access_token as string | undefined;
    // Reuse the current (plaintext) refresh token if the response omits one.
    const newRefreshToken =
      (tokenData.refresh_token as string) ?? currentRefreshToken;
    const tokenType = (tokenData.token_type as string) ?? credential.token_type;
    const scope = (tokenData.scope as string) ?? credential.scope;
    const expiresIn = tokenData.expires_in as number | undefined;

    if (!accessToken) {
      return errorResponse(400, "No access token in refresh response");
    }

    let expiresAt: string | null = null;
    if (expiresIn) {
      expiresAt = new Date(Date.now() + expiresIn * 1000).toISOString();
    }

    // updateTokens encrypts before persisting — never assign plaintext to the
    // encrypted_* columns directly.
    await credential.updateTokens({
      accessToken,
      refreshToken: newRefreshToken,
      tokenType,
      scope,
      expiresAt
    });

    return jsonResponse({
      success: true,
      message: "Token refreshed successfully"
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return errorResponse(
      500,
      `Failed to communicate with Hugging Face: ${message}`
    );
  }
}

async function handleHfWhoami(
  request: Request,
  getUserId: () => string
): Promise<Response> {
  if (request.method !== "GET") return errorResponse(405, "Method not allowed");

  const url = new URL(request.url);
  const accountId = url.searchParams.get("account_id");
  if (!accountId) return errorResponse(400, "Missing account_id parameter");

  const userId = getUserId();
  const credential = await OAuthCredential.findByAccount(
    userId,
    "huggingface",
    accountId
  );

  if (!credential) {
    return errorResponse(
      404,
      `No credential found for account_id: ${accountId}`
    );
  }

  try {
    // Send the decrypted token, not the at-rest ciphertext, or HF always 401s.
    const accessToken = await credential.getDecryptedAccessToken();
    const res = await fetch(HF_WHOAMI_URL, {
      headers: {
        Authorization: `${credential.token_type} ${accessToken}`
      }
    });

    if (res.status === 401) {
      return errorResponse(
        401,
        "Token expired or invalid. Please refresh or re-authenticate."
      );
    }

    if (!res.ok) {
      const text = await res.text();
      return errorResponse(res.status, `Hugging Face API error: ${text}`);
    }

    const data = (await res.json()) as Record<string, unknown>;
    return jsonResponse({
      id: data.id ?? "",
      name: data.name ?? null,
      email: data.email ?? null,
      type: data.type ?? null,
      orgs: data.orgs ?? null
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return errorResponse(
      500,
      `Failed to communicate with Hugging Face: ${message}`
    );
  }
}

// ── GitHub Endpoints ─────────────────────────────────────────────────

async function handleGithubStart(
  request: Request,
  getUserId: () => string
): Promise<Response> {
  if (request.method !== "GET") return errorResponse(405, "Method not allowed");

  const githubClientId = process.env.GITHUB_CLIENT_ID;
  if (!githubClientId) {
    return errorResponse(
      500,
      "GitHub OAuth not configured. Please set GITHUB_CLIENT_ID."
    );
  }

  const userId = getUserId();
  const { codeVerifier, codeChallenge } = generatePkcePair();
  const state = generateState();

  let host = request.headers.get("host") ?? "localhost:7777";
  if (host.includes("://")) {
    host = host.split("://")[1];
  }
  if (host.startsWith("127.0.0.1")) {
    host = host.replace("127.0.0.1", "localhost");
  }
  const scheme = host.includes("localhost") ? "http" : "https";
  const redirectUri = `${scheme}://${host}/api/oauth/github/callback`;

  pruneExpiredStates();
  oauthStateStore.set(state, {
    userId,
    codeVerifier,
    redirectUri,
    createdAt: Date.now()
  });

  const params = new URLSearchParams({
    client_id: githubClientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: GITHUB_SCOPES.join(" "),
    state,
    code_challenge: codeChallenge,
    code_challenge_method: "S256"
  });

  return jsonResponse({
    auth_url: `${GITHUB_AUTHORIZATION_URL}?${params}`
  });
}

async function handleGithubCallback(request: Request): Promise<Response> {
  if (request.method !== "GET") return errorResponse(405, "Method not allowed");

  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const error = url.searchParams.get("error");
  const errorDescription = url.searchParams.get("error_description");

  if (error) {
    return oauthHtmlResponse({
      title: "OAuth Error",
      success: false,
      error,
      errorDescription: errorDescription || "No description provided"
    });
  }

  if (!code || !state) {
    return oauthHtmlResponse({
      title: "OAuth Error",
      success: false,
      error: "invalid_request",
      errorDescription: "Missing required parameters (code or state)."
    });
  }

  const stateData = oauthStateStore.get(state);
  if (!stateData) {
    return oauthHtmlResponse({
      title: "OAuth Error",
      success: false,
      error: "invalid_state",
      errorDescription:
        "The authentication request has expired or is invalid. Please try again."
    });
  }

  if (Date.now() - stateData.createdAt > STATE_TTL_MS) {
    oauthStateStore.delete(state);
    return oauthHtmlResponse({
      title: "OAuth Error",
      success: false,
      error: "invalid_state",
      errorDescription:
        "The authentication request has expired. Please try again."
    });
  }

  const { userId, codeVerifier, redirectUri } = stateData;
  oauthStateStore.delete(state);

  const githubClientId = process.env.GITHUB_CLIENT_ID;
  const githubClientSecret = process.env.GITHUB_CLIENT_SECRET;

  if (!githubClientId || !githubClientSecret) {
    return oauthHtmlResponse({
      title: "OAuth Error",
      success: false,
      error: "configuration_error",
      errorDescription: "GitHub OAuth is not properly configured."
    });
  }

  try {
    const tokenRes = await fetch(GITHUB_TOKEN_URL, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/x-www-form-urlencoded"
      },
      body: new URLSearchParams({
        client_id: githubClientId,
        client_secret: githubClientSecret,
        code,
        code_verifier: codeVerifier,
        redirect_uri: redirectUri
      })
    });

    if (!tokenRes.ok) {
      const text = await tokenRes.text();
      return oauthHtmlResponse({
        title: "OAuth Error",
        success: false,
        error: "token_exchange_failed",
        errorDescription: `Failed to exchange authorization code for tokens: ${text}`
      });
    }

    const tokenData = (await tokenRes.json()) as Record<string, unknown>;
    const accessToken = tokenData.access_token as string | undefined;
    const tokenType = (tokenData.token_type as string) ?? "Bearer";
    const scope = (tokenData.scope as string) ?? null;

    if (!accessToken) {
      return oauthHtmlResponse({
        title: "OAuth Error",
        success: false,
        error: "token_exchange_failed",
        errorDescription: "No access token received from GitHub."
      });
    }

    // Get user info
    const userRes = await fetch(GITHUB_USER_URL, {
      headers: {
        Authorization: `${tokenType} ${accessToken}`,
        Accept: "application/json"
      }
    });

    let username: string | null = null;
    let accountId: string;

    if (userRes.ok) {
      const userInfo = (await userRes.json()) as Record<string, unknown>;
      username = (userInfo.login as string) ?? null;
      accountId = String(userInfo.id);
    } else {
      accountId = String(Math.abs(hashCode(accessToken.slice(0, 16))));
    }

    const now = new Date().toISOString();

    await OAuthCredential.upsert({
      user_id: userId,
      provider: "github",
      account_id: accountId,
      access_token: accessToken,
      refresh_token: null,
      username,
      token_type: tokenType,
      scope,
      received_at: now,
      expires_at: null
    });

    return oauthHtmlResponse({
      title: "OAuth Success",
      success: true,
      username,
      autoClose: true
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return oauthHtmlResponse({
      title: "OAuth Error",
      success: false,
      error: "internal_error",
      errorDescription: `An unexpected error occurred: ${message}`
    });
  }
}

async function handleGithubTokens(getUserId: () => string): Promise<Response> {
  const userId = getUserId();
  const credentials = await OAuthCredential.listForUserAndProvider(
    userId,
    "github"
  );
  return jsonResponse({
    tokens: credentials.map(toTokenMetadata)
  });
}

async function handleGithubUser(
  request: Request,
  getUserId: () => string
): Promise<Response> {
  if (request.method !== "GET") return errorResponse(405, "Method not allowed");

  const url = new URL(request.url);
  const accountId = url.searchParams.get("account_id");
  if (!accountId) return errorResponse(400, "Missing account_id parameter");

  const userId = getUserId();
  const credential = await OAuthCredential.findByAccount(
    userId,
    "github",
    accountId
  );

  if (!credential) {
    return errorResponse(
      404,
      `No credential found for account_id: ${accountId}`
    );
  }

  try {
    // Send the decrypted token, not the at-rest ciphertext, or GitHub 401s.
    const accessToken = await credential.getDecryptedAccessToken();
    const res = await fetch(GITHUB_USER_URL, {
      headers: {
        Authorization: `${credential.token_type} ${accessToken}`,
        Accept: "application/json"
      }
    });

    if (res.status === 401) {
      return errorResponse(
        401,
        "Token expired or invalid. Please re-authenticate."
      );
    }

    if (!res.ok) {
      const text = await res.text();
      return errorResponse(res.status, `GitHub API error: ${text}`);
    }

    const data = await res.json();
    return jsonResponse(data);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return errorResponse(500, `Failed to communicate with GitHub: ${message}`);
  }
}

// ── OpenAI (Codex) Endpoints ─────────────────────────────────────────
//
// The login uses the public Codex CLI OAuth client. Because the Codex client's
// only registered redirect is the loopback http://localhost:1455/auth/callback,
// the flow can't bounce back through a server route. Two ways to finish, both
// from the one authorization request `start` creates:
//
//  - **Loopback** — `start` binds a one-shot listener on port 1455 and finishes
//    the exchange in the background. Only works when the browser runs on this
//    machine (desktop, local dev).
//  - **Manual** — the browser is redirected to its own localhost, where nothing
//    answers, and the user pastes the address back to `/complete`. The only
//    option on a shared server, which is what `start` offers there.
//
// The UI reflects success by polling `/api/oauth/openai/tokens`.

/** How long a started login stays completable from a pasted address. */
const CODEX_LOGIN_TTL_MS = 10 * 60 * 1000;

/** Logins awaiting a pasted redirect address, keyed by their CSRF state. */
export const pendingCodexLogins = new Map<
  string,
  { userId: string; codeVerifier: string; createdAt: number }
>();

const codexLoginResults = new Map<string, {
  userId: string;
  status: "completed" | "failed" | "cancelled";
  createdAt: number;
}>();

function pruneExpiredCodexLogins(): void {
  const now = Date.now();
  for (const [state, result] of codexLoginResults) {
    if (now - result.createdAt > CODEX_LOGIN_TTL_MS) {
      codexLoginResults.delete(state);
    }
  }
  for (const [state, pending] of pendingCodexLogins) {
    if (now - pending.createdAt > CODEX_LOGIN_TTL_MS) {
      pendingCodexLogins.delete(state);
    }
  }
}

/**
 * Read `code` and `state` out of what the user pastes back — the whole address
 * the browser was sent to, or just its query string. The state is required: it
 * is the CSRF check, and a bare code cannot be tied to the login it belongs to.
 */
export function parseCodexRedirect(input: string): {
  code: string;
  state: string;
} {
  let query = input.trim();
  const questionMark = query.indexOf("?");
  if (questionMark >= 0) {
    query = query.slice(questionMark + 1);
    const hash = query.indexOf("#");
    if (hash >= 0) query = query.slice(0, hash);
  }
  const params = new URLSearchParams(query);

  const error = params.get("error");
  if (error) {
    throw new Error(
      params.get("error_description") || `Sign-in was refused: ${error}`
    );
  }
  const code = params.get("code");
  const state = params.get("state");
  if (!code || !state) {
    throw new Error(
      "Paste the whole address the browser was sent to — it carries both the code and the state."
    );
  }
  return { code, state };
}

/** Build the Codex OAuth client (public client id, no secret). */
function codexOAuthClient(): OAuthClient {
  const clientId = process.env.CODEX_OAUTH_CLIENT_ID || CODEX_OAUTH_CLIENT_ID;
  return new OAuthClient({
    config: { ...DEFAULT_CODEX_OAUTH_CONFIG, clientId }
  });
}

/** The single in-flight login, so a re-click can supersede a stale listener. */
let activeCodexLogin: {
  server: LocalCallbackServer;
  abort: AbortController;
  state: string;
} | null = null;

/** Abort and tear down any in-flight Codex login listener. Idempotent. */
export async function closeActiveCodexCallbackServer(): Promise<void> {
  const active = activeCodexLogin;
  if (!active) return;
  activeCodexLogin = null;
  active.abort.abort();
  await active.server.close().catch(() => {});
}

async function handleOpenAIStart(
  request: Request,
  getUserId: () => string
): Promise<Response> {
  if (request.method !== "GET") return errorResponse(405, "Method not allowed");

  const userId = getUserId();
  const url = new URL(request.url);
  const client = codexOAuthClient();
  const { codeVerifier, codeChallenge } = generatePkcePair();
  const state = generateState();

  // A shared server's users browse from their own machines, where the loopback
  // redirect lands — so binding it here would receive nothing. The caller can
  // also ask for the paste flow outright.
  const manual = url.searchParams.get("manual") === "true" || isAuthEnforced();

  pruneExpiredCodexLogins();
  pendingCodexLogins.set(state, { userId, codeVerifier, createdAt: Date.now() });

  // A new attempt supersedes any listener left over from an abandoned one.
  await closeActiveCodexCallbackServer();

  if (!manual) {
    const server = new LocalCallbackServer({
      // Bind IPv4 explicitly: Node can resolve localhost to ::1 while the
      // browser uses 127.0.0.1. Keep the registered redirect URI unchanged.
      host: "127.0.0.1",
      port: CODEX_CALLBACK_PORT,
      path: CODEX_CALLBACK_PATH
    });
    try {
      await server.listen();
    } catch (err) {
      pendingCodexLogins.delete(state);
      const message = err instanceof Error ? err.message : String(err);
      return errorResponse(
        500,
        `Could not start the OAuth callback listener on port ${CODEX_CALLBACK_PORT}: ${message}`
      );
    }

    const abort = new AbortController();
    activeCodexLogin = { server, abort, state };
    // Finish the exchange off the request path; the UI polls /tokens.
    void completeCodexLogin({
      server,
      client,
      state,
      codeVerifier,
      userId,
      abort
    });
  }

  const authUrl = client.buildAuthorizationUrl({
    redirectUri: CODEX_REDIRECT_URI,
    state,
    codeChallenge,
    codeChallengeMethod: "S256"
  });

  return jsonResponse({
    auth_url: authUrl,
    manual,
    redirect_uri: CODEX_REDIRECT_URI
  });
}

/** Await the loopback redirect, exchange the code, and persist credentials. */
async function completeCodexLogin(args: {
  server: LocalCallbackServer;
  client: OAuthClient;
  state: string;
  codeVerifier: string;
  userId: string;
  abort: AbortController;
}): Promise<void> {
  const { server, client, state, codeVerifier, userId, abort } = args;
  try {
    const { code } = await server.waitForCode({
      expectedState: state,
      timeoutMs: STATE_TTL_MS,
      signal: abort.signal
    });

    const tokens = await client.exchangeAuthorizationCode({
      code,
      codeVerifier,
      redirectUri: CODEX_REDIRECT_URI,
      signal: abort.signal
    });

    const accountId = await persistCodexTokens(tokens, userId);
    codexLoginResults.set(state, { userId, status: "completed", createdAt: Date.now() });
    logger.info("Codex OAuth login completed", { accountId });
  } catch (err) {
    codexLoginResults.set(state, {
      userId,
      status: abort.signal.aborted ? "cancelled" : "failed",
      createdAt: Date.now()
    });
    logger.warn("Codex OAuth login did not complete", {
      error: err instanceof Error ? err.message : String(err)
    });
  } finally {
    pendingCodexLogins.delete(state);
    await server.close().catch(() => {});
    if (activeCodexLogin?.server === server) activeCodexLogin = null;
  }
}

/** Store exchanged Codex tokens against a user; returns the account id used. */
async function persistCodexTokens(
  tokens: OAuthTokens,
  userId: string
): Promise<string> {
  // Prefer the ChatGPT account id embedded in the Codex access-token JWT — it
  // is the stable identity the ChatGPT backend addresses accounts by. Falls
  // back to the OIDC `sub`, then to an opaque token-derived id.
  const chatgptAccountId = extractChatGptAccountId(tokens.accessToken);
  let accountId =
    chatgptAccountId ?? String(Math.abs(hashCode(tokens.accessToken.slice(0, 24))));
  // Best-effort OIDC userinfo for a friendly account label.
  let username: string | null = null;
  try {
    const infoRes = await fetch(OPENAI_USERINFO_URL, {
      headers: { Authorization: `${tokens.tokenType} ${tokens.accessToken}` }
    });
    if (infoRes.ok) {
      const info = (await infoRes.json()) as Record<string, unknown>;
      username =
        (info.email as string) ?? (info.name as string) ?? (info.sub as string) ?? null;
      if (!chatgptAccountId && isNonEmptyString(info.sub)) {
        accountId = info.sub;
      }
    }
  } catch {
    // userinfo is optional — keep the fallback account id.
  }

  await OAuthCredential.upsert({
    user_id: userId,
    provider: "openai",
    account_id: accountId,
    access_token: tokens.accessToken,
    refresh_token: tokens.refreshToken,
    username,
    token_type: tokens.tokenType,
    scope: tokens.scope,
    received_at: new Date(tokens.receivedAt).toISOString(),
    expires_at:
      tokens.expiresAt != null ? new Date(tokens.expiresAt).toISOString() : null
  });
  // The chat agent holds a per-user provider set built from the credentials it
  // could resolve at the time. Without this the sign-in lands in the database
  // and the agent goes on without Codex until the process restarts — which a
  // production server does not do.
  clearProviderCache();
  return accountId;
}

/** Complete a started login from the address the browser was redirected to. */
async function handleOpenAIComplete(
  request: Request,
  getUserId: () => string
): Promise<Response> {
  if (request.method !== "POST")
    return errorResponse(405, "Method not allowed");

  let body: { code?: unknown };
  try {
    body = (await request.json()) as { code?: unknown };
  } catch {
    return errorResponse(400, "Invalid JSON body");
  }
  const raw = isString(body.code) ? body.code : "";
  if (!raw.trim()) return errorResponse(400, "code is required");

  let redirect: { code: string; state: string };
  try {
    redirect = parseCodexRedirect(raw);
  } catch (err) {
    return errorResponse(400, err instanceof Error ? err.message : String(err));
  }

  pruneExpiredCodexLogins();
  const pending = pendingCodexLogins.get(redirect.state);
  const userId = getUserId();
  // An unknown state and another user's state are the same answer: this login
  // is not one we can finish, and saying which it was leaks the difference.
  if (!pending || pending.userId !== userId) {
    return errorResponse(
      400,
      "That sign-in expired or was never started here. Start it again and paste the new address."
    );
  }
  pendingCodexLogins.delete(redirect.state);

  // The code is spent; any loopback listener still up is waiting for nothing.
  await closeActiveCodexCallbackServer();

  try {
    const tokens = await codexOAuthClient().exchangeAuthorizationCode({
      code: redirect.code,
      codeVerifier: pending.codeVerifier,
      redirectUri: CODEX_REDIRECT_URI
    });
    const accountId = await persistCodexTokens(tokens, userId);
    logger.info("Codex OAuth login completed from a pasted address", {
      accountId
    });
    return jsonResponse({ success: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.warn("Codex OAuth code exchange failed", { error: message });
    return errorResponse(400, message);
  }
}

async function handleOpenAIStatus(
  request: Request,
  getUserId: () => string
): Promise<Response> {
  if (request.method !== "POST") {
    return errorResponse(405, "Method not allowed");
  }
  const body: unknown = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || !("state" in body) || !isNonEmptyString(body.state)) {
    return errorResponse(400, "Login state is required");
  }
  pruneExpiredCodexLogins();
  const userId = getUserId();
  const result = codexLoginResults.get(body.state);
  if (result?.userId === userId) {
    return jsonResponse({ status: result.status });
  }
  const pending = pendingCodexLogins.get(body.state);
  return jsonResponse({ status: pending?.userId === userId ? "pending" : "expired" });
}

async function handleOpenAICancel(
  request: Request,
  getUserId: () => string
): Promise<Response> {
  if (request.method !== "POST") {
    return errorResponse(405, "Method not allowed");
  }
  const body: unknown = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || !("state" in body) || !isNonEmptyString(body.state)) {
    return errorResponse(400, "Login state is required");
  }
  const pending = pendingCodexLogins.get(body.state);
  if (pending?.userId === getUserId()) {
    pendingCodexLogins.delete(body.state);
    if (activeCodexLogin?.state === body.state) {
      await closeActiveCodexCallbackServer();
    }
  }
  return jsonResponse({ success: true });
}

async function handleOpenAITokens(getUserId: () => string): Promise<Response> {
  const userId = getUserId();
  const credentials = await OAuthCredential.listForUserAndProvider(
    userId,
    "openai"
  );
  return jsonResponse({ tokens: credentials.map(toTokenMetadata) });
}

async function handleOpenAIDisconnect(
  request: Request,
  getUserId: () => string
): Promise<Response> {
  if (request.method !== "POST")
    return errorResponse(405, "Method not allowed");

  const userId = getUserId();
  const credentials = await OAuthCredential.listForUserAndProvider(
    userId,
    "openai"
  );
  for (const credential of credentials) {
    await credential.delete();
  }
  clearProviderCache();
  return jsonResponse({ success: true, removed: credentials.length });
}

// ── Claude (subscription) Endpoints ──────────────────────────────────
//
// Signs in with a Claude subscription using the same public OAuth client the
// `claude` CLI uses, and writes the tokens to the Claude Agent SDK's credential
// file (`~/.claude/.credentials.json`). That file — not the database — is the
// store, because the SDK spawns the `claude` binary as this process's user and
// reads it directly; a per-user DB row would be invisible to it.
//
// Two ways to finish, both from the one authorization request `start` creates,
// mirroring the Codex flow above:
//
//  - **Loopback** — `start` binds the `claude` CLI's own callback port (54545)
//    and finishes the exchange in the background. Only works when the browser
//    runs on this machine (desktop, local dev).
//  - **Manual** — the browser is sent to the console, which displays a
//    `code#state` the user pastes back to `/complete`. What `start` offers on a
//    shared server (`isAuthEnforced()`) or when asked with `?manual=true`.
//
// The UI reflects success by polling `/api/oauth/claude/tokens`.

// The login is process-wide: every user's Claude Agent SDK traffic runs on it.
// So only an admin may start, finish or remove it, or read its plan details.
// Other users see only whether the server is connected.

/** Answers 403 unless the caller is an admin. */
async function refuseUnlessAdmin(
  getUserId: () => string
): Promise<Response | null> {
  if (await isAdmin(getUserId())) return null;
  return errorResponse(
    403,
    "Only an admin can change this server's Claude login."
  );
}

/** The single in-flight login, so a re-click supersedes a stale listener. */
let activeClaudeLogin: {
  pending: PendingClaudeCodeLogin;
  abort: AbortController;
} | null = null;

/** Abort and tear down any in-flight Claude login. Idempotent. */
export async function closeActiveClaudeLogin(): Promise<void> {
  const active = activeClaudeLogin;
  if (!active) return;
  activeClaudeLogin = null;
  active.abort.abort();
  await active.pending.cancel().catch(() => {});
}

async function handleClaudeStart(
  request: Request,
  getUserId: () => string
): Promise<Response> {
  if (request.method !== "GET") return errorResponse(405, "Method not allowed");
  const refused = await refuseUnlessAdmin(getUserId);
  if (refused) return refused;

  const url = new URL(request.url);
  const loginMethod =
    url.searchParams.get("login_method") === "console" ? "console" : "claude-ai";
  // A shared server's users browse from their own machines, where the loopback
  // redirect lands — so binding it here would receive nothing. The caller can
  // also ask for the paste flow outright.
  const manual = url.searchParams.get("manual") === "true" || isAuthEnforced();

  await closeActiveClaudeLogin();

  const login = new ClaudeCodeLogin();
  let pending: PendingClaudeCodeLogin;
  try {
    pending = await login.begin({ loginMethod, manualOnly: manual });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return errorResponse(500, `Could not start the Claude login: ${message}`);
  }

  const abort = new AbortController();
  activeClaudeLogin = { pending, abort };

  if (pending.authUrl) {
    // Finish off the request path; the UI polls /tokens for success.
    void pending
      .waitForRedirect(abort.signal)
      .then(() => logger.info("Claude OAuth login completed"))
      .catch((err: unknown) => {
        logger.warn("Claude OAuth login did not complete", {
          error: err instanceof Error ? err.message : String(err)
        });
      })
      .finally(() => {
        if (activeClaudeLogin?.pending === pending) activeClaudeLogin = null;
      });
  }

  return jsonResponse({
    auth_url: pending.authUrl ?? pending.manualAuthUrl,
    manual_auth_url: pending.manualAuthUrl,
    manual,
    redirect_uri: pending.redirectUri,
    state: pending.state
  });
}

/** Complete a started login from the `code#state` the console displayed. */
async function handleClaudeComplete(
  request: Request,
  getUserId: () => string
): Promise<Response> {
  if (request.method !== "POST")
    return errorResponse(405, "Method not allowed");
  const refused = await refuseUnlessAdmin(getUserId);
  if (refused) return refused;

  const active = activeClaudeLogin;
  if (!active) {
    return errorResponse(
      400,
      "No Claude login in progress. Start one and try again."
    );
  }

  let body: { code?: unknown };
  try {
    body = (await request.json()) as { code?: unknown };
  } catch {
    return errorResponse(400, "Invalid JSON body");
  }
  const code = isString(body.code) ? body.code : "";
  if (!code) return errorResponse(400, "code is required");

  try {
    await active.pending.completeWithPastedCode(code);
    logger.info("Claude OAuth login completed from a pasted code");
    return jsonResponse({ success: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return errorResponse(400, message);
  } finally {
    if (activeClaudeLogin === active) activeClaudeLogin = null;
  }
}

/**
 * Connection status, shaped like the other providers' `tokens` responses so the
 * shared `useOAuthConnection` hook works unchanged. There is at most one login.
 */
async function handleClaudeTokens(
  getUserId: () => string
): Promise<Response> {
  const status = await new ClaudeCodeLogin().status();
  if (!status.connected) return jsonResponse({ tokens: [] });
  const token = {
    provider: "claude",
    scope: status.scopes.join(" "),
    expires_at:
      status.expiresAt != null ? new Date(status.expiresAt).toISOString() : null,
    expired: status.expired
  };
  if (!(await isAdmin(getUserId()))) return jsonResponse({ tokens: [token] });
  return jsonResponse({
    tokens: [
      {
        ...token,
        subscription_type: status.subscriptionType,
        rate_limit_tier: status.rateLimitTier,
        credentials_path: status.credentialsPath
      }
    ]
  });
}

async function handleClaudeDisconnect(
  request: Request,
  getUserId: () => string
): Promise<Response> {
  if (request.method !== "POST")
    return errorResponse(405, "Method not allowed");
  const refused = await refuseUnlessAdmin(getUserId);
  if (refused) return refused;
  await closeActiveClaudeLogin();
  const removed = await new ClaudeCodeLogin().logout();
  return jsonResponse({ success: true, removed: removed ? 1 : 0 });
}

// ── Google Workspace Endpoints ───────────────────────────────────────
//
// Unlike the flows above, there is no authorization round-trip here. The user
// already signed in with Google through Supabase, which handed the browser a
// Google `provider_token` (and, with `access_type=offline`, a
// `provider_refresh_token`). Supabase does not expose those server-side, so the
// web app posts them once per login and the server keeps them for agent tools
// and workflow nodes.

interface GoogleSessionBody {
  access_token?: unknown;
  refresh_token?: unknown;
  expires_at?: unknown;
  scope?: unknown;
  email?: unknown;
  account_id?: unknown;
}

/** Coerce Supabase's `expires_at` (unix seconds or ISO string) to ISO. */
function toIsoExpiry(value: unknown): string | null {
  if (isFiniteNumber(value)) {
    return new Date(value * 1000).toISOString();
  }
  if (isNonEmptyString(value)) {
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) return new Date(parsed).toISOString();
  }
  return null;
}

async function handleGoogleSession(
  request: Request,
  getUserId: () => string
): Promise<Response> {
  if (request.method !== "POST")
    return errorResponse(405, "Method not allowed");
  if (!isGoogleWorkspaceEnabled()) {
    return errorResponse(404, "Google Workspace integration is not enabled");
  }

  let body: GoogleSessionBody;
  try {
    body = (await request.json()) as GoogleSessionBody;
  } catch {
    return errorResponse(400, "Invalid JSON body");
  }

  const accessToken =
    isString(body.access_token) ? body.access_token : "";
  if (!accessToken) {
    return errorResponse(400, "access_token is required");
  }

  const userId = getUserId();
  const email = isString(body.email) ? body.email : null;
  const credential = await storeGoogleCredential({
    userId,
    // One credential row per Google account. The email is the stable identity
    // the user recognises; fall back to the NodeTool user id.
    accountId:
      (isNonEmptyString(body.account_id) && body.account_id) ||
      email ||
      userId,
    accessToken,
    refreshToken:
      isString(body.refresh_token) ? body.refresh_token : null,
    email,
    scope: isString(body.scope) ? body.scope : null,
    expiresAt: toIsoExpiry(body.expires_at)
  });

  logger.info("Google session token stored", { accountId: credential.account_id });
  return jsonResponse({ success: true, token: toTokenMetadata(credential) });
}

async function handleGoogleTokens(getUserId: () => string): Promise<Response> {
  if (!isGoogleWorkspaceEnabled()) {
    return jsonResponse({ enabled: false, tokens: [] });
  }
  const credentials = await OAuthCredential.listForUserAndProvider(
    getUserId(),
    GOOGLE_CREDENTIAL_PROVIDER
  );
  return jsonResponse({
    enabled: true,
    tokens: credentials.map(toTokenMetadata)
  });
}

async function handleGoogleDisconnect(
  request: Request,
  getUserId: () => string
): Promise<Response> {
  if (request.method !== "POST")
    return errorResponse(405, "Method not allowed");
  const removed = await deleteGoogleCredentials(getUserId());
  return jsonResponse({ success: true, removed });
}

// ── Remote MCP OAuth (RFC 9728 / RFC 8414 / RFC 7591 + PKCE S256) ────

interface McpOAuthStateData extends OAuthStateData {
  providerId: McpOAuthProviderId;
  clientId: string;
  tokenUrl: string;
  issuer: string;
  issParamSupported: boolean;
}

export const mcpOAuthStateStore = new Map<string, McpOAuthStateData>();

const mcpProviderPendingStateSchema = z.object({
  kind: z.literal("mcp_provider"),
  providerId: z.string().min(1),
  userId: z.string().min(1),
  codeVerifier: z.string().min(1),
  redirectUri: z.string().min(1),
  clientId: z.string().min(1),
  tokenUrl: z.string().min(1),
  issuer: z.string().min(1),
  issParamSupported: z.boolean()
});

const externalMcpPendingStateSchema = z.object({
  kind: z.literal("external_mcp"),
  userId: z.string().min(1),
  serverId: z.string().min(1),
  serverName: z.string().min(1),
  mcpUrl: z.string().min(1),
  resource: z.string().min(1),
  issuer: z.string().min(1),
  issParamSupported: z.boolean(),
  authorizationUrl: z.string().min(1),
  tokenUrl: z.string().min(1),
  revocationUrl: z.string().optional(),
  registrationUrl: z.string().optional(),
  clientId: z.string().min(1),
  clientSecret: z.string().optional(),
  registrationMode: z.enum(["cimd", "dcr"]),
  redirectUri: z.string().min(1),
  codeVerifier: z.string().min(1),
  scopes: z.array(z.string()),
  sendResource: z.boolean()
});

type ExternalMcpPendingState = z.infer<typeof externalMcpPendingStateSchema>;

interface ActiveExternalMcpLoopback {
  server: LocalCallbackServer;
  abort: AbortController;
  state: string;
}

let activeExternalMcpLoopback: ActiveExternalMcpLoopback | null = null;

/** Close any running external MCP loopback callback listener. */
export async function closeActiveExternalMcpCallbackServer(): Promise<void> {
  const active = activeExternalMcpLoopback;
  activeExternalMcpLoopback = null;
  if (!active) return;
  active.abort.abort();
  await active.server.close().catch(() => undefined);
}

function isLoopbackHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return (
    lower === "localhost" ||
    lower === "[::1]" ||
    lower === "::1" ||
    /^127(?:\.\d{1,3}){3}$/.test(lower)
  );
}

function parseValidatedAuthority(rawAuthority: string): URL {
  const trimmed = rawAuthority.trim();
  if (
    !trimmed ||
    /[\s/?#@]/.test(trimmed) ||
    trimmed.includes("://")
  ) {
    throw new Error("Invalid OAuth request Host header.");
  }
  let parsed: URL;
  try {
    parsed = new URL(`http://${trimmed}`);
  } catch {
    throw new Error("Invalid OAuth request Host header.");
  }
  if (
    !parsed.hostname ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.pathname !== "/" ||
    parsed.search !== "" ||
    parsed.hash !== ""
  ) {
    throw new Error("Invalid OAuth request Host header.");
  }
  return parsed;
}

/**
 * Construct a canonical OAuth callback URI.
 *
 * 1. If `NODETOOL_PUBLIC_URL` is configured, validate and use that external
 *    origin (preserving any base path).
 * 2. Otherwise parse and validate the request authority via `URL`, handling
 *    IPv4 and IPv6 loopback (`[::1]`) properly. Raw `x-forwarded-*` headers
 *    are never trusted here: Fastify's `trustProxy` decision in `server.ts`
 *    is carried through `bridge.ts` into `request.url` and `host` only when
 *    the socket peer actually belongs to `NODETOOL_TRUSTED_PROXIES`.
 */
export function buildOAuthRedirectUri(
  request: Request,
  callbackPath: string,
  env: NodeJS.ProcessEnv = process.env
): string {
  const configured = env["NODETOOL_PUBLIC_URL"]?.trim();
  if (configured) {
    let base: URL;
    try {
      base = new URL(configured);
    } catch {
      throw new Error("NODETOOL_PUBLIC_URL is not a valid URL.");
    }
    if (
      base.username !== "" ||
      base.password !== "" ||
      base.search !== "" ||
      base.hash !== ""
    ) {
      throw new Error(
        "NODETOOL_PUBLIC_URL must not contain credentials, query parameters, or fragments."
      );
    }
    const loopback = isLoopbackHostname(base.hostname);
    if (base.protocol !== "https:" && !(base.protocol === "http:" && loopback)) {
      throw new Error(
        "NODETOOL_PUBLIC_URL must use https (or http for a loopback address)."
      );
    }
    const basePath =
      base.pathname === "/" ? "" : base.pathname.replace(/\/+$/, "");
    return new URL(`${basePath}${callbackPath}`, base.origin).toString();
  }

  const headerHost = request.headers.get("host")?.trim();
  let requestUrl: URL | null;
  try {
    requestUrl = new URL(request.url);
  } catch {
    requestUrl = null;
  }

  const rawAuthority = headerHost || requestUrl?.host || "localhost:7777";
  const authority = parseValidatedAuthority(rawAuthority);
  const loopback = isLoopbackHostname(authority.hostname);

  const scheme: "http" | "https" = loopback
    ? requestUrl?.protocol === "https:"
      ? "https"
      : "http"
    : "https";

  return new URL(callbackPath, `${scheme}://${authority.host}`).toString();
}

async function handleMcpOAuthStart(
  spec: McpOAuthProviderSpec,
  request: Request,
  getUserId: () => string
): Promise<Response> {
  if (request.method !== "GET") return errorResponse(405, "Method not allowed");

  if (isCloudProfile() && !isCloudProvider(spec.id)) {
    return errorResponse(
      403,
      `${spec.displayName} OAuth sign-in is not available in the hosted cloud profile.`
    );
  }

  const userId = getUserId();
  let redirectUri: string;
  try {
    redirectUri = buildOAuthRedirectUri(
      request,
      `/api/oauth/${spec.id}/callback`
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return errorResponse(
      message.includes("NODETOOL_PUBLIC_URL") ? 500 : 400,
      message
    );
  }

  const endpoints = await discoverMcpOAuthEndpoints(spec, (url, init) =>
    fetch(url, init)
  );

  let clientId: string;
  try {
    const regRes = await fetch(endpoints.registrationUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json"
      },
      body: JSON.stringify({
        client_name: "NodeTool",
        redirect_uris: [redirectUri],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none"
      })
    });
    if (!regRes.ok) {
      const text = await regRes.text();
      return errorResponse(
        502,
        `${spec.displayName} client registration failed (HTTP ${regRes.status}): ${text.slice(0, 200)}`
      );
    }
    const rawRegData: unknown = await regRes.json();
    const parsedReg = mcpOAuthClientRegistrationResponseSchema.safeParse(rawRegData);
    if (!parsedReg.success) {
      return errorResponse(
        502,
        `${spec.displayName} returned an invalid OAuth registration payload.`
      );
    }
    clientId = parsedReg.data.client_id;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return errorResponse(
      502,
      `Could not register OAuth client with ${spec.displayName}: ${message}`
    );
  }

  const { codeVerifier, codeChallenge } = generatePkcePair();
  const state = generateState();

  await OauthPending.putClientState(`mcp_provider:${spec.id}:${state}`, userId, {
    kind: "mcp_provider",
    providerId: spec.id,
    userId,
    codeVerifier,
    redirectUri,
    clientId,
    tokenUrl: endpoints.tokenUrl,
    issuer: spec.issuer,
    issParamSupported: endpoints.issParamSupported === true
  });

  const authUrl = new URL(endpoints.authorizationUrl);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("client_id", clientId);
  authUrl.searchParams.set("redirect_uri", redirectUri);
  authUrl.searchParams.set("code_challenge", codeChallenge);
  authUrl.searchParams.set("code_challenge_method", "S256");
  authUrl.searchParams.set("state", state);
  if (spec.scopes.length > 0) {
    authUrl.searchParams.set("scope", spec.scopes.join(" "));
  }
  if (spec.sendResource) {
    authUrl.searchParams.set("resource", spec.mcpUrl);
  }

  return jsonResponse({ auth_url: authUrl.toString(), state });
}

async function handleMcpOAuthCallback(
  spec: McpOAuthProviderSpec,
  request: Request
): Promise<Response> {
  if (request.method !== "GET") return errorResponse(405, "Method not allowed");

  if (isCloudProfile() && !isCloudProvider(spec.id)) {
    return oauthHtmlResponse({
      title: "OAuth Error",
      success: false,
      error: "provider_unavailable",
      errorDescription: `${spec.displayName} OAuth sign-in is not available in the hosted cloud profile.`
    });
  }

  const url = new URL(request.url);
  const state = url.searchParams.get("state");
  const iss = url.searchParams.get("iss");
  const error = url.searchParams.get("error");
  const errorDescription = url.searchParams.get("error_description");
  const code = url.searchParams.get("code");

  // Check order per RFC 9207 / MCP auth spec: state -> iss -> error -> code.
  if (!state) {
    if (error) {
      return oauthHtmlResponse({
        title: "OAuth Error",
        success: false,
        error,
        errorDescription: errorDescription || "No description provided"
      });
    }
    return oauthHtmlResponse({
      title: "OAuth Error",
      success: false,
      error: "invalid_request",
      errorDescription: "Missing required parameters (code or state)."
    });
  }

  let stateData: {
    userId: string;
    codeVerifier: string;
    redirectUri: string;
    clientId: string;
    tokenUrl: string;
    issuer: string;
    issParamSupported: boolean;
  } | null = null;

  const consumed = await OauthPending.consumeClientState(
    `mcp_provider:${spec.id}:${state}`
  );
  if (consumed) {
    const parsedState = mcpProviderPendingStateSchema.safeParse(consumed.payload);
    if (parsedState.success && parsedState.data.providerId === spec.id) {
      stateData = parsedState.data;
    }
  } else {
    const memState = mcpOAuthStateStore.get(state);
    if (
      memState &&
      memState.providerId === spec.id &&
      Date.now() - memState.createdAt <= STATE_TTL_MS
    ) {
      mcpOAuthStateStore.delete(state);
      stateData = memState;
    } else if (memState && memState.providerId === spec.id) {
      mcpOAuthStateStore.delete(state);
    }
  }

  if (!stateData) {
    return oauthHtmlResponse({
      title: "OAuth Error",
      success: false,
      error: "invalid_state",
      errorDescription:
        "The sign-in request has expired or is invalid. Please try again."
    });
  }

  const statusKey = `mcp_provider:${spec.id}:${state}`;

  const issCheck = validateOAuthCallbackIss({
    receivedIss: iss,
    expectedIssuer: stateData.issuer,
    issRequired: stateData.issParamSupported
  });
  if (!issCheck.ok) {
    await OauthPending.recordClientStatus(statusKey, stateData.userId, {
      status: "failed",
      error: issCheck.reason
    }).catch(() => undefined);
    return oauthHtmlResponse({
      title: "OAuth Error",
      success: false,
      error: "invalid_issuer",
      errorDescription: issCheck.reason
    });
  }

  if (error) {
    const desc = errorDescription || "No description provided";
    await OauthPending.recordClientStatus(statusKey, stateData.userId, {
      status: "failed",
      error: desc
    }).catch(() => undefined);
    return oauthHtmlResponse({
      title: "OAuth Error",
      success: false,
      error,
      errorDescription: desc
    });
  }

  if (!code) {
    const desc = "Missing required parameters (code or state).";
    await OauthPending.recordClientStatus(statusKey, stateData.userId, {
      status: "failed",
      error: desc
    }).catch(() => undefined);
    return oauthHtmlResponse({
      title: "OAuth Error",
      success: false,
      error: "invalid_request",
      errorDescription: desc
    });
  }

  try {
    const tokenParams = new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: stateData.redirectUri,
      client_id: stateData.clientId,
      code_verifier: stateData.codeVerifier
    });
    if (spec.sendResource) {
      tokenParams.set("resource", spec.mcpUrl);
    }

    const tokenRes = await fetch(stateData.tokenUrl, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json"
      },
      body: tokenParams
    });
    if (!tokenRes.ok) {
      const text = await tokenRes.text();
      const desc = `${spec.displayName} refused the sign-in code (HTTP ${tokenRes.status}): ${text.slice(0, 200)}`;
      await OauthPending.recordClientStatus(statusKey, stateData.userId, {
        status: "failed",
        error: desc
      }).catch(() => undefined);
      return oauthHtmlResponse({
        title: "OAuth Error",
        success: false,
        error: "token_exchange_failed",
        errorDescription: desc
      });
    }
    const rawTokenData: unknown = await tokenRes.json();
    const parsedToken = mcpOAuthTokenResponseSchema.safeParse(rawTokenData);
    if (!parsedToken.success) {
      const desc = `${spec.displayName} returned an invalid token response.`;
      await OauthPending.recordClientStatus(statusKey, stateData.userId, {
        status: "failed",
        error: desc
      }).catch(() => undefined);
      return oauthHtmlResponse({
        title: "OAuth Error",
        success: false,
        error: "token_exchange_failed",
        errorDescription: desc
      });
    }

    const nowMs = Date.now();
    const expiresAt = computeOAuthExpiresAt(parsedToken.data.expires_in, nowMs);
    const scope =
      typeof parsedToken.data.scope === "string" &&
      parsedToken.data.scope.length > 0
        ? parsedToken.data.scope
        : null;

    // Atomically replace any prior sign-in for (user, provider) in a single
    // transaction so concurrent callbacks cannot create duplicates and a
    // failed exchange or write never removes the previous credential.
    let oauthProviderName: "higgsfield" | "runway" | "pika" | "krea" | "suno";
    switch (spec.id) {
      case "higgsfield":
        oauthProviderName = "higgsfield";
        break;
      case "runway":
        oauthProviderName = "runway";
        break;
      case "pika":
        oauthProviderName = "pika";
        break;
      case "krea":
        oauthProviderName = "krea";
        break;
      case "suno":
        oauthProviderName = "suno";
        break;
      default:
        throw new Error(`Unsupported MCP OAuth provider: ${String(spec.id)}`);
    }
    await OAuthCredential.replaceSingleForUserAndProvider({
      user_id: stateData.userId,
      provider: oauthProviderName,
      account_id: stateData.clientId,
      access_token: parsedToken.data.access_token,
      refresh_token: parsedToken.data.refresh_token ?? null,
      username: null,
      token_type: parsedToken.data.token_type,
      scope,
      received_at: new Date(nowMs).toISOString(),
      expires_at: expiresAt
    });
    clearProviderCache();
    clearMcpGenerationCatalogCache();
    await OauthPending.recordClientStatus(statusKey, stateData.userId, {
      status: "completed"
    }).catch(() => undefined);
    return oauthHtmlResponse({
      title: "OAuth Success",
      success: true,
      username: null,
      autoClose: true
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await OauthPending.recordClientStatus(statusKey, stateData.userId, {
      status: "failed",
      error: `An unexpected error occurred: ${message}`
    }).catch(() => undefined);
    return oauthHtmlResponse({
      title: "OAuth Error",
      success: false,
      error: "internal_error",
      errorDescription: `An unexpected error occurred: ${message}`
    });
  }
}

function isCredentialTimestampExpired(expiresAt: string | null): boolean {
  if (!expiresAt) return false;
  const expiryMs = Date.parse(expiresAt);
  return !Number.isNaN(expiryMs) && Date.now() >= expiryMs;
}

async function isCredentialAccessTokenUndecryptable(
  cred: OAuthCredential
): Promise<boolean> {
  try {
    const token = await cred.getDecryptedAccessToken();
    return !token;
  } catch {
    return true;
  }
}

async function handleMcpOAuthTokens(
  spec: McpOAuthProviderSpec,
  request: Request,
  getUserId: () => string
): Promise<Response> {
  if (request.method !== "GET") return errorResponse(405, "Method not allowed");
  const userId = getUserId();
  let credentials = await OAuthCredential.listForUserAndProvider(
    userId,
    spec.credentialProvider
  );
  let reauthRequired = false;
  if (credentials.length > 0) {
    if (
      credentials.some((cred) => isCredentialTimestampExpired(cred.expires_at))
    ) {
      // Trigger at most one refresh attempt (respecting cooldown) before
      // checking the read-only reauth marker.
      await resolveMcpOAuthAccessToken(userId, spec.id);
      credentials = await OAuthCredential.listForUserAndProvider(
        userId,
        spec.credentialProvider
      );
    }
    // Always inspect the read-only reauth marker so unexpired rows that can no
    // longer be decrypted (e.g. after a master key rotation) report needs_reauth.
    reauthRequired =
      (await getSecret(mcpOAuthReauthKey(spec.accessTokenKey), userId)) !== null;
  }
  const tokens = await Promise.all(
    credentials.map(async (cred) => ({
      ...toTokenMetadata(cred),
      needs_reauth:
        reauthRequired &&
        (isCredentialTimestampExpired(cred.expires_at) ||
          (await isCredentialAccessTokenUndecryptable(cred)))
    }))
  );
  return jsonResponse({ tokens });
}

async function handleMcpOAuthStatus(
  spec: McpOAuthProviderSpec,
  request: Request,
  getUserId: () => string
): Promise<Response> {
  if (request.method !== "GET") return errorResponse(405, "Method not allowed");
  const url = new URL(request.url);
  const state = url.searchParams.get("state")?.trim();
  if (!state) return errorResponse(400, "state query parameter is required");
  const status = await OauthPending.getClientStatus(
    `mcp_provider:${spec.id}:${state}`,
    getUserId()
  );
  return jsonResponse(status);
}

async function handleMcpOAuthDisconnect(
  spec: McpOAuthProviderSpec,
  request: Request,
  getUserId: () => string
): Promise<Response> {
  if (request.method !== "POST")
    return errorResponse(405, "Method not allowed");
  const credentials = await OAuthCredential.listForUserAndProvider(
    getUserId(),
    spec.credentialProvider
  );

  // Delete each row conditionally BEFORE any remote I/O or decryption so:
  // (1) a delayed revocation can never delete a newer replacement sign-in,
  // (2) remote revocation sends the latest rotated token if a concurrent
  //     refresh updated the row before deletion, and
  // (3) local deletion and provider cache clearing always succeed even if a
  //     deleted credential cannot be decrypted (e.g. rotated master key).
  const deletedRows: OAuthCredential[] = [];
  let removed = 0;

  for (const credential of credentials) {
    const deleted = await credential.deleteIfSameSignIn(credential.created_at);
    if (deleted) {
      removed += 1;
      deletedRows.push(deleted);
    }
  }

  clearProviderCache();
  clearMcpGenerationCatalogCache();

  if (deletedRows.length > 0) {
    try {
      const toRevoke: Array<{ token: string; clientId: string }> = [];
      for (const deleted of deletedRows) {
        let token: string | null = null;
        try {
          token = await deleted.getDecryptedRefreshToken();
        } catch {
          // Best-effort decryption; try access token below.
        }
        if (!token) {
          try {
            token = await deleted.getDecryptedAccessToken();
          } catch {
            // Best-effort decryption; local deletion already completed.
          }
        }
        if (token) {
          toRevoke.push({ token, clientId: deleted.account_id });
        }
      }

      if (toRevoke.length > 0) {
        const endpoints = await discoverMcpOAuthEndpoints(spec, (url, init) =>
          fetch(url, init)
        );
        const revocationUrl = endpoints.revocationUrl ?? spec.revocationUrl;
        if (revocationUrl) {
          for (const item of toRevoke) {
            try {
              await fetch(revocationUrl, {
                method: "POST",
                headers: {
                  "content-type": "application/x-www-form-urlencoded"
                },
                body: new URLSearchParams({
                  token: item.token,
                  client_id: item.clientId
                })
              });
            } catch {
              // Best-effort revocation; local deletion already completed.
            }
          }
        }
      }
    } catch {
      // Best-effort discovery/revocation; local deletion already completed.
    }
  }

  return jsonResponse({ success: true, removed });
}

// ── Generic External MCP OAuth 2.1 (CIMD + DCR, RFC 9207, DB State) ──

function configuredPublicHttpsBase(
  env: NodeJS.ProcessEnv = process.env
): string | null {
  const configured = env["NODETOOL_PUBLIC_URL"]?.trim();
  if (!configured) return null;
  let parsed: URL;
  try {
    parsed = new URL(configured);
  } catch {
    return null;
  }
  if (
    parsed.protocol !== "https:" ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.search !== "" ||
    parsed.hash !== ""
  ) {
    return null;
  }
  const basePath =
    parsed.pathname === "/" ? "" : parsed.pathname.replace(/\/+$/, "");
  return `${parsed.origin}${basePath}`;
}

function handleExternalMcpClientMetadata(request: Request): Response {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return errorResponse(405, "Method not allowed");
  }
  const publicBase = configuredPublicHttpsBase();
  if (!publicBase) {
    return errorResponse(
      404,
      "Client ID Metadata Document is only served when NODETOOL_PUBLIC_URL is configured with HTTPS."
    );
  }
  const clientId = `${publicBase}/api/oauth/mcp/client-metadata.json`;
  const redirectUri = `${publicBase}/api/oauth/mcp/callback`;
  const doc = buildMcpClientMetadataDocument({
    clientId,
    redirectUris: [redirectUri],
    clientUri: publicBase,
    applicationType: "web"
  });
  return new Response(request.method === "HEAD" ? null : JSON.stringify(doc), {
    status: 200,
    headers: {
      "content-type": "application/json",
      "cache-control": "public, max-age=300"
    }
  });
}

const externalMcpOAuthStartSchema = z.object({
  server_id: z
    .string()
    .trim()
    .regex(
      MCP_SERVER_ID_PATTERN,
      "server_id must be 1-32 lowercase letters, digits, or underscores starting with a letter or digit."
    ),
  mcp_url: z.string().trim().url().optional(),
  name: z.string().trim().min(1).optional(),
  scopes: z.array(z.string().trim().min(1)).optional(),
  manual: z.boolean().optional()
});

const externalMcpOAuthCompleteSchema = z.object({
  redirect_url: z.string().trim().optional(),
  code: z.string().trim().optional(),
  state: z.string().trim().optional(),
  // F77: Do NOT trim `iss` — RFC 9207 requires exact string equality.
  iss: z.string().optional()
});

const externalMcpOAuthDisconnectSchema = z.object({
  server_id: z.string().trim().min(1)
});

function parseScopeList(raw: string | undefined | null): string[] {
  if (!raw) return [];
  return [...new Set(raw.split(/\s+/).map((s) => s.trim()).filter(Boolean))];
}

function parseExternalMcpCompleteParams(input: {
  redirect_url?: string;
  code?: string;
  state?: string;
  iss?: string;
}): {
  code: string | null;
  state: string | null;
  iss: string | null;
  error: string | null;
  errorDescription: string | null;
} {
  const candidateUrl =
    input.redirect_url ||
    (input.code && /^https?:\/\//i.test(input.code) ? input.code : undefined);
  if (candidateUrl) {
    let parsed: URL;
    try {
      parsed = new URL(candidateUrl);
    } catch {
      throw new Error("Invalid callback URL.");
    }
    return {
      code: parsed.searchParams.get("code"),
      state: parsed.searchParams.get("state"),
      iss: parsed.searchParams.get("iss"),
      error: parsed.searchParams.get("error"),
      errorDescription: parsed.searchParams.get("error_description")
    };
  }
  return {
    code: input.code ?? null,
    state: input.state ?? null,
    iss: input.iss ?? null,
    error: null,
    errorDescription: null
  };
}

async function finishExternalMcpOAuthExchange(args: {
  state: string | null;
  iss: string | null;
  error: string | null;
  errorDescription: string | null;
  code: string | null;
  expectedUserId?: string;
}): Promise<
  | {
      ok: true;
      connection: ReturnType<McpConnection["toSafeObject"]>;
      tools: Array<{ name: string; description?: string }>;
    }
  | {
      ok: false;
      status: number;
      error: string;
      errorDescription: string;
    }
> {
  // Check order per RFC 9207 / MCP auth spec: state -> iss -> error -> code.
  if (!args.state) {
    if (args.error) {
      return {
        ok: false,
        status: 400,
        error: args.error,
        errorDescription: args.errorDescription || "Authorization failed."
      };
    }
    return {
      ok: false,
      status: 400,
      error: "invalid_request",
      errorDescription: "Missing required state parameter."
    };
  }

  const consumed = await OauthPending.consumeClientState(
    `external_mcp:${args.state}`,
    args.expectedUserId
  );
  if (!consumed) {
    return {
      ok: false,
      status: 400,
      error: "invalid_state",
      errorDescription:
        "The sign-in request expired, was already used, or belongs to another account."
    };
  }

  const parsedPending = externalMcpPendingStateSchema.safeParse(consumed.payload);
  if (!parsedPending.success) {
    return {
      ok: false,
      status: 400,
      error: "invalid_state",
      errorDescription: "The sign-in state is invalid. Please start again."
    };
  }
  const pending: ExternalMcpPendingState = parsedPending.data;
  const statusKey = `external_mcp:${args.state}`;

  const recordFailed = async (errorDescription: string) => {
    await OauthPending.recordClientStatus(statusKey, pending.userId, {
      status: "failed",
      error: errorDescription,
      server_id: pending.serverId
    }).catch(() => undefined);
  };

  const local = await isLocalMcpAllowedFor(pending.userId);
  const issCheck = validateOAuthCallbackIss({
    receivedIss: args.iss,
    expectedIssuer: pending.issuer,
    issRequired: pending.issParamSupported,
    allowLoopbackHttp: local && isLoopbackUrl(pending.mcpUrl)
  });
  if (!issCheck.ok) {
    await recordFailed(issCheck.reason);
    return {
      ok: false,
      status: 400,
      error: "invalid_issuer",
      errorDescription: issCheck.reason
    };
  }

  if (args.error) {
    const desc = args.errorDescription || "Authorization was denied.";
    await recordFailed(desc);
    return {
      ok: false,
      status: 400,
      error: args.error,
      errorDescription: desc
    };
  }

  if (!args.code) {
    const desc = "Missing authorization code.";
    await recordFailed(desc);
    return {
      ok: false,
      status: 400,
      error: "invalid_request",
      errorDescription: desc
    };
  }

  const fetchImpl = externalMcpOAuthFetch(pending.mcpUrl, local);

  const tokenParams = new URLSearchParams({
    grant_type: "authorization_code",
    code: args.code,
    redirect_uri: pending.redirectUri,
    client_id: pending.clientId,
    code_verifier: pending.codeVerifier
  });
  if (pending.clientSecret) {
    tokenParams.set("client_secret", pending.clientSecret);
  }
  if (pending.sendResource) {
    tokenParams.set("resource", pending.resource);
  }

  let tokenRes: Response;
  try {
    tokenRes = await fetchImpl(pending.tokenUrl, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json"
      },
      body: tokenParams
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const desc = `Could not reach the OAuth token endpoint: ${message}`;
    await recordFailed(desc);
    return {
      ok: false,
      status: 502,
      error: "token_exchange_failed",
      errorDescription: desc
    };
  }

  if (!tokenRes.ok) {
    const text = await tokenRes.text().catch(() => "");
    const desc = `Token exchange failed (HTTP ${tokenRes.status}): ${text.slice(0, 200)}`;
    await recordFailed(desc);
    return {
      ok: false,
      status: 400,
      error: "token_exchange_failed",
      errorDescription: desc
    };
  }

  let rawTokenData: unknown;
  try {
    rawTokenData = await tokenRes.json();
  } catch {
    const desc = "OAuth server returned a non-JSON token response.";
    await recordFailed(desc);
    return {
      ok: false,
      status: 502,
      error: "token_exchange_failed",
      errorDescription: desc
    };
  }

  const parsedToken = mcpOAuthTokenResponseSchema.safeParse(rawTokenData);
  if (!parsedToken.success) {
    const desc = "OAuth server returned an invalid token payload.";
    await recordFailed(desc);
    return {
      ok: false,
      status: 502,
      error: "token_exchange_failed",
      errorDescription: desc
    };
  }

  const nowMs = Date.now();
  const expiresAt = computeOAuthExpiresAt(parsedToken.data.expires_in, nowMs);
  const grantedScopes =
    typeof parsedToken.data.scope === "string" &&
    parsedToken.data.scope.trim().length > 0
      ? parseScopeList(parsedToken.data.scope)
      : [...pending.scopes];

  // F83: Validate the external MCP server config BEFORE persisting any tokens.
  const existingServers = await loadExternalMcpServers(pending.userId);
  const existing = existingServers.find((s) => s.id === pending.serverId);
  const existingHeaders: Record<string, string> = {};
  if (existing?.transport.type === "http") {
    for (const [k, v] of Object.entries(existing.transport.headers)) {
      if (k.toLowerCase() !== "authorization") {
        existingHeaders[k] = v;
      }
    }
  }

  const parsedServerConfig = McpServerConfigSchema.safeParse({
    id: pending.serverId,
    name: existing?.name ?? pending.serverName,
    enabled: true,
    transport: {
      type: "http",
      url: pending.mcpUrl,
      headers: existingHeaders,
      auth: {
        type: "oauth",
        scopes: grantedScopes
      }
    }
  });
  if (!parsedServerConfig.success) {
    const desc =
      parsedServerConfig.error.issues.map((i) => i.message).join("; ") ||
      "Invalid MCP server configuration.";
    await recordFailed(desc);
    return {
      ok: false,
      status: 400,
      error: "invalid_server_config",
      errorDescription: desc
    };
  }
  const serverConfig = parsedServerConfig.data;

  // F66: Extract stable account identity from OIDC id_token or JWT access_token
  // when available so account switches reset spend/background consent.
  const rawIdToken =
    rawTokenData &&
    typeof rawTokenData === "object" &&
    "id_token" in rawTokenData &&
    typeof (rawTokenData as { id_token?: unknown }).id_token === "string"
      ? (rawTokenData as { id_token: string }).id_token
      : null;
  const idTokenAccount = extractAccountFromJwtToken(rawIdToken);
  const accessTokenAccount = extractAccountFromJwtToken(
    parsedToken.data.access_token
  );
  const initialAccountRef =
    idTokenAccount.accountRef ?? accessTokenAccount.accountRef;
  const initialAccountLabel =
    idTokenAccount.accountLabel ?? accessTokenAccount.accountLabel;

  const registrationBlob: StoredMcpClientRegistration = {
    token_url: pending.tokenUrl,
    authorization_url: pending.authorizationUrl,
    send_resource: pending.sendResource,
    registration_mode: pending.registrationMode
  };
  if (pending.revocationUrl) {
    registrationBlob.revocation_url = pending.revocationUrl;
  }
  if (pending.registrationUrl) {
    registrationBlob.registration_url = pending.registrationUrl;
  }
  if (pending.clientSecret) {
    registrationBlob.client_secret = pending.clientSecret;
  }

  const priorConn = await McpConnection.findByUserAndServer(
    pending.userId,
    pending.serverId
  );

  let savedConn = await McpConnection.upsertForUserAndServer({
    user_id: pending.userId,
    server_id: pending.serverId,
    resource: pending.resource,
    issuer: pending.issuer,
    client_id: pending.clientId,
    client_registration: registrationBlob as unknown as Record<string, unknown>,
    granted_scopes: grantedScopes,
    access_token: parsedToken.data.access_token,
    refresh_token: parsedToken.data.refresh_token ?? null,
    token_type: parsedToken.data.token_type,
    expires_at: expiresAt,
    account_ref: initialAccountRef,
    account_label: initialAccountLabel,
    state: "connected"
  });

  try {
    await saveExternalMcpServer(pending.userId, serverConfig);
  } catch (err) {
    // F83: Roll back a newly created connection row if saving server config fails.
    if (!priorConn) {
      await McpConnection.deleteForUserAndServer(
        pending.userId,
        pending.serverId
      ).catch(() => undefined);
    }
    const message = err instanceof Error ? err.message : String(err);
    await recordFailed(message);
    return {
      ok: false,
      status: 400,
      error: "server_config_failed",
      errorDescription: message
    };
  }

  await invalidateExternalMcpPool(pending.userId);
  clearProviderCache();
  clearMcpGenerationCatalogCache();

  // Best-effort tools/list probe and profile account lookup (F66).
  let tools: Array<{ name: string; description?: string }> = [];
  try {
    const probe = await probeExternalMcpServer(pending.userId, serverConfig);
    tools = probe.tools.map((t) =>
      t.description !== undefined
        ? { name: t.name, description: t.description }
        : { name: t.name }
    );
    if (probe.ok) {
      const updatedWithAccount = await resolveAndPersistProfileAccount(
        pending.userId,
        pending.serverId,
        serverConfig,
        savedConn,
        probe.tools.map((t) => t.name)
      );
      if (updatedWithAccount) savedConn = updatedWithAccount;
    }
  } catch {
    // Connection is already persisted; probe errors are non-fatal here.
  }

  const safeConn = savedConn.toSafeObject();
  await OauthPending.recordClientStatus(statusKey, pending.userId, {
    status: "completed",
    server_id: pending.serverId,
    account_label: safeConn.account_label
  }).catch(() => undefined);

  return {
    ok: true,
    connection: safeConn,
    tools
  };
}

async function handleExternalMcpOAuthStart(
  request: Request,
  getUserId: () => string
): Promise<Response> {
  if (request.method !== "POST") return errorResponse(405, "Method not allowed");

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return errorResponse(400, "Invalid JSON body");
  }
  const parsedBody = externalMcpOAuthStartSchema.safeParse(rawBody);
  if (!parsedBody.success) {
    return errorResponse(
      400,
      parsedBody.error.issues.map((i) => i.message).join("; ") ||
        "Invalid request body"
    );
  }

  const userId = getUserId();
  const { server_id: serverId } = parsedBody.data;
  const preset = getMcpOAuthPreset(serverId);
  const existingServers = await loadExternalMcpServers(userId);
  const existing = existingServers.find((s) => s.id === serverId);

  const mcpUrl =
    parsedBody.data.mcp_url ??
    preset?.mcpUrl ??
    (existing?.transport.type === "http" ? existing.transport.url : undefined);
  if (!mcpUrl) {
    return errorResponse(
      400,
      "mcp_url is required when server_id does not match a built-in preset or saved HTTP server."
    );
  }

  const serverName =
    parsedBody.data.name ??
    preset?.displayName ??
    existing?.name ??
    serverId;

  const local = await isLocalMcpAllowedFor(userId);
  const fetchImpl = externalMcpOAuthFetch(mcpUrl, local);

  let meta: Awaited<ReturnType<typeof discoverExternalMcpOAuthMetadata>>;
  try {
    meta = await discoverExternalMcpOAuthMetadata(mcpUrl, fetchImpl, {
      allowLoopbackHttp: local && isLoopbackUrl(mcpUrl)
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return errorResponse(
      502,
      `Could not discover OAuth metadata for ${mcpUrl}: ${message}`
    );
  }

  // Least-privilege scope resolution: never silently request all scopes_supported.
  const presetMatchesUrl = preset !== undefined && preset.mcpUrl === mcpUrl;
  const existingScopes =
    existing?.transport.type === "http" &&
    existing.transport.auth?.type === "oauth" &&
    existing.transport.auth.scopes.length > 0
      ? existing.transport.auth.scopes
      : undefined;
  const challengeScopes = parseScopeList(meta.challengeScope);

  let scopes: string[];
  if (parsedBody.data.scopes !== undefined) {
    scopes = [...new Set(parsedBody.data.scopes)];
  } else if (presetMatchesUrl && preset.scopes.length > 0) {
    scopes = [...preset.scopes];
  } else if (existingScopes) {
    scopes = [...existingScopes];
  } else if (challengeScopes.length > 0) {
    scopes = challengeScopes;
  } else if (meta.scopesSupported.length > 0) {
    return jsonResponse({
      status: "scope_selection_required",
      server_id: serverId,
      resource: meta.resource,
      issuer: meta.issuer,
      scopes_supported: meta.scopesSupported
    });
  } else {
    scopes = [];
  }

  // Redirect & client identity selection (never derived from Host header).
  const publicBase = configuredPublicHttpsBase();
  const desktopCimdUrl =
    process.env["NODETOOL_MCP_CLIENT_METADATA_URL"]?.trim() ||
    DEFAULT_DESKTOP_MCP_CLIENT_METADATA_URL;

  let redirectUri: string;
  let cimdClientId: string;
  let manual: boolean;
  let useLoopbackListener = false;

  if (publicBase && parsedBody.data.manual !== true) {
    redirectUri = `${publicBase}/api/oauth/mcp/callback`;
    cimdClientId = `${publicBase}/api/oauth/mcp/client-metadata.json`;
    manual = false;
  } else if (local && !isAuthEnforced() && parsedBody.data.manual !== true) {
    redirectUri = EXTERNAL_MCP_LOOPBACK_REDIRECT_URI;
    cimdClientId = desktopCimdUrl;
    manual = false;
    useLoopbackListener = true;
  } else {
    redirectUri = EXTERNAL_MCP_LOOPBACK_REDIRECT_URI;
    cimdClientId = desktopCimdUrl;
    manual = true;
  }

  // Client registration order: CIMD first when advertised, else DCR.
  let clientId: string;
  let clientSecret: string | undefined;
  let registrationMode: "cimd" | "dcr";

  if (meta.cimdSupported) {
    clientId = cimdClientId;
    registrationMode = "cimd";
  } else if (meta.registrationUrl) {
    try {
      const regRes = await fetchImpl(meta.registrationUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json"
        },
        body: JSON.stringify({
          client_name: "NodeTool",
          redirect_uris: [redirectUri],
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: "none"
        })
      });
      if (!regRes.ok) {
        const text = await regRes.text().catch(() => "");
        return errorResponse(
          502,
          `OAuth dynamic client registration failed (HTTP ${regRes.status}): ${text.slice(0, 200)}`
        );
      }
      const rawReg: unknown = await regRes.json();
      const parsedReg = mcpOAuthClientRegistrationResponseSchema.safeParse(rawReg);
      if (!parsedReg.success) {
        return errorResponse(
          502,
          "OAuth server returned an invalid client registration payload."
        );
      }
      clientId = parsedReg.data.client_id;
      clientSecret = parsedReg.data.client_secret;
      registrationMode = "dcr";
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return errorResponse(
        502,
        `Could not register OAuth client with ${serverName}: ${message}`
      );
    }
  } else {
    return errorResponse(
      502,
      `${serverName} does not support Client ID Metadata Documents or dynamic client registration.`
    );
  }

  const { codeVerifier, codeChallenge } = generatePkcePair();
  const state = generateState();
  const sendResource = true;

  const pendingState: ExternalMcpPendingState = {
    kind: "external_mcp",
    userId,
    serverId,
    serverName,
    mcpUrl,
    resource: meta.resource,
    issuer: meta.issuer,
    issParamSupported: meta.issParamSupported,
    authorizationUrl: meta.authorizationUrl,
    tokenUrl: meta.tokenUrl,
    clientId,
    registrationMode,
    redirectUri,
    codeVerifier,
    scopes,
    sendResource
  };
  if (meta.revocationUrl) {
    pendingState.revocationUrl = meta.revocationUrl;
  }
  if (meta.registrationUrl) {
    pendingState.registrationUrl = meta.registrationUrl;
  }
  if (clientSecret) {
    pendingState.clientSecret = clientSecret;
  }

  await OauthPending.putClientState(
    `external_mcp:${state}`,
    userId,
    pendingState
  );

  if (useLoopbackListener) {
    await closeActiveExternalMcpCallbackServer();
    const server = new LocalCallbackServer({
      host: "127.0.0.1",
      port: EXTERNAL_MCP_LOOPBACK_PORT,
      path: EXTERNAL_MCP_LOOPBACK_PATH,
      logger
    });
    try {
      await server.listen();
      const abort = new AbortController();
      activeExternalMcpLoopback = { server, abort, state };
      void (async () => {
        let exchangeAttempted = false;
        try {
          await server.waitForCode({
            expectedState: state,
            expectedIssuer: meta.issuer,
            issRequired: meta.issParamSupported,
            timeoutMs: 10 * 60 * 1000,
            signal: abort.signal,
            // F76: Await token exchange + persistence BEFORE rendering the
            // browser success page so failures show an error page instead.
            onAuthorize: async (result) => {
              exchangeAttempted = true;
              const iss =
                "iss" in result && typeof result.iss === "string"
                  ? result.iss
                  : null;
              const outcome = await finishExternalMcpOAuthExchange({
                state: result.state,
                iss,
                error: null,
                errorDescription: null,
                code: result.code,
                expectedUserId: userId
              });
              return outcome.ok
                ? { ok: true }
                : { ok: false, error: outcome.errorDescription };
            }
          });
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          logger.warn("External MCP loopback OAuth did not complete", {
            serverId,
            error: message
          });
          if (!exchangeAttempted && !abort.signal.aborted) {
            await OauthPending.consumeClientState(
              `external_mcp:${state}`,
              userId
            ).catch(() => undefined);
            await OauthPending.recordClientStatus(
              `external_mcp:${state}`,
              userId,
              {
                status: "failed",
                error: message,
                server_id: serverId
              }
            ).catch(() => undefined);
          }
        } finally {
          await server.close().catch(() => undefined);
          if (activeExternalMcpLoopback?.server === server) {
            activeExternalMcpLoopback = null;
          }
        }
      })();
    } catch {
      // If port 1456 is unavailable, fall back to paste-the-address completion.
      manual = true;
    }
  }

  const authUrl = new URL(meta.authorizationUrl);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("client_id", clientId);
  authUrl.searchParams.set("redirect_uri", redirectUri);
  authUrl.searchParams.set("code_challenge", codeChallenge);
  authUrl.searchParams.set("code_challenge_method", "S256");
  authUrl.searchParams.set("state", state);
  if (scopes.length > 0) {
    authUrl.searchParams.set("scope", scopes.join(" "));
  }
  if (sendResource) {
    authUrl.searchParams.set("resource", meta.resource);
  }

  return jsonResponse({
    auth_url: authUrl.toString(),
    state,
    redirect_uri: redirectUri,
    manual,
    server_id: serverId,
    registration_mode: registrationMode,
    scopes
  });
}

async function handleExternalMcpOAuthCallback(
  request: Request
): Promise<Response> {
  if (request.method !== "GET") return errorResponse(405, "Method not allowed");

  const url = new URL(request.url);
  const result = await finishExternalMcpOAuthExchange({
    state: url.searchParams.get("state"),
    iss: url.searchParams.get("iss"),
    error: url.searchParams.get("error"),
    errorDescription: url.searchParams.get("error_description"),
    code: url.searchParams.get("code")
  });

  if (!result.ok) {
    return oauthHtmlResponse({
      title: "OAuth Error",
      success: false,
      error: result.error,
      errorDescription: result.errorDescription
    });
  }

  return oauthHtmlResponse({
    title: "OAuth Success",
    success: true,
    username: result.connection.account_label,
    autoClose: true
  });
}

async function handleExternalMcpOAuthComplete(
  request: Request,
  getUserId: () => string
): Promise<Response> {
  if (request.method !== "POST") return errorResponse(405, "Method not allowed");

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return errorResponse(400, "Invalid JSON body");
  }
  const parsedBody = externalMcpOAuthCompleteSchema.safeParse(rawBody);
  if (!parsedBody.success) {
    return errorResponse(400, "Invalid request body");
  }

  let params: ReturnType<typeof parseExternalMcpCompleteParams>;
  try {
    params = parseExternalMcpCompleteParams(parsedBody.data);
  } catch (err) {
    return errorResponse(
      400,
      err instanceof Error ? err.message : "Invalid callback parameters."
    );
  }

  if (
    params.state &&
    activeExternalMcpLoopback?.state === params.state
  ) {
    await closeActiveExternalMcpCallbackServer();
  }

  const result = await finishExternalMcpOAuthExchange({
    ...params,
    expectedUserId: getUserId()
  });

  if (!result.ok) {
    return errorResponse(result.status, result.errorDescription);
  }

  return jsonResponse({
    success: true,
    server_id: result.connection.server_id,
    connection: result.connection,
    tools: result.tools
  });
}

async function handleExternalMcpOAuthStatus(
  request: Request,
  getUserId: () => string
): Promise<Response> {
  if (request.method !== "GET") return errorResponse(405, "Method not allowed");
  const url = new URL(request.url);
  const state = url.searchParams.get("state")?.trim();
  if (!state) return errorResponse(400, "state query parameter is required");
  const status = await OauthPending.getClientStatus(
    `external_mcp:${state}`,
    getUserId()
  );
  return jsonResponse(status);
}

async function handleExternalMcpOAuthDisconnect(
  request: Request,
  getUserId: () => string
): Promise<Response> {
  if (request.method !== "POST") return errorResponse(405, "Method not allowed");

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return errorResponse(400, "Invalid JSON body");
  }
  const parsedBody = externalMcpOAuthDisconnectSchema.safeParse(rawBody);
  if (!parsedBody.success) {
    return errorResponse(400, "server_id is required");
  }

  const result = await disconnectExternalMcpConnection(
    getUserId(),
    parsedBody.data.server_id
  );
  return jsonResponse(result);
}

async function handleMcpOAuthTools(
  spec: McpOAuthProviderSpec,
  request: Request,
  getUserId: () => string
): Promise<Response> {
  if (request.method !== "GET") return errorResponse(405, "Method not allowed");
  const accessToken = await resolveMcpOAuthAccessToken(getUserId(), spec.id);
  if (!accessToken) {
    return errorResponse(401, `Not signed in to ${spec.displayName}.`);
  }
  try {
    const client = new StreamableHttpMcpClient({
      url: spec.mcpUrl,
      accessToken
    });
    const tools = await client.listTools();
    return jsonResponse({
      provider: spec.id,
      mcp_url: spec.mcpUrl,
      tools
    });
  } catch (err) {
    if (err instanceof McpAuthError) {
      return errorResponse(401, err.message);
    }
    const message = err instanceof Error ? err.message : String(err);
    return errorResponse(
      502,
      `Failed to list ${spec.displayName} MCP tools: ${message}`
    );
  }
}

// ── Simple hash helper (replicates Python's hash() for fallback) ─────

function hashCode(str: string): number {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    hash = ((hash << 5) - hash + ch) | 0;
  }
  return hash;
}

// ── Normalise path ───────────────────────────────────────────────────

function normalizePath(pathname: string): string {
  if (pathname.length > 1 && pathname.endsWith("/")) {
    return pathname.slice(0, -1);
  }
  return pathname;
}

// ── Main Router ──────────────────────────────────────────────────────

/**
 * Handle an OAuth API request.
 *
 * Returns a Response for recognized routes under /api/oauth/,
 * or null if the path is not an OAuth route.
 */
export async function handleOAuthRequest(
  request: Request,
  pathname: string,
  getUserId: () => string
): Promise<Response | null> {
  const normalised = normalizePath(pathname);

  switch (normalised) {
    // HuggingFace
    case "/api/oauth/hf/start":
      return handleHfStart(request, getUserId);
    case "/api/oauth/hf/callback":
      return handleHfCallback(request);
    case "/api/oauth/hf/tokens":
      return handleHfTokens(getUserId);
    case "/api/oauth/hf/refresh":
      return handleHfRefresh(request, getUserId);
    case "/api/oauth/hf/whoami":
      return handleHfWhoami(request, getUserId);

    // GitHub
    case "/api/oauth/github/start":
      return handleGithubStart(request, getUserId);
    case "/api/oauth/github/callback":
      return handleGithubCallback(request);
    case "/api/oauth/github/tokens":
      return handleGithubTokens(getUserId);
    case "/api/oauth/github/user":
      return handleGithubUser(request, getUserId);

    // OpenAI (Codex)
    case "/api/oauth/openai/start":
      return handleOpenAIStart(request, getUserId);
    case "/api/oauth/openai/complete":
      return handleOpenAIComplete(request, getUserId);
    case "/api/oauth/openai/status":
      return handleOpenAIStatus(request, getUserId);
    case "/api/oauth/openai/cancel":
      return handleOpenAICancel(request, getUserId);
    case "/api/oauth/openai/tokens":
      return handleOpenAITokens(getUserId);
    case "/api/oauth/openai/disconnect":
      return handleOpenAIDisconnect(request, getUserId);

    // Claude subscription (Claude Agent SDK credentials)
    case "/api/oauth/claude/start":
      return handleClaudeStart(request, getUserId);
    case "/api/oauth/claude/complete":
      return handleClaudeComplete(request, getUserId);
    case "/api/oauth/claude/tokens":
      return handleClaudeTokens(getUserId);
    case "/api/oauth/claude/disconnect":
      return handleClaudeDisconnect(request, getUserId);

    // Google Workspace (token comes from the Supabase Google login)
    case "/api/oauth/google/session":
      return handleGoogleSession(request, getUserId);
    case "/api/oauth/google/tokens":
      return handleGoogleTokens(getUserId);
    case "/api/oauth/google/disconnect":
      return handleGoogleDisconnect(request, getUserId);

    // Generic External MCP OAuth 2.1 (CIMD + DCR)
    case "/api/oauth/mcp/client-metadata.json":
      return handleExternalMcpClientMetadata(request);
    case "/api/oauth/mcp/start":
      return handleExternalMcpOAuthStart(request, getUserId);
    case "/api/oauth/mcp/callback":
      return handleExternalMcpOAuthCallback(request);
    case "/api/oauth/mcp/complete":
      return handleExternalMcpOAuthComplete(request, getUserId);
    case "/api/oauth/mcp/status":
      return handleExternalMcpOAuthStatus(request, getUserId);
    case "/api/oauth/mcp/disconnect":
      return handleExternalMcpOAuthDisconnect(request, getUserId);

    default: {
      const match = /^\/api\/oauth\/([a-z0-9_-]+)\/(start|callback|status|tokens|disconnect|tools)$/.exec(
        normalised
      );
      if (!match) return null;
      const spec = getMcpOAuthProvider(match[1]);
      if (!spec) return null;
      switch (match[2]) {
        case "start":
          return handleMcpOAuthStart(spec, request, getUserId);
        case "callback":
          return handleMcpOAuthCallback(spec, request);
        case "status":
          return handleMcpOAuthStatus(spec, request, getUserId);
        case "tokens":
          return handleMcpOAuthTokens(spec, request, getUserId);
        case "disconnect":
          return handleMcpOAuthDisconnect(spec, request, getUserId);
        case "tools":
          return handleMcpOAuthTools(spec, request, getUserId);
        default:
          return null;
      }
    }
  }
}
