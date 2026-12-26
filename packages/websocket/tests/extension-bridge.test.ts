import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import websocket from "@fastify/websocket";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  EXTENSION_ID,
  ExtensionCdpClient,
  createSocketChannel,
  getBridgeStatus,
  notifyBridgeUpdate,
  registerExtensionHub
} from "@nodetool-ai/browser";
import { appRouter } from "../src/trpc/router.js";
import { createCallerFactory } from "../src/trpc/index.js";
import type { Context } from "../src/trpc/context.js";
import {
  buildExtensionPairInfo,
  getOrCreateExtensionBridgeToken,
  isExtensionBridgeAvailable,
  isExtensionBridgeRoute,
  registerExtensionBridgeRoutes,
  setExtensionBridgePort,
  verifyExtensionBridgeToken
} from "../src/lib/extension-bridge.js";

function waitForClose(ws: WebSocket): Promise<{ code: number; reason: string }> {
  return new Promise((resolve) => {
    ws.addEventListener(
      "close",
      (ev) => resolve({ code: ev.code, reason: ev.reason }),
      { once: true }
    );
  });
}

function waitForOpen(ws: WebSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    ws.addEventListener("open", () => resolve(), { once: true });
    ws.addEventListener("error", () => reject(new Error("WebSocket failed to open")), {
      once: true
    });
  });
}

