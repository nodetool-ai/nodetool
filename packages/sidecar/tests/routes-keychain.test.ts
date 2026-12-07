// The model picker's routes while the daemon holds every secrets.get, as it
// does while the master key waits for the macOS keychain prompt. The client
// deadline is the only sign of that wait: the routes answer a message the
// user can act on, not "The sidecar could not answer this call.".
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { ClientErrorCode, DaemonError } from "@nodetool-ai/daemon-client";

import { startSidecar, type Sidecar } from "../src/composition.js";
import type { DaemonLinkClient } from "../src/daemon-link.js";
import { KEYCHAIN_WAIT_MESSAGE } from "../src/routes/models.js";
import { sidecarStoreOf } from "../src/store.js";
import { fakeStore, freePort, TOKEN } from "./fake-daemon.js";

const FAST_LINK = { probeIntervalMs: 20, probeTimeoutMs: 200, retryMs: 20, giveUpAfterMs: 60_000 };
/** The client deadline of a call, short for the test. The real client waits 30 s. */
const DEADLINE_MS = 100;

/**
 * A daemon client whose daemon never answers secrets.get. The call ends at the
 * client deadline with the client's `timeout` error, as DaemonClient's does.
 * daemon.status answers at once, as the daemon does while the key loads.
 */
class KeyWaitingDaemon implements DaemonLinkClient {
  readonly secretReads: string[] = [];

  async call(method: string, params?: unknown): Promise<{ result: unknown }> {
    if (method !== "secrets.get") return { result: { ok: true } };
    this.secretReads.push(String((params as { name?: unknown } | undefined)?.name));
    await new Promise((resolve) => setTimeout(resolve, DEADLINE_MS));
    throw new DaemonError(ClientErrorCode.timeout, "the daemon did not answer in time");
  }

  async close(): Promise<void> {}
}

const daemon = new KeyWaitingDaemon();
const realFetch = globalThis.fetch;
let sidecar: Sidecar;

async function trpc(name: string, input?: unknown) {
  const query = input === undefined ? "" : `?input=${encodeURIComponent(JSON.stringify(input))}`;
  const response = await realFetch(`http://127.0.0.1:${sidecar.port}/trpc/${name}${query}`, {
    headers: { Authorization: `Bearer ${TOKEN}` }
  });
  return { status: response.status, body: (await response.json()) as Record<string, any> };
}

beforeAll(async () => {
  for (const name of Object.keys(process.env)) {
    if (/KEY|TOKEN|SECRET|PASSWORD/.test(name)) vi.stubEnv(name, "");
  }
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname !== "127.0.0.1") throw new Error(`no network in this test: ${url.href}`);
    return realFetch(input, init);
  });
  sidecar = await startSidecar({
    config: { dataDir: "/tmp/data", port: await freePort(), token: TOKEN },
    connectDaemon: async () => daemon,
    // The secret reads take the real store path to secrets.get. The recovery worker gets the fake.
    storeOf: (client, ownerId) => ({ ...fakeStore(), getSecret: sidecarStoreOf(client, ownerId).getSecret }),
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

afterAll(async () => {
  await sidecar.stop();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("the model picker routes while the keychain prompt waits", () => {
  it.each([
    ["models.providers", {}],
    ["settings.providerCatalog", undefined],
    ["models.llmByProvider", { provider: "openai" }],
    ["models.videoByProvider", { provider: "fal_ai" }]
  ])("%s answers that NodeTool waits for keychain access", async (name, input) => {
    const { status, body } = await trpc(name, input);
    expect(body.error).toMatchObject({
      message: KEYCHAIN_WAIT_MESSAGE,
      data: { code: "SERVICE_UNAVAILABLE", httpStatus: 503, path: name }
    });
    expect(status).toBe(503);
  });

  it("read the keys from the daemon", () => {
    expect(daemon.secretReads).toContain("OPENAI_API_KEY");
    expect(daemon.secretReads).toContain("FAL_API_KEY");
  });

  it("names the action in the message", () => {
    expect(KEYCHAIN_WAIT_MESSAGE).toBe("NodeTool is waiting for keychain access. Answer the macOS prompt, then refresh.");
  });
});
