import { describe, it, expect, vi } from "vitest";
import { MorseProvider } from "../../src/providers/morse-provider.js";
import type { Message } from "../../src/providers/types.js";
import {
  chatJsonResponse,
  chatSSEResponse,
  mockChatFetch,
  requestBodyOf
} from "./helpers/compat-fetch.js";

/** A `/v1/models` listing shaped like Morse's: `label`, `supported_parameters` and per-tier `context_tokens`. */
const LISTING = {
  object: "list",
  data: [
    {
      id: "z-ai/glm-5.3-flash-uncensored",
      object: "model",
      type: "chat",
      label: "GLM 5.3 Flash Uncensored",
      uncensored: true,
      supported_parameters: ["tools", "tool_choice", "reasoning"],
      tiers: [{ tier: "private", context_tokens: 1048576 }]
    },
    {
      id: "google/gemma-4-26b-a4b-uncensored",
      object: "model",
      type: "chat",
      label: "Gemma 4 26B A4B Uncensored",
      uncensored: true,
      supported_parameters: ["max_tokens", "temperature"],
      tiers: [
        { tier: "private", context_tokens: 131072 },
        { tier: "private", context_tokens: 262144 }
      ]
    },
    {
      id: "deepseek/deepseek-v4.1-flash",
      object: "model",
      type: "chat",
      supported_parameters: ["tools"]
    },
    {
      id: "example/image-model",
      architecture: { input_modalities: ["text"], output_modalities: ["image"] }
    },
    {
      id: "z-ai/glm-5.3-flash-uncensored",
      object: "model",
      type: "chat"
    },
    { id: "" },
    { unrelated: "invalid" }
  ]
};

const KEY = { MORSE_API_KEY: "test-key" };

describe("MorseProvider", () => {
  it("requires a Morse key", () => {
    expect(() => new MorseProvider({})).toThrow("MORSE_API_KEY is required");
    expect(MorseProvider.requiredSecrets()).toEqual(["MORSE_API_KEY"]);
    const provider = new MorseProvider(KEY);
    expect(provider.provider).toBe("morse");
    expect(provider.getContainerEnv()).toEqual(KEY);
  });

  it("discovers distinct chat models with their labels, skipping non-text rows", async () => {
    const fetchMock = mockChatFetch(chatJsonResponse(LISTING));
    const provider = new MorseProvider(KEY, { fetchFn: fetchMock });
    expect(await provider.getAvailableLanguageModels()).toEqual([
      {
        id: "z-ai/glm-5.3-flash-uncensored",
        name: "GLM 5.3 Flash Uncensored",
        provider: "morse"
      },
      {
        id: "google/gemma-4-26b-a4b-uncensored",
        name: "Gemma 4 26B A4B Uncensored",
        provider: "morse"
      },
      {
        id: "deepseek/deepseek-v4.1-flash",
        name: "deepseek/deepseek-v4.1-flash",
        provider: "morse"
      }
    ]);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "https://inference.trymorse.ai/v1/models"
    );
    expect(
      new Headers(fetchMock.mock.calls[0]?.[1]?.headers).get("Authorization")
    ).toBe("Bearer test-key");
  });

  it("reads tool support and the context window from the listing, discovering once", async () => {
    const fetchMock = mockChatFetch(chatJsonResponse(LISTING));
    const provider = new MorseProvider(KEY, { fetchFn: fetchMock });
    expect(await provider.hasToolSupport("z-ai/glm-5.3-flash-uncensored")).toBe(
      true
    );
    expect(await provider.hasToolSupport("google/gemma-4-26b-a4b-uncensored")).toBe(
      false
    );
    expect(
      await provider.getContextWindow("z-ai/glm-5.3-flash-uncensored")
    ).toBe(1048576);
    // The largest tier wins.
    expect(await provider.getContextWindow("google/gemma-4-26b-a4b-uncensored")).toBe(
      262144
    );
    // A row without tiers reports no window.
    expect(
      await provider.getContextWindow("deepseek/deepseek-v4.1-flash")
    ).toBeNull();
    // A model the listing did not describe keeps tools on and reports no window.
    expect(await provider.hasToolSupport("unlisted-model")).toBe(true);
    expect(await provider.getContextWindow("unlisted-model")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([401, 500])(
    "keeps model discovery empty on HTTP %s",
    async (status) => {
      const provider = new MorseProvider(KEY, {
        fetchFn: mockChatFetch(new Response("unavailable", { status }))
      });
      expect(await provider.getAvailableLanguageModels()).toEqual([]);
      expect(
        await provider.hasToolSupport("z-ai/glm-5.3-flash-uncensored")
      ).toBe(true);
    }
  );

  it("keeps discovery failures from breaking the model picker", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new Error("offline"));
    const provider = new MorseProvider(KEY, { fetchFn: fetchMock });
    expect(await provider.getAvailableLanguageModels()).toEqual([]);
    const malformed = new MorseProvider(KEY, {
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
    const provider = new MorseProvider(KEY, { fetchFn: fetchMock });
    const messages: Message[] = [{ role: "user", content: "Find hello" }];
    const result = await provider.generateMessage({
      messages,
      model: "z-ai/glm-5.3-flash-uncensored",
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
      "https://inference.trymorse.ai/v1/chat/completions"
    );
    expect(requestBodyOf(fetchMock, chatCall).model).toBe(
      "z-ai/glm-5.3-flash-uncensored"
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
    const provider = new MorseProvider(KEY, { fetchFn: fetchMock });
    const items = [];
    for await (const item of provider.generateMessages({
      messages: [{ role: "user", content: "Find hello" }],
      model: "deepseek-ai/deepseek-v4.1-flash-uncensored"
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
