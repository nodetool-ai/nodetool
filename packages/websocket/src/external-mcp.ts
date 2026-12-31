/**
 * User-configured external MCP servers: persistence and the per-user client
 * pool that serves their tools to a chat turn.
 *
 * The server list is one JSON row in the plaintext `Setting` table, and it
 * holds no credential: on save, every literal header or env value that is
 * not already a `${SECRET_NAME}` reference is moved into an encrypted
 * `Secret` row named `MCP_<SERVER>_<KEY>` and the reference stored in its
 * place. References resolve at connect time from the user's own secrets and
 * nowhere else — never from the process environment, which holds the
 * server's infrastructure keys.
 *
 * Connections are process-global per user: the belt of every turn shares
 * them, `sync` reconciles them after a save, and a server that stops
 * answering is dropped and retried on the next turn.
 *
 * A chat turn reads the list, the secrets and the admin role through its
 * store port. Every other caller reads the server's tables.
 */

import { createLogger, isAuthEnforced } from "@nodetool-ai/config";
import {
  McpConnection,
  Secret,
  Setting,
  clearSecretCache,
  type McpConnectionState
} from "@nodetool-ai/models";
import {
  McpClientPool,
  getExternalMcpTools,
  type McpClientPoolOptions,
  type McpRemoteTool,
  type Tool
} from "@nodetool-ai/agents";
import {
  assertSafePublicHttpsUrl,
  checkProfileSchemaDrift,
  clearMcpGenerationCatalogCache,
  clearProviderCache,
  ELEVENLABS_SERVICE_PROFILE,
  KLING_SERVICE_PROFILE,
  matchServerForProfile,
  safeFetch,
  setExternalMcpResolver,
  type ExternalMcpAccess,
  type ExternalMcpCallResult,
  type ExternalMcpServerInfo,
  type McpProfileApi,
  type McpServiceProfile,
  type ProcessingContextModelInterfaces
} from "@nodetool-ai/runtime";
import {
  CLOUD_PROFILE_ENV,
  NODE_ENV_VAR,
  McpServerConfigListSchema,
  McpServerConfigSchema,
  computeOAuthExpiresAt,
  discoverExternalMcpOAuthMetadata,
  isCloudProfileActive,
  isPureSecretReferences,
  mcpCredentialSecretName,
  mcpOAuthTokenResponseSchema,
  secretReferencesIn,
  type McpServerConfig
} from "@nodetool-ai/protocol";
import { serverModelInterfaces } from "./session/model-interfaces.js";

const log = createLogger("nodetool.websocket.external-mcp");

/** The `Setting` key the server list lives under. */
export const EXTERNAL_MCP_SETTING_KEY = "EXTERNAL_MCP_SERVERS";

/**
 * The store methods of the external MCP servers. A store without
 * `getSetting` lists no server, one without `getStoredSecret` resolves no
 * reference, and one without `isAdmin` that is not local has no admin.
 */
export type ExternalMcpStore = Pick<
  ProcessingContextModelInterfaces,
  "isLocal" | "isAdmin" | "getSetting" | "getStoredSecret"
>;

/** A secret reader of one user. */
type SecretReader = (name: string) => Promise<string | null>;

/**
 * A user's pool, whether it was made without the SSRF guard, and the reader
 * its references resolve through. The reader is the one of the last caller:
 * one process serves one store.
 */
interface PoolEntry {
  pool: McpClientPool;
  local: boolean;
  readSecret: SecretReader;
}

const pools = new Map<string, PoolEntry>();

/** Per-user write serialization: save and delete are read-modify-write. */
const writeQueues = new Map<string, Promise<unknown>>();

function serializedFor<T>(userId: string, fn: () => Promise<T>): Promise<T> {
  const prior = writeQueues.get(userId) ?? Promise.resolve();
  const next = prior.then(fn, fn);
  writeQueues.set(
    userId,
    next.catch(() => undefined)
  );
  return next;
}

/**
 * Whether this deployment spawns stdio servers and reaches private hosts. A
 * stdio server is a command run on the machine the server owns, so it is
 * offered only where that machine belongs to its user — the desktop app, a
 * local server, a single-user self-hosted install. The cloud profile and a
 * Supabase-auth deployment keep HTTP servers only, and only public https ones.
 */
export function isLocalMcpProfile(): boolean {
  if (isCloudProfileActive(process.env[CLOUD_PROFILE_ENV], process.env[NODE_ENV_VAR])) {
    return false;
  }
  // With Supabase auth the machine is shared by every account that can sign
  // up, and a stdio server would run a command for any of them. The operator
  // can opt in when every account is trusted with a shell on the host.
  if (isAuthEnforced()) {
    return process.env["NODETOOL_ALLOW_STDIO_MCP"]?.trim() === "1";
  }
  return true;
}

/**
 * Whether this user may spawn stdio servers and reach private hosts.
 *
 * A Local-mode server is single-user only until someone runs
 * `nodetool deploy users-add`: each API user then has their own id and a
 * bearer token, and a `user`-role account must not get a shell on the host.
 * So in Local mode the deployment-level answer above applies to admins only
 * (user "1", `ADMIN_USER_IDS`, or an API user with the admin role). Under
 * Supabase auth the operator's `NODETOOL_ALLOW_STDIO_MCP=1` already says
 * every account is trusted with a shell.
 */
