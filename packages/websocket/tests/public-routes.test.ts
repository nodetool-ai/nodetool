/**
 * The auth-exemption allowlist is the boundary between "anyone who can reach
 * the port" and the local user's data, so these tests pin down exactly which
 * paths skip authentication.
 */
import { describe, it, expect } from "vitest";
import {
  isPublicAppDeploymentRequest,
  isPublicGamePlayRequest,
  isPublicMcpOauthAsRequest,
  isPublicOAuthRequest,
  isPublicOidcAuthRequest,
  isPublicSharedStoryboardRequest,
  isPublicSharedWorkflowRequest,
  isPublicWorkflowMetadataRequest,
  isPublicAuthExemptRoute,
  isStaticAppRequest,
  routedPathname
} from "../src/lib/public-routes.js";

describe("isPublicWorkflowMetadataRequest", () => {
  it("exempts shipped examples and explicitly-public workflows", () => {
    for (const path of [
      "/api/workflows/public",
      "/api/workflows/public/wf-123",
      "/api/workflows/examples",
      "/api/workflows/examples/search",
      "/api/workflows/examples/thumbnails/foo.png"
    ]) {
      expect(isPublicWorkflowMetadataRequest(path, "GET")).toBe(true);
    }
  });

  it("keeps the caller's own library behind auth", () => {
    // These resolve identity from the server-set x-user-id header and fall
    // back to user "1", so exempting them discloses private workflows —
    // graph included — to any unauthenticated caller.
    for (const path of [
      "/api/workflows",
      "/api/workflows/",
      "/api/workflows/wf-123",
      "/api/workflows/names",
      "/api/workflows/tools",
      "/api/workflows/wf-123/dsl-export"
    ]) {
      expect(isPublicWorkflowMetadataRequest(path, "GET")).toBe(false);
    }
  });

  it("does not exempt a private id that merely starts with a public prefix", () => {
    // `publications` / `examples-of-mine` share a prefix with the allowlist
    // but are ordinary workflow ids, so a startsWith check without the
    // trailing separator would leak them.
    expect(
      isPublicWorkflowMetadataRequest("/api/workflows/publications", "GET")
    ).toBe(false);
    expect(
      isPublicWorkflowMetadataRequest("/api/workflows/examples-of-mine", "GET")
    ).toBe(false);
  });

  it("never exempts a mutation", () => {
    for (const method of ["POST", "PUT", "DELETE", "PATCH"]) {
      expect(
        isPublicWorkflowMetadataRequest("/api/workflows/public", method)
      ).toBe(false);
    }
  });
});

describe("isPublicAuthExemptRoute", () => {
  it("exempts health, config, metadata, webhooks, and public workflow reads", () => {
    for (const path of [
      "/health",
      "/ready",
      "/api/health",
      "/api/config",
      "/api/assets/packages",
      "/api/assets/packages/nodetool-base/foo.png",
      "/api/nodes/metadata",
      "/api/kie/webhook/callback",
      "/api/webhooks/tok-abc",
      "/api/workflows/public/wf-1"
    ]) {
      expect(isPublicAuthExemptRoute(path, "GET")).toBe(true);
    }
    expect(isPublicAuthExemptRoute("/api/webhooks/tok-abc", "POST")).toBe(true);
  });

  it("exempts the integration routes, which carry their own service token", () => {
    expect(
      isPublicAuthExemptRoute("/api/integrations/telegram/token", "POST")
    ).toBe(true);
    expect(
      isPublicAuthExemptRoute("/api/integrations/telegram/link", "DELETE")
    ).toBe(true);
    // Not a prefix match on the bare word: only the route family is exempt.
    expect(isPublicAuthExemptRoute("/api/integrations", "GET")).toBe(false);
  });

  it("keeps private workflow library paths behind auth", () => {
    expect(isPublicAuthExemptRoute("/api/workflows/wf-123", "GET")).toBe(false);
  });
});

