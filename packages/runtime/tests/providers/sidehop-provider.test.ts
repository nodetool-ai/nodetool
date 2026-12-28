import { describe, it, expect, vi } from "vitest";
import { SidehopProvider } from "../../src/providers/sidehop-provider.js";
import { checkCredential } from "../../src/providers/credential-check.js";
import type { Message } from "../../src/providers/types.js";
import {
  chatJsonResponse,
  chatSSEResponse,
  mockChatFetch,
  requestBodyOf
} from "./helpers/compat-fetch.js";

/** A `/v1/models` listing shaped like Sidehop's live response. */
const LISTING = {
  object: "list",
  data: [
    {
      id: "glm-5.3",
      object: "model",
      owned_by: "Z.ai",
      context_length: 1048576,
      endpoint: "/v1/chat/completions",
      supported_parameters: ["max_tokens", "tools", "tool_choice"],
      capabilities: { tool_calls: true, streaming: true }
    },
    {
      id: "deepseek-v4.1-flash-1214-uncensored",
      object: "model",
      owned_by: "DeepSeek",
      context_length: 1000000,
      endpoint: "/v1/chat/completions",
      supported_parameters: ["max_tokens", "tools", "tool_choice"],
      capabilities: { tool_calls: true, streaming: true }
    },
    {
      id: "venice-uncensored-1.2",
      object: "model",
      owned_by: "Venice",
      context_length: 128000,
      endpoint: "/v1/chat/completions",
      supported_parameters: ["max_tokens", "temperature"],
      capabilities: { tool_calls: false, streaming: true }
    },
    { id: "bare-model" },
    {
      id: "jev-1.14",
      object: "model",
      owned_by: "TypeSafe",
      context_length: 65536,
      endpoint: "/v1/decisions",
      supported_parameters: []
    },
    { id: "glm-5.3", endpoint: "/v1/chat/completions" },
    { id: "" },
    { unrelated: "invalid" }
  ]
};

const KEY = { SIDEHOP_API_KEY: "test-key" };

describe("SidehopProvider", () => {
  it("requires a Sidehop key", () => {
    expect(() => new SidehopProvider({})).toThrow(
      "SIDEHOP_API_KEY is required"
    );
    expect(SidehopProvider.requiredSecrets()).toEqual(["SIDEHOP_API_KEY"]);
    const provider = new SidehopProvider(KEY);
    expect(provider.provider).toBe("sidehop");
    expect(provider.getContainerEnv()).toEqual(KEY);
  });

  it("discovers distinct chat models, skipping the decisions model", async () => {
    const fetchMock = mockChatFetch(chatJsonResponse(LISTING));
    const provider = new SidehopProvider(KEY, { fetchFn: fetchMock });
    const ids = [
      "glm-5.3",
      "deepseek-v4.1-flash-1214-uncensored",
      "venice-uncensored-1.2",
      "bare-model"
    ];
    expect(await provider.getAvailableLanguageModels()).toEqual(
      ids.map((id) => ({ id, name: id, provider: "sidehop" }))
    );
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "https://api.sidehop.com/v1/models"
    );
    expect(
      new Headers(fetchMock.mock.calls[0]?.[1]?.headers).get("Authorization")
    ).toBe("Bearer test-key");
  });

  it("reads tool support and context windows from one discovery", async () => {
    const fetchMock = mockChatFetch(chatJsonResponse(LISTING));
    const provider = new SidehopProvider(KEY, { fetchFn: fetchMock });
    expect(await provider.hasToolSupport("glm-5.3")).toBe(true);
    expect(
      await provider.hasToolSupport("deepseek-v4.1-flash-1214-uncensored")
    ).toBe(true);
    expect(await provider.hasToolSupport("venice-uncensored-1.2")).toBe(false);
    expect(await provider.hasToolSupport("bare-model")).toBe(true);
    expect(await provider.getContextWindow("glm-5.3")).toBe(1048576);
    expect(await provider.getContextWindow("venice-uncensored-1.2")).toBe(
      128000
    );
    expect(await provider.getContextWindow("bare-model")).toBeNull();
    expect(await provider.hasToolSupport("unlisted-model")).toBe(true);
    expect(await provider.getContextWindow("unlisted-model")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([401, 500])(
    "keeps model discovery empty on HTTP %s",
    async (status) => {
      const provider = new SidehopProvider(KEY, {
        fetchFn: mockChatFetch(new Response("unavailable", { status }))
      });
      expect(await provider.getAvailableLanguageModels()).toEqual([]);
      expect(await provider.hasToolSupport("glm-5.3")).toBe(true);
    }
  );

  it("keeps discovery failures from breaking the model picker", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new Error("offline"));
    const provider = new SidehopProvider(KEY, { fetchFn: fetchMock });
    expect(await provider.getAvailableLanguageModels()).toEqual([]);
    const malformed = new SidehopProvider(KEY, {
      fetchFn: mockChatFetch(new Response("not JSON"))
    });
    expect(await malformed.getAvailableLanguageModels()).toEqual([]);
  });

  it("never calls a key valid from the listing, which answers 200 for any key", async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    const result = await checkCredential("SIDEHOP_API_KEY", "test-key", {
      fetchImpl
    });
    expect(result.status).toBe("unverifiable");
    expect(fetchImpl).not.toHaveBeenCalled();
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
    const provider = new SidehopProvider(KEY, { fetchFn: fetchMock });
    const messages: Message[] = [{ role: "user", content: "Find hello" }];
    const result = await provider.generateMessage({
      messages,
      model: "deepseek-v4.1-flash-1214-uncensored",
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
      "https://api.sidehop.com/v1/chat/completions"
    );
    expect(requestBodyOf(fetchMock, chatCall).model).toBe(
      "deepseek-v4.1-flash-1214-uncensored"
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
    const provider = new SidehopProvider(KEY, { fetchFn: fetchMock });
    const items = [];
    for await (const item of provider.generateMessages({
      messages: [{ role: "user", content: "Find hello" }],
      model: "glm-5.3"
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
