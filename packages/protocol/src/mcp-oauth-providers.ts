/**
 * Remote MCP servers authenticated with standard OAuth 2.1 (RFC 9728 Protected
 * Resource Metadata, RFC 8414 Authorization Server Metadata, RFC 7591 Dynamic
 * Client Registration, PKCE S256, and RFC 8707 resource indicators).
 *
 * Shared across `websocket` (login routes), `models` (token resolution and
 * refresh), `runtime` (MCP providers), and `web` (Settings OAuth cards) so
 * every layer agrees on endpoints, scopes, credential names, and secret keys.
 *
 * Each server's endpoints were verified against its live `.well-known`
 * metadata. None issues a fixed client id: each login registers a public
 * client via RFC 7591 and stores that `client_id` in `OAuthCredential.account_id`
 * so refresh requests name the client that minted the token.
 */

import { z } from "zod";

export const MCP_OAUTH_PROVIDER_IDS = [
  "higgsfield",
  "runway",
  "pika",
  "krea",
  "suno"
] as const;

export type McpOAuthProviderId = (typeof MCP_OAUTH_PROVIDER_IDS)[number];

/** Maximum accepted OAuth `expires_in` lifetime (100 years in seconds). */
export const MAX_OAUTH_EXPIRES_IN_SECONDS = 100 * 365 * 24 * 60 * 60;

/** Default cache TTL for discovered RFC 9728 / RFC 8414 metadata (10 minutes). */
export const MCP_OAUTH_METADATA_CACHE_TTL_MS = 10 * 60_000;

const nonEmptyTrimmedStringSchema = z
  .string()
  .min(1)
  .refine((value) => value.trim().length > 0, {
    message: "Value must not be blank"
  });

const mcpOAuthTokenTypeSchema = z
  .string()
  .trim()
  .refine((value) => value.toLowerCase() === "bearer", {
    message: "Unsupported OAuth token_type; expected Bearer"
  })
  .transform(() => "Bearer" as const);

const mcpOAuthExpiresInSchema = z
  .number()
  .finite()
  .gt(0)
  .max(MAX_OAUTH_EXPIRES_IN_SECONDS);

/** Suffix for synthetic secret keys signaling an expired, unrefreshable MCP OAuth sign-in. */
export const MCP_OAUTH_REAUTH_KEY_SUFFIX = "__REAUTH_REQUIRED";

/**
 * Return the synthetic secret key queried to check whether a user's stored MCP
 * OAuth credential is expired and cannot be refreshed, preventing silent
 * fallback to a secondary billing credential (such as `KREA_API_KEY`).
 */
export function mcpOAuthReauthKey(secretKey: string): string {
  return `${secretKey}${MCP_OAUTH_REAUTH_KEY_SUFFIX}`;
}

/** RFC 7591 Dynamic Client Registration response schema. */
export const mcpOAuthClientRegistrationResponseSchema = z.object({
  client_id: nonEmptyTrimmedStringSchema,
  client_secret: nonEmptyTrimmedStringSchema.optional(),
  redirect_uris: z.array(z.string().url()).optional(),
  token_endpoint_auth_method: z.string().optional()
});

export type McpOAuthClientRegistrationResponse = z.infer<
  typeof mcpOAuthClientRegistrationResponseSchema
>;

/** Shared OAuth 2.1 token exchange and refresh response schema. */
export const mcpOAuthTokenResponseSchema = z.object({
  access_token: nonEmptyTrimmedStringSchema,
  token_type: mcpOAuthTokenTypeSchema.optional().default("Bearer"),
  refresh_token: nonEmptyTrimmedStringSchema.nullish(),
  scope: z.string().nullish(),
  expires_in: mcpOAuthExpiresInSchema.nullish()
});

export type McpOAuthTokenResponse = z.infer<typeof mcpOAuthTokenResponseSchema>;

/** RFC 9728 Protected Resource Metadata schema. */
export const oauthProtectedResourceMetadataSchema = z.object({
  resource: z.string().url(),
  authorization_servers: z.array(z.string().url()).min(1),
  scopes_supported: z.array(z.string()).optional()
});

export type OAuthProtectedResourceMetadata = z.infer<
  typeof oauthProtectedResourceMetadataSchema
>;