export async function isLocalMcpAllowedFor(
  userId: string,
  store: ExternalMcpStore = serverModelInterfaces()
): Promise<boolean> {
  if (!isLocalMcpProfile()) return false;
  if (isAuthEnforced()) return true;
  // The owner of a local store is its admin.
  if (store.isLocal) return true;
  return (await store.isAdmin?.({ userId })) ?? false;
}

export const STDIO_MCP_DISABLED_ERROR =
  "Stdio MCP servers run a command on the server machine, so they are not " +
  "available on this deployment. Use an HTTP server instead.";

/**
 * A reader over the user's stored secrets only. An undecryptable secret
 * reads as unset: the server sees an empty header, which the user fixes by
 * entering it again.
 */
function userSecretReader(userId: string, store: ExternalMcpStore): SecretReader {
  return async (name) => (await store.getStoredSecret?.({ userId, key: name })) ?? null;
}

/** `safeFetch` in the shape the MCP transports take. */
const guardedFetch: typeof fetch = (input, init) => {
  const url = input instanceof Request ? input.url : String(input);
  return safeFetch(url, init);
};

export function isLoopbackUrl(rawUrl: string): boolean {
  try {
    const { hostname } = new URL(rawUrl);
    const lower = hostname.toLowerCase();
    return (
      lower === "localhost" ||
      lower === "::1" ||
      lower === "[::1]" ||
      /^127(?:\.\d{1,3}){3}$/.test(lower)
    );
  } catch {
    return false;
  }
}

/**
 * Fetch wrapper for external MCP OAuth metadata, registration, token, and
 * revocation calls. Routes all requests through `safeFetch`, except when a
 * local admin connects to a loopback MCP URL and the target URL is itself
 * loopback (for local development or test servers).
 */
export function externalMcpOAuthFetch(
  mcpUrl: string,
  local: boolean
): typeof fetch {
  const allowLoopback = local && isLoopbackUrl(mcpUrl);
  return (input, init) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    if (allowLoopback && isLoopbackUrl(url)) {
      return globalThis.fetch(input, init);
    }
    return safeFetch(url, init);
  };
}

export interface StoredMcpClientRegistration {
  token_url?: string;
  revocation_url?: string;
  authorization_url?: string;
  registration_url?: string;
  client_secret?: string;
  send_resource?: boolean;
  registration_mode?: "cimd" | "dcr";
}

function parseStoredClientRegistration(
  raw: Record<string, unknown> | null
): StoredMcpClientRegistration {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return raw as StoredMcpClientRegistration;
}

const MCP_OAUTH_EARLY_REFRESH_SKEW_MS = 60_000;

function isTimestampExpired(expiresAt: string | null, skewMs = 0): boolean {
  if (!expiresAt) return false;
  const expiryMs = Date.parse(expiresAt);
  if (Number.isNaN(expiryMs)) return false;
  return Date.now() >= expiryMs - skewMs;
}

type PoolTokenSource = NonNullable<McpClientPoolOptions["tokenSource"]>;
type PoolExpectedConnection = Parameters<PoolTokenSource["getAccessToken"]>[1];

/**
 * F61 & F87: Enforce at the OAuth transport boundary that the persisted
 * connection row still matches the approved connection identity, sign-in
 * timestamp (`created_at` -> `signInAt`), account, and generation consent
 * before issuing a bearer token. Routine token refreshes bump `row_version`
 * without changing `created_at` (`signInAt`), so in-flight jobs survive
 * refresh while replacement sign-ins (which advance `created_at`) are rejected.
 */
function assertExpectedConnection(
  conn: McpConnection | null,
  serverId: string,
  expected: PoolExpectedConnection
): void {
  if (!expected) return;
  if (!conn || conn.state !== "connected") {
    throw new Error(
      `MCP server "${serverId}" connection changed or disconnected before dispatch.`
    );
  }
  if (
    expected.connectionId !== undefined &&
    conn.id !== expected.connectionId
  ) {
    throw new Error(
      `MCP server "${serverId}" connection was replaced before dispatch.`
    );
  }
  if (
    expected.signInAt !== undefined &&
    conn.created_at !== expected.signInAt
  ) {
    throw new Error(
      `MCP server "${serverId}" sign-in was replaced before dispatch.`
    );
  }
  if (
    expected.accountRef !== undefined &&
    conn.account_ref !== expected.accountRef
  ) {
    throw new Error(
      `MCP server "${serverId}" signed-in account changed before dispatch.`
    );
  }
  if (
    expected.requireGenerationEnabled !== false &&
    conn.generation_enabled !== true
  ) {
    throw new Error(
      `MCP server "${serverId}" no longer has generation enabled.`
    );
  }
}

/**
 * Create a DB-backed OAuth token source for a user's `McpClientPool`.
 * Uses `McpConnection.refreshWithLease` so concurrent replicas perform at most
 * one refresh for a rotating refresh token.
 */
