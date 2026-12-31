/**
 * Generic OAuth 2.1 access-token resolution and refresh for remote MCP
 * providers declared in `MCP_OAUTH_PROVIDERS` (`@nodetool-ai/protocol`).
 *
 * Each login registers a public OAuth client (RFC 7591) and stores that
 * `client_id` in `OAuthCredential.account_id`. Refresh requests name the same
 * client id (and RFC 8707 `resource` when configured) and persist rotated
 * tokens back to the row.
 */

import { createLogger } from "@nodetool-ai/config";
import {
  MCP_OAUTH_PROVIDERS,
  computeOAuthExpiresAt,
  discoverMcpOAuthEndpoints,
  mcpOAuthTokenResponseSchema,
  resetMcpOAuthDiscoveryCache,
  type McpOAuthProviderId,
  type McpOAuthProviderSpec
} from "@nodetool-ai/protocol";
import { OAuthCredential } from "./oauth-credential.js";

const log = createLogger("nodetool.models.mcp-oauth-token");

/** Proactively refresh a token when it expires within this window. */
const EXPIRY_SKEW_MS = 60_000;

/** Stop retrying refresh for this window after a non-2xx or invalid failure. */
const REFRESH_COOLDOWN_MS = 5 * 60_000;

type RefreshOutcome =
  | { status: "refreshed"; accessToken: string; expiresAt: string | null }
  | { status: "removed" }
  | { status: "failed" };

/** Single-flight refresh per credential version so a rotated refresh token is spent once. */
const inFlight = new Map<string, Promise<RefreshOutcome>>();

/** Credential version key -> epoch ms before which no refresh is attempted again. */
const cooldownUntil = new Map<string, number>();

/** Test helper: clear single-flight, cooldown, and metadata discovery state between test cases. */
export function resetMcpOAuthTokenState(): void {
  inFlight.clear();
  cooldownUntil.clear();
  resetMcpOAuthDiscoveryCache();
}

function credentialCooldownKey(credential: OAuthCredential): string {
  return `${credential.user_id}:${credential.provider}:${credential.account_id}:${credential.created_at}`;
}

function pruneExpiredCooldowns(nowMs: number): void {
  for (const [key, until] of cooldownUntil) {
    if (nowMs >= until) {
      cooldownUntil.delete(key);
    }
  }
}

function recordRefreshCooldown(
  stateKey: string,
  nowMs: number = Date.now()
): void {
  pruneExpiredCooldowns(nowMs);
  cooldownUntil.set(stateKey, nowMs + REFRESH_COOLDOWN_MS);
}

function parseExpiryMs(expiresAt: string | null): number | null {
  if (!expiresAt) return null;
  const expiryMs = Date.parse(expiresAt);
  return Number.isNaN(expiryMs) ? null : expiryMs;
}

/** True when the token has actually passed its expiration time. */
function isActuallyExpired(
  expiresAt: string | null,
  nowMs: number = Date.now()
): boolean {
  const expiryMs = parseExpiryMs(expiresAt);
  if (expiryMs === null) return false;
  return nowMs >= expiryMs;
}

/** True when the token is expired or within the early-refresh skew window. */
function needsRefresh(
  expiresAt: string | null,
  nowMs: number = Date.now()
): boolean {
  const expiryMs = parseExpiryMs(expiresAt);
  if (expiryMs === null) return false;
  return nowMs >= expiryMs - EXPIRY_SKEW_MS;
}

/**
 * Decrypt a credential's access token and re-verify it has not crossed its
 * expiry boundary (and, when `reverifyActive` is set, that the exact same
 * credential row still exists) during async decryption.
 *
 * Returns `null` and records cooldown on the stable sign-in key if expired,
 * undecryptable, or disconnected during decryption.
 */
