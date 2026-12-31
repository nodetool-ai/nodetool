import { MCP_OAUTH_PROVIDER_IDS } from "@nodetool-ai/protocol";

/**
 * The auth-exemption allowlist predicates used by the server's `onRequest`
 * hook.
 *
 * These live in their own module so they are testable without booting the
 * server (`server.ts` is an entry point: importing it opens the database and
 * binds a port). Getting an entry wrong here is an unauthenticated read of
 * someone's data, so each predicate is deliberately an allowlist of exact
 * paths or prefixes that carry no per-caller state.
 */

/**
 * Read-only workflow GETs that carry no per-user data: the shipped example
 * templates and workflows the owner explicitly marked `access: "public"`.
 *
 * Nothing that reads the *caller's* library belongs here. The REST handlers
 * resolve identity from the (server-set) `x-user-id` header and fall back to
 * user "1" when it is absent, so an auth-exempt route serves the local user's
 * private workflows — full graph included — to anyone who can reach the port.
 * That is exactly the disclosure the "Remote access requires authentication"
 * 401 exists to prevent, so `/api/workflows`, `/api/workflows/:id`,
 * `/api/workflows/names`, `/api/workflows/tools`, and `:id/dsl-export` all
 * stay behind auth. A genuinely public workflow is still reachable
 * unauthenticated at `/api/workflows/public/:id`.
 */
export function isPublicWorkflowMetadataRequest(
  pathname: string,
  method: string
): boolean {
  if (method !== "GET") return false;
  return (
    pathname === "/api/workflows/public" ||
    pathname.startsWith("/api/workflows/public/") ||
    pathname === "/api/workflows/examples" ||
    pathname.startsWith("/api/workflows/examples/")
  );
}

/**
 * OAuth paths reachable without a session. Only the two browser redirect
 * targets qualify: the identity provider sends the user back with no
 * `Authorization` header, and the handlers authenticate the callback through
 * the single-use PKCE `state` they minted at `/start`.
 *
 * Every other `/api/oauth/*` path reads or mutates stored credentials for the
 * caller's user id, so exempting the whole prefix let an unauthenticated
 * caller enumerate linked accounts (`/tokens`), pull the linked third-party
 * profile and email (`/hf/whoami`, `/github/user`), force token refreshes, and
 * delete credentials (`/openai/disconnect`) as user "1". The OpenAI (Codex)
 * flow needs no entry: it redirects to a loopback listener this process binds,
 * not to a server route.
 */
export function isPublicOAuthRequest(
  pathname: string,
  method?: string
): boolean {
  if (
    pathname === "/api/oauth/hf/callback" ||
    pathname === "/api/oauth/github/callback" ||
    pathname === "/api/oauth/mcp/callback"
  ) {
    return true;
  }
  if (pathname === "/api/oauth/mcp/client-metadata.json") {
    return method === undefined || method === "GET" || method === "HEAD";
  }
  return MCP_OAUTH_PROVIDER_IDS.some(
    (id) => pathname === `/api/oauth/${id}/callback`
  );
}

/**
 * The two browser hops of an SSO sign-in (`routes/oidc-auth.ts`). The user has
 * no session yet on either. `/login` only redirects to the identity provider,
 * and `/callback` authenticates itself through the signed state cookie and the
 * provider's signed ID token. Without OIDC configured the routes are not
 * registered, so the exemption reaches a 404.
 */
export function isPublicOidcAuthRequest(
  pathname: string,
  method: string
): boolean {
  return (
    method === "GET" &&
    (pathname === "/api/auth/oidc/login" ||
      pathname === "/api/auth/oidc/callback")
  );
}

/**
 * The MCP OAuth 2.1 authorization-server + resource-metadata surface
 * (`docs/mcp-oauth-design.md`, `routes/oauth-as.ts`). Every one of these
 * paths authenticates on its own terms — well-known documents carry no
 * per-caller state, and `/oauth/authorize|token|register|revoke` validate a
 * client, a PKCE verifier, or a bearer token, never a session. The two
 * well-known prefixes are matched with `startsWith` so the path-aware form
 * (`…/oauth-protected-resource/mcp`) and the root form
 * (`…/oauth-protected-resource`) both clear under one entry, same as the
 * file's other prefix rules.
 *
 * `/oauth/consent` is deliberately absent: it is an SPA page, not an API
 * route, and its data comes from an authenticated tRPC call
 * (`agentAccess.getOauthRequest`) that goes through the normal auth hook.
 * Exempting it here would serve the page's HTML shell to a caller with no
 * session, which is fine, but the shell carries no data — the tRPC calls it
 * makes still require login, so there is nothing to gain and a naming
 * collision with the four API paths to avoid.
 */
