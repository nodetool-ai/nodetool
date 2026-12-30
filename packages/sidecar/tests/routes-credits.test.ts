// settings.providerCredits on the sidecar: the full server's procedure, read
// from the runtime's credit cache with the keys of the daemon's store. A call
// that a provider refuses for lack of credit is remembered for its key, so the
// next answer reports the provider out of credit although the sidecar builds
// a new provider instance for each call. Every provider answer is a fake: no
// call leaves loopback.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { clearProviderCredit, type ProcessingContextModelInterfaces } from "@nodetool-ai/runtime";

import { providerResolver, startSidecar, type Sidecar } from "../src/composition.js";
import { clearModelRouteCache } from "../src/routes/models.js";
import { FakeDaemon, fakeStore, freePort, TOKEN } from "./fake-daemon.js";

const FAST_LINK = { probeIntervalMs: 20, probeTimeoutMs: 20, retryMs: 20, giveUpAfterMs: 60_000 };
const bearer = { Authorization: `Bearer ${TOKEN}` };

const secrets = new Map<string, string>();
let secretReadOverride: ((key: string) => Promise<string | null>) | null = null;
/** The answers of the fake provider hosts, by host name. */
const hosts = new Map<string, (init?: RequestInit) => Response>();
const outbound: string[] = [];
const realFetch = globalThis.fetch;
let sidecar: Sidecar;

function store(): ProcessingContextModelInterfaces {
  return {
    ...fakeStore(),
    getSecret: async ({ key }) =>
      secretReadOverride ? secretReadOverride(key) : (secrets.get(key) ?? null)
  };
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

interface CreditRow {
  provider: string;
  supported: boolean;
  credit: { state: string; source: string; summary: string; remaining?: number; currency?: string } | null;
}

async function credits(input?: unknown): Promise<CreditRow[]> {
  const query = input === undefined ? "" : `?input=${encodeURIComponent(JSON.stringify(input))}`;
  const response = await realFetch(`http://127.0.0.1:${sidecar.port}/trpc/settings.providerCredits${query}`, { headers: bearer });
  const body = (await response.json()) as { result?: { data: CreditRow[] }; error?: unknown };
  expect(response.status, JSON.stringify(body)).toBe(200);
  return body.result?.data ?? [];
}

beforeAll(async () => {
  for (const name of Object.keys(process.env)) {
    if (/KEY|TOKEN|SECRET|PASSWORD/.test(name)) vi.stubEnv(name, "");
  }
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === "127.0.0.1") return realFetch(input, init);
    outbound.push(url.href);
    const answer = hosts.get(url.hostname);
    if (!answer) throw new Error(`no network in this test: ${url.href}`);
    return answer(init);
  });
  sidecar = await startSidecar({
    config: { dataDir: "/tmp/data", port: await freePort(), token: TOKEN },
    connectDaemon: async () => new FakeDaemon(),
    storeOf: () => store(),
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
  secretReadOverride = null;
  hosts.clear();
  outbound.length = 0;
  clearProviderCredit();
  clearModelRouteCache();
});