/** RFC 8414 Authorization Server Metadata schema. */
export const oauthAuthorizationServerMetadataSchema = z.object({
  issuer: z.string().url(),
  authorization_endpoint: z.string().url(),
  token_endpoint: z.string().url(),
  registration_endpoint: z.string().url().optional(),
  revocation_endpoint: z.string().url().optional(),
  scopes_supported: z.array(z.string()).optional(),
  code_challenge_methods_supported: z.array(z.string()).optional(),
  client_id_metadata_document_supported: z.boolean().optional(),
  authorization_response_iss_parameter_supported: z.boolean().optional()
});

export type OAuthAuthorizationServerMetadata = z.infer<
  typeof oauthAuthorizationServerMetadataSchema
>;

/**
 * Compute an ISO-8601 expiry timestamp from a validated `expires_in` value,
 * or `null` when the server omitted `expires_in`.
 */
export function computeOAuthExpiresAt(
  expiresInSeconds: number | null | undefined,
  nowMs: number = Date.now()
): string | null {
  if (expiresInSeconds == null) return null;
  if (
    !Number.isFinite(expiresInSeconds) ||
    expiresInSeconds <= 0 ||
    expiresInSeconds > MAX_OAUTH_EXPIRES_IN_SECONDS
  ) {
    throw new RangeError(`Out-of-range OAuth expires_in: ${expiresInSeconds}`);
  }
  const date = new Date(nowMs + expiresInSeconds * 1000);
  if (Number.isNaN(date.getTime())) {
    throw new RangeError(`Unrepresentable OAuth expires_in: ${expiresInSeconds}`);
  }
  return date.toISOString();
}

export interface McpOAuthProviderSpec {
  readonly id: McpOAuthProviderId;
  /** Name written to `OAuthCredential.provider`. */
  readonly credentialProvider: string;
  /** Synthetic secret key resolved by `getSecret()` to a fresh OAuth access token. */
  readonly accessTokenKey: string;
  /** Human-readable provider name for OAuth screens and error messages. */
  readonly displayName: string;
  /** Streamable HTTP MCP endpoint URL (also used as RFC 8707 `resource`). */
  readonly mcpUrl: string;
  readonly issuer: string;
  readonly authorizationUrl: string;
  readonly tokenUrl: string;
  readonly registrationUrl: string;
  readonly revocationUrl?: string;
  readonly scopes: readonly string[];
  /** Include RFC 8707 `resource` on authorize, token exchange, and refresh. */
  readonly sendResource: boolean;
}

export const MCP_OAUTH_PROVIDERS: Readonly<
  Record<McpOAuthProviderId, McpOAuthProviderSpec>
> = {
  higgsfield: {
    id: "higgsfield",
    credentialProvider: "higgsfield",
    accessTokenKey: "HIGGSFIELD_ACCESS_TOKEN",
    displayName: "Higgsfield",
    mcpUrl: "https://mcp.higgsfield.ai/mcp",
    issuer: "https://higgsfield.ai/_clerk",
    authorizationUrl: "https://higgsfield.ai/_clerk/oauth/authorize",
    tokenUrl: "https://higgsfield.ai/_clerk/oauth/token",
    registrationUrl: "https://higgsfield.ai/_clerk/oauth/register",
    revocationUrl: "https://higgsfield.ai/_clerk/oauth/token/revoke",
    scopes: ["openid", "email", "offline_access"],
    sendResource: true
  },
  runway: {
    id: "runway",
    credentialProvider: "runway",
    accessTokenKey: "RUNWAY_ACCESS_TOKEN",
    displayName: "Runway",
    mcpUrl: "https://mcp.runwayml.com/mcp",
    issuer: "https://mcp.runwayml.com",
    authorizationUrl: "https://mcp.runwayml.com/authorize",
    tokenUrl: "https://mcp.runwayml.com/token",
    registrationUrl: "https://mcp.runwayml.com/register",
    scopes: ["openid", "api:read_write"],
    sendResource: true
  },
  pika: {
    id: "pika",
    credentialProvider: "pika",
    accessTokenKey: "PIKA_ACCESS_TOKEN",
    displayName: "Pika",
    mcpUrl: "https://mcp.pika.art/mcp",
    issuer: "https://xrcfahrzkjpblmrsaknx.supabase.co/auth/v1",
    authorizationUrl:
      "https://xrcfahrzkjpblmrsaknx.supabase.co/auth/v1/oauth/authorize",
    tokenUrl: "https://xrcfahrzkjpblmrsaknx.supabase.co/auth/v1/oauth/token",
    registrationUrl:
      "https://xrcfahrzkjpblmrsaknx.supabase.co/auth/v1/oauth/clients/register",
    scopes: ["openid", "profile", "email", "offline_access"],
    sendResource: true
  },
  krea: {
    id: "krea",
    credentialProvider: "krea",
    accessTokenKey: "KREA_ACCESS_TOKEN",
    displayName: "Krea",
    mcpUrl: "https://api.krea.ai/mcp",
    issuer: "https://www.krea.ai",
    authorizationUrl: "https://www.krea.ai/auth/v1/oauth/authorize",
    tokenUrl: "https://www.krea.ai/auth/v1/oauth/token",
    registrationUrl: "https://www.krea.ai/auth/v1/oauth/clients/register",
    scopes: ["profile", "email"],
    sendResource: true
  },
  suno: {
    id: "suno",
    credentialProvider: "suno",
    accessTokenKey: "SUNO_ACCESS_TOKEN",
    displayName: "Suno",
    mcpUrl: "https://api.suno.com/mcp",
    issuer: "https://studio-api-prod.suno.com/api/v2/external/oauth",
    authorizationUrl:
      "https://studio-api-prod.suno.com/api/v2/external/oauth/authorize/",
    tokenUrl: "https://studio-api-prod.suno.com/api/v2/external/oauth/token/",
    registrationUrl:
      "https://studio-api-prod.suno.com/api/v2/external/oauth/register/",
    revocationUrl:
      "https://studio-api-prod.suno.com/api/v2/external/oauth/revoke_token/",
    scopes: [
      "api:v0",
      "credits:spend",
      "download",
      "library:read",
      "library:search",
      "library:write",
      "offline_access",
      "profile:read"
    ],
    sendResource: true
  }
};