describe("isPublicOAuthRequest", () => {
  it("exempts only the browser redirect callback targets and CIMD metadata GET", () => {
    for (const path of [
      "/api/oauth/hf/callback",
      "/api/oauth/github/callback",
      "/api/oauth/mcp/callback",
      "/api/oauth/higgsfield/callback",
      "/api/oauth/runway/callback",
      "/api/oauth/pika/callback",
      "/api/oauth/krea/callback"
    ]) {
      expect(isPublicOAuthRequest(path), path).toBe(true);
    }
    expect(
      isPublicOAuthRequest("/api/oauth/mcp/client-metadata.json", "GET")
    ).toBe(true);
    expect(
      isPublicAuthExemptRoute("/api/oauth/mcp/client-metadata.json", "GET")
    ).toBe(true);
    expect(
      isPublicAuthExemptRoute("/api/oauth/mcp/client-metadata.json", "HEAD")
    ).toBe(true);
    expect(
      isPublicAuthExemptRoute("/api/oauth/mcp/client-metadata.json", "POST")
    ).toBe(false);
  });

  it("keeps credential read/write paths behind auth", () => {
    for (const path of [
      "/api/oauth/hf/start",
      "/api/oauth/hf/tokens",
      "/api/oauth/hf/refresh",
      "/api/oauth/hf/whoami",
      "/api/oauth/github/start",
      "/api/oauth/github/tokens",
      "/api/oauth/github/user",
      "/api/oauth/openai/start",
      "/api/oauth/openai/tokens",
      "/api/oauth/openai/disconnect",
      "/api/oauth/mcp/start",
      "/api/oauth/mcp/complete",
      "/api/oauth/mcp/status",
      "/api/oauth/mcp/disconnect",
      "/api/oauth/higgsfield/start",
      "/api/oauth/higgsfield/status",
      "/api/oauth/higgsfield/tokens",
      "/api/oauth/higgsfield/disconnect",
      "/api/oauth/higgsfield/tools",
      "/api/oauth/runway/start",
      "/api/oauth/runway/tokens",
      "/api/oauth/runway/disconnect",
      "/api/oauth/runway/tools",
      "/api/oauth/pika/start",
      "/api/oauth/pika/tokens",
      "/api/oauth/pika/disconnect",
      "/api/oauth/pika/tools",
      "/api/oauth/krea/start",
      "/api/oauth/krea/tokens",
      "/api/oauth/krea/disconnect",
      "/api/oauth/krea/tools"
    ]) {
      expect(isPublicOAuthRequest(path), path).toBe(false);
      expect(isPublicAuthExemptRoute(path, "GET"), path).toBe(false);
      expect(isPublicAuthExemptRoute(path, "POST"), path).toBe(false);
    }
  });
});

describe("isPublicOidcAuthRequest", () => {
  it("exempts the two GET hops of an SSO sign-in", () => {
    expect(isPublicOidcAuthRequest("/api/auth/oidc/login", "GET")).toBe(true);
    expect(isPublicOidcAuthRequest("/api/auth/oidc/callback", "GET")).toBe(true);
    expect(isPublicAuthExemptRoute("/api/auth/oidc/callback", "GET")).toBe(true);
  });

  it("exempts nothing else under the prefix, and no other method", () => {
    for (const path of [
      "/api/auth/oidc",
      "/api/auth/oidc/",
      "/api/auth/oidc/login/extra",
      "/api/auth/oidc/session",
      "/api/auth/other"
    ]) {
      expect(isPublicOidcAuthRequest(path, "GET")).toBe(false);
      expect(isPublicAuthExemptRoute(path, "GET")).toBe(false);
    }
    expect(isPublicOidcAuthRequest("/api/auth/oidc/callback", "POST")).toBe(false);
  });
});