export function createMcpConnectionTokenSource(
  userId: string,
  local: boolean
): PoolTokenSource {
  const refreshConnection = async (
    serverId: string,
    failedAccessToken?: string,
    expectedConnection?: PoolExpectedConnection,
    observedRowVersion?: number
  ): Promise<string | null> => {
    const conn = await McpConnection.findByUserAndServer(userId, serverId);
    if (expectedConnection) {
      assertExpectedConnection(conn, serverId, expectedConnection);
    }
    if (!conn || conn.state === "revoked") return null;

    // Fast path: if another replica already rotated the token before this 401
    // retry arrived, return the fresh token without issuing another refresh,
    // re-verifying id + row_version after async decryption (F67).
    if (
      failedAccessToken &&
      conn.state === "connected" &&
      !isTimestampExpired(conn.expires_at, MCP_OAUTH_EARLY_REFRESH_SKEW_MS)
    ) {
      try {
        const currentToken = await conn.getDecryptedAccessToken();
        if (currentToken && currentToken !== failedAccessToken) {
          const afterDecrypt = await McpConnection.findByUserAndServer(
            userId,
            serverId
          );
          if (expectedConnection) {
            assertExpectedConnection(afterDecrypt, serverId, expectedConnection);
          }
          if (
            afterDecrypt &&
            afterDecrypt.id === conn.id &&
            afterDecrypt.row_version === conn.row_version &&
            afterDecrypt.state === "connected" &&
            !isTimestampExpired(afterDecrypt.expires_at, 0)
          ) {
            return currentToken;
          }
        }
      } catch (err) {
        if (expectedConnection) throw err;
        // Fall through to leased refresh.
      }
    }

    // F68: Preserve the originally observed row_version (from before any
    // re-read) so `refreshWithLease` reuses a peer-completed refresh (v1 -> v2)
    // without acquiring a second lease or issuing a duplicate refresh call.
    const expectedRowVersion = observedRowVersion ?? conn.row_version;

    const outcome = await McpConnection.refreshWithLease({
      userId,
      serverId,
      expectedRowVersion,
      skewMs: MCP_OAUTH_EARLY_REFRESH_SKEW_MS,
      performRefresh: async (current) => {
        const currentRefreshToken = await current.getDecryptedRefreshToken();
        if (!currentRefreshToken) {
          return { status: "invalid_grant" };
        }

        const reg = parseStoredClientRegistration(
          await current.getDecryptedClientRegistration()
        );
        const fetchImpl = externalMcpOAuthFetch(current.resource, local);
        let tokenUrl = reg.token_url;

        // F77: Always check discovery metadata for issuer changes when
        // available, even when `tokenUrl` was previously stored.
        try {
          const meta = await discoverExternalMcpOAuthMetadata(
            current.resource,
            fetchImpl,
            { allowLoopbackHttp: local && isLoopbackUrl(current.resource) }
          );
          if (meta.issuer !== current.issuer) {
            return { status: "invalid_grant" };
          }
          tokenUrl = meta.tokenUrl;
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          if (/issuer mismatch/i.test(message)) {
            return { status: "invalid_grant" };
          }
          if (!tokenUrl) {
            return { status: "transient_error" };
          }
        }

        if (!tokenUrl) {
          return { status: "transient_error" };
        }

        const params = new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: currentRefreshToken,
          client_id: current.client_id
        });
        if (reg.client_secret) {
          params.set("client_secret", reg.client_secret);
        }
        if (reg.send_resource !== false) {
          params.set("resource", current.resource);
        }

        const res = await fetchImpl(tokenUrl, {
          method: "POST",
          headers: {
            "content-type": "application/x-www-form-urlencoded",
            accept: "application/json"
          },
          body: params
        });

        if (!res.ok) {
          const bodyText = await res.text().catch(() => "");
          let oauthError: string | undefined;
          try {
            const parsedErr: unknown = JSON.parse(bodyText);
            if (
              parsedErr &&
              typeof parsedErr === "object" &&
              "error" in parsedErr &&
              typeof (parsedErr as { error?: unknown }).error === "string"
            ) {
              oauthError = (parsedErr as { error: string }).error;
            }
          } catch {
            // Non-JSON error response.
          }
          if (
            (res.status === 400 || res.status === 401) &&
            (oauthError === "invalid_grant" ||
              oauthError === "invalid_client" ||
              oauthError === "unauthorized_client")
          ) {
            return { status: "invalid_grant" };
          }
          return { status: "transient_error" };
        }

        const rawJson: unknown = await res.json();
        const parsed = mcpOAuthTokenResponseSchema.safeParse(rawJson);
        if (!parsed.success) {
          return { status: "transient_error" };
        }

        return {
          status: "ok",
          tokens: {
            accessToken: parsed.data.access_token,
            refreshToken: parsed.data.refresh_token ?? currentRefreshToken,
            tokenType: parsed.data.token_type,
            scope: parsed.data.scope ?? null,
            expiresAt: computeOAuthExpiresAt(parsed.data.expires_in, Date.now())
          }
        };
      }
    });

    if (outcome.accessToken) {
      if (expectedConnection) {
        assertExpectedConnection(
          outcome.connection,
          serverId,
          expectedConnection
        );
      }
      return outcome.accessToken;
    }

    if (outcome.state === "reconnect_required") {
      clearProviderCache();
      clearMcpGenerationCatalogCache();
    }
    return null;
  };

  const refreshToken: PoolTokenSource["refreshToken"] = (
    serverId,
    failedAccessToken,
    expectedConnection
  ) => refreshConnection(serverId, failedAccessToken, expectedConnection);

  return {
    async getAccessToken(serverId, expectedConnection) {
      // Bounded retry loop so if `row_version` advances during async
      // decryption (F67), resolution restarts against the newer row instead of
      // returning a superseded bearer token.
      for (let attempt = 0; attempt < 3; attempt++) {
        const conn = await McpConnection.findByUserAndServer(userId, serverId);
        if (expectedConnection) {
          assertExpectedConnection(conn, serverId, expectedConnection);
        }
        if (!conn || conn.state !== "connected") return null;

        const inSkew = isTimestampExpired(
          conn.expires_at,
          MCP_OAUTH_EARLY_REFRESH_SKEW_MS
        );
        const actuallyExpired = isTimestampExpired(conn.expires_at, 0);

        // F69: If no refresh_token is stored and the token is merely inside the
        // 60s early-refresh skew window (not actually expired), keep returning
        // the still-valid bearer without triggering a refresh that would flip
        // `state` to `reconnect_required`.
        if (!inSkew || (!conn.encrypted_refresh_token && !actuallyExpired)) {
          let token: string | null;
          try {
            token = await conn.getDecryptedAccessToken();
          } catch {
            await McpConnection.markReconnectRequired(
              userId,
              serverId,
              conn.row_version
            );
            clearProviderCache();
            clearMcpGenerationCatalogCache();
            return null;
          }
          if (!token) {
            await McpConnection.markReconnectRequired(
              userId,
              serverId,
              conn.row_version
            );
            clearProviderCache();
            clearMcpGenerationCatalogCache();
            return null;
          }
          // F67 & F61: Re-verify row identity, row_version, and expected
          // connection binding after async decryption.
          const latest = await McpConnection.findByUserAndServer(
            userId,
            serverId
          );
          if (expectedConnection) {
            assertExpectedConnection(latest, serverId, expectedConnection);
          }
          if (
            !latest ||
            latest.id !== conn.id ||
            latest.state !== "connected" ||
            isTimestampExpired(latest.expires_at, 0)
          ) {
            return null;
          }
          if (latest.row_version !== conn.row_version) {
            continue;
          }
          return token;
        }

        // Token is actually expired and has no refresh token -> mark reconnect_required.
        if (!conn.encrypted_refresh_token && actuallyExpired) {
          await McpConnection.markReconnectRequired(
            userId,
            serverId,
            conn.row_version
          );
          clearProviderCache();
          clearMcpGenerationCatalogCache();
          return null;
        }

        // F68: Pass the originally observed row_version into refreshConnection
        // so a peer refresh completed between our initial read and lease claim
        // is reused without issuing a duplicate refresh.
        const refreshed = await refreshConnection(
          serverId,
          undefined,
          expectedConnection,
          conn.row_version
        );
        if (refreshed) return refreshed;

        // Early-refresh skew fallback: if the token is not actually expired yet,
        // re-verify the connection still exists and matches row_version both
        // before and after async decryption.
        if (!isTimestampExpired(conn.expires_at, 0)) {
          const latest = await McpConnection.findByUserAndServer(
            userId,
            serverId
          );
          if (expectedConnection) {
            assertExpectedConnection(latest, serverId, expectedConnection);
          }
          if (
            !latest ||
            latest.id !== conn.id ||
            latest.state !== "connected" ||
            isTimestampExpired(latest.expires_at, 0)
          ) {
            return null;
          }
          if (latest.row_version !== conn.row_version) {
            continue;
          }
          let token: string | null;
          try {
            token = await latest.getDecryptedAccessToken();
          } catch {
            return null;
          }
          const afterDecrypt = await McpConnection.findByUserAndServer(
            userId,
            serverId
          );
          if (expectedConnection) {
            assertExpectedConnection(
              afterDecrypt,
              serverId,
              expectedConnection
            );
          }
          if (
            !token ||
            !afterDecrypt ||
            afterDecrypt.id !== latest.id ||
            afterDecrypt.state !== "connected" ||
            isTimestampExpired(afterDecrypt.expires_at, 0)
          ) {
            return null;
          }
          if (afterDecrypt.row_version !== latest.row_version) {
            continue;
          }
          return token;
        }
        return null;
      }
      return null;
    },

    refreshToken,

    async markInsufficientScope(serverId) {
      await McpConnection.markReconnectRequired(userId, serverId);
      clearProviderCache();
      clearMcpGenerationCatalogCache();
    }
  };
}