const BY_SECRET_KEY = new Map<string, McpOAuthProviderSpec>(
  Object.values(MCP_OAUTH_PROVIDERS).map((spec) => [spec.accessTokenKey, spec])
);

export function isMcpOAuthProviderId(
  value: string
): value is McpOAuthProviderId {
  return Object.prototype.hasOwnProperty.call(MCP_OAUTH_PROVIDERS, value);
}

export function getMcpOAuthProvider(
  id: string
): McpOAuthProviderSpec | undefined {
  return isMcpOAuthProviderId(id) ? MCP_OAUTH_PROVIDERS[id] : undefined;
}

export function getMcpOAuthProviderBySecretKey(
  secretKey: string
): McpOAuthProviderSpec | undefined {
  return BY_SECRET_KEY.get(secretKey);
}

export function getMcpOAuthProviderByReauthKey(
  key: string
): McpOAuthProviderSpec | undefined {
  if (!key.endsWith(MCP_OAUTH_REAUTH_KEY_SUFFIX)) return undefined;
  const baseKey = key.slice(0, -MCP_OAUTH_REAUTH_KEY_SUFFIX.length);
  return BY_SECRET_KEY.get(baseKey);
}

/** Resolved OAuth 2.1 endpoints for a remote MCP provider. */
export interface ResolvedMcpOAuthEndpoints {
  readonly issuer: string;
  readonly authorizationUrl: string;
  readonly tokenUrl: string;
  readonly registrationUrl: string;
  readonly revocationUrl?: string;
  readonly discovered: boolean;
  readonly cimdSupported?: boolean;
  readonly issParamSupported?: boolean;
}

interface DiscoveryCacheEntry {
  readonly endpoints: ResolvedMcpOAuthEndpoints;
  readonly expiresAtMs: number;
}

const discoveryCache = new Map<McpOAuthProviderId, DiscoveryCacheEntry>();
const discoveryInFlight = new Map<
  McpOAuthProviderId,
  Promise<ResolvedMcpOAuthEndpoints>
>();

/** Clear cached RFC 9728 / RFC 8414 discovery metadata (for tests). */
export function resetMcpOAuthDiscoveryCache(): void {
  discoveryCache.clear();
  discoveryInFlight.clear();
}

function normalizeHttpsMetadataUrl(raw: string): string | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:") return null;
    if (url.username !== "" || url.password !== "" || url.hash !== "") {
      return null;
    }
    const pathname = url.pathname === "/" ? "" : url.pathname.replace(/\/+$/, "");
    return `${url.origin}${pathname}${url.search}`;
  } catch {
    return null;
  }
}