function isUnderWellKnown(pathname: string, base: string): boolean {
  return pathname === base || pathname.startsWith(`${base}/`);
}

export function isPublicMcpOauthAsRequest(pathname: string): boolean {
  return (
    isUnderWellKnown(pathname, "/.well-known/oauth-protected-resource") ||
    isUnderWellKnown(pathname, "/.well-known/oauth-authorization-server") ||
    pathname === "/oauth/authorize" ||
    pathname === "/oauth/token" ||
    pathname === "/oauth/register" ||
    pathname === "/oauth/revoke" ||
    pathname === "/oauth/session/end"
  );
}

/**
 * The two routes a deployed mini app is served from: read the app, and mint
 * the short-lived session its runs go through. Both take the deployment token
 * from the path, and that token is the credential — an unguessable 24-byte
 * secret its owner minted and can revoke.
 *
 * The prefix is exact and shallow (`/api/apps/`, not `/api/applications/`) so
 * it can never widen onto the owner-scoped application routes, which read the
 * caller's own library and stay behind auth. Nothing here reads a caller's
 * identity: both handlers resolve everything from the token, and both refuse
 * outside production, where the surface does not exist at all.
 */
export function isPublicAppDeploymentRequest(
  pathname: string,
  method: string
): boolean {
  if (!pathname.startsWith("/api/apps/")) return false;
  const segments = pathname.slice("/api/apps/".length).split("/");
  if (segments[0] === "") return false;
  if (method === "GET") return segments.length === 1;
  if (method === "POST") {
    return segments.length === 2 && segments[1] === "session";
  }
  return false;
}

/**
 * The read behind a workflow's public share link. The token in the path is
 * the credential: an unguessable 24-byte secret the owner minted and can
 * revoke. Only a GET of exactly one segment qualifies, and the prefix sits
 * outside `/api/workflows/` so it can never widen onto the caller's library.
 */
export function isPublicSharedWorkflowRequest(
  pathname: string,
  method: string
): boolean {
  const prefix = "/api/shared-workflows/";
  if (method !== "GET" || !pathname.startsWith(prefix)) return false;
  const token = pathname.slice(prefix.length);
  return token.length > 0 && !token.includes("/");
}

/**
 * The reads behind a storyboard's review link: the board, and the current
 * still or clip of one of its shots. The token is the credential, as for a
 * workflow's public link. Only these two GET shapes qualify.
 */
export function isPublicSharedStoryboardRequest(
  pathname: string,
  method: string
): boolean {
  const prefix = "/api/shared-storyboards/";
  if (method !== "GET" || !pathname.startsWith(prefix)) return false;
  const segments = pathname.slice(prefix.length).split("/");
  if (segments.some((segment) => segment === "")) return false;
  if (segments.length === 1) return true;
  return (
    segments.length === 4 &&
    segments[1] === "shots" &&
    (segments[3] === "still" || segments[3] === "clip")
  );
}

/**
 * The fal callback authenticates itself with the provider's Ed25519
 * signature. Only POSTs to the exact callback shape are exempt; neighbouring
 * provider routes and arbitrary path suffixes remain behind session auth.
 */
/**
 * One file of a published game build. The signed play token in the path is the
 * credential (`lib/game-play-token.ts`), and the route re-checks that its user
 * still owns the game, so it needs no session.
 */
export function isPublicGamePlayRequest(
  pathname: string,
  method: string
): boolean {
  const prefix = "/api/game-play/";
  if ((method !== "GET" && method !== "HEAD") || !pathname.startsWith(prefix)) return false;
  const rest = pathname.slice(prefix.length);
  const slash = rest.indexOf("/");
  return slash > 0;
}

export function isPublicFalWebhookRequest(
  pathname: string,
  method: string
): boolean {
  const prefix = "/api/providers/fal/webhook/";
  if (method !== "POST" || !pathname.startsWith(prefix)) return false;
  const token = pathname.slice(prefix.length);
  return token.length > 0 && !token.includes("/");
}

/**
 * The AtlasCloud callback authenticates itself with the provider's Ed25519
 * signature over the raw body. Only POSTs to the exact callback path are
 * exempt; neighbouring provider routes stay behind session auth.
 */
export function isPublicAtlasCloudWebhookRequest(
  pathname: string,
  method: string
): boolean {
  return (
    method === "POST" && pathname === "/api/providers/atlascloud/webhook"
  );
}