/**
 * A probe has someone watching it, so it waits less than a chat turn does for
 * a server that accepts the socket and then says nothing.
 */
const PROBE_CONNECT_TIMEOUT_MS = 15_000;

function newPool(
  userId: string,
  local: boolean,
  readSecret: SecretReader,
  extra: McpClientPoolOptions = {}
): McpClientPool {
  const options: McpClientPoolOptions = {
    tokenSource: createMcpConnectionTokenSource(userId, local),
    ...extra,
    getSecret: readSecret
  };
  // The cloud profile and non-admin users fetch through the SSRF guard, which
  // re-checks every redirect hop. A local admin may reach loopback servers.
  if (!local) options.fetch = guardedFetch;
  return new McpClientPool(options);
}

async function poolFor(
  userId: string,
  store: ExternalMcpStore = serverModelInterfaces()
): Promise<McpClientPool> {
  const local = await isLocalMcpAllowedFor(userId, store);
  const readSecret = userSecretReader(userId, store);
  const existing = pools.get(userId);
  if (existing !== undefined && existing.local === local) {
    existing.readSecret = readSecret;
    return existing.pool;
  }
  // The user's role changed since the pool was made, and its fetch guard was
  // fixed then. Start over with the guard the role now calls for.
  // No await between the lookup and the set, so two turns never both build one.
  if (existing !== undefined) void existing.pool.close().catch(() => undefined);
  const entry: PoolEntry = {
    pool: newPool(userId, local, (name) => entry.readSecret(name)),
    local,
    readSecret
  };
  pools.set(userId, entry);
  return entry.pool;
}

/** Drop a user's pooled connections so fresh credentials take effect immediately. */
export async function invalidateExternalMcpPool(userId: string): Promise<void> {
  const existing = pools.get(userId);
  if (existing !== undefined) {
    pools.delete(userId);
    await existing.pool.close().catch(() => undefined);
  }
}

