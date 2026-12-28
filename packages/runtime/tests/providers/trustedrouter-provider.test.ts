import { describe, it, expect, vi } from "vitest";
import { TrustedRouterProvider } from "../../src/providers/trustedrouter-provider.js";
import { checkCredential } from "../../src/providers/credential-check.js";
import type { Message } from "../../src/providers/types.js";
import {
  chatJsonResponse,
  chatSSEResponse,
  mockChatFetch,
  requestBodyOf
} from "./helpers/compat-fetch.js";

/** Rows shaped like TrustedRouter's public `/v1/models` response, trimmed. */
const LISTING = {
  data: [
    {
      id: "anthropic/claude-sonnet-5.5",
      name: "Anthropic: Claude Sonnet 5.5",
      context_length: 1000000,
      architecture: { output_modalities: ["text"] },
      supported_parameters: ["tools", "tool_choice", "max_tokens"],
      trustedrouter: { supports_chat: true, supports_embeddings: false }
    },
    {
      id: "example/chat-without-tools",
      context_length: null,
      architecture: { output_modalities: ["text"] },
      supported_parameters: ["max_tokens", "temperature"],
      trustedrouter: { supports_chat: true, supports_embeddings: false }
    },
    {
      id: "openai/text-embedding-3-small",
      context_length: 8191,
      architecture: { output_modalities: ["text"] },
      supported_parameters: ["dimensions"],
      trustedrouter: { supports_chat: false, supports_embeddings: true }
    },
    {
      id: "black-forest-labs/flux-2-pro",
      architecture: { output_modalities: ["image"] },
      trustedrouter: { supports_chat: false }
    },
    { id: "example/chat-without-metadata" },
    { id: "example/image-without-metadata" },
    { id: "example/chat-without-tools" },
    { id: "" },
    { unrelated: "invalid" }
  ]
};

const KEY = { TRUSTEDROUTER_API_KEY: "test-key" };

describe("TrustedRouterProvider", () => {
  it("requires a TrustedRouter key", () => {
    expect(() => new TrustedRouterProvider({})).toThrow(
      "TRUSTEDROUTER_API_KEY is required"
    );
    expect(TrustedRouterProvider.requiredSecrets()).toEqual([
      "TRUSTEDROUTER_API_KEY"
    ]);
    const provider = new TrustedRouterProvider(KEY);
    expect(provider.provider).toBe("trustedrouter");
    expect(provider.getContainerEnv()).toEqual(KEY);
  });

  it("discovers distinct chat models, skipping embedding and image rows", async () => {
    const fetchMock = mockChatFetch(chatJsonResponse(LISTING));
    const provider = new TrustedRouterProvider(KEY, { fetchFn: fetchMock });
    expect(await provider.getAvailableLanguageModels()).toEqual([
      {
        id: "anthropic/claude-sonnet-5.5",
        name: "Anthropic: Claude Sonnet 5.5",
        provider: "trustedrouter"
      },
      {
        id: "example/chat-without-tools",
        name: "example/chat-without-tools",
        provider: "trustedrouter"
      },
      {
        id: "example/chat-without-metadata",
        name: "example/chat-without-metadata",
        provider: "trustedrouter"
      }
    ]);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "https://api.trustedrouter.com/v1/models"
    );
    expect(
      new Headers(fetchMock.mock.calls[0]?.[1]?.headers).get("Authorization")
    ).toBe("Bearer test-key");
  });

  it("reads tool support and context windows from one discovery", async () => {
    const fetchMock = mockChatFetch(chatJsonResponse(LISTING));
    const provider = new TrustedRouterProvider(KEY, { fetchFn: fetchMock });
    expect(await provider.hasToolSupport("anthropic/claude-sonnet-5.5")).toBe(
      true
    );
    expect(await provider.hasToolSupport("example/chat-without-tools")).toBe(
      false
    );
    expect(await provider.hasToolSupport("unlisted-model")).toBe(true);
    expect(await provider.getContextWindow("anthropic/claude-sonnet-5.5")).toBe(
      1000000
    );
    expect(
      await provider.getContextWindow("example/chat-without-tools")
    ).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("checks a key against an endpoint that requires one", async () => {
    const fetchMock = mockChatFetch(new Response("{}", { status: 401 }));
    const result = await checkCredential("TRUSTEDROUTER_API_KEY", "bad-key", {
      fetchImpl: fetchMock
    });
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "https://api.trustedrouter.com/v1/key"
    );
    expect(result.status).toBe("invalid");
  });

  it.each([401, 500])(
    "keeps model discovery empty on HTTP %s",
    async (status) => {
      const provider = new TrustedRouterProvider(KEY, {
        fetchFn: mockChatFetch(new Response("unavailable", { status }))
      });
      expect(await provider.getAvailableLanguageModels()).toEqual([]);
      expect(await provider.hasToolSupport("anthropic/claude-sonnet-5.5")).toBe(true);
    }
  );

  it("keeps discovery failures from breaking the model picker", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new Error("offline"));
    const provider = new TrustedRouterProvider(KEY, { fetchFn: fetchMock });
    expect(await provider.getAvailableLanguageModels()).toEqual([]);
    const malformed = new TrustedRouterProvider(KEY, {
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
    const provider = new TrustedRouterProvider(KEY, { fetchFn: fetchMock });
    const messages: Message[] = [{ role: "user", content: "Find hello" }];
    const result = await provider.generateMessage({
      messages,
      model: "anthropic/claude-sonnet-5.5",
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
      "https://api.trustedrouter.com/v1/chat/completions"
    );
    const headers = new Headers(fetchMock.mock.calls[chatCall]?.[1]?.headers);
    expect(headers.get("X-Title")).toBe("NodeTool");
    expect(headers.get("HTTP-Referer")).toBe("https://nodetool.ai");
    expect(requestBodyOf(fetchMock, chatCall).model).toBe(
      "anthropic/claude-sonnet-5.5"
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
    const provider = new TrustedRouterProvider(KEY, { fetchFn: fetchMock });
    const items = [];
    for await (const item of provider.generateMessages({
      messages: [{ role: "user", content: "Find hello" }],
      model: "anthropic/claude-sonnet-5.5"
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
