/**
 * Helper functions for retrieving secrets at runtime.
 *
 * Resolution order for getSecret():
 * 1. Forced env priority keys -> environment variable. A program path the
 *    host starts (`hostPath: "executable"` in the setting catalog) is read
 *    only from the environment on a shared server, and so is every setting
 *    in a cloud-hidden group on the cloud profile (`isOperatorOnlySetting`).
 * 2. Local cache
 * 3. Database (encrypted Secret model) -- if userId provided
 * 4. Environment variable, unless `mayUseServerCredential` withholds it
 *    (a provider credential on the cloud profile)
 * 5. Default value
 *
 * A value found in steps 1-4 may be a 1Password secret reference
 * (`op://vault/item/field`). It is resolved through 1Password before it is
 * returned (see onepassword.ts). References stored by users resolve only when
 * userReferencesAllowed() permits it.
 *
 * NOTE on encryption compatibility: TS uses AES-256-GCM while Python uses Fernet.
 * Secrets encrypted in Python cannot be decrypted in TS and vice versa.
 * New secrets must be created via the TS endpoints for TS runtime access.
 */

import { createLogger, mayUseServerCredential } from "@nodetool-ai/config";
import {
  getMcpOAuthProviderByReauthKey,
  getMcpOAuthProviderBySecretKey
} from "@nodetool-ai/protocol";
import { isOperatorOnlySetting } from "./host-settings.js";
import { Secret } from "./secret.js";
import { Setting } from "./setting.js";
import { resolveCodexAccessToken } from "./codex-token.js";
import {
  isMcpOAuthReauthRequired,
  resolveMcpOAuthAccessToken
} from "./mcp-oauth-token.js";
import {
  GOOGLE_ACCESS_TOKEN_KEY,
  resolveGoogleAccessToken
} from "./google-token.js";
import {
  clearOnePasswordCache,
  isOnePasswordReference,
  isRefusedUserReference,
  resolveOnePasswordReference
} from "./onepassword.js";

const log = createLogger("nodetool.models.secret-helper");

/** Whose credential `getSecret` handed out for `key`. */
export type CredentialSource = "user" | "server";

export interface ResolvedSecretWithSource {
  readonly value: string;
  readonly source: CredentialSource;
}

/** Cache for resolved secrets: "userId:key" -> { value, source } | null */
const secretCache = new Map<string, ResolvedSecretWithSource | null>();

/** Keys that should always prioritize environment variables */
const FORCE_ENV_PRIORITY = new Set([
  "SUPABASE_URL",
  "SUPABASE_KEY",
  "SUPABASE_SERVICE_ROLE_KEY",
  "SERVER_AUTH_TOKEN"
]);

/** Clear a specific secret from the local cache. */
export function clearSecretCache(userId: string, key: string): void {
  secretCache.delete(`${userId}:${key}`);
}

/** Clear all cached secrets. */
export function clearAllSecretCache(): void {
  secretCache.clear();
  clearOnePasswordCache();
}

/**
 * Turn a raw value into the secret it stands for. Plain values pass through.
 * secretCache holds the reference, not the secret, and the 1Password cache
 * expires, so an item rotated in 1Password is picked up without a restart.
 */
async function materialize(
  value: string,
  userId?: string
): Promise<string | null> {
  if (!isOnePasswordReference(value)) {
    return value;
  }
  return resolveOnePasswordReference(value, userId);
}

interface SecretLookup {
  secret(key: string): Secret | null;
  setting(key: string): Setting | null;
}

/** Resolve several keys with one caller-scoped batch of database reads. */
export async function getSecrets(
  keys: readonly string[],
  userId: string
): Promise<Map<string, string | null>> {
  const uniqueKeys = [...new Set(keys)];
  if (uniqueKeys.length === 0) {
    return new Map();
  }
  const [secretsResult, settingsResult] = await Promise.allSettled([
    Secret.findByKeys(userId, uniqueKeys),
    Setting.listForUser(userId)
  ]);
  const secrets = new Map(secretsResult.status === "fulfilled"
    ? secretsResult.value.map((secret) => [secret.key, secret] as const) : []);
  const settings = new Map(settingsResult.status === "fulfilled"
    ? settingsResult.value.map((setting) => [setting.key, setting] as const) : []);
  const lookup: SecretLookup = {
    secret(key) {
      if (secretsResult.status === "rejected") {
        throw secretsResult.reason;
      }
      return secrets.get(key) ?? null;
    },
    setting(key) {
      if (settingsResult.status === "rejected") {
        throw settingsResult.reason;
      }
      return settings.get(key) ?? null;
    }
  };
  const values = new Map<string, string | null>();
  for (const key of uniqueKeys) {
    values.set(
      key,
      (await resolveSecretWithSource(key, userId, undefined, lookup))?.value ??
        null
    );
  }
  return values;
}

/**
 * Atomically resolve a secret value AND its provenance (`"user"` vs `"server"`)
 * in one lookup so callers never observe a value from one source and a
 * provenance label from a concurrent second lookup.
 */