describe("extension-bridge local WebSocket hub and pairing", () => {
  let tmpDir: string;
  let tokenPath: string;
  let app: FastifyInstance | null = null;

  beforeEach(() => {
    tmpDir = mkdtempSync(path.join(tmpdir(), "nt-ext-bridge-"));
    tokenPath = path.join(tmpDir, "extension-bridge-token");
    vi.unstubAllEnvs();
    vi.stubEnv("NODETOOL_BROWSER_BRIDGE_SOCKET", path.join(tmpDir, "missing.sock"));
    setExtensionBridgePort(null);
    registerExtensionHub(null);
  });

  afterEach(async () => {
    if (app) {
      await app.close();
      app = null;
    }
    vi.unstubAllEnvs();
    setExtensionBridgePort(null);
    registerExtensionHub(null);
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("persists a 32-byte hex token with 0600 permissions and compares in constant time", () => {
    const token = getOrCreateExtensionBridgeToken({ tokenPath });
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(getOrCreateExtensionBridgeToken({ tokenPath })).toBe(token);
    if (process.platform !== "win32") {
      expect(statSync(tokenPath).mode & 0o777).toBe(0o600);
    }

    expect(verifyExtensionBridgeToken(token, token)).toBe(true);
    expect(verifyExtensionBridgeToken("wrong", token)).toBe(false);
    expect(verifyExtensionBridgeToken("", token)).toBe(false);
    expect(verifyExtensionBridgeToken(null, token)).toBe(false);

    vi.stubEnv("NODETOOL_EXTENSION_TOKEN", "custom-env-token");
    expect(getOrCreateExtensionBridgeToken({ tokenPath })).toBe("custom-env-token");
  });

  it("builds hash-based pairInfo using the bound port and refuses on cloud profile", () => {
    setExtensionBridgePort(8123);
    const info = buildExtensionPairInfo({ tokenPath });
    expect(info.wsUrl).toBe("ws://127.0.0.1:8123/ws/extension");
    expect(info.extensionId).toBe(EXTENSION_ID);
    const parsed = new URL(info.pairUrl);
    expect(parsed.origin).toBe("http://127.0.0.1:8123");
    expect(parsed.pathname).toBe("/api/extension/pair");
    expect(parsed.search).toBe("");
    const hash = new URLSearchParams(parsed.hash.slice(1));
    expect(hash.get("ws")).toBe(info.wsUrl);
    expect(hash.get("token")).toBe(info.token);
    expect(hash.get("ext")).toBe(EXTENSION_ID);

    expect(isExtensionBridgeRoute("/ws/extension", "GET")).toBe(true);
    expect(isExtensionBridgeRoute("/api/extension/pair", "GET")).toBe(true);
    expect(isExtensionBridgeRoute("/api/extension/pair", "POST")).toBe(false);

    vi.stubEnv("NODETOOL_NODE_PROFILE", "cloud");
    expect(() => buildExtensionPairInfo({ tokenPath })).toThrow(/local NodeTool server/i);
  });

  it("enforces token auth (4001), cloud guard (4003), and full WS CDP relay on /ws/extension", async () => {
    app = Fastify({ logger: false });
    await app.register(websocket);
    registerExtensionBridgeRoutes(app, { tokenPath });
    await app.listen({ host: "127.0.0.1", port: 0 });
    const address = app.server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const token = getOrCreateExtensionBridgeToken({ tokenPath });

    // Missing token -> 4001.
    const missing = new WebSocket(`ws://127.0.0.1:${port}/ws/extension`);
    const missingClose = await waitForClose(missing);
    expect(missingClose.code).toBe(4001);

    // Wrong token -> 4001.
    const wrong = new WebSocket(`ws://127.0.0.1:${port}/ws/extension?token=badtoken`);
    const wrongClose = await waitForClose(wrong);
    expect(wrongClose.code).toBe(4001);

    // Valid token -> connects, handshakes, and relays CDP + update_available.
    const ext = new WebSocket(
      `ws://127.0.0.1:${port}/ws/extension?token=${encodeURIComponent(token)}`
    );
    const receivedByExt: Array<Record<string, unknown>> = [];
    ext.addEventListener("message", (ev) => {
      receivedByExt.push(JSON.parse(String(ev.data)) as Record<string, unknown>);
    });
    await waitForOpen(ext);
    ext.send(
      JSON.stringify({
        kind: "hello",
        version: "3.0.0",
        protocolVersion: 2,
        capabilities: ["cdp", "multi-session"]
      })
    );
    ext.send(JSON.stringify({ kind: "ping", ts: 77 }));

    await vi.waitFor(async () => {
      expect(await getBridgeStatus()).toEqual({
        connected: true,
        version: "3.0.0",
        hostSupportsVersion: true,
        transport: "websocket"
      });
    });
    await vi.waitFor(() => {
      expect(receivedByExt).toContainEqual({ kind: "pong", ts: 77 });
    });

    // End-to-end ExtensionCdpClient over createSocketChannel() -> registered WS hub.
    const cdp = new ExtensionCdpClient(createSocketChannel(), { sessionId: "s1" });
    const attachPromise = cdp.attach(5_000, { urlMatch: "flow.google.com" });
    await vi.waitFor(() => {
      expect(receivedByExt.some((frame) => frame.kind === "attach")).toBe(true);
    });
    const attachFrame = receivedByExt.find((frame) => frame.kind === "attach")!;
    ext.send(
      JSON.stringify({
        kind: "attached",
        tabId: 88,
        sessionId: attachFrame.sessionId
      })
    );
    await attachPromise;

    const evalPromise = cdp.client.Runtime.evaluate({ expression: "2+2" });
    await vi.waitFor(() => {
      expect(receivedByExt.some((frame) => frame.kind === "cdp")).toBe(true);
    });
    const cdpFrame = receivedByExt.find((frame) => frame.kind === "cdp")!;
    ext.send(
      JSON.stringify({
        kind: "cdp_result",
        id: cdpFrame.id,
        sessionId: attachFrame.sessionId,
        result: { result: { value: 4 } }
      })
    );
    expect(await evalPromise).toEqual({ result: { value: 4 } });

    expect(await notifyBridgeUpdate("3.1.0")).toBe(true);
    await vi.waitFor(() => {
      expect(receivedByExt).toContainEqual({
        kind: "update_available",
        bundledVersion: "3.1.0"
      });
    });

    await cdp.close();
    ext.close();
    await waitForClose(ext);

    // Cloud profile guard -> 4003 on /ws/extension and 404 on /api/extension/pair.
    vi.stubEnv("NODETOOL_NODE_PROFILE", "cloud");
    const cloudWs = new WebSocket(
      `ws://127.0.0.1:${port}/ws/extension?token=${encodeURIComponent(token)}`
    );
    const cloudClose = await waitForClose(cloudWs);
    expect(cloudClose.code).toBe(4003);

    const cloudPairRes = await fetch(`http://127.0.0.1:${port}/api/extension/pair`);
    expect(cloudPairRes.status).toBe(404);
  });

  it("serves the loopback /api/extension/pair HTML with strict CSP and no server-side secrets", async () => {
    app = Fastify({ logger: false });
    await app.register(websocket);
    registerExtensionBridgeRoutes(app, { tokenPath });
    await app.listen({ host: "127.0.0.1", port: 0 });
    const address = app.server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const token = getOrCreateExtensionBridgeToken({ tokenPath });

    const res = await fetch(`http://127.0.0.1:${port}/api/extension/pair`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    const html = await res.text();
    expect(html).toContain("Connected to NodeTool");
    expect(html).toContain("location.hash");
    // The page must never inline the local token on the server side.
    expect(html).not.toContain(token);
  });

  it("offers nothing on a server that enforces sign-in, where every user could pair", async () => {
    app = Fastify({ logger: false });
    await app.register(websocket);
    registerExtensionBridgeRoutes(app, { tokenPath });
    await app.listen({ host: "127.0.0.1", port: 0 });
    const address = app.server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const token = getOrCreateExtensionBridgeToken({ tokenPath });
    expect(isExtensionBridgeAvailable()).toBe(true);

    vi.stubEnv("OIDC_ISSUER", "https://idp.example.test");
    vi.stubEnv("OIDC_CLIENT_ID", "nodetool");
    expect(isExtensionBridgeAvailable()).toBe(false);
    expect(() => getOrCreateExtensionBridgeToken({ tokenPath })).toThrow(/shared server/i);
    expect(() => buildExtensionPairInfo({ tokenPath })).toThrow(/local NodeTool server/i);

    // A valid token from loopback, which is what a reverse proxy on the same
    // machine presents for every remote caller, is still refused.
    const ws = new WebSocket(
      `ws://127.0.0.1:${port}/ws/extension?token=${encodeURIComponent(token)}`
    );
    expect((await waitForClose(ws)).code).toBe(4003);
    const pairRes = await fetch(`http://127.0.0.1:${port}/api/extension/pair`);
    expect(pairRes.status).toBe(404);
  });
});

describe("extension router on a server that enforces sign-in", () => {
  const caller = createCallerFactory(appRouter)({
    userId: "someone-else",
    registry: {} as never,
    apiOptions: { metadataRoots: [], registry: {} as never } as never,
    pythonBridge: {} as never,
    getPythonBridgeReady: () => false
  } as Context);

  beforeEach(() => {
    vi.stubEnv("SUPABASE_URL", "https://project.supabase.test");
    vi.stubEnv("SUPABASE_KEY", "anon");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("hands no signed-in user the pairing token", async () => {
    await expect(caller.extension.pairInfo()).rejects.toMatchObject({
      code: "FORBIDDEN"
    });
  });

  it("installs no native host for a signed-in user", async () => {
    await expect(caller.extension.installHost()).rejects.toMatchObject({
      code: "FORBIDDEN"
    });
  });
});
