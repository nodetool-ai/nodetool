import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";

// Mock pingDb so we can drive the healthy / degraded branches of GET /health.
vi.mock("@nodetool-ai/models", async (orig) => {
  const actual = await orig<typeof import("@nodetool-ai/models")>();
  return { ...actual, pingDb: vi.fn() };
});

import { pingDb } from "@nodetool-ai/models";
import healthRoute, { getVersion, HEALTH_DB_PING_TIMEOUT_MS } from "../src/routes/health.js";
import { startDrain, _resetDrainForTest } from "../src/drain.js";
import { chatTurnRegistry } from "../src/chat-turn-registry.js";

const pingDbMock = vi.mocked(pingDb);

describe("health routes", () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    pingDbMock.mockReset();
    app = Fastify({ logger: false });
    await app.register(healthRoute);
    await app.ready();
  });

  afterEach(async () => {
    _resetDrainForTest();
    await app.close();
  });

  it("GET /health returns 200 ok when the database ping succeeds", async () => {
    pingDbMock.mockResolvedValue(undefined as never);
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.status).toBe("ok");
    expect(body.services).toEqual({ database: "ok", server: "ok" });
    expect(typeof body.uptime).toBe("number");
    expect(body.uptime).toBeGreaterThanOrEqual(0);
    // timestamp is a valid ISO string.
    expect(Number.isNaN(Date.parse(body.timestamp))).toBe(false);
  });

  it("GET /health returns 503 degraded when the database ping rejects", async () => {
    pingDbMock.mockRejectedValue(new Error("db down"));
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(503);
    const body = res.json();
    expect(body.status).toBe("degraded");
    expect(body.services.database).toBe("error");
    expect(body.services.server).toBe("ok");
  });

  it("GET /health returns 503 degraded when the database ping hangs", async () => {
    // A pool whose only connection is stuck queues `select 1` forever. The
    // endpoint must still answer, or a rolling deploy reads a timeout and a
    // wedged pool looks like a dead server.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      pingDbMock.mockReturnValue(new Promise<never>(() => {}));
      const pending = app.inject({ method: "GET", url: "/health" });
      await vi.advanceTimersByTimeAsync(HEALTH_DB_PING_TIMEOUT_MS);
      const res = await pending;
      expect(res.statusCode).toBe(503);
      const body = res.json();
      expect(body.status).toBe("degraded");
      expect(body.services.database).toBe("error");
    } finally {
      vi.useRealTimers();
    }
  });

  it("GET /health reports the turn and job counts when healthy", async () => {
    pingDbMock.mockResolvedValue(undefined as never);
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.turns).toBe(0);
    expect(body.jobs).toBe(0);
  });

  it("GET /health returns 503 draining with the work still in flight", async () => {
    pingDbMock.mockResolvedValue(undefined as never);
    const session = chatTurnRegistry.open("u-health", "t-health", new AbortController(), {
      resolveToolResult: () => {},
      resolveApproval: () => {},
      cancelPendingCalls: () => {}
    });
    startDrain();
    try {
      const res = await app.inject({ method: "GET", url: "/health" });
      expect(res.statusCode).toBe(503);
      const body = res.json();
      expect(body.status).toBe("draining");
      expect(body.turns).toBe(1);
      expect(body.jobs).toBe(0);
      // The database is still fine — draining is not degraded.
      expect(body.services.database).toBe("ok");
    } finally {
      session.finish();
      chatTurnRegistry.drop(session);
    }
  });

  it("GET /ready is unchanged while draining", async () => {
    startDrain();
    const res = await app.inject({ method: "GET", url: "/ready" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "ok" });
  });

  it("GET /ready always returns 200 ok", async () => {
    const res = await app.inject({ method: "GET", url: "/ready" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "ok" });
  });

  it("GET /api/health returns version and uptime", async () => {
    const res = await app.inject({ method: "GET", url: "/api/health" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(typeof body.version).toBe("string");
    expect(body.version.length).toBeGreaterThan(0);
    expect(typeof body.uptime).toBe("number");
  });
});

describe("getVersion", () => {
  it("reads a non-empty version string from package.json", () => {
    const v = getVersion();
    expect(typeof v).toBe("string");
    expect(v.length).toBeGreaterThan(0);
  });

  // The bundled server.mjs has no package.json to read: the bundler stamps
  // the version in, and it must win over the file lookup.
  it("prefers the version the backend bundle defines", () => {
    vi.stubGlobal("__NODETOOL_VERSION__", "9.8.7");
    try {
      expect(getVersion()).toBe("9.8.7");
    } finally {
      vi.unstubAllGlobals();
    }
    expect(getVersion()).not.toBe("9.8.7");
  });
});
