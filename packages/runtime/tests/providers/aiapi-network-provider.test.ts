import { describe, it, expect, vi } from "vitest";
import { AIAPINetworkProvider } from "../../src/providers/aiapi-network-provider.js";
import { checkCredential } from "../../src/providers/credential-check.js";
import type { Message } from "../../src/providers/types.js";
import {
  chatJsonResponse,
  chatSSEResponse,
  mockChatFetch,
  requestBodyOf
} from "./helpers/compat-fetch.js";

/** A `/v1/models` listing with the fields AI API documents for each row. */
const LISTING = {
  object: "list",
  data: [
    {
      id: "deepseek-v4.1-flash",
      object: "model",
      owned_by: "DeepSeek",
      name: "DeepSeek V4.1 Flash",
      type: "text",
      context_length: 1048576,
      features: ["tools", "reasoning", "vision", "json_mode"]
    },
    {
      id: "example-without-tools",
      object: "model",
      name: "Example without tools",
      type: "text",
      context_length: 32000,
      features: ["json"]
    },
    { id: "bare-text-model", type: "text" },
    { id: "example-image", name: "Example image", type: "image" },
    { id: "example-video", name: "Example video", type: "video" },
    { id: "example-speech", name: "Example speech", type: "audio" },
    {
      id: "text-embedding-3-small",
      name: "Text Embedding 3 Small",
      type: "embeddings"
    },
    { id: "row-without-type" },
    { id: "deepseek-v4.1-flash", type: "text" },
    { id: "", type: "text" },
    { unrelated: "invalid" }
  ]
};

const KEY = { AIAPI_NETWORK_API_KEY: "test-key" };

describe("AIAPINetworkProvider", () => {
  it("requires an AI API key", () => {
    expect(() => new AIAPINetworkProvider({})).toThrow(
      "AIAPI_NETWORK_API_KEY is required"
    );
    expect(AIAPINetworkProvider.requiredSecrets()).toEqual([
      "AIAPI_NETWORK_API_KEY"
    ]);
    const provider = new AIAPINetworkProvider(KEY);
    expect(provider.provider).toBe("aiapi_network");
    expect(provider.getContainerEnv()).toEqual(KEY);
  });

  it("discovers distinct text models, skipping every other type", async () => {
    const fetchMock = mockChatFetch(chatJsonResponse(LISTING));
    const provider = new AIAPINetworkProvider(KEY, { fetchFn: fetchMock });
    expect(await provider.getAvailableLanguageModels()).toEqual([
      {
        id: "deepseek-v4.1-flash",
        name: "DeepSeek V4.1 Flash",
        provider: "aiapi_network"
      },
      {
        id: "example-without-tools",
        name: "Example without tools",
        provider: "aiapi_network"
      },
      {
        id: "bare-text-model",
        name: "bare-text-model",
        provider: "aiapi_network"
      }
    ]);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "https://api.aiapi.network/v1/models"
    );
    expect(
      new Headers(fetchMock.mock.calls[0]?.[1]?.headers).get("Authorization")
    ).toBe("Bearer test-key");
  });

  it("reads tool support and context windows from one discovery", async () => {
    const fetchMock = mockChatFetch(chatJsonResponse(LISTING));
    const provider = new AIAPINetworkProvider(KEY, { fetchFn: fetchMock });
    expect(await provider.hasToolSupport("deepseek-v4.1-flash")).toBe(true);
    expect(await provider.hasToolSupport("example-without-tools")).toBe(false);
    expect(await provider.hasToolSupport("bare-text-model")).toBe(true);
    expect(await provider.getContextWindow("deepseek-v4.1-flash")).toBe(
      1048576
    );
    expect(await provider.getContextWindow("bare-text-model")).toBeNull();
    expect(await provider.hasToolSupport("unlisted-model")).toBe(true);
    expect(await provider.getContextWindow("unlisted-model")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([401, 500])(
    "keeps model discovery empty on HTTP %s",
    async (status) => {
      const provider = new AIAPINetworkProvider(KEY, {
        fetchFn: mockChatFetch(new Response("unavailable", { status }))
      });
      expect(await provider.getAvailableLanguageModels()).toEqual([]);
      expect(await provider.hasToolSupport("deepseek-v4.1-flash")).toBe(true);
    }
  );

  it("keeps discovery failures from breaking the model picker", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new Error("offline"));
    const provider = new AIAPINetworkProvider(KEY, { fetchFn: fetchMock });
    expect(await provider.getAvailableLanguageModels()).toEqual([]);
    const malformed = new AIAPINetworkProvider(KEY, {
      fetchFn: mockChatFetch(new Response("not JSON"))
    });
    expect(await malformed.getAvailableLanguageModels()).toEqual([]);
  });

  it("checks a key against the model listing, which requires one", async () => {
    const fetchMock = mockChatFetch(new Response("{}", { status: 401 }));
    const result = await checkCredential("AIAPI_NETWORK_API_KEY", "bad-key", {
      fetchImpl: fetchMock
    });
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "https://api.aiapi.network/v1/models"
    );
    expect(result.status).toBe("invalid");
  });

  it("routes completion and tool calls without rewriting the model ID", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input) =>
      String(input).endsWith("/models")
        ? chatJsonResponse(LISTING)
        : chatJsonResponse({
            choices: [
              {
                message: {
                  content: "",
                  tool_calls: [
                    {
                      id: "call_1",
                      type: "function",
                      function: {
                        name: "lookup",
                        arguments: '{"query":"hello"}'
                      }
                    }
                  ]
                },
                finish_reason: "tool_calls"
              }
            ]
          })
    );
    const provider = new AIAPINetworkProvider(KEY, { fetchFn: fetchMock });
    const messages: Message[] = [{ role: "user", content: "Find hello" }];
    const result = await provider.generateMessage({
      messages,
      model: "deepseek-v4.1-flash",
      tools: [
        {
          name: "lookup",
          description: "Look up text",
          inputSchema: {
            type: "object",
            properties: { query: { type: "string" } }
          }
        }
      ]
    });
    const chatCall = fetchMock.mock.calls.findIndex(([url]) =>
      String(url).endsWith("/chat/completions")
    );
    expect(fetchMock.mock.calls[chatCall]?.[0]).toBe(
      "https://api.aiapi.network/v1/chat/completions"
    );
    expect(requestBodyOf(fetchMock, chatCall).model).toBe(
      "deepseek-v4.1-flash"
    );
    expect(requestBodyOf(fetchMock, chatCall).tools).toHaveLength(1);
    expect(result.toolCalls).toEqual([
      { id: "call_1", name: "lookup", args: { query: "hello" } }
    ]);
  });

  it("emits one terminal chunk when a stream finishes with tool calls", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input) =>
      String(input).endsWith("/models")
        ? chatJsonResponse(LISTING)
        : chatSSEResponse([
            {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_1",
                        type: "function",
                        function: {
                          name: "lookup",
                          arguments: '{"query":"hello"}'
                        }
                      }
                    ]
                  },
                  finish_reason: null
                }
              ]
            },
            { choices: [{ delta: {}, finish_reason: "tool_calls" }] }
          ])
    );
    const provider = new AIAPINetworkProvider(KEY, { fetchFn: fetchMock });
    const items = [];
    for await (const item of provider.generateMessages({
      messages: [{ role: "user", content: "Find hello" }],
      model: "deepseek-v4.1-flash"
    }))
      items.push(item);
    expect(
      items.filter((item) => "done" in item && item.done === true)
    ).toHaveLength(1);
    expect(items.some((item) => "name" in item && item.name === "lookup")).toBe(
      true
    );
  });
});