describe("isPublicAppDeploymentRequest", () => {
  it("exempts reading a deployed app and minting its run session", () => {
    expect(isPublicAppDeploymentRequest("/api/apps/tok3n", "GET")).toBe(true);
    expect(
      isPublicAppDeploymentRequest("/api/apps/tok3n/session", "POST")
    ).toBe(true);
  });

  it("exempts nothing deeper or differently shaped", () => {
    // A token is one path segment; anything below it is a route that does not
    // exist, and exempting it would widen the hole ahead of the code.
    expect(isPublicAppDeploymentRequest("/api/apps/tok3n/runs", "GET")).toBe(
      false
    );
    expect(isPublicAppDeploymentRequest("/api/apps/tok3n/session", "GET")).toBe(
      false
    );
    expect(isPublicAppDeploymentRequest("/api/apps/tok3n", "POST")).toBe(false);
    expect(isPublicAppDeploymentRequest("/api/apps/tok3n", "DELETE")).toBe(
      false
    );
    expect(isPublicAppDeploymentRequest("/api/apps/", "GET")).toBe(false);
    expect(isPublicAppDeploymentRequest("/api/apps", "GET")).toBe(false);
    expect(
      isPublicAppDeploymentRequest("/api/apps/tok3n/runs/session", "POST")
    ).toBe(false);
    expect(
      isPublicAppDeploymentRequest("/api/apps/tok3n/session/", "POST")
    ).toBe(false);
    expect(
      isPublicAppDeploymentRequest("/api/apps//session", "POST")
    ).toBe(false);
  });

  it("never reaches the owner-scoped application routes", () => {
    for (const path of [
      "/api/applications",
      "/api/applications/app-1",
      "/api/applications/app-1/released-document",
      "/api/apps-private/app-1"
    ]) {
      expect(isPublicAppDeploymentRequest(path, "GET")).toBe(false);
      expect(isPublicAuthExemptRoute(path, "GET")).toBe(false);
      expect(isPublicAuthExemptRoute(path, "POST")).toBe(false);
    }
  });

  it("is reachable through the top-level allowlist", () => {
    expect(isPublicAuthExemptRoute("/api/apps/tok3n", "GET")).toBe(true);
    expect(isPublicAuthExemptRoute("/api/apps/tok3n/session", "POST")).toBe(
      true
    );
  });
});

describe("isPublicSharedWorkflowRequest", () => {
  it("exempts reading a workflow through its public share token", () => {
    expect(
      isPublicSharedWorkflowRequest("/api/shared-workflows/tok3n", "GET")
    ).toBe(true);
    expect(
      isPublicAuthExemptRoute("/api/shared-workflows/tok3n", "GET")
    ).toBe(true);
  });

  it("exempts nothing deeper, empty, or mutating", () => {
    for (const [path, method] of [
      ["/api/shared-workflows/", "GET"],
      ["/api/shared-workflows", "GET"],
      ["/api/shared-workflows/tok3n/graph", "GET"],
      ["/api/shared-workflows/tok3n", "POST"],
      ["/api/shared-workflows/tok3n", "DELETE"]
    ] as const) {
      expect(isPublicSharedWorkflowRequest(path, method)).toBe(false);
      expect(isPublicAuthExemptRoute(path, method)).toBe(false);
    }
  });
});

describe("isPublicSharedStoryboardRequest", () => {
  it("exempts the board and a shot's still or clip behind a review token", () => {
    for (const path of [
      "/api/shared-storyboards/tok3n",
      "/api/shared-storyboards/tok3n/shots/s1/still",
      "/api/shared-storyboards/tok3n/shots/s1/clip"
    ]) {
      expect(isPublicSharedStoryboardRequest(path, "GET")).toBe(true);
      expect(isPublicAuthExemptRoute(path, "GET")).toBe(true);
    }
  });

  it("exempts nothing else under the prefix, and nothing mutating", () => {
    for (const [path, method] of [
      ["/api/shared-storyboards/", "GET"],
      ["/api/shared-storyboards", "GET"],
      ["/api/shared-storyboards/tok3n/", "GET"],
      ["/api/shared-storyboards/tok3n/shots", "GET"],
      ["/api/shared-storyboards/tok3n/shots/s1", "GET"],
      ["/api/shared-storyboards/tok3n/shots/s1/takes", "GET"],
      ["/api/shared-storyboards/tok3n/shots//still", "GET"],
      ["/api/shared-storyboards/tok3n/assets/s1/still", "GET"],
      ["/api/shared-storyboards/tok3n/shots/s1/still/x", "GET"],
      ["/api/shared-storyboards/tok3n", "POST"],
      ["/api/shared-storyboards/tok3n/shots/s1/still", "DELETE"],
      ["/api/storyboards/tok3n", "GET"]
    ] as const) {
      expect(isPublicSharedStoryboardRequest(path, method)).toBe(false);
      expect(isPublicAuthExemptRoute(path, method)).toBe(false);
    }
  });
});