/** Refuse what this user cannot connect to on this deployment. */
function assertConnectable(config: McpServerConfig, local: boolean): void {
  if (local) return;
  if (config.transport.type === "stdio") {
    throw new Error(STDIO_MCP_DISABLED_ERROR);
  }
  assertSafePublicHttpsUrl(config.transport.url);
}

/** The servers this user can actually connect to. */
function connectable(
  servers: McpServerConfig[],
  local: boolean
): McpServerConfig[] {
  return servers.filter((s) => {
    try {
      assertConnectable(s, local);
      return true;
    } catch {
      return false;
    }
  });
}

/** The user's configured servers, invalid rows dropped. */
export async function loadExternalMcpServers(
  userId: string,
  store: ExternalMcpStore = serverModelInterfaces()
): Promise<McpServerConfig[]> {
  const value = await store.getSetting?.({ userId, key: EXTERNAL_MCP_SETTING_KEY });
  if (!value) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(value);
  } catch {
    return [];
  }
  const parsed = McpServerConfigListSchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  log.warn("Ignoring malformed external MCP server list", {
    userId,
    issues: parsed.error.issues.length
  });
  return [];
}

async function writeServers(
  userId: string,
  servers: McpServerConfig[]
): Promise<void> {
  await Setting.upsert({
    userId,
    key: EXTERNAL_MCP_SETTING_KEY,
    value: JSON.stringify(servers),
    description: "External MCP servers whose tools join the agent toolbelt"
  });
  const local = await isLocalMcpAllowedFor(userId);
  await (await poolFor(userId)).sync(connectable(servers, local));
}

/**
 * Move every literal header/env value into an encrypted secret and store the
 * reference. A value already made of references is kept as written. The
 * secrets for keys the new config no longer carries are removed.
 */
async function externalizeCredentials(
  userId: string,
  config: McpServerConfig,
  previous: McpServerConfig | undefined
): Promise<McpServerConfig> {
  const t = config.transport;
  const values = t.type === "stdio" ? t.env : t.headers;
  const stored: Record<string, string> = {};
  for (const [key, value] of Object.entries(values)) {
    // Only a value made purely of references stays as written; anything
    // carrying a literal — even beside a reference — is a credential.
    if (value === "" || isPureSecretReferences(value)) {
      stored[key] = value;
      continue;
    }
    const name = mcpCredentialSecretName(config.id, key);
    await Secret.upsert({
      userId,
      key: name,
      value,
      description: `${key} for the MCP server ${config.name}`
    });
    clearSecretCache(userId, name);
    stored[key] = `\${${name}}`;
  }
  if (previous !== undefined) {
    await removeOwnedSecrets(userId, previous, ownedReferences(config.id, stored));
  }
  return t.type === "stdio"
    ? { ...config, transport: { ...t, env: stored } }
    : { ...config, transport: { ...t, headers: stored } };
}

/** The secret names a config's values own: those it references by its own name. */
function ownedReferences(
  serverId: string,
  values: Record<string, string>
): Set<string> {
  const owned = new Set<string>();
  // A secret is owned by this server when any value references it, not only
  // the value at its own key: `${MCP_HF_58}${OTHER}` still uses it.
  const names = new Set(
    Object.keys(values).map((key) => mcpCredentialSecretName(serverId, key))
  );
  for (const value of Object.values(values)) {
    for (const ref of secretReferencesIn(value)) {
      if (names.has(ref)) owned.add(ref);
    }
  }
  return owned;
}

/** Delete the secrets a config owns, except the names in `keep`. */
async function removeOwnedSecrets(
  userId: string,
  config: McpServerConfig,
  keep: ReadonlySet<string> = new Set()
): Promise<void> {
  const t = config.transport;
  const values = t.type === "stdio" ? t.env : t.headers;
  for (const name of ownedReferences(config.id, values)) {
    if (keep.has(name)) continue;
    await Secret.deleteSecret(userId, name);
    clearSecretCache(userId, name);
  }
}

/** Create or replace one server. */
export async function saveExternalMcpServer(
  userId: string,
  rawConfig: McpServerConfig
): Promise<McpServerConfig[]> {
  const config = McpServerConfigSchema.parse(rawConfig);
  const local = await isLocalMcpAllowedFor(userId);
  assertConnectable(config, local);
  return serializedFor(userId, async () => {
    const current = await loadExternalMcpServers(userId);
    const previous = current.find((s) => s.id === config.id);
    const stored = await externalizeCredentials(userId, config, previous);
    const next = current.filter((s) => s.id !== config.id);
    next.push(stored);
    // A rotated literal keeps the same reference, so the fingerprint alone
    // would keep the old connection. Drop this server first; the sync
    // below reopens it with the values now stored.
    await (await poolFor(userId)).sync(
      connectable(
        current.filter((s) => s.id !== config.id),
        local
      )
    );
    await writeServers(userId, next);
    clearProviderCache();
    clearMcpGenerationCatalogCache();
    return next;
  });
}

/** Remove one server and the secrets it owns. Returns false if absent. */
export function deleteExternalMcpServer(
  userId: string,
  id: string
): Promise<boolean> {
  return serializedFor(userId, async () => {
    const current = await loadExternalMcpServers(userId);
    const target = current.find((s) => s.id === id);
    if (target === undefined) return false;
    await removeOwnedSecrets(userId, target);
    await writeServers(
      userId,
      current.filter((s) => s.id !== id)
    );
    await disconnectExternalMcpConnection(userId, id);
    return true;
  });
}

