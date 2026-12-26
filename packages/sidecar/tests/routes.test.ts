// The model picker's tRPC routes on the sidecar (rule R5): the full server's
// procedure names and shapes behind the bearer token, with provider
// availability from the daemon's secret store. No call leaves loopback.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { getRegisteredProvider, type ProcessingContextModelInterfaces } from "@nodetool-ai/runtime";

import { NEEDS_SERVER_MESSAGE } from "../src/commands.js";
import { startSidecar, type Sidecar } from "../src/composition.js";
import { clearModelRouteCache } from "../src/routes/models.js";
import { FakeDaemon, fakeStore, freePort, TOKEN } from "./fake-daemon.js";

const FAST_LINK = { probeIntervalMs: 20, probeTimeoutMs: 20, retryMs: 20, giveUpAfterMs: 60_000 };
const bearer = { Authorization: `Bearer ${TOKEN}` };

/** The secrets of the fake daemon store, by key. */
const secrets = new Map<string, string>();
const outbound: string[] = [];
let mockFetch: ((url: URL, init?: RequestInit) => Promise<Response> | Response) | null = null;
const realFetch = globalThis.fetch;
let sidecar: Sidecar;

function storeWithSecrets(): ProcessingContextModelInterfaces {
  return { ...fakeStore(), getSecret: async ({ key }) => secrets.get(key) ?? null };
}

/** Whether the server needs a key for `provider`: a registration kwarg with no value. */
function needsKey(provider: string): boolean {
  const registration = getRegisteredProvider(provider);
  if (!registration) return false;
  return Object.entries(registration.kwargs).some(([key, value]) => !key.startsWith("_") && (value === "" || value == null));
}

async function trpc(name: string, input?: unknown, headers: Record<string, string> = bearer) {
  const query = input === undefined ? "" : `?input=${encodeURIComponent(JSON.stringify(input))}`;
  const response = await realFetch(`http://127.0.0.1:${sidecar.port}/trpc/${name}${query}`, { headers });
  return { status: response.status, body: (await response.json()) as { result: { data: unknown }; error?: Record<string, unknown> } };
}

beforeAll(async () => {
  // No key from the environment: only the daemon's secrets count.
  for (const name of Object.keys(process.env)) {
    if (/KEY|TOKEN|SECRET|PASSWORD/.test(name)) vi.stubEnv(name, "");
  }
  // Any provider call that leaves loopback fails the test unless mocked.
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname !== "127.0.0.1") {
      if (mockFetch) return await mockFetch(url, init);
      outbound.push(url.href);
      throw new Error(`no network in this test: ${url.href}`);
    }
    return realFetch(input, init);
  });
  const daemon = new FakeDaemon();
  sidecar = await startSidecar({
    config: { dataDir: "/tmp/data", port: await freePort(), token: TOKEN },
    connectDaemon: async () => daemon,
    storeOf: () => storeWithSecrets(),
    exit: () => undefined,
    link: FAST_LINK,
    recoveryIntervalMs: 60_000
  });
  await vi.waitFor(async () => {
    const response = await realFetch(`http://127.0.0.1:${sidecar.port}/health`);
    await response.arrayBuffer();
    expect(response.status).toBe(200);
  });
});

afterEach(() => {
  secrets.clear();
  mockFetch = null;
  clearModelRouteCache();
});