describe("routedPathname", () => {
  it("decodes the path the way the router does", () => {
    expect(routedPathname("/%61pi/workflows?x=1")).toBe("/api/workflows");
    expect(routedPathname("/%77s")).toBe("/ws");
    // Reserved characters stay encoded, as in find-my-way.
    expect(routedPathname("/api/a%2Fb")).toBe("/api/a%2Fb");
  });

  it("returns null for malformed escapes", () => {
    expect(routedPathname("/api/storage/%E0%A4%A")).toBeNull();
  });

  it("returns null for a raw '#', so a suffix cannot select an exemption", () => {
    expect(routedPathname("/api/workflows/abc#/interface")).toBeNull();
    // The encoded form stays encoded and is still classified.
    expect(routedPathname("/api/workflows/abc%23/interface")).toBe(
      "/api/workflows/abc%23/interface"
    );
  });
});

describe("isStaticAppRequest", () => {
  it("serves frontend paths without auth", () => {
    expect(isStaticAppRequest("/", "GET")).toBe(true);
    expect(isStaticAppRequest("/assets/index.js", "GET")).toBe(true);
  });

  it("keeps absolute-form and doubled-slash targets behind auth", () => {
    for (const url of [
      "http://localhost:7777/api/workflows",
      "https://example.com/ws",
      "//api/workflows",
      "api/workflows"
    ]) {
      expect(isStaticAppRequest(routedPathname(url), "GET")).toBe(false);
    }
  });

  it("keeps percent-encoded API and WebSocket paths behind auth", () => {
    for (const url of [
      "/%61pi/workflows",
      "/%77s",
      "/%74rpc/workflows.list",
      "/%6Dcp",
      "/%76%31/chat/completions"
    ]) {
      expect(isStaticAppRequest(routedPathname(url), "GET")).toBe(false);
    }
  });

  it("never treats an undecodable path or a non-GET as static", () => {
    expect(isStaticAppRequest(null, "GET")).toBe(false);
    expect(isStaticAppRequest("/index.html", "POST")).toBe(false);
  });
});

describe("isPublicGamePlayRequest", () => {
  it("exempts reading one file under a play token", () => {
    for (const path of ["/api/game-play/tok3n.sig/index.html", "/api/game-play/tok3n.sig/assets/a.png"]) {
      expect(isPublicGamePlayRequest(path, "GET")).toBe(true);
      expect(isPublicAuthExemptRoute(path, "GET")).toBe(true);
    }
    expect(isPublicGamePlayRequest("/api/game-play/tok3n.sig/index.html", "HEAD")).toBe(true);
  });

  it("exempts no bare token, no mutation, and no other game route", () => {
    for (const [path, method] of [
      ["/api/game-play/", "GET"],
      ["/api/game-play/tok3n", "GET"],
      ["/api/game-play//index.html", "GET"],
      ["/api/game-play/tok3n/index.html", "POST"],
      ["/api/games/abc/export-zip", "GET"]
    ] as const) {
      expect(isPublicGamePlayRequest(path, method)).toBe(false);
      expect(isPublicAuthExemptRoute(path, method)).toBe(false);
    }
  });
});

describe("isPublicMcpOauthAsRequest", () => {
  it("exempts the four API paths and both well-known documents", () => {
    for (const path of [
      "/oauth/authorize",
      "/oauth/token",
      "/oauth/register",
      "/oauth/revoke",
      "/.well-known/oauth-protected-resource",
      "/.well-known/oauth-protected-resource/mcp",
      "/.well-known/oauth-protected-resource/base/mcp",
      "/.well-known/oauth-authorization-server",
      "/.well-known/oauth-authorization-server/base"
    ]) {
      expect(isPublicMcpOauthAsRequest(path), path).toBe(true);
    }
  });

  it("exempts no sibling that merely shares a well-known prefix", () => {
    for (const path of [
      "/.well-known/oauth-protected-resourcex",
      "/.well-known/oauth-protected-resource-evil",
      "/.well-known/oauth-protected-resource.json",
      "/.well-known/oauth-authorization-serverx",
      "/.well-known/oauth-authorization-server.json"
    ]) {
      expect(isPublicMcpOauthAsRequest(path), path).toBe(false);
    }
  });

  it("keeps the consent page and other oauth paths behind auth", () => {
    for (const path of ["/oauth/consent", "/oauth/token/", "/oauth", "/"]) {
      expect(isPublicMcpOauthAsRequest(path), path).toBe(false);
    }
  });
});
