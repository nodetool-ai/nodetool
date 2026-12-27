import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import websocket from "@fastify/websocket";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { NodeRegistry } from "@nodetool-ai/node-sdk";
import { initTestDb } from "@nodetool-ai/models";
import websocketPlugin from "../src/plugins/websocket.js";

function connectWs(
  port: number,
  wsPath: string
): Promise<{ socket: WebSocket | null; status: number }> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}${wsPath}`);
    socket.once("open", () => resolve({ socket, status: 101 }));
    socket.once("unexpected-response", (_req, res) => {
      res.resume();
      socket.terminate();
      resolve({ socket: null, status: res.statusCode ?? 0 });
    });
    socket.once("error", (error) => {
      if (socket.readyState !== WebSocket.CLOSED) reject(error);
    });
  });
}

describe("/ws/download gating and authorization (u04-05)", () => {
  let tmpDir: string;
  let app: FastifyInstance | null = null;
  let currentUserId: string | null = "1";

  async function bootApp(options: { enforceAuth?: boolean } = {}): Promise<number> {
    app = Fastify({ logger: false });
    app.decorateRequest("userId", null);
    app.decorateRequest("authToken", null);
    app.decorateRequest("nativeSessionId", null);
    app.decorateRequest("authKind", null);
    app.decorateRequest("nativeTokenExpiresAt", null);
    app.decorateRequest("appSession", null);
    app.addHook("onRequest", async (req) => {
      req.userId = currentUserId;
    });
    await app.register(websocket);
    await app.register(websocketPlugin, {
      registry: new NodeRegistry(),
      pythonBridge: { isAvailable: () => false } as never,
      getPythonBridgeReady: () => false,
      ensurePythonBridge: async () => undefined,
      apiOptions: {},
      enforceAuth: options.enforceAuth ?? false
    });
    await app.listen({ host: "127.0.0.1", port: 0 });
    return (app.server.address() as AddressInfo).port;
  }

  beforeEach(async () => {
    tmpDir = mkdtempSync(path.join(tmpdir(), "nt-ws-download-"));
    vi.stubEnv("DB_PATH", path.join(tmpDir, "test.sqlite3"));
    vi.stubEnv("NODETOOL_ENV", "development");
    vi.stubEnv("NODETOOL_NODE_PROFILE", "");
    vi.stubEnv("ADMIN_USER_IDS", "");
    vi.stubEnv("OIDC_ADMIN_GROUPS", "");
    await initTestDb();
    currentUserId = "1";
  });

  afterEach(async () => {
    if (app) {
      await app.close();
      app = null;
    }
    vi.unstubAllEnvs();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("blocks /ws/download when NODETOOL_ENV=production is set after plugin registration", async () => {
    const port = await bootApp();

    // Development allows admin user "1".
    const devAttempt = await connectWs(port, "/ws/download");
    expect(devAttempt.status).toBe(101);
    devAttempt.socket?.close();

    // Simulate loadEnvironment() setting NODETOOL_ENV=production after module import.
    vi.stubEnv("NODETOOL_ENV", "production");
    const prodAttempt = await connectWs(port, "/ws/download");
    expect(prodAttempt.status).toBe(404);
  });

  it("blocks /ws/download when isCloudProfile() is active", async () => {
    const port = await bootApp();
    vi.stubEnv("NODETOOL_NODE_PROFILE", "cloud");

    const attempt = await connectWs(port, "/ws/download");
    expect(attempt.status).toBe(404);
  });

  it("rejects non-admin users and allows admins on auth-enforced multi-user servers", async () => {
    const port = await bootApp({ enforceAuth: true });

    // Unauthenticated request on auth-enforced server -> 401.
    currentUserId = null;
    const unauth = await connectWs(port, "/ws/download");
    expect(unauth.status).toBe(401);

    // Non-admin authenticated user -> 403.
    currentUserId = "regular-user-42";
    const nonAdmin = await connectWs(port, "/ws/download");
    expect(nonAdmin.status).toBe(403);

    // Admin authenticated user -> 101.
    vi.stubEnv("ADMIN_USER_IDS", "admin-user-99");
    currentUserId = "admin-user-99";
    const admin = await connectWs(port, "/ws/download");
    expect(admin.status).toBe(101);
    admin.socket?.close();
  });
});