function isPinnedIssuerEndpoint(
  endpointUrl: string,
  pinnedIssuerOrigin: string
): boolean {
  try {
    const url = new URL(endpointUrl);
    return (
      url.protocol === "https:" &&
      url.origin === pinnedIssuerOrigin &&
      url.username === "" &&
      url.password === "" &&
      url.hash === ""
    );
  } catch {
    return false;
  }
}

/**
 * Candidate RFC 9728 Protected Resource Metadata URLs for an MCP endpoint:
 * path-inserted form first, then root form.
 */
export function buildProtectedResourceMetadataUrls(mcpUrl: string): string[] {
  const url = new URL(mcpUrl);
  const path = url.pathname === "/" ? "" : url.pathname.replace(/\/+$/, "");
  if (path) {
    return [
      `${url.origin}/.well-known/oauth-protected-resource${path}`,
      `${url.origin}/.well-known/oauth-protected-resource`
    ];
  }
  return [`${url.origin}/.well-known/oauth-protected-resource`];
}

/**
 * Candidate RFC 8414 / OIDC Authorization Server Metadata URLs for an issuer.
 */
export function buildAuthorizationServerMetadataUrls(issuer: string): string[] {
  const url = new URL(issuer);
  const path = url.pathname === "/" ? "" : url.pathname.replace(/\/+$/, "");
  if (path) {
    return [
      `${url.origin}/.well-known/oauth-authorization-server${path}`,
      `${url.origin}/.well-known/openid-configuration${path}`,
      `${url.origin}${path}/.well-known/openid-configuration`
    ];
  }
  return [
    `${url.origin}/.well-known/oauth-authorization-server`,
    `${url.origin}/.well-known/openid-configuration`
  ];
}

function fallbackEndpoints(spec: McpOAuthProviderSpec): ResolvedMcpOAuthEndpoints {
  return {
    issuer: spec.issuer,
    authorizationUrl: spec.authorizationUrl,
    tokenUrl: spec.tokenUrl,
    registrationUrl: spec.registrationUrl,
    revocationUrl: spec.revocationUrl,
    discovered: false
  };
}

async function fetchJsonMetadata(
  fetchFn: typeof fetch,
  url: string
): Promise<{ status: "ok"; json: unknown } | { status: "miss" }> {
  try {
    const res = await fetchFn(url, {
      method: "GET",
      headers: { accept: "application/json" }
    });
    if (!res.ok) return { status: "miss" };
    const json: unknown = await res.json();
    return { status: "ok", json };
  } catch {
    return { status: "miss" };
  }
}

async function runMetadataDiscovery(
  spec: McpOAuthProviderSpec,
  fetchFn: typeof fetch
): Promise<ResolvedMcpOAuthEndpoints> {
  const expectedResource = normalizeHttpsMetadataUrl(spec.mcpUrl);
  if (!expectedResource || !isValidIssuerUrl(spec.issuer, false)) {
    return fallbackEndpoints(spec);
  }
  const pinnedIssuerOrigin = new URL(spec.issuer).origin;

  // Step 1: RFC 9728 Protected Resource Metadata.
  // If a server serves JSON PRM, both `resource` and at least one entry in
  // `authorization_servers` must match the pinned spec before proceeding.
  for (const prmUrl of buildProtectedResourceMetadataUrls(spec.mcpUrl)) {
    const result = await fetchJsonMetadata(fetchFn, prmUrl);
    if (result.status !== "ok") continue;
    const parsedPrm = oauthProtectedResourceMetadataSchema.safeParse(result.json);
    if (!parsedPrm.success) {
      return fallbackEndpoints(spec);
    }
    if (normalizeHttpsMetadataUrl(parsedPrm.data.resource) !== expectedResource) {
      return fallbackEndpoints(spec);
    }
    const matchesIssuer = parsedPrm.data.authorization_servers.some(
      (asUrl) => isValidIssuerUrl(asUrl, false) && asUrl === spec.issuer
    );
    if (!matchesIssuer) {
      return fallbackEndpoints(spec);
    }
    break;
  }

  // Step 2: RFC 8414 Authorization Server Metadata.
  for (const asUrl of buildAuthorizationServerMetadataUrls(spec.issuer)) {
    const result = await fetchJsonMetadata(fetchFn, asUrl);
    if (result.status !== "ok") continue;
    const parsedAs = oauthAuthorizationServerMetadataSchema.safeParse(result.json);
    if (!parsedAs.success) {
      return fallbackEndpoints(spec);
    }
    const meta = parsedAs.data;
    if (!isValidIssuerUrl(meta.issuer, false) || meta.issuer !== spec.issuer) {
      return fallbackEndpoints(spec);
    }
    if (
      meta.code_challenge_methods_supported !== undefined &&
      !meta.code_challenge_methods_supported.includes("S256")
    ) {
      return fallbackEndpoints(spec);
    }
    if (
      !isPinnedIssuerEndpoint(meta.authorization_endpoint, pinnedIssuerOrigin) ||
      !isPinnedIssuerEndpoint(meta.token_endpoint, pinnedIssuerOrigin)
    ) {
      return fallbackEndpoints(spec);
    }
    if (
      meta.registration_endpoint !== undefined &&
      !isPinnedIssuerEndpoint(meta.registration_endpoint, pinnedIssuerOrigin)
    ) {
      return fallbackEndpoints(spec);
    }
    if (
      meta.revocation_endpoint !== undefined &&
      !isPinnedIssuerEndpoint(meta.revocation_endpoint, pinnedIssuerOrigin)
    ) {
      return fallbackEndpoints(spec);
    }
    return {
      issuer: spec.issuer,
      authorizationUrl: meta.authorization_endpoint,
      tokenUrl: meta.token_endpoint,
      registrationUrl: meta.registration_endpoint ?? spec.registrationUrl,
      revocationUrl: meta.revocation_endpoint ?? spec.revocationUrl,
      discovered: true,
      cimdSupported: meta.client_id_metadata_document_supported === true,
      issParamSupported:
        meta.authorization_response_iss_parameter_supported === true
    };
  }

  return fallbackEndpoints(spec);
}