afterAll(async () => {
  await sidecar.stop();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("settings.providerCredits", () => {
  it("lists only the providers whose key the store holds, and nothing known for a provider without a balance endpoint", async () => {
    expect(await credits()).toEqual([]);

    secrets.set("OPENAI_API_KEY", "sk-test");
    expect(await credits()).toEqual([{ provider: "openai", supported: false, credit: null }]);
    expect(outbound).toEqual([]);
  });

  it("reads the balance of a provider that has a balance endpoint", async () => {
    secrets.set("OPENROUTER_API_KEY", "or-test");
    hosts.set("openrouter.ai", () => json(200, { data: { limit: 10, limit_remaining: 4.5 } }));
    const rows = await credits({ provider: "openrouter" });
    expect(rows).toEqual([
      {
        provider: "openrouter",
        supported: true,
        credit: expect.objectContaining({ state: "available", source: "balance_endpoint", remaining: 4.5, currency: "USD" })
      }
    ]);
    expect(outbound).toEqual(["https://openrouter.ai/api/v1/key"]);
  });

  it("reports a provider out of credit after a call that it refused for lack of credit", async () => {
    secrets.set("OPENAI_API_KEY", "sk-test");
    hosts.set("api.openai.com", () =>
      json(
        429,
        { error: { message: "You have no credits remaining", type: "insufficient_quota", code: "insufficient_quota" } },
        { "x-should-retry": "false" }
      )
    );
    const resolve = providerResolver(store());
    const first = await resolve("openai", "1");
    await expect(
      first.textToImage({ model: { id: "gpt-image-1", name: "GPT Image 1", provider: "openai" }, prompt: "a fox" })
    ).rejects.toThrow(/no credits remaining/);

    const rows = await credits();
    expect(rows).toEqual([
      {
        provider: "openai",
        supported: false,
        credit: expect.objectContaining({ state: "exhausted", source: "call_failure" })
      }
    ]);
    // A provider instance of a later call reads the same record.
    const second = await resolve("openai", "1");
    expect(second).not.toBe(first);
    expect(await second.creditStatus({ cachedOnly: true })).toMatchObject({ state: "exhausted" });
  });

  it("refuses an input that is not the server's", async () => {
    const response = await realFetch(
      `http://127.0.0.1:${sidecar.port}/trpc/settings.providerCredits?input=${encodeURIComponent(JSON.stringify({ provider: 7 }))}`,
      { headers: bearer }
    );
    const body = (await response.json()) as { error: { data: { code: string } } };
    expect(response.status).toBe(400);
    expect(body.error.data.code).toBe("BAD_REQUEST");
  });

  it("handles Krea credential alternatives in catalog, credits, and model cache invalidation (F36)", async () => {
    secrets.set("KREA_API_KEY", "krea-key-a");

    // 1. settings.providerCatalog exposes KREA_API_KEY and configured: true.
    const catalogRes = await realFetch(
      `http://127.0.0.1:${sidecar.port}/trpc/settings.providerCatalog`,
      { headers: bearer }
    );
    expect(catalogRes.status).toBe(200);
    const catalogBody = (await catalogRes.json()) as {
      result?: { data: Array<{ provider: string; configured: boolean; keys: string[] }> };
    };
    const kreaCatalog = catalogBody.result?.data.find((entry) => entry.provider === "krea");
    expect(kreaCatalog).toMatchObject({
      provider: "krea",
      configured: true,
      keys: ["KREA_API_KEY"]
    });

    // 2. settings.providerCredits resolves Krea's active API key and isolates key A vs key B.
    expect(await credits({ provider: "krea" })).toEqual([
      { provider: "krea", supported: false, credit: null }
    ]);

    // 3. models.videoByProvider caches by Krea credential and busts when switching key A -> key B.
    hosts.set("api.krea.ai", (init) => {
      const headers = new Headers(init?.headers);
      const auth = headers.get("authorization") ?? "";
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        id?: number;
        method?: string;
        params?: { name?: string };
      };
      if (body.method === "initialize") {
        return json(200, {
          jsonrpc: "2.0",
          id: body.id,
          result: { protocolVersion: "2025-03-26", capabilities: {} }
        });
      }
      if (body.method === "notifications/initialized") {
        return new Response(null, { status: 202 });
      }
      if (body.method === "tools/call" && body.params?.name === "list_models") {
        const modelId = auth === "Bearer krea-key-b" ? "krea/video-b" : "krea/video-a";
        return json(200, {
          jsonrpc: "2.0",
          id: body.id,
          result: {
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  models: [{ id: modelId, name: modelId }]
                })
              }
            ]
          }
        });
      }
      return json(500, { error: "unexpected method" });
    });

    const queryVideo = async (): Promise<Array<{ id: string }>> => {
      const input = encodeURIComponent(JSON.stringify({ provider: "krea" }));
      const res = await realFetch(
        `http://127.0.0.1:${sidecar.port}/trpc/models.videoByProvider?input=${input}`,
        { headers: bearer }
      );
      expect(res.status).toBe(200);
      const payload = (await res.json()) as { result?: { data: Array<{ id: string }> } };
      return payload.result?.data ?? [];
    };

    const modelsA = await queryVideo();
    expect(modelsA.map((m) => m.id)).toContain("krea/video-a");

    // Switching to key B without force refresh must bust the 5-minute model cache.
    secrets.set("KREA_API_KEY", "krea-key-b");
    const modelsB = await queryVideo();
    expect(modelsB.map((m) => m.id)).toContain("krea/video-b");
    expect(modelsB.map((m) => m.id)).not.toContain("krea/video-a");
  });

  it("snapshots Krea credentials per request and skips caching if credentials change mid-flight (F36)", async () => {
    secrets.set("KREA_API_KEY", "krea-key-a");
    let switchMidFlight = true;

    hosts.set("api.krea.ai", (init) => {
      const auth = new Headers(init?.headers).get("authorization") ?? "";
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        id?: number;
        method?: string;
        params?: { name?: string };
      };
      if (body.method === "initialize") {
        // Flip the live secret store from A -> B right after the request starts.
        if (switchMidFlight) {
          switchMidFlight = false;
          secrets.set("KREA_API_KEY", "krea-key-b");
        }
        return json(200, {
          jsonrpc: "2.0",
          id: body.id,
          result: { protocolVersion: "2025-03-26", capabilities: {} }
        });
      }
      if (body.method === "notifications/initialized") {
        return new Response(null, { status: 202 });
      }
      if (body.method === "tools/call" && body.params?.name === "list_models") {
        const modelId = auth === "Bearer krea-key-b" ? "krea/video-b" : "krea/video-a";
        return json(200, {
          jsonrpc: "2.0",
          id: body.id,
          result: {
            content: [
              {
                type: "text",
                text: JSON.stringify({ models: [{ id: modelId, name: modelId }] })
              }
            ]
          }
        });
      }
      return json(500, { error: "unexpected method" });
    });

    const queryVideo = async (): Promise<Array<{ id: string }>> => {
      const input = encodeURIComponent(JSON.stringify({ provider: "krea" }));
      const res = await realFetch(
        `http://127.0.0.1:${sidecar.port}/trpc/models.videoByProvider?input=${input}`,
        { headers: bearer }
      );
      expect(res.status).toBe(200);
      const payload = (await res.json()) as { result?: { data: Array<{ id: string }> } };
      return payload.result?.data ?? [];
    };

    // Request 1 started under A; even though the live store flipped to B mid-flight,
    // snapshotting keeps the call on A and skips writing a poisoned cache entry.
    const first = await queryVideo();
    expect(first.map((m) => m.id)).toContain("krea/video-a");
    expect(first.map((m) => m.id)).not.toContain("krea/video-b");

    // Request 2 under B fetches B's catalog.
    const second = await queryVideo();
    expect(second.map((m) => m.id)).toContain("krea/video-b");

    // Restoring A must receive A's catalog, never B's.
    secrets.set("KREA_API_KEY", "krea-key-a");
    const third = await queryVideo();
    expect(third.map((m) => m.id)).toContain("krea/video-a");
    expect(third.map((m) => m.id)).not.toContain("krea/video-b");
  });

  it("resolves OAuth bearers sequentially before reading __REAUTH_REQUIRED in sidecar snapshot (F36)", async () => {
    vi.stubEnv("KREA_ACCESS_TOKEN", "env-krea-oauth-should-not-win");
    const readOrder: string[] = [];
    let reauthSetByRefresh = false;

    secretReadOverride = async (key) => {
      readOrder.push(key);
      if (key === "KREA_ACCESS_TOKEN") {
        // Simulate an async refresh failure that records the reauth marker only AFTER it fails.
        await new Promise((resolve) => setTimeout(resolve, 15));
        reauthSetByRefresh = true;
        return null;
      }
      if (key === "KREA_ACCESS_TOKEN__REAUTH_REQUIRED") {
        return reauthSetByRefresh ? "1" : null;
      }
      return secrets.get(key) ?? null;
    };

    try {
      const input = encodeURIComponent(JSON.stringify({ provider: "krea_account" }));
      const res = await realFetch(
        `http://127.0.0.1:${sidecar.port}/trpc/models.videoByProvider?input=${input}`,
        { headers: bearer }
      );
      expect(res.status).toBe(200);
      const payload = (await res.json()) as { result?: { data: unknown[] } };
      // Because __REAUTH_REQUIRED was observed after the failed refresh, env fallback must NOT run.
      expect(payload.result?.data ?? []).toEqual([]);
      expect(outbound).toEqual([]);
      const tokenIdx = readOrder.indexOf("KREA_ACCESS_TOKEN");
      const reauthIdx = readOrder.indexOf("KREA_ACCESS_TOKEN__REAUTH_REQUIRED");
      expect(tokenIdx).toBeGreaterThanOrEqual(0);
      expect(reauthIdx).toBeGreaterThan(tokenIdx);
    } finally {
      vi.stubEnv("KREA_ACCESS_TOKEN", "");
    }
  });
});
