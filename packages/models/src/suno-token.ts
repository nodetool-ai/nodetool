/**
 * Suno MCP OAuth token resolution.
 *
 * The Suno login flow stores its tokens as an {@link OAuthCredential} under
 * provider `"suno"`. Suno has no fixed client id: each login registers a
 * public client (RFC 7591), and the credential's `account_id` holds that
 * client id, because a refresh must name the client the token was issued to.
 * The `suno` provider reads the access token through
 * `getSecret("SUNO_ACCESS_TOKEN")`. This module returns a currently valid
 * token, refreshing it when it has (nearly) expired and storing the rotated
 * tokens back.
 */

import { SUNO_MCP_URL, SUNO_OAUTH_TOKEN_URL } from "@nodetool-ai/protocol";
import { createLogger } from "@nodetool-ai/config";
import { OAuthCredential } from "./oauth-credential.js";

const log = createLogger("nodetool.models.suno-token");

/** The credential provider name the Suno login writes. */
export const SUNO_CREDENTIAL_PROVIDER = "suno";

/** Treat a token expiring within this window as already expired. */
const EXPIRY_SKEW_MS = 60_000;

/** How long to stop retrying after the token endpoint rejects the refresh. */
const REFRESH_COOLDOWN_MS = 5 * 60_000;

/** One refresh per credential at a time, so a rotated refresh token is spent once. */
const inFlight = new Map<string, Promise<string | null>>();

/** Credential id -> epoch ms before which no refresh is attempted again. */
const cooldownUntil = new Map<string, number>();

function isExpired(expiresAt: string | null): boolean {
  if (!expiresAt) return false;
  const expiryMs = Date.parse(expiresAt);
  if (Number.isNaN(expiryMs)) return false;
  return Date.now() >= expiryMs - EXPIRY_SKEW_MS;
}

interface RefreshResponse {
  access_token?: unknown;
  refresh_token?: unknown;
  token_type?: unknown;
  scope?: unknown;
  expires_in?: unknown;
}

async function refreshCredential(
  credential: OAuthCredential
): Promise<string | null> {
  const refreshToken = await credential.getDecryptedRefreshToken();
  if (!refreshToken) return null;

  const res = await fetch(SUNO_OAUTH_TOKEN_URL, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      accept: "application/json"
    },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: credential.account_id,
      resource: SUNO_MCP_URL
    }).toString()
  });

  if (!res.ok) {
    cooldownUntil.set(credential.id, Date.now() + REFRESH_COOLDOWN_MS);
    log.warn("Suno token refresh failed, sign in to Suno again", {
      status: res.status,
      retryAfterMs: REFRESH_COOLDOWN_MS
    });
    return null;
  }
  cooldownUntil.delete(credential.id);

  const body = (await res.json()) as RefreshResponse;
  const accessToken =
    typeof body.access_token === "string" ? body.access_token : null;
  if (!accessToken) return null;

  const expiresIn =
    typeof body.expires_in === "number" ? body.expires_in : null;
  await credential.updateTokens({
    accessToken,
    refreshToken:
      typeof body.refresh_token === "string" ? body.refresh_token : undefined,
    tokenType:
      typeof body.token_type === "string" ? body.token_type : undefined,
    scope: typeof body.scope === "string" ? body.scope : undefined,
    receivedAt: new Date().toISOString(),
    expiresAt:
      expiresIn != null
        ? new Date(Date.now() + expiresIn * 1000).toISOString()
        : undefined
  });
  return accessToken;
}

function refreshOnce(credential: OAuthCredential): Promise<string | null> {
  const running = inFlight.get(credential.id);
  if (running) return running;
  const pending = refreshCredential(credential).finally(() => {
    inFlight.delete(credential.id);
  });
  inFlight.set(credential.id, pending);
  return pending;
}

/**
 * Resolve a valid Suno access token for a user, or null when the user has not
 * signed in to Suno. Refreshes a (nearly) expired token.
 */
export async function resolveSunoAccessToken(
  userId: string
): Promise<string | null> {
  const credentials = await OAuthCredential.listForUserAndProvider(
    userId,
    SUNO_CREDENTIAL_PROVIDER
  );
  // Ordered by updated_at desc: the freshest login wins.
  const credential = credentials[0];
  if (!credential) return null;

  const cooldown = cooldownUntil.get(credential.id) ?? 0;
  if (isExpired(credential.expires_at) && Date.now() >= cooldown) {
    try {
      const refreshed = await refreshOnce(credential);
      if (refreshed) return refreshed;
      // Fall through: the expired token makes the provider report a 401
      // instead of silently vanishing from the model list.
    } catch (err) {
      log.warn("Suno token refresh threw", { error: String(err) });
    }
  }
  return credential.getDecryptedAccessToken();
}
