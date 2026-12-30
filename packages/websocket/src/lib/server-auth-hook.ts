/**
 * Production Fastify `onRequest` authentication hook shared by `server.ts`
 * and integration tests.
 *
 * Keeping the hook in its own module lets integration tests mount the exact
 * production authentication middleware without importing `server.ts` (which
 * opens the database and binds a port at module load time).
 */

import type { FastifyReply, FastifyRequest } from "fastify";
import type {} from "../types/fastify.js";
import { AccessToken, isAccessToken } from "@nodetool-ai/models";
import {
  type AppSessionTokenProvider,
  type DelegatedTokenProvider,
  type FileUserManager,
  type GuestSessionTokenProvider,
  type LocalAuthProvider,
  type OidcSessionTokenProvider,
  type SupabaseAuthProvider,
  isAppSessionToken,
  isDelegatedToken,
  isOidcSessionToken
} from "@nodetool-ai/auth";
import {
  isExtensionBridgeAvailable,
  isExtensionBridgeRoute
} from "./extension-bridge.js";
import {
  isPublicAuthExemptRoute,
  isStaticAppRequest,
  routedPathname
} from "./public-routes.js";
import { matchesServerAuthToken } from "./server-auth-token.js";
import {
  denyUnauthorized,
  denyWithStatus,
  isWebSocketUpgrade
} from "./ws-upgrade.js";
import {
  isLocalHostHeader,
  isLoopbackAddress,
  isTrustedLocalAddress
} from "./localhost-trust.js";
import {
  LOCAL_CLIENT_TOKEN_HEADER,
  isLocalClientRequest
} from "./local-client-origin.js";
import { decideGuestBearer, guestOfMediaRead } from "./guest-access.js";
import { appDeploymentsEnabled } from "./app-deployment-service.js";
import { mcpBearerChallenge } from "../oauth/gate.js";
import { decideOauthBearer } from "../oauth/bearer.js";
import {
  isSdkV1AuthenticationRequired,
  isSdkV1DiscoveryRequest
} from "../sdk/sdk-route-policy.js";

export interface ServerAuthHookLogger {
  warn(message: string, meta?: Record<string, unknown>): void;
}

export interface ServerAuthHookOptions {
  readonly enforceAuth: boolean;
  readonly hasStaticApp: boolean | (() => boolean);
  readonly guestSessionProvider: GuestSessionTokenProvider;
  readonly trustLocalhost: boolean;
  readonly trustLocalNetworks: string[];
  readonly allowedHosts: string[];
  readonly localClientToken: string | null;
  readonly supabaseMode: boolean;
  readonly supabaseProvider: SupabaseAuthProvider | null;
  readonly oidcMode: boolean;
  readonly oidcSessionProvider: OidcSessionTokenProvider | null;
  readonly localProvider: LocalAuthProvider | null;
  readonly appSessionProvider: AppSessionTokenProvider;
  readonly delegatedProvider: DelegatedTokenProvider | null;
  readonly serverAuthToken: string | null;
  readonly apiUsers: FileUserManager | null;
  readonly log?: ServerAuthHookLogger;
}

export type ServerAuthHook = (
  req: FastifyRequest,
  reply: FastifyReply
) => Promise<void>;

/**
 * Create the production Fastify `onRequest` authentication hook.
 */