/**
 * Guest sign-in (`routes/guest-access.ts`). The signed guest link is the
 * credential, and a guest has no session before they join. Only these exact
 * shapes are exempt.
 */
export function isPublicGuestRequest(
  pathname: string,
  method: string
): boolean {
  if (pathname === "/api/guest/session") {
    return method === "POST" || method === "DELETE";
  }
  const prefix = "/api/guest/links/";
  if (method !== "GET" || !pathname.startsWith(prefix)) return false;
  const link = pathname.slice(prefix.length);
  return link.length > 0 && !link.includes("/");
}

/**
 * Paths that skip session auth in the server's `onRequest` hook. Every entry
 * must carry no per-caller private state, or authenticate on its own (webhook
 * secret, OAuth PKCE state, KIE callback token, fal and AtlasCloud Ed25519
 * signatures).
 * All of these are still
 * covered by the global `@fastify/rate-limit` plugin registered before auth.
 */
export function isPublicAuthExemptRoute(
  pathname: string,
  method: string
): boolean {
  return (
    pathname === "/health" ||
    pathname === "/ready" ||
    pathname === "/api/health" ||
    pathname === "/api/config" ||
    // Sync capabilities name no user data. A client reads them before it
    // signs in. Only this exact GET is exempt: the tRPC procedure that
    // returns the same answer still passes the auth hook.
    (pathname === "/api/sync/capabilities" && method === "GET") ||
    // Anonymous analytics carry no account by design: the route must never
    // resolve a user, so it never runs the auth hook.
    (pathname === "/api/analytics/v1/events" && method === "POST") ||
    (pathname === "/api/analytics/v1/consent-prompt" && method === "POST") ||
    isPublicOAuthRequest(pathname, method) ||
    isPublicOidcAuthRequest(pathname, method) ||
    pathname === "/api/assets/packages" ||
    (pathname.startsWith("/api/assets/packages/") &&
      !pathname.startsWith("/api/assets/packages/timeline/fonts/google/")) ||
    pathname === "/api/nodes/metadata" ||
    pathname.startsWith("/api/kie/webhook") ||
    pathname.startsWith("/api/webhooks/") ||
    // Messaging-integration identity routes. Like the webhook routes, they
    // authenticate themselves — every handler requires the server's
    // NODETOOL_INTEGRATION_TOKEN, compared in constant time — and they carry
    // no per-caller session. Without that env var they are not registered at
    // all, so the exemption reaches a 404.
    pathname.startsWith("/api/integrations/") ||
    isPublicWorkflowMetadataRequest(pathname, method) ||
    isPublicAppDeploymentRequest(pathname, method) ||
    isPublicSharedWorkflowRequest(pathname, method) ||
    isPublicSharedStoryboardRequest(pathname, method) ||
    isPublicGamePlayRequest(pathname, method) ||
    isPublicGuestRequest(pathname, method) ||
    isPublicFalWebhookRequest(pathname, method) ||
    isPublicAtlasCloudWebhookRequest(pathname, method) ||
    isPublicMcpOauthAsRequest(pathname)
  );
}

/**
 * The path the router will match for `url`. find-my-way runs `decodeURI` on
 * the path before choosing a route, so `/%61pi/workflows` reaches the
 * `/api/workflows` handler. Every auth decision must test this decoded form,
 * never the raw `req.url`. Returns null for malformed escapes, which the
 * router refuses anyway, and for a raw `#`, so such a path never matches an
 * auth exemption.
 */
export function routedPathname(url: string): string | null {
  const raw = url.split("?")[0] ?? "/";
  // A raw `#` is never valid in a request-target, and the router may stop at
  // it while a suffix check here would not. Refuse to classify such a path.
  if (raw.includes("#")) return null;
  try {
    return decodeURI(raw);
  } catch {
    return null;
  }
}

/**
 * GETs the bundled frontend serves without auth: anything outside the API,
 * WebSocket, OpenAI-compatible, tRPC and MCP prefixes. `GET /mcp` is the MCP
 * SSE stream, so it stays behind auth to bind the session's user. A path that
 * does not decode is never treated as a static asset, and neither is one in
 * absolute form (`GET http://host/api/...`) or with a doubled leading slash:
 * neither starts with a prefix below, yet the router can still resolve it
 * to an API route.
 */
export function isStaticAppRequest(
  pathname: string | null,
  method: string
): boolean {
  if (pathname === null || method !== "GET") return false;
  if (!pathname.startsWith("/") || pathname.startsWith("//")) return false;
  return !["/api", "/ws", "/v1", "/trpc", "/mcp"].some((prefix) =>
    pathname.startsWith(prefix)
  );
}