/**
 * Discover OAuth 2.1 endpoints for a remote MCP provider via RFC 9728 and
 * RFC 8414, validating that `resource`, `issuer`, and all advertised endpoints
 * match the spec's pinned host/issuer. Successful discoveries are cached with
 * a TTL; failures or invalid metadata fall back to the verified spec endpoints.
 */
export async function discoverMcpOAuthEndpoints(
  spec: McpOAuthProviderSpec,
  fetchFn: typeof fetch,
  options?: { ttlMs?: number; nowMs?: number }
): Promise<ResolvedMcpOAuthEndpoints> {
  const nowMs = options?.nowMs ?? Date.now();
  const ttlMs = options?.ttlMs ?? MCP_OAUTH_METADATA_CACHE_TTL_MS;
  const cached = discoveryCache.get(spec.id);
  if (cached && nowMs < cached.expiresAtMs) {
    return cached.endpoints;
  }

  const running = discoveryInFlight.get(spec.id);
  if (running) return running;

  const pending = runMetadataDiscovery(spec, fetchFn)
    .then((endpoints) => {
      if (endpoints.discovered && ttlMs > 0) {
        discoveryCache.set(spec.id, {
          endpoints,
          expiresAtMs: nowMs + ttlMs
        });
      }
      return endpoints;
    })
    .finally(() => {
      discoveryInFlight.delete(spec.id);
    });

  discoveryInFlight.set(spec.id, pending);
  return pending;
}

/** Static HTTPS Client ID Metadata Document URL for local / desktop installs. */
export const DEFAULT_DESKTOP_MCP_CLIENT_METADATA_URL =
  "https://nodetool.ai/oauth/mcp-client-metadata.json";

/** Fixed loopback callback port for desktop / local external MCP OAuth sign-ins. */
export const EXTERNAL_MCP_LOOPBACK_PORT = 1456;
export const EXTERNAL_MCP_LOOPBACK_PATH = "/api/oauth/mcp/callback";
export const EXTERNAL_MCP_LOOPBACK_REDIRECT_URI = `http://127.0.0.1:${EXTERNAL_MCP_LOOPBACK_PORT}${EXTERNAL_MCP_LOOPBACK_PATH}`;

/** OAuth 2.0 Client ID Metadata Document (CIMD) served at `client_id` URL. */
export interface McpClientMetadataDocument {
  readonly client_id: string;
  readonly client_name: string;
  readonly client_uri: string;
  readonly redirect_uris: readonly string[];
  readonly grant_types: readonly string[];
  readonly response_types: readonly string[];
  readonly token_endpoint_auth_method: "none";
  readonly application_type: "web" | "native";
}