afterAll(async () => {
  await sidecar.stop();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("the model picker routes", () => {
  it("lists no provider that needs a key while the store holds none, as the server does", async () => {
    const { status, body } = await trpc("models.providers", {});
    expect(status).toBe(200);
    const listed = body.result.data as Array<{ provider: string; capabilities: string[]; access: string; display_name: string }>;
    expect(Array.isArray(listed)).toBe(true);
    expect(listed.map((entry) => entry.provider)).not.toContain("fal_ai");
    expect(listed.map((entry) => entry.provider)).not.toContain("openai");
    for (const entry of listed) {
      expect(needsKey(entry.provider), entry.provider).toBe(false);
      expect(Array.isArray(entry.capabilities)).toBe(true);
      expect(typeof entry.display_name).toBe("string");
    }

    const catalog = await trpc("settings.providerCatalog");
    expect(catalog.status).toBe(200);
    const fal = (catalog.body.result.data as Array<{ provider: string; name: string; configured: boolean; keys: string[] }>).find(
      (entry) => entry.provider === "fal_ai"
    );
    expect(fal).toMatchObject({ configured: false });
    expect(fal?.keys).toContain("FAL_API_KEY");

    const models = await trpc("models.videoByProvider", { provider: "fal_ai" });
    expect(models.status).toBe(200);
    expect(models.body.result.data).toEqual([]);
    expect(outbound).toEqual([]);
  });

  it("lists a provider and its models once the daemon's store holds its key", async () => {
    secrets.set("FAL_API_KEY", "fal-test-key");
    const { body } = await trpc("models.providers", {});
    const fal = (body.result.data as Array<{ provider: string; capabilities: string[]; access: string }>).find(
      (entry) => entry.provider === "fal_ai"
    );
    expect(fal).toMatchObject({ access: "remote_api" });
    expect(fal?.capabilities).toContain("text_to_video");

    const catalog = await trpc("settings.providerCatalog");
    expect(catalog.body.result.data).toContainEqual(expect.objectContaining({ provider: "fal_ai", configured: true }));

    const models = await trpc("models.videoByProvider", { provider: "fal_ai" });
    const list = models.body.result.data as Array<Record<string, unknown>>;
    expect(list.length).toBeGreaterThan(0);
    expect(list[0]).toMatchObject({ provider: "fal_ai", type: "video_model", execution: { state: "ready", kind: "api" } });
    expect(typeof list[0]?.id).toBe("string");
    expect(typeof list[0]?.name).toBe("string");

    const ranked = await trpc("models.rankedKeys");
    expect(ranked.status).toBe(200);
    expect((ranked.body.result.data as unknown[]).every((key) => typeof key === "string")).toBe(true);
    expect(outbound).toEqual([]);
  });

  it("answers the full server's error shapes", async () => {
    const unauthorized = await realFetch(`http://127.0.0.1:${sidecar.port}/trpc/models.providers`);
    expect(unauthorized.status).toBe(401);
    await unauthorized.arrayBuffer();

    const unknown = await trpc("workflows.list", {});
    expect(unknown.status).toBe(404);
    expect(unknown.body.error).toMatchObject({
      message: NEEDS_SERVER_MESSAGE,
      data: { code: "NOT_FOUND", httpStatus: 404, path: "workflows.list" }
    });

    const missing = await trpc("models.videoByProvider", {});
    expect(missing.status).toBe(400);
    expect(missing.body.error.data.code).toBe("BAD_REQUEST");
  });

  it("caches remote model lists by credential and invalidates when the key changes", async () => {
    let fetchCount = 0;
    const seenAuth: string[] = [];
    mockFetch = (url, init) => {
      expect(url.href).toBe("https://api.openai.com/v1/models");
      fetchCount += 1;
      const auth = new Headers(init?.headers).get("authorization") ?? "";
      seenAuth.push(auth);
      const id = auth.includes("key-2") ? "gpt-5-mini" : "gpt-5";
      return new Response(JSON.stringify({ data: [{ id }] }), {
        status: 200,
        headers: { "content-type": "application/json" }
      });
    };

    secrets.set("OPENAI_API_KEY", "key-1");
    // Concurrent and sequential queries with the same key share one upstream fetch.
    const [first, second] = await Promise.all([
      trpc("models.llmByProvider", { provider: "openai" }),
      trpc("models.llmByProvider", { provider: "openai" })
    ]);
    const third = await trpc("models.llmByProvider", { provider: "openai" });

    expect(fetchCount).toBe(1);
    expect(seenAuth).toEqual(["Bearer key-1"]);
    expect((first.body.result.data as Array<{ id: string }>).map((m) => m.id)).toEqual(["gpt-5"]);
    expect((second.body.result.data as Array<{ id: string }>).map((m) => m.id)).toEqual(["gpt-5"]);
    expect((third.body.result.data as Array<{ id: string }>).map((m) => m.id)).toEqual(["gpt-5"]);

    // Explicit refresh bypasses the cache and updates it for subsequent calls.
    const refreshed = await trpc("models.llmByProvider", { provider: "openai", refresh: true });
    expect(fetchCount).toBe(2);
    expect((refreshed.body.result.data as Array<{ id: string }>).map((m) => m.id)).toEqual(["gpt-5"]);
    const afterRefresh = await trpc("models.llmByProvider", { provider: "openai" });
    expect(fetchCount).toBe(2);
    expect((afterRefresh.body.result.data as Array<{ id: string }>).map((m) => m.id)).toEqual(["gpt-5"]);

    // Rotating the API key invalidates the cached list immediately.
    secrets.set("OPENAI_API_KEY", "key-2");
    const rotated = await trpc("models.llmByProvider", { provider: "openai" });
    expect(fetchCount).toBe(3);
    expect(seenAuth).toEqual(["Bearer key-1", "Bearer key-1", "Bearer key-2"]);
    expect((rotated.body.result.data as Array<{ id: string }>).map((m) => m.id)).toEqual(["gpt-5-mini"]);

    // Removing the key immediately returns an empty list without serving stale entries.
    secrets.delete("OPENAI_API_KEY");
    const removed = await trpc("models.llmByProvider", { provider: "openai" });
    expect(removed.status).toBe(200);
    expect(removed.body.result.data).toEqual([]);
    expect(fetchCount).toBe(3);
  });

  it("does not cache failed remote model fetches", async () => {
    let attempts = 0;
    mockFetch = () => {
      attempts += 1;
      if (attempts === 1) throw new Error("temporary network failure");
      return new Response(JSON.stringify({ data: [{ id: "gpt-5" }] }), {
        status: 200,
        headers: { "content-type": "application/json" }
      });
    };

    secrets.set("OPENAI_API_KEY", "key-retry");
    const failed = await trpc("models.llmByProvider", { provider: "openai" });
    expect(failed.status).toBe(200);
    expect(failed.body.result.data).toEqual([]);
    expect(attempts).toBe(1);

    const recovered = await trpc("models.llmByProvider", { provider: "openai" });
    expect(recovered.status).toBe(200);
    expect((recovered.body.result.data as Array<{ id: string }>).map((m) => m.id)).toEqual(["gpt-5"]);
    expect(attempts).toBe(2);
  });

  it("answers 400 BAD_REQUEST for malformed percent-encoding in /trpc/ paths", async () => {
    const response = await realFetch(`http://127.0.0.1:${sidecar.port}/trpc/%ZZ`, { headers: bearer });
    expect(response.status).toBe(400);
    const body = (await response.json()) as { error?: { data?: { code?: string; httpStatus?: number; path?: string } } };
    expect(body.error?.data).toMatchObject({ code: "BAD_REQUEST", httpStatus: 400, path: "%ZZ" });
  });
});
