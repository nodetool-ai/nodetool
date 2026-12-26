import { describe, expect, it, vi } from "vitest";
import { createCoreExecutionHost } from "@nodetool-ai/nodes-core";
import { configureFeatures } from "@nodetool-ai/server-features";
import installedFeature, { AnthropicTextProvider, createAnthropicFeature } from "../src/index.js";

function sseResponse(events: readonly Record<string, unknown>[]): Response {
  return new Response(
    events.map(event => `event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } }
  );
}

function fixtureResponse(): Response {
  return sseResponse([
    { type: "message_start", message: { id: "fixture", type: "message", role: "assistant", model: "fixture", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 7, output_tokens: 0 } } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "hello" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: " world" } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "max_tokens", stop_sequence: null }, usage: { output_tokens: 2 } },
    { type: "message_stop" }
  ]);
}

describe("optional Anthropic SDK adapter", () => {
  it("loads the installed default feature and resolves credentials for the run tenant", async () => {
    const credentials: string[] = [];
    const transport = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      credentials.push(new Headers(init?.headers).get("x-api-key") ?? "");
      return fixtureResponse();
    });
    const execution = createCoreExecutionHost();
    const lookups: string[] = [];
    const features = await configureFeatures([{ id: "provider-anthropic", load: async () => installedFeature }], {
      execution,
      readSecret: async (userId: string, key: string) => {
        lookups.push(`${userId}:${key}`);
        return `credential-${userId}`;
      }
    });
    try {
      for (const userId of ["alice", "bob"]) {
        await execution.run({ graph: { nodes: [{ id: "n", type: "anthropic.text.ChatComplete", properties: { model: "fixture", prompt: "hi" } }], edges: [] }, userId, jobId: userId, signal: new AbortController().signal, emit: () => {} });
      }
      expect(lookups).toEqual(["alice:ANTHROPIC_API_KEY", "bob:ANTHROPIC_API_KEY"]);
      expect(credentials).toEqual(["credential-alice", "credential-bob"]);
    } finally {
      transport.mockRestore();
      await features.close();
    }
  });

  it("does not leak ambient process.env.ANTHROPIC_AUTH_TOKEN across tenant requests", async () => {
    vi.stubEnv("ANTHROPIC_AUTH_TOKEN", "ambient-secret-token");
    const observedAuthHeaders: Array<string | null> = [];
    const observedApiKeys: Array<string | null> = [];
    const transport = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      const headers = new Headers(init?.headers);
      observedApiKeys.push(headers.get("x-api-key"));
      observedAuthHeaders.push(headers.get("authorization"));
      return fixtureResponse();
    });
    const execution = createCoreExecutionHost();
    const features = await configureFeatures([{ id: "provider-anthropic", load: async () => installedFeature }], {
      execution,
      readSecret: async (userId: string) => `credential-${userId}`
    });
    try {
      for (const userId of ["alice", "bob"]) {
        await execution.run({ graph: { nodes: [{ id: "n", type: "anthropic.text.ChatComplete", properties: { model: "fixture", prompt: "hi" } }], edges: [] }, userId, jobId: userId, signal: new AbortController().signal, emit: () => {} });
      }
      expect(observedApiKeys).toEqual(["credential-alice", "credential-bob"]);
      expect(observedAuthHeaders).toEqual([null, null]);
    } finally {
      vi.unstubAllEnvs();
      transport.mockRestore();
      await features.close();
    }
  });

  it("streams through the official SDK and translates system messages and token usage", async () => {
    let body: unknown;
    const provider = new AnthropicTextProvider({ apiKey: "fixture", fetch: async (_url, init) => {
      body = JSON.parse(String(init?.body));
      expect(new Headers(init?.headers).get("x-api-key")).toBe("fixture");
      return fixtureResponse();
    } });
    const chunks = [];
    for await (const chunk of provider.stream({ model: "fixture", messages: [{ role: "system", content: "Be brief" }, { role: "user", content: "hi" }], signal: new AbortController().signal })) {
      chunks.push(chunk);
    }
    expect(body).toMatchObject({ system: "Be brief", messages: [{ role: "user", content: "hi" }], stream: true });
    expect(chunks).toEqual([{ done: false, text: "hello" }, { done: false, text: " world" }, { done: true, usage: { inputTokens: 7, outputTokens: 2 } }]);
  });

  it("accounts for prompt-cache input tokens and cumulative message_delta usage updates", async () => {
    const cases = [
      {
        startUsage: { input_tokens: 10, cache_creation_input_tokens: 25, cache_read_input_tokens: 100, output_tokens: 1 },
        deltaUsage: { input_tokens: null, cache_creation_input_tokens: null, cache_read_input_tokens: null, output_tokens: 12 },
        expected: { inputTokens: 135, outputTokens: 12 }
      },
      {
        startUsage: { input_tokens: 10, cache_creation_input_tokens: 20, cache_read_input_tokens: 30, output_tokens: 0 },
        deltaUsage: { input_tokens: 15, cache_creation_input_tokens: 25, cache_read_input_tokens: 40, output_tokens: 9 },
        expected: { inputTokens: 80, outputTokens: 9 }
      },
      {
        startUsage: { input_tokens: 5, output_tokens: 0 },
        deltaUsage: { input_tokens: 12, output_tokens: 4 },
        expected: { inputTokens: 12, outputTokens: 4 }
      }
    ];
    for (const testCase of cases) {
      const provider = new AnthropicTextProvider({
        apiKey: "fixture",
        fetch: async () => sseResponse([
          { type: "message_start", message: { id: "fixture", type: "message", role: "assistant", model: "fixture", content: [], stop_reason: null, stop_sequence: null, usage: testCase.startUsage } },
          { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
          { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } },
          { type: "content_block_stop", index: 0 },
          { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: testCase.deltaUsage },
          { type: "message_stop" }
        ])
      });
      const chunks = [];
      for await (const chunk of provider.stream({ model: "fixture", messages: [{ role: "user", content: "hi" }], signal: new AbortController().signal })) {
        chunks.push(chunk);
      }
      expect(chunks.at(-1)).toEqual({ done: true, usage: testCase.expected });
    }
  });

  it("blocks unsafe endpoints before transport and respects cancellation", async () => {
    let calls = 0;
    const provider = new AnthropicTextProvider({ apiKey: "fixture", baseURL: "https://127.0.0.1", fetch: async () => { calls++; return fixtureResponse(); } });
    const request = { model: "fixture", messages: [{ role: "user" as const, content: "hi" }], signal: new AbortController().signal };
    await expect(provider.stream(request)[Symbol.asyncIterator]().next()).rejects.toThrow();
    expect(calls).toBe(0);
    const controller = new AbortController();
    controller.abort();
    await expect(provider.stream({ ...request, signal: controller.signal })[Symbol.asyncIterator]().next()).rejects.toThrow();
    expect(calls).toBe(0);
  });

  it("executes an explicitly selected feature through the minimal actor host", async () => {
    const execution = createCoreExecutionHost();
    const provider = new AnthropicTextProvider({ apiKey: "fixture", fetch: async () => fixtureResponse() });
    const features = await configureFeatures([{ id: "provider-anthropic", load: async () => createAnthropicFeature(provider) }], { execution });
    const graph = { nodes: [{ id: "n", type: "anthropic.text.ChatComplete", properties: { model: "fixture", prompt: "hi" } }], edges: [] };
    expect(execution.validate(graph)).toEqual([]);
    const recordUsage = vi.fn();
    const result = await execution.run({ graph, userId: "tenant", jobId: "fixture", signal: new AbortController().signal, emit: () => {}, recordUsage });
    expect(Object.values(result).flat()).toContain("hello world");
    expect(recordUsage).toHaveBeenCalledExactlyOnceWith({ inputTokens: 7, outputTokens: 2 });
    expect(features.capabilities).toEqual(["provider:anthropic"]);
    await features.close();
  });

  it("declares required properties and propertyTypes and validates ChatComplete graphs", async () => {
    const execution = createCoreExecutionHost();
    const provider = new AnthropicTextProvider({ apiKey: "fixture", fetch: async () => fixtureResponse() });
    const features = await configureFeatures([{ id: "provider-anthropic", load: async () => createAnthropicFeature(provider) }], { execution });
    try {
      const description = execution.describe().find(entry => entry.nodeType === "anthropic.text.ChatComplete");
      expect(description).toEqual({
        nodeType: "anthropic.text.ChatComplete",
        properties: { model: "any", prompt: "str", text: "str" },
        outputs: { output: "str" },
        required: ["model", "prompt"],
        dynamicInputs: false
      });

      const missingIssues = execution.validate({
        nodes: [{ id: "n", type: "anthropic.text.ChatComplete", properties: {} }],
        edges: []
      });
      expect(missingIssues.filter(issue => issue.code === "MISSING_PROPERTY")).toHaveLength(2);

      const unselectedModelIssues = execution.validate({
        nodes: [{ id: "n", type: "anthropic.text.ChatComplete", properties: { model: { id: "" }, prompt: "hi" } }],
        edges: []
      });
      expect(unselectedModelIssues.map(issue => issue.code)).toEqual(["MISSING_PROPERTY"]);

      const invalidTypeIssues = execution.validate({
        nodes: [{ id: "n", type: "anthropic.text.ChatComplete", properties: { model: "fixture", prompt: 42 } }],
        edges: []
      });
      expect(invalidTypeIssues.map(issue => issue.code)).toEqual(["INVALID_PROPERTY"]);

      const edgeIssues = execution.validate({
        nodes: [
          { id: "num", type: "nodetool.constant.Integer", properties: { value: 1 } },
          { id: "chat", type: "anthropic.text.ChatComplete", properties: { model: "fixture" } }
        ],
        edges: [
          { id: "e1", source: "num", sourceHandle: "output", target: "chat", targetHandle: "prompt" },
          { id: "e2", source: "num", sourceHandle: "output", target: "chat", targetHandle: "typo" }
        ]
      });
      expect(edgeIssues.map(issue => issue.code)).toContain("TYPE_MISMATCH");
      expect(edgeIssues.map(issue => issue.code)).toContain("UNKNOWN_INPUT");
    } finally {
      await features.close();
    }
  });

  it("extracts valid model references including null-prototype objects and rejects invalid runtime models", async () => {
    const modelsSeen: string[] = [];
    const execution = createCoreExecutionHost();
    const features = await configureFeatures([{
      id: "provider-anthropic",
      load: async () => createAnthropicFeature({
        async *stream(req) {
          modelsSeen.push(req.model);
          yield { done: false, text: "ok" };
          yield { done: true, usage: { inputTokens: 1, outputTokens: 1 } };
        }
      })
    }], { execution });
    try {
      await execution.run({
        graph: { nodes: [{ id: "n", type: "anthropic.text.ChatComplete", properties: { model: { id: "claude-sonnet-4-5" }, prompt: "hi" } }], edges: [] },
        userId: "tenant",
        jobId: "obj-model",
        signal: new AbortController().signal,
        emit: () => {}
      });

      const nullProtoModel = Object.assign(Object.create(null), { id: "claude-haiku-4-5" });
      await execution.run({
        graph: { nodes: [{ id: "n", type: "anthropic.text.ChatComplete", properties: { model: nullProtoModel, prompt: "hi" } }], edges: [] },
        userId: "tenant",
        jobId: "null-proto-model",
        signal: new AbortController().signal,
        emit: () => {}
      });

      expect(modelsSeen).toEqual(["claude-sonnet-4-5", "claude-haiku-4-5"]);

      const invalidSources: Array<{ type: string; value: unknown }> = [
        { type: "nodetool.constant.Integer", value: 42 },
        { type: "nodetool.constant.Bool", value: true },
        { type: "nodetool.constant.Dict", value: { id: null } },
        { type: "nodetool.constant.Dict", value: { id: 123 } },
        { type: "nodetool.constant.Dict", value: {} },
        { type: "nodetool.constant.List", value: ["claude-sonnet-4-5"] },
        { type: "nodetool.constant.String", value: "   " }
      ];
      for (const [index, source] of invalidSources.entries()) {
        await expect(execution.run({
          graph: {
            nodes: [
              { id: "m", type: source.type, properties: { value: source.value } },
              { id: "n", type: "anthropic.text.ChatComplete", properties: { prompt: "hi" } }
            ],
            edges: [{ id: "e", source: "m", sourceHandle: "output", target: "n", targetHandle: "model" }]
          },
          userId: "tenant",
          jobId: `invalid-${index}`,
          signal: new AbortController().signal,
          emit: () => {}
        })).rejects.toThrow("Anthropic model must be a non-empty string or an object with a non-empty string id");
      }
      expect(modelsSeen).toEqual(["claude-sonnet-4-5", "claude-haiku-4-5"]);
    } finally {
      await features.close();
    }
  });
});