export function buildMcpClientMetadataDocument(opts: {
  clientId: string;
  clientName?: string;
  clientUri?: string;
  redirectUris: readonly string[];
  applicationType: "web" | "native";
}): McpClientMetadataDocument {
  return {
    client_id: opts.clientId,
    client_name: opts.clientName ?? "NodeTool",
    client_uri: opts.clientUri ?? "https://nodetool.ai",
    redirect_uris: [...opts.redirectUris],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
    application_type: opts.applicationType
  };
}

/** Parsed fields from an HTTP `WWW-Authenticate: Bearer ...` challenge header. */
export interface ParsedWwwAuthenticateChallenge {
  readonly resourceMetadataUrl?: string;
  readonly scope?: string;
  readonly error?: string;
  readonly errorDescription?: string;
}

/**
 * Parse `resource_metadata`, `scope`, `error`, and `error_description` from a
 * `WWW-Authenticate: Bearer ...` header (RFC 9728 §5.1 / RFC 6750 §3).
 */
export function parseWwwAuthenticateChallenge(
  header: string | null | undefined
): ParsedWwwAuthenticateChallenge {
  if (!header) return {};
  const bearerIndex = header.search(/\bBearer\b/i);
  if (bearerIndex < 0) return {};
  const rest = header.slice(bearerIndex + "Bearer".length);
  const params = new Map<string, string>();
  const isParamKeyChar = (ch: string): boolean => {
    const code = ch.charCodeAt(0);
    return (
      (code >= 97 && code <= 122) || // a-z
      (code >= 65 && code <= 90) || // A-Z
      (code >= 48 && code <= 57) || // 0-9
      code === 95 || // _
      code === 45 // -
    );
  };
  const isSpaceOrComma = (ch: string): boolean =>
    ch === " " || ch === "\t" || ch === "\r" || ch === "\n" || ch === ",";

  let i = 0;
  const len = rest.length;
  while (i < len) {
    while (i < len && !isParamKeyChar(rest[i])) {
      i += 1;
    }
    const keyStart = i;
    while (i < len && isParamKeyChar(rest[i])) {
      i += 1;
    }
    if (i === keyStart || i >= len || rest[i] !== "=") {
      continue;
    }
    const key = rest.slice(keyStart, i).toLowerCase();
    i += 1; // consume '='
    if (i >= len) break;

    let rawValue = "";
    if (rest[i] === '"') {
      i += 1; // consume opening '"'
      let closed = false;
      while (i < len) {
        const ch = rest[i];
        if (ch === "\\" && i + 1 < len) {
          rawValue += rest[i + 1];
          i += 2;
          continue;
        }
        if (ch === '"') {
          i += 1;
          closed = true;
          break;
        }
        rawValue += ch;
        i += 1;
      }
      if (!closed) {
        // Unterminated quoted string: do not record a partial match.
        break;
      }
    } else {
      const valueStart = i;
      while (i < len && !isSpaceOrComma(rest[i])) {
        i += 1;
      }
      if (i === valueStart) {
        continue;
      }
      rawValue = rest.slice(valueStart, i);
    }
    params.set(key, rawValue);
  }
  return {
    resourceMetadataUrl: params.get("resource_metadata"),
    scope: params.get("scope"),
    error: params.get("error"),
    errorDescription: params.get("error_description")
  };
}

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return (
    lower === "localhost" ||
    lower === "[::1]" ||
    lower === "::1" ||
    /^127(?:\.\d{1,3}){3}$/.test(lower)
  );
}

function normalizeMetadataUrlWithPolicy(
  raw: string,
  allowLoopbackHttp: boolean
): string | null {
  try {
    const url = new URL(raw);
    const allowedProto =
      url.protocol === "https:" ||
      (allowLoopbackHttp &&
        url.protocol === "http:" &&
        isLoopbackHost(url.hostname));
    if (!allowedProto) return null;
    if (url.username !== "" || url.password !== "" || url.hash !== "") {
      return null;
    }
    const pathname =
      url.pathname === "/" ? "" : url.pathname.replace(/\/+$/, "");
    return `${url.origin}${pathname}${url.search}`;
  } catch {
    return null;
  }
}

function isValidIssuerUrl(raw: string, allowLoopbackHttp: boolean): boolean {
  try {
    const url = new URL(raw);
    const allowedProto =
      url.protocol === "https:" ||
      (allowLoopbackHttp &&
        url.protocol === "http:" &&
        isLoopbackHost(url.hostname));
    if (!allowedProto) return false;
    return (
      url.username === "" &&
      url.password === "" &&
      url.search === "" &&
      url.hash === ""
    );
  } catch {
    return false;
  }
}