async function decryptIfUnexpired(
  credential: OAuthCredential,
  opts?: { reverifyActive?: boolean }
): Promise<string | null> {
  const reverifyActive = opts?.reverifyActive ?? true;
  if (isActuallyExpired(credential.expires_at)) {
    recordRefreshCooldown(credentialCooldownKey(credential));
    return null;
  }
  let token: string;
  try {
    token = await credential.getDecryptedAccessToken();
  } catch {
    recordRefreshCooldown(credentialCooldownKey(credential));
    return null;
  }
  if (!token) {
    recordRefreshCooldown(credentialCooldownKey(credential));
    return null;
  }
  if (reverifyActive) {
    const [latest] = await OAuthCredential.listForUserAndProvider(
      credential.user_id,
      credential.provider
    );
    if (
      !latest ||
      latest.id !== credential.id ||
      latest.account_id !== credential.account_id ||
      latest.created_at !== credential.created_at ||
      latest.updated_at !== credential.updated_at
    ) {
      return null;
    }
  }
  if (isActuallyExpired(credential.expires_at)) {
    recordRefreshCooldown(credentialCooldownKey(credential));
    return null;
  }
  return token;
}

async function refreshCredential(
  credential: OAuthCredential,
  spec: McpOAuthProviderSpec,
  cooldownKey: string
): Promise<RefreshOutcome> {
  const refreshToken = await credential.getDecryptedRefreshToken();
  if (!refreshToken) return { status: "failed" };

  const expectedUpdatedAt = credential.updated_at;
  const endpoints = await discoverMcpOAuthEndpoints(spec, (url, init) =>
    fetch(url, init)
  );

  const params = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: refreshToken,
    client_id: credential.account_id
  });
  if (spec.sendResource) {
    params.set("resource", spec.mcpUrl);
  }

  const res = await fetch(endpoints.tokenUrl, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      accept: "application/json"
    },
    body: params.toString()
  });

  if (!res.ok) {
    recordRefreshCooldown(cooldownKey);
    log.warn("MCP OAuth token refresh failed, sign in again", {
      provider: spec.id,
      status: res.status,
      retryAfterMs: REFRESH_COOLDOWN_MS
    });
    return { status: "failed" };
  }

  let rawJson: unknown;
  try {
    rawJson = await res.json();
  } catch {
    recordRefreshCooldown(cooldownKey);
    log.warn("MCP OAuth token refresh returned invalid JSON", {
      provider: spec.id,
      retryAfterMs: REFRESH_COOLDOWN_MS
    });
    return { status: "failed" };
  }

  const parsed = mcpOAuthTokenResponseSchema.safeParse(rawJson);
  if (!parsed.success) {
    recordRefreshCooldown(cooldownKey);
    log.warn("MCP OAuth token refresh returned invalid payload", {
      provider: spec.id,
      issues: parsed.error.issues.map((issue) => issue.message),
      retryAfterMs: REFRESH_COOLDOWN_MS
    });
    return { status: "failed" };
  }

  const nowMs = Date.now();
  const expiresAt = computeOAuthExpiresAt(parsed.data.expires_in, nowMs);
  const scope =
    typeof parsed.data.scope === "string" && parsed.data.scope.length > 0
      ? parsed.data.scope
      : undefined;

  const updated = await credential.updateTokensIfUnchanged({
    expectedUpdatedAt,
    accessToken: parsed.data.access_token,
    refreshToken: parsed.data.refresh_token ?? undefined,
    tokenType: parsed.data.token_type,
    scope,
    receivedAt: new Date(nowMs).toISOString(),
    // Explicitly pass `null` when `expires_in` was omitted so a stale expired
    // timestamp is cleared rather than preserved.
    expiresAt
  });

  if (!updated) {
    // The credential was deleted (disconnected) or replaced while the refresh
    // was in flight. Never resurrect a deleted row or return stale tokens.
    const remaining = await OAuthCredential.listForUserAndProvider(
      credential.user_id,
      spec.credentialProvider
    );
    const current = remaining[0];
    if (!current) {
      cooldownUntil.delete(cooldownKey);
      return { status: "removed" };
    }
    const replacementToken = await decryptIfUnexpired(current, {
      reverifyActive: true
    });
    if (replacementToken !== null) {
      cooldownUntil.delete(cooldownKey);
      return {
        status: "refreshed",
        accessToken: replacementToken,
        expiresAt: current.expires_at
      };
    }
    return { status: "failed" };
  }

  // Re-check expiry AFTER persistence completes: if persistence outlived a
  // short `expires_in`, record cooldown under the stable sign-in key and never
  // return an already-expired bearer.
  if (isActuallyExpired(expiresAt)) {
    recordRefreshCooldown(cooldownKey);
    return { status: "failed" };
  }

  cooldownUntil.delete(cooldownKey);
  return {
    status: "refreshed",
    accessToken: parsed.data.access_token,
    expiresAt
  };
}