export async function getSecretWithSource(
  key: string,
  userId?: string
): Promise<ResolvedSecretWithSource | null> {
  return resolveSecretWithSource(key, userId);
}

/** Get a secret value for a user (resolution order documented at file top). */
export async function getSecret(
  key: string,
  userId?: string,
  defaultValue?: string
): Promise<string | null> {
  return (await resolveSecretWithSource(key, userId, defaultValue))?.value ?? null;
}

async function resolveSecretWithSource(
  key: string,
  userId?: string,
  defaultValue?: string,
  lookup?: SecretLookup
): Promise<ResolvedSecretWithSource | null> {
  const resolvedUserId = userId ?? "default";

  // The Codex provider's bearer is not a stored Secret — it lives in the
  // OAuthCredential table and may need a refresh. Resolve it directly.
  if (key === "CODEX_ACCESS_TOKEN") {
    try {
      const value = await resolveCodexAccessToken(resolvedUserId);
      return value !== null ? { value, source: "user" } : null;
    } catch (err) {
      log.error("Codex token resolution failed", {
        userId: resolvedUserId,
        error: String(err)
      });
      return null;
    }
  }

  // The Google Workspace bearer comes from the user's Google login, not from a
  // stored Secret, and may need a refresh. Resolve it directly — never cache,
  // since the value rotates roughly hourly.
  if (key === GOOGLE_ACCESS_TOKEN_KEY) {
    try {
      const value = await resolveGoogleAccessToken(resolvedUserId);
      return value !== null ? { value, source: "user" } : null;
    } catch (err) {
      log.error("Google token resolution failed", {
        userId: resolvedUserId,
        error: String(err)
      });
      return null;
    }
  }

  // Remote MCP OAuth providers store their bearers in OAuthCredential and
  // rotate them on refresh, so resolve directly instead of caching.
  const mcpOAuthProvider = getMcpOAuthProviderBySecretKey(key);
  if (mcpOAuthProvider) {
    try {
      const value = await resolveMcpOAuthAccessToken(
        resolvedUserId,
        mcpOAuthProvider.id
      );
      return value !== null ? { value, source: "user" } : null;
    } catch (err) {
      log.error("MCP OAuth token resolution failed", {
        provider: mcpOAuthProvider.id,
        userId: resolvedUserId,
        error: String(err)
      });
      return null;
    }
  }

  // Synthetic key signaling that a stored MCP OAuth credential is expired and
  // cannot be refreshed, so callers avoid silently falling back to another
  // billing credential (e.g. KREA_API_KEY).
  const mcpOAuthReauthProvider = getMcpOAuthProviderByReauthKey(key);
  if (mcpOAuthReauthProvider) {
    try {
      const required = await isMcpOAuthReauthRequired(
        resolvedUserId,
        mcpOAuthReauthProvider.id
      );
      return required ? { value: "1", source: "user" } : null;
    } catch (err) {
      log.error("MCP OAuth reauth check failed", {
        provider: mcpOAuthReauthProvider.id,
        userId: resolvedUserId,
        error: String(err)
      });
      return null;
    }
  }

  if (FORCE_ENV_PRIORITY.has(key)) {
    const envVal = process.env[key];
    if (envVal !== undefined) {
      const value = await materialize(envVal, userId);
      return value !== null ? { value, source: "server" } : null;
    }
  }

  // A program the host starts is the operator's to name on a shared server,
  // and a host group (a local service address, a folder) is the operator's on
  // the cloud profile. A value a user saved for one is never read.
  if (isOperatorOnlySetting(key)) {
    const envVal = process.env[key];
    if (envVal !== undefined && envVal.length > 0) {
      const value = await materialize(envVal, userId);
      return value !== null ? { value, source: "server" } : null;
    }
    return defaultValue !== undefined
      ? { value: defaultValue, source: "server" }
      : null;
  }

  const cacheKey = `${resolvedUserId}:${key}`;
  if (secretCache.has(cacheKey)) {
    const cached = secretCache.get(cacheKey) ?? null;
    if (cached === null) return null;
    const value = await materialize(cached.value, userId);
    return value !== null ? { value, source: cached.source } : null;
  }

  if (userId) {
    try {
      const secret = lookup ? lookup.secret(key) : await Secret.find(userId, key);
      if (secret) {
        const rawValue = await secret.getDecryptedValue();
        if (rawValue !== null && rawValue !== undefined) {
          if (isRefusedUserReference(key, rawValue)) {
            return null;
          }
          secretCache.set(cacheKey, { value: rawValue, source: "user" });
          const value = await materialize(rawValue, userId);
          return value !== null ? { value, source: "user" } : null;
        }
      }
    } catch (err) {
      log.error("Secret DB lookup/decryption failed", {
        key,
        userId,
        error: String(err)
      });
    }
  }

  // Non-secret settings (provider URLs, context lengths) are saved by the
  // Settings UI to the Setting table, not the Secret table. Read them here so
  // provider construction sees them. settings.update clears the cache entry.
  if (userId) {
    try {
      const setting = lookup ? lookup.setting(key) : await Setting.find(userId, key);
      if (setting && setting.value.length > 0) {
        if (isRefusedUserReference(key, setting.value)) {
          return null;
        }
        secretCache.set(cacheKey, { value: setting.value, source: "user" });
        const value = await materialize(setting.value, userId);
        return value !== null ? { value, source: "user" } : null;
      }
    } catch (err) {
      log.error("Setting DB lookup failed", {
        key,
        userId,
        error: String(err)
      });
    }
  }

  // On the cloud profile a provider credential is never served from the
  // server's environment: it would pay for every user who saved none.
  const envValue = mayUseServerCredential(key) ? process.env[key] : undefined;
  if (envValue !== undefined) {
    secretCache.set(cacheKey, { value: envValue, source: "server" });
    const value = await materialize(envValue, userId);
    return value !== null ? { value, source: "server" } : null;
  }

  if (defaultValue !== undefined) {
    return { value: defaultValue, source: "server" };
  }

  return null;
}