/**
 * Validate the RFC 9207 `iss` authorization response parameter.
 *
 * Per RFC 9207 §2.4 / RFC 8414 §2, URL structure is validated separately and
 * issuer comparison is exact string equality (no trailing-slash stripping or
 * path normalization).
 *
 * - If `receivedIss` is present, it MUST be a valid issuer URL and equal
 *   `expectedIssuer` verbatim.
 * - If `issRequired` is true (the AS advertised
 *   `authorization_response_iss_parameter_supported: true`), a missing `iss`
 *   is rejected.
 */
export function validateOAuthCallbackIss(opts: {
  receivedIss: string | null | undefined;
  expectedIssuer: string;
  issRequired: boolean;
  allowLoopbackHttp?: boolean;
}): { ok: true } | { ok: false; reason: string } {
  const allowLoopback = opts.allowLoopbackHttp === true;
  if (!isValidIssuerUrl(opts.expectedIssuer, allowLoopback)) {
    return { ok: false, reason: "Invalid expected OAuth issuer." };
  }
  const rawIss = opts.receivedIss;
  if (rawIss == null || rawIss === "") {
    if (opts.issRequired) {
      return {
        ok: false,
        reason:
          "Authorization response omitted required RFC 9207 iss parameter."
      };
    }
    return { ok: true };
  }
  if (
    !isValidIssuerUrl(rawIss, allowLoopback) ||
    rawIss !== opts.expectedIssuer
  ) {
    return {
      ok: false,
      reason: `Authorization response issuer mismatch (received "${rawIss}").`
    };
  }
  return { ok: true };
}

/** Discovered OAuth 2.1 metadata for any remote external MCP server. */
export interface ExternalMcpOAuthMetadata {
  readonly resource: string;
  readonly issuer: string;
  readonly authorizationUrl: string;
  readonly tokenUrl: string;
  readonly registrationUrl?: string;
  readonly revocationUrl?: string;
  readonly cimdSupported: boolean;
  readonly issParamSupported: boolean;
  readonly scopesSupported: readonly string[];
  readonly challengeScope?: string;
}

/**
 * Discover RFC 9728 Protected Resource Metadata and RFC 8414 / OIDC
 * Authorization Server Metadata for an arbitrary external MCP server URL.
 *
 * Enforces:
 * - HTTPS endpoints (or loopback HTTP only when `allowLoopbackHttp` is true)
 * - Exact `resource` match against the configured `mcpUrl`
 * - Exact `issuer` match against the authorization server discovered
 * - Mandatory PKCE `S256` support (rejects AS metadata that omits or excludes S256)
 */