function refreshOnce(
  credential: OAuthCredential,
  spec: McpOAuthProviderSpec,
  cooldownKey: string
): Promise<RefreshOutcome> {
  const running = inFlight.get(cooldownKey);
  if (running) return running;
  const pending = refreshCredential(credential, spec, cooldownKey).finally(
    () => {
      inFlight.delete(cooldownKey);
    }
  );
  inFlight.set(cooldownKey, pending);
  return pending;
}

/**
 * Resolve a valid OAuth access token for a user's MCP provider sign-in, or
 * `null` when the user has not connected that provider or the stored token is
 * expired and cannot be refreshed. Proactively refreshes within the skew window
 * when a refresh token is available.
 */
export async function resolveMcpOAuthAccessToken(
  userId: string,
  providerId: McpOAuthProviderId
): Promise<string | null> {
  const spec = MCP_OAUTH_PROVIDERS[providerId];
  const credentials = await OAuthCredential.listForUserAndProvider(
    userId,
    spec.credentialProvider
  );
  // Ordered by updated_at desc: the freshest login wins.
  const credential = credentials[0];
  if (!credential) return null;

  const cooldownKey = credentialCooldownKey(credential);
  const nowMs = Date.now();
  const cooldown = cooldownUntil.get(cooldownKey) ?? 0;

  let refreshAttempted = false;
  if (needsRefresh(credential.expires_at, nowMs) && nowMs >= cooldown) {
    refreshAttempted = true;
    try {
      const outcome = await refreshOnce(credential, spec, cooldownKey);
      if (outcome.status === "refreshed") {
        if (!isActuallyExpired(outcome.expiresAt)) {
          return outcome.accessToken;
        }
        recordRefreshCooldown(cooldownKey);
        return null;
      }
      if (outcome.status === "removed") return null;
    } catch (err) {
      recordRefreshCooldown(cooldownKey);
      log.warn("MCP OAuth token refresh threw", {
        provider: spec.id,
        error: String(err)
      });
    }
  }

  // If we awaited an unsuccessful refresh, re-verify the credential in the
  // database before falling back to the stored bearer within the 60s skew
  // window: the account may have been disconnected or replaced in flight.
  if (refreshAttempted) {
    const [current] = await OAuthCredential.listForUserAndProvider(
      userId,
      spec.credentialProvider
    );
    if (!current) {
      return null;
    }
    if (
      current.id !== credential.id ||
      current.account_id !== credential.account_id ||
      current.updated_at !== credential.updated_at
    ) {
      return decryptIfUnexpired(current, { reverifyActive: true });
    }
  }

  // Never return a token that is already past its expiry timestamp (including
  // if async decryption crosses the expiry boundary, or if the credential was
  // disconnected while async decryption was in flight — on EVERY path,
  // including refresh cooldown and ordinary unexpired reads).
  return decryptIfUnexpired(credential, { reverifyActive: true });
}

/**
 * Read-only check for whether the user has a stored MCP OAuth credential for
 * `providerId` that requires re-authentication (either unreadable/undecryptable
 * under the current master key, or expired with no usable refresh token /
 * latest refresh failed in cooldown).
 *
 * Never triggers a network refresh so checking the reauth barrier cannot cause
 * a second refresh or race with credential selection.
 */
export async function isMcpOAuthReauthRequired(
  userId: string,
  providerId: McpOAuthProviderId
): Promise<boolean> {
  const spec = MCP_OAUTH_PROVIDERS[providerId];
  const [credential] = await OAuthCredential.listForUserAndProvider(
    userId,
    spec.credentialProvider
  );
  if (!credential) return false;

  // Verify the stored access token is readable (e.g. not encrypted under a
  // rotated/foreign master key). Pure local crypto, zero network calls.
  try {
    const accessToken = await credential.getDecryptedAccessToken();
    if (!accessToken) return true;
  } catch {
    return true;
  }

  const nowMs = Date.now();
  if (!isActuallyExpired(credential.expires_at, nowMs)) return false;

  if (!credential.encrypted_refresh_token) return true;
  try {
    const refreshToken = await credential.getDecryptedRefreshToken();
    if (!refreshToken) return true;
  } catch {
    return true;
  }
  const cooldown = cooldownUntil.get(credentialCooldownKey(credential)) ?? 0;
  return nowMs < cooldown;
}