export interface DisconnectExternalMcpConnectionResult {
  success: boolean;
  removed: boolean;
  remote_revoked: boolean;
}

/**
 * Disconnect an OAuth external MCP connection: atomically delete the local
 * connection row, close pooled clients, clear the provider cache, and run
 * best-effort RFC 7009 remote token revocation.
 */
export async function disconnectExternalMcpConnection(
  userId: string,
  serverId: string
): Promise<DisconnectExternalMcpConnectionResult> {
  const deleted = await McpConnection.deleteForUserAndServer(userId, serverId);
  await invalidateExternalMcpPool(userId);
  clearProviderCache();
  clearMcpGenerationCatalogCache();

  let remoteRevoked = false;
  if (deleted) {
    try {
      let tokenToRevoke: string | null = null;
      try {
        tokenToRevoke = await deleted.getDecryptedRefreshToken();
      } catch {
        // Best-effort decryption; try access token below.
      }
      if (!tokenToRevoke) {
        try {
          tokenToRevoke = await deleted.getDecryptedAccessToken();
        } catch {
          // Best-effort decryption; local row is already deleted.
        }
      }

      if (tokenToRevoke) {
        const local = await isLocalMcpAllowedFor(userId);
        const fetchImpl = externalMcpOAuthFetch(deleted.resource, local);
        let reg: StoredMcpClientRegistration = {};
        try {
          reg = parseStoredClientRegistration(
            await deleted.getDecryptedClientRegistration()
          );
        } catch {
          // Best-effort decryption; fall back to metadata discovery.
        }
        let revocationUrl = reg.revocation_url;
        if (!revocationUrl) {
          const meta = await discoverExternalMcpOAuthMetadata(
            deleted.resource,
            fetchImpl,
            { allowLoopbackHttp: local && isLoopbackUrl(deleted.resource) }
          );
          if (meta.issuer === deleted.issuer) {
            revocationUrl = meta.revocationUrl;
          }
        }
        if (revocationUrl) {
          const params = new URLSearchParams({
            token: tokenToRevoke,
            client_id: deleted.client_id
          });
          if (reg.client_secret) {
            params.set("client_secret", reg.client_secret);
          }
          const res = await fetchImpl(revocationUrl, {
            method: "POST",
            headers: {
              "content-type": "application/x-www-form-urlencoded",
              accept: "application/json"
            },
            body: params
          });
          remoteRevoked = res.ok;
        }
      }
    } catch {
      // Local deletion already succeeded; report remote_revoked: false.
    }
  }

  return {
    success: true,
    removed: deleted !== null,
    remote_revoked: remoteRevoked
  };
}

const REVIEWED_MCP_PROFILES: readonly McpServiceProfile<unknown, unknown>[] = [
  KLING_SERVICE_PROFILE as McpServiceProfile<unknown, unknown>,
  ELEVENLABS_SERVICE_PROFILE as McpServiceProfile<unknown, unknown>
];

function buildServerInfoFromConfig(
  config: McpServerConfig,
  conn?: McpConnection
): ExternalMcpServerInfo & { rowVersion?: number; signInAt?: string } {
  const authType: "oauth" | "headers" | undefined =
    config.transport.type === "http"
      ? (config.transport.auth?.type ?? "headers")
      : undefined;
  const connected =
    authType === "oauth"
      ? conn !== undefined && conn.state === "connected"
      : undefined;
  const info: ExternalMcpServerInfo & {
    rowVersion?: number;
    signInAt?: string;
  } = {
    id: config.id,
    name: config.name,
    transport: config.transport.type
  };
  if (config.transport.type === "http") {
    info.url = config.transport.url;
    info.authType = authType;
    info.connected = connected;
  } else {
    info.stdioArgs = config.transport.args;
  }
  if (conn) {
    info.connectionId = conn.id;
    info.signInAt = conn.created_at;
    info.rowVersion = conn.row_version;
    if (conn.account_ref !== null) {
      info.accountRef = conn.account_ref;
    }
    if (conn.account_label !== null) {
      info.accountLabel = conn.account_label;
    }
    info.generationEnabled = conn.generation_enabled;
    info.backgroundEnabled = conn.background_enabled;
    info.reconnectRequired = conn.state !== "connected";
  }
  return info;
}

function findMatchingProfile(
  config: McpServerConfig,
  conn?: McpConnection
): McpServiceProfile<unknown, unknown> | undefined {
  const info = buildServerInfoFromConfig(config, conn);
  for (const profile of REVIEWED_MCP_PROFILES) {
    if (matchServerForProfile([info], profile)) {
      return profile;
    }
  }
  return undefined;
}

/**
 * Best-effort decode of an OIDC `id_token` or JWT `access_token` payload to
 * extract stable account identity (`account_ref` / `account_label`).
 */
export function extractAccountFromJwtToken(token: string | null | undefined): {
  accountRef: string | null;
  accountLabel: string | null;
} {
  if (!token) return { accountRef: null, accountLabel: null };
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[1]) {
    return { accountRef: null, accountLabel: null };
  }
  try {
    const json = Buffer.from(parts[1], "base64url").toString("utf8");
    const claims: unknown = JSON.parse(json);
    if (!claims || typeof claims !== "object" || Array.isArray(claims)) {
      return { accountRef: null, accountLabel: null };
    }
    const rec = claims as Record<string, unknown>;
    const str = (key: string): string | null =>
      typeof rec[key] === "string" && rec[key].trim().length > 0
        ? rec[key].trim()
        : null;
    const accountRef =
      str("sub") ?? str("account_id") ?? str("user_id") ?? str("email");
    const accountLabel =
      str("email") ?? str("name") ?? str("preferred_username") ?? accountRef;
    return { accountRef, accountLabel };
  } catch {
    return { accountRef: null, accountLabel: null };
  }
}