export function createServerAuthHook(
  options: ServerAuthHookOptions
): ServerAuthHook {
  const {
    enforceAuth,
    hasStaticApp,
    guestSessionProvider,
    trustLocalhost,
    trustLocalNetworks,
    allowedHosts,
    localClientToken,
    supabaseMode,
    supabaseProvider,
    oidcMode,
    oidcSessionProvider,
    localProvider,
    appSessionProvider,
    delegatedProvider,
    serverAuthToken,
    apiUsers,
    log
  } = options;

  let warnedForeignHost = false;
  let warnedForeignOrigin = false;

  return async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
    // Let CORS preflight through — the @fastify/cors plugin handles OPTIONS responses
    if (req.method === "OPTIONS") return;

    // Public routes — no auth required (still rate-limited globally above).
    // Match the decoded path the router uses, or `/%61pi/...` skips auth.
    const pathname = routedPathname(req.url);
    if (
      pathname !== null &&
      (isPublicAuthExemptRoute(pathname, req.method) ||
        (isExtensionBridgeAvailable() &&
          isExtensionBridgeRoute(pathname, req.method)) ||
        (isSdkV1DiscoveryRequest(pathname, req.method) &&
          !isSdkV1AuthenticationRequired(process.env, enforceAuth)))
    ) {
      return;
    }

    // Static frontend assets don't require auth (served by fastifyStatic).
    const staticApp =
      typeof hasStaticApp === "function" ? hasStaticApp() : hasStaticApp;
    if (staticApp && isStaticAppRequest(pathname, req.method)) {
      return;
    }

    // A guest session (`ntg_`) is decided before the local bypass below. A guest
    // who reaches a local server through a tunnel or a proxy arrives from
    // loopback, and must not become the local owner. A bad one is refused as
    // itself and never falls through, for the same reason.
    const guest = await decideGuestBearer(req, pathname, guestSessionProvider);
    if (guest.kind === "grant") {
      req.userId = guest.userId;
      req.authKind = "guest";
      req.authToken = guest.token;
      return;
    }
    if (guest.kind === "deny") {
      if (guest.status === 403) {
        denyWithStatus(req, reply, 403, { error: guest.error });
      } else {
        denyUnauthorized(req, reply, { error: guest.error });
      }
      return;
    }

    // req.ip reflects X-Forwarded-For only when the request arrived through a
    // configured trusted proxy (see NODETOOL_TRUSTED_PROXIES); otherwise it is
    // the unspoofable socket peer address.
    const clientIp = req.ip;

    // Loopback connections bypass auth as user "1" only when explicitly trusted.
    // Behind a reverse proxy/container/SSH tunnel the proxy itself connects from
    // loopback, so this is gated by NODETOOL_TRUST_LOCALHOST (off by default when
    // auth is enforced). Docker's bridge NAT means the peer is the gateway rather
    // than loopback, so NODETOOL_TRUST_LOCAL_NETWORKS additionally trusts that
    // source range (Local mode only).
    //
    // The bypass also requires a `Host` that names this machine. Under DNS
    // rebinding a website's own domain resolves to 127.0.0.1, so its requests
    // arrive from loopback but carry its domain as `Host`. It also requires that
    // a browser caller be the user's own client, judged by `Origin` or the
    // desktop app's launch token, since any open page can reach loopback. Both
    // failures fall through to token auth below.
    if (
      (trustLocalhost && isLoopbackAddress(clientIp)) ||
      isTrustedLocalAddress(clientIp, trustLocalNetworks)
    ) {
      const presented = req.headers[LOCAL_CLIENT_TOKEN_HEADER];
      const fetchSite = req.headers["sec-fetch-site"];
      const fromLocalClient = isLocalClientRequest({
        origin: req.headers.origin,
        host: req.headers.host,
        presentedToken: typeof presented === "string" ? presented : undefined,
        expectedToken: localClientToken,
        fetchSite: typeof fetchSite === "string" ? fetchSite : undefined
      });
      const localHost = isLocalHostHeader(req.headers.host, allowedHosts);
      if (localHost && fromLocalClient) {
        req.userId = "1";
        req.authKind = "local";
        return;
      }
      if (localHost && !warnedForeignOrigin) {
        warnedForeignOrigin = true;
        log?.warn(
          "Refused the local trust bypass for a browser page from another origin. " +
            "Add the origin to NODETOOL_ALLOWED_ORIGINS if it is your own client.",
          { origin: req.headers.origin?.slice(0, 255) }
        );
      }
      if (!localHost && !warnedForeignHost) {
        warnedForeignHost = true;
        log?.warn(
          "Refused the local trust bypass for a Host that is not this machine. " +
            "Add the name to NODETOOL_ALLOWED_HOSTS if you reach this server by it.",
          { host: req.headers.host?.slice(0, 255) }
        );
      }
    }

    // Extract token from the appropriate source
    const isWs = isWebSocketUpgrade(req);
    const searchParams = new URLSearchParams(req.url.split("?")[1] ?? "");
    const provider = supabaseProvider ?? oidcSessionProvider ?? localProvider!;
    const token = isWs
      ? provider.extractTokenFromWs(
          req.headers as Record<string, string>,
          searchParams
        )
      : provider.extractTokenFromHeaders(req.headers as Record<string, string>);

    // A guest's `<img>` and `<video>` requests carry the media cookie only.
    if (!token) {
      const mediaGuest = await guestOfMediaRead(
        req,
        pathname,
        guestSessionProvider
      );
      if (mediaGuest) {
        req.userId = mediaGuest;
        req.authKind = "guest";
        return;
      }
    }

    // Bearer credentials of this server's OAuth flow, decided by prefix
    // (`oauth/bearer.ts`). MCP access tokens (`nta_`) authorize `/mcp` ONLY —
    // the audience binding is structural, not claim-parsing
    // (docs/mcp-oauth-design.md § "Token model and storage"). Native device
    // session tokens (`ntd_`) authorize every route (including `/mcp`), and mark
    // the request with `nativeSessionId` so procedures that create credentials can
    // refuse it. Refresh tokens and revocation handles are never bearer
    // credentials. A denied one is never passed to the checks below: that
    // would let an audience-scoped credential be probed against the API.
    if (token) {
      // The method decides whether a native token may be answered from the
      // cache: a write never is.
      const decision = await decideOauthBearer(token, pathname ?? "/", req.method);
      if (decision.kind === "grant") {
        req.userId = decision.userId;
        req.authKind = decision.nativeSessionId ? "native" : "mcp";
        req.authToken = token;
        req.nativeSessionId = decision.nativeSessionId;
        req.nativeTokenExpiresAt = decision.nativeTokenExpiresAt;
        return;
      }
      if (decision.kind === "deny") {
        denyUnauthorized(
          req,
          reply,
          { error: "invalid_token" },
          decision.challenge
        );
        return;
      }
    }

    // Access tokens (`ntk_`) are the credential a person mints in the app and
    // pastes into an MCP client's config. They authenticate in every auth mode,
    // including local: a self-hoster exposing /mcp beyond loopback should be
    // able to hand out a revocable per-agent token rather than widen
    // NODETOOL_TRUST_LOCAL_NETWORKS. A token that fails here falls through, so
    // an expired or revoked one is refused by the mode's own rules.
    if (token && isAccessToken(token)) {
      const accessToken = await AccessToken.verify(token);
      if (accessToken) {
        req.userId = accessToken.user_id;
        req.authKind = "access_token";
        req.authToken = token;
        void accessToken.touch().catch(() => {
          // last_used_at is a convenience for the revoke UI; a failed write
          // must not fail the request it was recording.
        });
        return;
      }
    }

    // A deployed mini app's session token (`nda_`) authenticates a visitor who
    // has the app's hidden URL. It carries the owner's user id *and* the one
    // application it may act on, and its whole point is that it reaches nothing
    // else — so the confinement is applied right here, at the door, rather than
    // trusted to every handler downstream. `/ws` is the only path it opens.
    if (token && isAppSessionToken(token)) {
      const session = await appSessionProvider.verifyToken(token);
      if (
        session.ok &&
        session.applicationId &&
        session.userId &&
        appDeploymentsEnabled() &&
        pathname === "/ws"
      ) {
        req.userId = session.userId;
        req.authKind = "app_session";
        req.authToken = token;
        req.appSession = {
          applicationId: session.applicationId,
          version: session.applicationVersion ?? 0
        };
        return;
      }
      denyUnauthorized(req, reply, { error: "Unauthorized" });
      return;
    }

    // Delegated tokens (a messaging bridge acting as the linked user) are
    // checked only when they announce themselves by prefix. Anything else —
    // including a delegated token that is expired or tampered with — falls
    // through to the configured provider, which rejects it.
    if (delegatedProvider && token && isDelegatedToken(token)) {
      const delegated = await delegatedProvider.verifyToken(token);
      if (delegated.ok) {
        req.userId = delegated.userId ?? null;
        req.authKind = "delegated";
        req.authToken = token;
        return;
      }
    }

    // /mcp gets a WWW-Authenticate challenge on every unauthenticated/invalid
    // denial below it — but only when the OAuth flow can actually complete
    // (see mcpBearerChallenge). Every other path is unaffected.
    const challenge = pathname?.startsWith("/mcp")
      ? mcpBearerChallenge()
      : undefined;

    if (supabaseMode) {
      if (!token) {
        denyUnauthorized(req, reply, { error: "Unauthorized" }, challenge);
        return;
      }
      const result = await supabaseProvider!.verifyToken(token);
      if (!result.ok) {
        denyUnauthorized(
          req,
          reply,
          { error: result.error ?? "Unauthorized" },
          challenge
        );
        return;
      }
      req.userId = result.userId ?? null;
      req.authKind = "session";
      req.authToken = token;
      return;
    }

    if (oidcMode) {
      if (!token || !isOidcSessionToken(token)) {
        denyUnauthorized(req, reply, { error: "Unauthorized" }, challenge);
        return;
      }
      const result = await oidcSessionProvider!.verifyToken(token);
      if (!result.ok) {
        denyUnauthorized(
          req,
          reply,
          { error: result.error ?? "Unauthorized" },
          challenge
        );
        return;
      }
      req.userId = result.userId ?? null;
      req.authKind = "session";
      req.authToken = token;
      return;
    }

    if (matchesServerAuthToken(token, serverAuthToken)) {
      req.userId = "1";
      req.authKind = "server_token";
      req.authToken = token;
      return;
    }

    const apiUser =
      token && apiUsers ? await apiUsers.verifyToken(token) : null;
    if (apiUser) {
      req.userId = apiUser.id;
      req.authKind = "api_user";
      req.authToken = token;
      return;
    }

    denyUnauthorized(
      req,
      reply,
      { error: "Remote access requires authentication" },
      challenge
    );
  };
}
