// The provider tools on the sidecar's MCP endpoint: the server mount's
// find_model, list_providers, list_models, generate_text and transcribe_audio,
// behind the bearer token of /trpc, on the daemon's store. No call leaves
// loopback: the runtime's fake provider answers the text tools.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { PROVIDER_MCP_TOOLS } from "@nodetool-ai/agents/provider-tools";
import type { GenerationRecordCreate, ProcessingContextModelInterfaces } from "@nodetool-ai/runtime";

import { startSidecar, type Sidecar } from "../src/composition.js";
import { FakeDaemon, fakeStore, freePort, TOKEN } from "./fake-daemon.js";

const FAST_LINK = { probeIntervalMs: 20, probeTimeoutMs: 20, retryMs: 20, giveUpAfterMs: 60_000 };
const bearer = { Authorization: `Bearer ${TOKEN}` };
const AUDIO_ID = "a".repeat(32);

/** The secrets of the fake daemon store, by key. */
const secrets = new Map<string, string>();
/** The generation rows the ledger wrote. */
const records: GenerationRecordCreate[] = [];
const outbound: string[] = [];
const realFetch = globalThis.fetch;
let sidecar: Sidecar;

function store(): ProcessingContextModelInterfaces {
  return {
    ...fakeStore(),
    getSecret: async ({ key }) => secrets.get(key) ?? null,
    readAssetBytes: async ({ id }) =>
      id === AUDIO_ID
        ? {
            asset: { id, user_id: "1", name: "line.wav", content_type: "audio/wav", parent_id: null } as never,
            bytes: new Uint8Array([82, 73, 70, 70])
          }
        : null,
    getGeneration: async ({ id }) => (records.find((row) => row.id === id) as never) ?? null,
    createGenerationRecord: async ({ row }) => {
      records.push(row);
      return { ok: true, row: row as never };
    },
    updateGenerationRecord: async ({ id }) => ({ ok: true, row: { id } as never })
  };
}

/** The parts of a JSON-RPC answer these tests read. */
interface RpcAnswer {
  result: {
    tools: Array<{
      name: string;
      description: string;
      inputSchema: { properties?: Record<string, unknown>; required?: string[] };
      annotations?: Record<string, boolean>;
    }>;
    content: Array<{ type: string; text: string }>;
    isError?: boolean;
    capabilities: Record<string, unknown>;
  };
}

let nextId = 0;

/** One JSON-RPC request on POST /mcp. */
async function mcp(method: string, params: Record<string, unknown> = {}, headers: Record<string, string> = bearer, port = sidecar.port) {
  const response = await realFetch(`http://127.0.0.1:${port}/mcp`, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++nextId, method, params })
  });
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : null) as RpcAnswer };
}

/** The JSON a tool answered, with its error flag. */
async function call(name: string, args: Record<string, unknown>) {
  const { status, body } = await mcp("tools/call", { name, arguments: args });
  expect(status).toBe(200);
  const result = body.result;
  return { isError: result.isError === true, value: JSON.parse(result.content[0].text) as Record<string, unknown> };
}

