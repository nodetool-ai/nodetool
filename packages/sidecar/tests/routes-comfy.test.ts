// The ComfyUI tRPC routes on the sidecar: `comfy.nodes`, `comfy.serverStatus`
// and `comfy.importGraph`, reading target settings and API keys from the daemon
// store without hitting real external endpoints.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { ProcessingContextModelInterfaces } from "@nodetool-ai/runtime";

import { startSidecar, type Sidecar } from "../src/composition.js";
import { clearComfyCatalogCache, COMFY_CLOUD_ORIGIN } from "../src/routes/comfy.js";
import { FakeDaemon, fakeStore, freePort, TOKEN } from "./fake-daemon.js";

const FAST_LINK = { probeIntervalMs: 20, probeTimeoutMs: 20, retryMs: 20, giveUpAfterMs: 60_000 };
const bearer = { Authorization: `Bearer ${TOKEN}` };

const secrets = new Map<string, string>();
const settings = new Map<string, string>();
const realFetch = globalThis.fetch;

let sidecar: Sidecar;
let cloudRequests: Array<{ url: string; apiKey: string | null }> = [];
let comfyServer: Server;
let comfyServerUrl = "";

const SAMPLE_OBJECT_INFO = {
  CheckpointLoaderSimple: {
    input: { required: { ckpt_name: [["sdxl_base.safetensors"]] } },
    output: ["MODEL", "CLIP", "VAE"],
    output_name: ["MODEL", "CLIP", "VAE"],
    name: "CheckpointLoaderSimple",
    display_name: "Load Checkpoint",
    category: "loaders"
  },
  KSampler: {
    input: {
      required: {
        model: ["MODEL"],
        seed: ["INT", { default: 0, min: 0, max: 100 }]
      }
    },
    output: ["LATENT"],
    output_name: ["LATENT"],
    name: "KSampler",
    display_name: "KSampler",
    category: "sampling"
  }
};

function storeWithComfy(): ProcessingContextModelInterfaces {
  return {
    ...fakeStore(),
    getSecret: async ({ key }) => secrets.get(key) ?? null,
    getSetting: async ({ key }) => settings.get(key) ?? null
  };
}

async function trpcQuery(name: string, input?: unknown) {
  const query = input === undefined ? "" : `?input=${encodeURIComponent(JSON.stringify(input))}`;
  const response = await realFetch(`http://127.0.0.1:${sidecar.port}/trpc/${name}${query}`, { headers: bearer });
  return { status: response.status, body: (await response.json()) as { result?: { data?: Record<string, unknown> }; error?: Record<string, unknown> } };
}

async function trpcMutation(name: string, input: unknown) {
  const response = await realFetch(`http://127.0.0.1:${sidecar.port}/trpc/${name}`, {
    method: "POST",
    headers: { ...bearer, "content-type": "application/json" },
    body: JSON.stringify(input)
  });
  return { status: response.status, body: (await response.json()) as { result?: { data?: Record<string, unknown> }; error?: Record<string, unknown> } };
}

beforeAll(async () => {
  for (const name of ["COMFY_TARGET", "COMFY_SERVER_URL", "COMFY_WORKER_URL", "COMFY_API_KEY", "COMFY_WORKER_TOKEN"]) {
    vi.stubEnv(name, "");
  }

  comfyServer = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/object_info") {
      res.end(JSON.stringify({ KSampler: SAMPLE_OBJECT_INFO.KSampler }));
      return;
    }
    if (req.url === "/system_stats") {
      res.end(JSON.stringify({ system: { comfyui_version: "0.3.68" }, devices: [{ name: "cuda:0 RTX 4090" }] }));
      return;
    }
    if (req.url === "/models/checkpoints") {
      res.end(JSON.stringify(["sdxl_base.safetensors"]));
      return;
    }
    if (req.url === "/models/diffusion_models") {
      res.end(JSON.stringify([]));
      return;
    }
    if (req.url === "/models/loras") {
      res.end(JSON.stringify(["detail.safetensors"]));
      return;
    }
    res.statusCode = 404;
    res.end("{}");
  });
  await new Promise<void>((resolve) => comfyServer.listen(0, "127.0.0.1", resolve));
  comfyServerUrl = `http://127.0.0.1:${(comfyServer.address() as AddressInfo).port}`;

  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url === `${COMFY_CLOUD_ORIGIN}/api/object_info`) {
      const headers = new Headers(init?.headers);
      cloudRequests.push({ url, apiKey: headers.get("X-API-Key") });
      return new Response(JSON.stringify(SAMPLE_OBJECT_INFO), {
        status: 200,
        headers: { "content-type": "application/json" }
      });
    }
    return realFetch(input, init);
  });

  const daemon = new FakeDaemon();
  sidecar = await startSidecar({
    config: { dataDir: "/tmp/data", port: await freePort(), token: TOKEN },
    connectDaemon: async () => daemon,
    storeOf: () => storeWithComfy(),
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
  settings.clear();
  cloudRequests = [];
  clearComfyCatalogCache();
});