export async function discoverExternalMcpOAuthMetadata(
  mcpUrl: string,
  fetchFn: typeof fetch,
  options?: { allowLoopbackHttp?: boolean; resourceMetadataUrl?: string }
): Promise<ExternalMcpOAuthMetadata> {
  const allowLoopback = options?.allowLoopbackHttp === true;
  const normalizedResource = normalizeMetadataUrlWithPolicy(
    mcpUrl,
    allowLoopback
  );
  if (!normalizedResource) {
    throw new Error(
      `Invalid MCP server URL for OAuth discovery: "${mcpUrl}". HTTPS is required.`
    );
  }

  let challengeResourceMetadataUrl = options?.resourceMetadataUrl;
  let challengeScope: string | undefined;

  // Step 1: Probe MCP URL if no challenge URL was provided to read 401 WWW-Authenticate.
  if (!challengeResourceMetadataUrl) {
    try {
      const probeRes = await fetchFn(mcpUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream"
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 0,
          method: "initialize",
          params: {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "NodeTool", version: "1.0.0" }
          }
        })
      });
      if (probeRes.status === 401) {
        const parsed = parseWwwAuthenticateChallenge(
          probeRes.headers.get("www-authenticate")
        );
        challengeResourceMetadataUrl = parsed.resourceMetadataUrl;
        challengeScope = parsed.scope;
      }
      await probeRes.body?.cancel().catch(() => undefined);
    } catch {
      // Fall back to standard RFC 9728 well-known URLs below.
    }
  }

  // Step 2: RFC 9728 Protected Resource Metadata.
  const prmCandidates: string[] = [];
  if (challengeResourceMetadataUrl) {
    const validChallengeUrl = normalizeMetadataUrlWithPolicy(
      challengeResourceMetadataUrl,
      allowLoopback
    );
    if (validChallengeUrl) prmCandidates.push(challengeResourceMetadataUrl);
  }
  for (const url of buildProtectedResourceMetadataUrls(mcpUrl)) {
    if (!prmCandidates.includes(url)) prmCandidates.push(url);
  }

  let issuer: string | null = null;
  let prmScopes: string[] = [];

  for (const prmUrl of prmCandidates) {
    const result = await fetchJsonMetadata(fetchFn, prmUrl);
    if (result.status !== "ok") continue;
    const parsedPrm = oauthProtectedResourceMetadataSchema.safeParse(result.json);
    if (!parsedPrm.success) {
      throw new Error(
        `Invalid RFC 9728 protected resource metadata from ${prmUrl}.`
      );
    }
    const discoveredResource = normalizeMetadataUrlWithPolicy(
      parsedPrm.data.resource,
      allowLoopback
    );
    if (discoveredResource !== normalizedResource) {
      throw new Error(
        `Protected resource metadata mismatch: expected "${normalizedResource}", received "${parsedPrm.data.resource}".`
      );
    }
    const candidateIssuer = parsedPrm.data.authorization_servers[0];
    if (!candidateIssuer || !isValidIssuerUrl(candidateIssuer, allowLoopback)) {
      throw new Error(
        `Protected resource metadata listed no valid authorization server URL.`
      );
    }
    issuer = candidateIssuer;
    prmScopes = parsedPrm.data.scopes_supported ?? [];
    break;
  }

  if (!issuer) {
    throw new Error(
      `Could not discover RFC 9728 OAuth protected resource metadata for ${mcpUrl}.`
    );
  }

  // Step 3: RFC 8414 / OIDC Authorization Server Metadata.
  for (const asUrl of buildAuthorizationServerMetadataUrls(issuer)) {
    const result = await fetchJsonMetadata(fetchFn, asUrl);
    if (result.status !== "ok") continue;
    const parsedAs = oauthAuthorizationServerMetadataSchema.safeParse(result.json);
    if (!parsedAs.success) {
      throw new Error(
        `Invalid RFC 8414 authorization server metadata from ${asUrl}.`
      );
    }
    const meta = parsedAs.data;
    if (!isValidIssuerUrl(meta.issuer, allowLoopback) || meta.issuer !== issuer) {
      throw new Error(
        `Authorization server issuer mismatch: expected "${issuer}", received "${meta.issuer}".`
      );
    }
    if (
      !meta.code_challenge_methods_supported ||
      !meta.code_challenge_methods_supported.includes("S256")
    ) {
      throw new Error(
        `Authorization server "${meta.issuer}" does not advertise PKCE S256 support.`
      );
    }
    const validAuth = normalizeMetadataUrlWithPolicy(
      meta.authorization_endpoint,
      allowLoopback
    );
    const validToken = normalizeMetadataUrlWithPolicy(
      meta.token_endpoint,
      allowLoopback
    );
    if (!validAuth || !validToken) {
      throw new Error(
        `Authorization server "${meta.issuer}" advertised non-HTTPS OAuth endpoints.`
      );
    }
    if (
      meta.registration_endpoint !== undefined &&
      !normalizeMetadataUrlWithPolicy(meta.registration_endpoint, allowLoopback)
    ) {
      throw new Error(
        `Authorization server "${meta.issuer}" advertised an invalid registration endpoint.`
      );
    }
    if (
      meta.revocation_endpoint !== undefined &&
      !normalizeMetadataUrlWithPolicy(meta.revocation_endpoint, allowLoopback)
    ) {
      throw new Error(
        `Authorization server "${meta.issuer}" advertised an invalid revocation endpoint.`
      );
    }

    return {
      resource: mcpUrl,
      issuer: meta.issuer,
      authorizationUrl: meta.authorization_endpoint,
      tokenUrl: meta.token_endpoint,
      registrationUrl: meta.registration_endpoint,
      revocationUrl: meta.revocation_endpoint,
      cimdSupported: meta.client_id_metadata_document_supported === true,
      issParamSupported:
        meta.authorization_response_iss_parameter_supported === true,
      scopesSupported: meta.scopes_supported ?? prmScopes,
      challengeScope
    };
  }

  throw new Error(
    `Could not discover RFC 8414 authorization server metadata for issuer "${issuer}".`
  );
}
