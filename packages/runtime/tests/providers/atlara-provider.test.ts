import { describe, it, expect, vi } from "vitest";
import { AtlaraProvider } from "../../src/providers/atlara-provider.js";
import type { Message } from "../../src/providers/types.js";
import {
  chatJsonResponse,
  chatSSEResponse,
  mockChatFetch,
  requestBodyOf
} from "./helpers/compat-fetch.js";

/** A `/v1/models` listing shaped like Atlara's: `id` and `display_name` only. */
const LISTING = {
  object: "list",
  data: [
    {
      id: "DeepSeek-V4.1-Flash",
      object: "model",
      type: "model",
      owned_by: "atlara",
      display_name: "DeepSeek-V4.1-Flash"
    },
    { id: "qwen/qwen3.8-27b", object: "model", type: "model" },
    { id: "black-forest-labs/flux.2-klein-4b", object: "model", type: "model" },
    { id: "google/gemini-3.1-flash-image", object: "model", type: "model" },
    { id: "openai/text-embedding-3-small", object: "model", type: "model" },
    { id: "gpt-4o-transcribe", object: "model", type: "model" },
    { id: "whisper-1", object: "model", type: "model" },
    { id: "DeepSeek-V4.1-Flash", object: "model", type: "model" },
    { id: "" },
    { unrelated: "invalid" }
  ]
};

const KEY = { ATLARA_API_KEY: "test-key" };

describe("AtlaraProvider", () => {
  it("requires an Atlara key", () => {
    expect(() => new AtlaraProvider({})).toThrow("ATLARA_API_KEY is required");
    expect(AtlaraProvider.requiredSecrets()).toEqual(["ATLARA_API_KEY"]);
    const provider = new AtlaraProvider(KEY);
    expect(provider.provider).toBe("atlara");
    expect(provider.getContainerEnv()).toEqual(KEY);
  });

  it("discovers distinct chat models, skipping image, embedding and speech rows", async () => {
    const fetchMock = mockChatFetch(chatJsonResponse(LISTING));
    const provider = new AtlaraProvider(KEY, { fetchFn: fetchMock });
    expect(await provider.getAvailableLanguageModels()).toEqual([
      {
        id: "DeepSeek-V4.1-Flash",
        name: "DeepSeek-V4.1-Flash",
        provider: "atlara"
      },
      {
        id: "qwen/qwen3.8-27b",
        name: "qwen/qwen3.8-27b",
        provider: "atlara"
      }
    ]);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "https://api.atlara.ai/v1/models"
    );
    expect(
      new Headers(fetchMock.mock.calls[0]?.[1]?.headers).get("Authorization")
    ).toBe("Bearer test-key");
  });

  it("keeps tools on and reports no context window, discovering once", async () => {
    const fetchMock = mockChatFetch(chatJsonResponse(LISTING));
    const provider = new AtlaraProvider(KEY, { fetchFn: fetchMock });
    expect(await provider.hasToolSupport("DeepSeek-V4.1-Flash")).toBe(true);
    expect(await provider.hasToolSupport("qwen/qwen3.8-27b")).toBe(true);
    expect(await provider.getContextWindow("DeepSeek-V4.1-Flash")).toBeNull();
    expect(await provider.hasToolSupport("unlisted-model")).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([401, 500])(
    "keeps model discovery empty on HTTP %s",
    async (status) => {
      const provider = new AtlaraProvider(KEY, {
        fetchFn: mockChatFetch(new Response("unavailable", { status }))
      });
      expect(await provider.getAvailableLanguageModels()).toEqual([]);
      expect(await provider.hasToolSupport("DeepSeek-V4.1-Flash")).toBe(true);
    }
  );

  it("keeps discovery failures from breaking the model picker", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new Error("offline"));
    const provider = new AtlaraProvider(KEY, { fetchFn: fetchMock });
    expect(await provider.getAvailableLanguageModels()).toEqual([]);
    const malformed = new AtlaraProvider(KEY, {
      fetchFn: mockChatFetch(new Response("not JSON"))
    });
    expect(await malformed.getAvailableLanguageModels()).toEqual([]);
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
    const provider = new AtlaraProvider(KEY, { fetchFn: fetchMock });
    const messages: Message[] = [{ role: "user", content: "Find hello" }];
    const result = await provider.generateMessage({
      messages,
      model: "DeepSeek-V4.1-Flash",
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
      "https://api.atlara.ai/v1/chat/completions"
    );
    expect(requestBodyOf(fetchMock, chatCall).model).toBe(
      "DeepSeek-V4.1-Flash"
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
    const provider = new AtlaraProvider(KEY, { fetchFn: fetchMock });
    const items = [];
    for await (const item of provider.generateMessages({
      messages: [{ role: "user", content: "Find hello" }],
      model: "GLM-5.3"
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