function createReadOnlyProfileApi(
  userId: string,
  server: ExternalMcpServerInfo,
  profile: McpServiceProfile<unknown, unknown>,
  availableTools: ReadonlySet<string>
): McpProfileApi {
  const access = externalMcpAccessForUser(userId);
  const call = async (
    toolName: string,
    args: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<ExternalMcpCallResult> => {
    const req = profile.tools[toolName];
    if (!req || req.spending) {
      throw new Error(
        `Tool "${toolName}" is not a read-only account tool for ${profile.service}`
      );
    }
    return access.call(server.id, toolName, args, signal, req.timeoutMs);
  };
  return {
    server,
    availableTools,
    call,
    async callJson(toolName, args, signal) {
      const res = await call(toolName, args, signal);
      if (res.isError) {
        throw new Error(res.text || `MCP tool "${toolName}" returned an error`);
      }
      if (
        res.structured &&
        typeof res.structured === "object" &&
        !Array.isArray(res.structured)
      ) {
        return res.structured as Record<string, unknown>;
      }
      const parsed: unknown = JSON.parse(res.text);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error(`MCP tool "${toolName}" returned non-object JSON`);
      }
      return parsed as Record<string, unknown>;
    }
  };
}

/**
 * Best-effort account resolution via a matching reviewed `McpServiceProfile`
 * (e.g. Kling `who_am_i`) persisted into `nodetool_mcp_connections`. If the
 * discovered `account_ref` differs from a previously saved account, consent
 * flags are automatically reset by `McpConnection.updateAccountInfo`.
 */
export async function resolveAndPersistProfileAccount(
  userId: string,
  serverId: string,
  config: McpServerConfig,
  conn?: McpConnection,
  availableToolNames?: readonly string[]
): Promise<McpConnection | null> {
  const current =
    conn ?? (await McpConnection.findByUserAndServer(userId, serverId));
  if (!current || current.state !== "connected") return current;
  const profile = findMatchingProfile(config, current);
  if (!profile || !profile.contractVerified || !profile.account) return current;
  try {
    const info = buildServerInfoFromConfig(config, current);
    const api = createReadOnlyProfileApi(
      userId,
      info,
      profile,
      new Set(availableToolNames ?? Object.keys(profile.tools))
    );
    const account = await profile.account(api);
    if (account.accountRef !== null || account.accountLabel !== null) {
      const accountUpdate: {
        account_ref?: string;
        account_label?: string;
      } = {};
      if (account.accountRef !== null) {
        accountUpdate.account_ref = account.accountRef;
      }
      if (account.accountLabel !== null) {
        accountUpdate.account_label = account.accountLabel;
      }
      const updated = await McpConnection.updateAccountInfo(
        userId,
        serverId,
        accountUpdate
      );
      if (updated) {
        clearProviderCache();
        clearMcpGenerationCatalogCache();
      }
      return updated ?? current;
    }
  } catch {
    // Best-effort account resolution; do not fail connection test or sign-in.
  }
  return current;
}

export interface ExternalMcpConnectionTestResult {
  server_id: string;
  ok: boolean;
  state: McpConnectionState | "disconnected";
  tools: Array<{ name: string; description?: string }>;
  error: string | null;
}

/**
 * Test a saved external MCP OAuth connection by opening a fresh client and
 * listing its tools through the DB-backed OAuth token source. For servers
 * matching a reviewed generation profile, also checks for schema drift (F78)
 * and refreshes account identity (`account_ref` / `account_label`, F66).
 */
export async function testExternalMcpConnection(
  userId: string,
  serverId: string
): Promise<ExternalMcpConnectionTestResult> {
  const [servers, conn] = await Promise.all([
    loadExternalMcpServers(userId),
    McpConnection.findByUserAndServer(userId, serverId)
  ]);
  const saved = servers.find((s) => s.id === serverId);
  if (!saved && !conn) {
    return {
      server_id: serverId,
      ok: false,
      state: "disconnected",
      tools: [],
      error: `MCP connection "${serverId}" not found.`
    };
  }
  const config: McpServerConfig =
    saved ??
    McpServerConfigSchema.parse({
      id: serverId,
      name: serverId,
      enabled: true,
      transport: {
        type: "http",
        url: conn!.resource,
        headers: {},
        auth: { type: "oauth", scopes: conn!.granted_scopes }
      }
    });

  const probe = await probeExternalMcpServer(userId, config);
  let latest = await McpConnection.findByUserAndServer(userId, serverId);
  let ok = probe.ok;
  let error = probe.error;

  if (ok) {
    const profile = findMatchingProfile(config, latest ?? undefined);
    if (profile && profile.contractVerified) {
      const drift = checkProfileSchemaDrift(
        probe.tools.map((t) => ({ ...t, readOnly: t.readOnly === true })),
        profile.tools
      );
      if (!drift.ok) {
        ok = false;
        error = `This service changed. Update NodeTool. (${drift.reasons.join("; ")})`;
      } else if (latest) {
        latest = await resolveAndPersistProfileAccount(
          userId,
          serverId,
          config,
          latest,
          probe.tools.map((t) => t.name)
        );
      }
    }
  }

  return {
    server_id: serverId,
    ok,
    state: latest?.state ?? "disconnected",
    tools: probe.tools.map((t) =>
      t.description !== undefined
        ? { name: t.name, description: t.description }
        : { name: t.name }
    ),
    error
  };
}

