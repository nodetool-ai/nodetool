// The model picker's tRPC routes on the sidecar (rule R5): the full server's
// procedure names and shapes behind the bearer token, with provider
// availability from the daemon's secret store. No call leaves loopback.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { getRegisteredProvider, type ProcessingContextModelInterfaces } from "@nodetool-ai/runtime";

import { NEEDS_SERVER_MESSAGE } from "../src/commands.js";
import { startSidecar, type Sidecar } from "../src/composition.js";
import { FakeDaemon, fakeStore, freePort, TOKEN } from "./fake-daemon.js";

const FAST_LINK = { probeIntervalMs: 20, probeTimeoutMs: 20, retryMs: 20, giveUpAfterMs: 60_000 };
const bearer = { Authorization: `Bearer ${TOKEN}` };

/** The secrets of the fake daemon store, by key. */
const secrets = new Map<string, string>();
const outbound: string[] = [];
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
  return { status: response.status, body: (await response.json()) as Record<string, any> };
}

beforeAll(async () => {
  // No key from the environment: only the daemon's secrets count.
  for (const name of Object.keys(process.env)) {
    if (/KEY|TOKEN|SECRET|PASSWORD/.test(name)) vi.stubEnv(name, "");
  }
  // Any provider call that leaves loopback fails the test.
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname !== "127.0.0.1") {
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
    const list = models.body.result.data as Array<Record<string, any>>;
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
});
