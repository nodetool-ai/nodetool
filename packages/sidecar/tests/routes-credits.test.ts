// settings.providerCredits on the sidecar: the full server's procedure, read
// from the runtime's credit cache with the keys of the daemon's store. A call
// that a provider refuses for lack of credit is remembered for its key, so the
// next answer reports the provider out of credit although the sidecar builds
// a new provider instance for each call. Every provider answer is a fake: no
// call leaves loopback.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { clearProviderCredit, type ProcessingContextModelInterfaces } from "@nodetool-ai/runtime";

import { providerResolver, startSidecar, type Sidecar } from "../src/composition.js";
import { FakeDaemon, fakeStore, freePort, TOKEN } from "./fake-daemon.js";

const FAST_LINK = { probeIntervalMs: 20, probeTimeoutMs: 20, retryMs: 20, giveUpAfterMs: 60_000 };
const bearer = { Authorization: `Bearer ${TOKEN}` };

const secrets = new Map<string, string>();
/** The answers of the fake provider hosts, by host name. */
const hosts = new Map<string, () => Response>();
const outbound: string[] = [];
const realFetch = globalThis.fetch;
let sidecar: Sidecar;

function store(): ProcessingContextModelInterfaces {
  return { ...fakeStore(), getSecret: async ({ key }) => secrets.get(key) ?? null };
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
    return answer();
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
  hosts.clear();
  outbound.length = 0;
  clearProviderCredit();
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
});