/** What one server answered when asked for its tools. */
export interface ExternalMcpServerProbe {
  id: string;
  ok: boolean;
  tools: McpRemoteTool[];
  error: string | null;
}

/**
 * Connect to one server (fresh, outside the shared pool) and list its tools.
 * The settings UI calls this after a save so the user sees what the server
 * offers, or why it could not be reached. A literal credential in the probe
 * is used for the probe only; nothing is stored.
 */
export async function probeExternalMcpServer(
  userId: string,
  config: McpServerConfig
): Promise<ExternalMcpServerProbe> {
  const local = await isLocalMcpAllowedFor(userId);
  try {
    assertConnectable(config, local);
  } catch (err) {
    return {
      id: config.id,
      ok: false,
      tools: [],
      error: err instanceof Error ? err.message : String(err)
    };
  }
  const pool = newPool(
    userId,
    local,
    userSecretReader(userId, serverModelInterfaces()),
    {
      connectTimeoutMs: PROBE_CONNECT_TIMEOUT_MS
    }
  );
  try {
    await pool.sync([{ ...config, enabled: true }]);
    let error: string | null = null;
    const discovered = await pool.discover((_id, err) => {
      error = err.message.split("\n")[0].slice(0, 300);
    });
    const tools = discovered.get(config.id) ?? [];
    return { id: config.id, ok: error === null, tools, error };
  } finally {
    await pool.close();
  }
}

/**
 * The pool for this user, synced with the stored list first, and the servers
 * it now holds. A server saved from the settings UI is live on the next turn
 * or run without a restart. Stdio and private hosts are filtered out here for
 * a user who may not reach them, so nothing downstream sees them.
 */
async function syncedPool(
  userId: string,
  store: ExternalMcpStore = serverModelInterfaces()
): Promise<{ pool: McpClientPool; servers: McpServerConfig[] }> {
  const local = await isLocalMcpAllowedFor(userId, store);
  const servers = connectable(
    (await loadExternalMcpServers(userId, store)).filter((s) => s.enabled),
    local
  );
  const pool = await poolFor(userId, store);
  await pool.sync(servers);
  return { pool, servers };
}

/**
 * The belt contribution of the user's enabled servers, for a chat turn.
 * `store` is the turn's, by default the server's tables.
 */
export async function externalMcpToolsFor(
  userId: string,
  store: ExternalMcpStore = serverModelInterfaces()
): Promise<Tool[]> {
  const { pool } = await syncedPool(userId, store);
  if (pool.serverIds().length === 0) return [];
  return getExternalMcpTools(pool, (serverId, error) => {
    log.warn("External MCP server skipped for this turn", {
      userId,
      server: serverId,
      error: error.message.split("\n")[0].slice(0, 300)
    });
  });
}

/**
 * The same servers for a workflow run: the Code node's belt and the
 * `CallMcpTool` node reach them through this and nothing else. The user is the
 * run's own, fixed here, so a graph cannot name another user's servers.
 */
export function externalMcpAccessForUser(userId: string): ExternalMcpAccess {
  return {
    async servers(): Promise<ExternalMcpServerInfo[]> {
      const [{ servers }, connections] = await Promise.all([
        syncedPool(userId),
        McpConnection.listForUser(userId)
      ]);
      const byServerId = new Map(
        connections.map((conn) => [conn.server_id, conn] as const)
      );
      return servers.map((server): ExternalMcpServerInfo =>
        buildServerInfoFromConfig(server, byServerId.get(server.id))
      );
    },
    async tools(serverId) {
      const { pool } = await syncedPool(userId);
      if (!pool.serverIds().includes(serverId)) {
        throw new Error(
          `MCP server "${serverId}" is not configured, is disabled, or is not ` +
            "available on this deployment"
        );
      }
      let failure: Error | undefined;
      const found = await pool.discover((_id, error) => {
        failure = error;
      }, serverId);
      const tools = found.get(serverId);
      if (tools === undefined) {
        throw new Error(
          `MCP server "${serverId}" is not answering: ${
            failure?.message.split("\n")[0].slice(0, 200) ?? "unknown error"
          }`
        );
      }
      return tools.map((tool) => ({ ...tool, readOnly: tool.readOnly === true }));
    },
    async call(
      serverId,
      toolName,
      args,
      signal,
      timeoutMs,
      expectedConnection?: PoolExpectedConnection
    ) {
      let pool = await poolFor(userId);
      // Reopen evicted connections automatically (e.g. after a transient
      // transport error during a poll loop) before failing with "not configured".
      if (!pool.serverIds().includes(serverId)) {
        ({ pool } = await syncedPool(userId));
      }
      return pool.call(
        serverId,
        toolName,
        args,
        signal,
        timeoutMs,
        expectedConnection
      );
    },
    async reopen(_serverId) {
      await syncedPool(userId);
    }
  };
}

/** Let workflow runs on this server reach their owner's external MCP servers. */
export function installExternalMcpResolver(): void {
  setExternalMcpResolver(externalMcpAccessForUser);
}

/** Close every user's connections (server shutdown, tests). */
export async function closeExternalMcpPools(): Promise<void> {
  const all = [...pools.values()];
  pools.clear();
  await Promise.all(all.map((p) => p.pool.close()));
}