/** Get a required secret value for a user. Throws if not found. */
export async function getSecretRequired(
  key: string,
  userId?: string
): Promise<string> {
  const value = await getSecret(key, userId);
  if (value === null) {
    throw new Error(
      `Required secret '${key}' not found, please set it in the settings menu.`
    );
  }
  return value;
}

/** Check if a secret exists for a user. */
export async function hasSecret(
  key: string,
  userId?: string
): Promise<boolean> {
  const resolvedUserId = userId ?? "default";

  const mcpOAuthProvider = getMcpOAuthProviderBySecretKey(key);
  if (mcpOAuthProvider) {
    try {
      return (
        (await resolveMcpOAuthAccessToken(resolvedUserId, mcpOAuthProvider.id)) !==
        null
      );
    } catch {
      return false;
    }
  }

  const mcpOAuthReauthProvider = getMcpOAuthProviderByReauthKey(key);
  if (mcpOAuthReauthProvider) {
    try {
      return await isMcpOAuthReauthRequired(
        resolvedUserId,
        mcpOAuthReauthProvider.id
      );
    } catch {
      return false;
    }
  }

  if (process.env[key] !== undefined && mayUseServerCredential(key)) {
    return true;
  }
  if (isOperatorOnlySetting(key)) {
    return false;
  }

  const cacheKey = `${resolvedUserId}:${key}`;
  if (secretCache.has(cacheKey)) {
    return secretCache.get(cacheKey) !== null;
  }

  if (userId) {
    try {
      const secret = await Secret.find(userId, key);
      if (secret) {
        const value = await secret.getDecryptedValue();
        // Never cache a refused reference: getSecret() trusts cached values.
        if (isRefusedUserReference(key, value)) {
          return false;
        }
        secretCache.set(cacheKey, { value, source: "user" });
        return true;
      }
    } catch (err) {
      log.error("Secret DB lookup/decryption failed", {
        key,
        userId,
        error: String(err)
      });
    }
  }

  return false;
}

/**
 * Get a secret value synchronously from environment variables only.
 *
 * Does NOT check the database or resolve 1Password references. Use
 * getSecret() for full resolution.
 */
export function getSecretSync(
  key: string,
  defaultValue?: string
): string | null {
  if (FORCE_ENV_PRIORITY.has(key)) {
    const envVal = process.env[key];
    if (envVal !== undefined) {
      return envVal;
    }
  }

  const envValue = process.env[key];
  if (envValue !== undefined) {
    return envValue;
  }

  if (defaultValue !== undefined) {
    return defaultValue;
  }

  return null;
}

/**
 * Whether `getSecret(key, userId)` resolves to a value the user saved
 * themselves or to the server's own (the environment, or nothing at all).
 * Follows the same order as `getSecret`, without decrypting anything.
 */
export async function credentialSource(
  key: string,
  userId: string
): Promise<CredentialSource> {
  // `getSecret` resolves these from the user's own sign-in (ChatGPT for
  // Codex, Google for Workspace) and never from the environment.
  if (key === "CODEX_ACCESS_TOKEN" || key === GOOGLE_ACCESS_TOKEN_KEY) {
    return "user";
  }
  const mcpOAuthProvider = getMcpOAuthProviderBySecretKey(key);
  if (mcpOAuthProvider) {
    // Only attribute to "user" when the user's stored OAuth credential actually
    // resolves to a valid access token (not absent or expired-and-unrefreshable).
    const token = await resolveMcpOAuthAccessToken(
      userId,
      mcpOAuthProvider.id
    );
    return token !== null ? "user" : "server";
  }
  if (FORCE_ENV_PRIORITY.has(key) && process.env[key] !== undefined) {
    return "server";
  }
  if (isOperatorOnlySetting(key)) {
    return "server";
  }
  const secret = await Secret.find(userId, key);
  if (secret) return "user";
  const setting = await Setting.find(userId, key);
  if (setting && setting.value.length > 0) return "user";
  return "server";
}