afterAll(async () => {
  await sidecar.stop();
  await new Promise<void>((resolve, reject) => comfyServer.close((err) => (err ? reject(err) : resolve())));
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("the comfy routes on the sidecar", () => {
  it("fetches and converts Comfy Cloud object_info with COMFY_API_KEY and caches it", async () => {
    settings.set("COMFY_TARGET", "cloud");
    secrets.set("COMFY_API_KEY", "test-cloud-key");

    const first = await trpcQuery("comfy.nodes");
    expect(first.status).toBe(200);
    const nodes = first.body.result.data as Array<{ node_type: string; required_settings?: string[] }>;
    expect(nodes.map((n) => n.node_type).sort()).toEqual(["comfy.CheckpointLoaderSimple", "comfy.KSampler"]);
    expect(nodes[0]?.required_settings).toEqual(["COMFY_API_KEY"]);
    expect(cloudRequests).toEqual([{ url: `${COMFY_CLOUD_ORIGIN}/api/object_info`, apiKey: "test-cloud-key" }]);

    const second = await trpcQuery("comfy.nodes");
    expect(second.status).toBe(200);
    expect(cloudRequests).toHaveLength(1);
  });

  it("returns BAD_REQUEST when Comfy Cloud is selected without COMFY_API_KEY", async () => {
    settings.set("COMFY_TARGET", "cloud");
    const { status, body } = await trpcQuery("comfy.nodes");
    expect(status).toBe(400);
    expect(body.error.message).toContain("COMFY_API_KEY");
  });

  it("fetches catalog and status from a configured ComfyUI server", async () => {
    settings.set("COMFY_TARGET", "server");
    settings.set("COMFY_SERVER_URL", comfyServerUrl);

    const nodes = await trpcQuery("comfy.nodes");
    expect(nodes.status).toBe(200);
    const list = nodes.body.result.data as Array<{ node_type: string; required_settings?: string[] }>;
    expect(list.map((n) => n.node_type)).toEqual(["comfy.KSampler"]);
    expect(list[0]?.required_settings).toEqual([]);

    const statusReply = await trpcQuery("comfy.serverStatus");
    expect(statusReply.status).toBe(200);
    expect(statusReply.body.result.data).toMatchObject({
      url: comfyServerUrl,
      version: "0.3.68",
      device: "cuda:0 RTX 4090",
      models: { checkpoints: ["sdxl_base.safetensors"], diffusion_models: [], loras: ["detail.safetensors"] }
    });
  });

  it("imports a Comfy prompt using catalog output names when available", async () => {
    settings.set("COMFY_TARGET", "cloud");
    secrets.set("COMFY_API_KEY", "test-cloud-key");

    const imported = await trpcMutation("comfy.importGraph", {
      workflow: {
        "1": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: "sdxl_base.safetensors" } },
        "2": { class_type: "KSampler", inputs: { model: ["1", 0], seed: 42 } }
      }
    });
    expect(imported.status).toBe(200);
    expect(imported.body.result.data.nodes).toHaveLength(2);
    expect(imported.body.result.data.edges).toEqual([
      expect.objectContaining({ source: "1", sourceHandle: "MODEL", target: "2", targetHandle: "model" })
    ]);
  });
});