beforeAll(async () => {
  // No key from the environment: only the daemon's secrets count.
  for (const name of Object.keys(process.env)) {
    if (/KEY|TOKEN|SECRET|PASSWORD/.test(name)) vi.stubEnv(name, "");
  }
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

beforeEach(() => {
  secrets.clear();
  records.length = 0;
});

afterAll(async () => {
  await sidecar.stop();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("the sidecar's MCP endpoint", () => {
  it("answers initialize, as a server's MCP mount does", async () => {
    const { status, body } = await mcp("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "1" }
    });
    expect(status).toBe(200);
    expect(body.result.capabilities.tools).toBeDefined();
  });

  it("lists the five provider tools with the server's descriptions and arguments", async () => {
    const { status, body } = await mcp("tools/list");
    expect(status).toBe(200);
    const tools = body.result.tools;
    expect(tools.map((tool) => tool.name)).toEqual(["find_model", "list_providers", "list_models", "generate_text", "transcribe_audio"]);
    for (const tool of tools) {
      const spec = PROVIDER_MCP_TOOLS.find((entry) => entry.spec.name === tool.name)?.spec;
      expect(tool.description).toBe(spec?.description);
      expect(Object.keys(tool.inputSchema.properties ?? {}).sort()).toEqual(
        Object.keys((spec?.inputSchema["properties"] as Record<string, unknown>) ?? {}).sort()
      );
    }
    const generateText = tools.find((tool) => tool.name === "generate_text");
    expect([...(generateText?.inputSchema.required ?? [])].sort()).toEqual(["model", "prompt", "provider"]);
    // The model tools only read. The text tools call a provider outside NodeTool.
    expect(Object.fromEntries(tools.map((tool) => [tool.name, tool.annotations]))).toEqual({
      find_model: { readOnlyHint: true },
      list_providers: { readOnlyHint: true },
      list_models: { readOnlyHint: true },
      generate_text: { openWorldHint: true },
      transcribe_audio: { openWorldHint: true }
    });
  });

  it("refuses a request without the bearer token", async () => {
    const { status } = await mcp("tools/list", {}, {});
    expect(status).toBe(401);
  });

  it("answers GET with 405: a stateless endpoint has no event stream", async () => {
    const response = await realFetch(`http://127.0.0.1:${sidecar.port}/mcp`, { headers: bearer });
    await response.arrayBuffer();
    expect(response.status).toBe(405);
  });

  it("runs generate_text on the sidecar's provider", async () => {
    const { isError, value } = await call("generate_text", {
      provider: "fake",
      model: "fake-model-v1",
      prompt: "Name a color.",
      system: "Answer in one word."
    });
    expect(isError).toBe(false);
    expect(value).toEqual({ type: "text", provider: "fake", model: "fake-model-v1", text: "Hello, this is a fake response!" });
    expect(outbound).toEqual([]);
  });

  it("answers a missing argument as the server's tool does, as a tool error", async () => {
    const { status, body } = await mcp("tools/call", { name: "generate_text", arguments: { provider: "fake", model: "fake-model-v1" } });
    expect(status).toBe(200);
    expect(body.result.isError).toBe(true);
  });

  it("transcribes an asset of the store, and ledgers the unit-billed call", async () => {
    const { isError, value } = await call("transcribe_audio", {
      provider: "fake",
      model: "fake-asr",
      input_file: `asset://${AUDIO_ID}.wav`
    });
    expect(isError).toBe(false);
    expect(value).toMatchObject({ type: "transcription", provider: "fake", text: "fake transcript" });
    expect(records.map((row) => `${row.provider}:${row.model}`)).toEqual(["fake:fake-asr"]);

    const missing = await call("transcribe_audio", { provider: "fake", model: "fake-asr", input_file: `asset://${"b".repeat(32)}` });
    expect(missing.isError).toBe(true);
    expect(String(missing.value.error)).toContain("Asset not found");
  });

  it("lists a provider once the store holds its key, and finds its models", async () => {
    const before = await call("list_providers", {});
    expect(before.isError).toBe(false);
    const ids = (value: Record<string, unknown>) => (value.providers as Array<{ id: string }>).map((entry) => entry.id);
    expect(ids(before.value)).not.toContain("fal_ai");

    // Read on each call, as the /trpc routes read it: a key added in the app counts at once.
    secrets.set("FAL_API_KEY", "fal-test-key");
    const after = await call("list_providers", { capability: "text_to_video" });
    expect(ids(after.value)).toContain("fal_ai");

    const found = await call("find_model", { capability: "text_to_image", provider_hint: "fake" });
    expect(found.isError).toBe(false);
    expect(JSON.stringify(found.value)).toContain("fake-image");
    // list_providers reads each provider's credit, as on the server: fal's balance is the one outbound read.
    expect(outbound.every((url) => url.startsWith("https://api.fal.ai/v1/account/billing"))).toBe(true);
  });
});

describe("the sidecar's MCP endpoint before the daemon connects", () => {
  it("answers 503", async () => {
    const waiting = await startSidecar({
      config: { dataDir: "/tmp/data", port: await freePort(), token: TOKEN },
      connectDaemon: () => Promise.reject(new Error("no daemon in this test")),
      exit: () => undefined,
      link: FAST_LINK,
      recoveryIntervalMs: 60_000
    });
    try {
      const { status } = await mcp("tools/list", {}, bearer, waiting.port);
      expect(status).toBe(503);
    } finally {
      await waiting.stop();
    }
  });
});
