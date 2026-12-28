import { describe, it, expect, vi } from "vitest";
import { HaryAIProvider } from "../../src/providers/haryai-provider.js";
import { checkCredential } from "../../src/providers/credential-check.js";
import type { Message } from "../../src/providers/types.js";
import {
  chatJsonResponse,
  chatSSEResponse,
  mockChatFetch,
  requestBodyOf
} from "./helpers/compat-fetch.js";

/** A `/v1/models` listing shaped like HaryAI's live response. */
const LISTING = {
  object: "list",
  data: [
    {
      id: "deepseek-flash",
      object: "model",
      owned_by: "deepseek",
      display_name: "DeepSeek V4.1 Flash",
      model_type: "text",
      contextTokens: 1048576
    },
    { id: "example-unnamed", object: "model", model_type: "text" },
    {
      id: "gpt-image-2.6-flare",
      object: "model",
      display_name: "GPT-Image 2.6 Flare",
      model_type: "image"
    },
    { id: "happywan", object: "model", model_type: "video" },
    { id: "retired-alias", object: "model" },
    { id: "deepseek-flash", object: "model", model_type: "text" },
    { id: "" },
    { unrelated: "invalid" }
  ]
};

const KEY = { HARYAI_API_KEY: "test-key" };

describe("HaryAIProvider", () => {
  it("requires a HaryAI key", () => {
    expect(() => new HaryAIProvider({})).toThrow("HARYAI_API_KEY is required");
    expect(HaryAIProvider.requiredSecrets()).toEqual(["HARYAI_API_KEY"]);
    const provider = new HaryAIProvider(KEY);
    expect(provider.provider).toBe("haryai");
    expect(provider.getContainerEnv()).toEqual(KEY);
  });

  it("discovers distinct chat models with their names, skipping other rows", async () => {
    const fetchMock = mockChatFetch(chatJsonResponse(LISTING));
    const provider = new HaryAIProvider(KEY, { fetchFn: fetchMock });
    expect(await provider.getAvailableLanguageModels()).toEqual([
      {
        id: "deepseek-flash",
        name: "DeepSeek V4.1 Flash",
        provider: "haryai"
      },
      {
        id: "example-unnamed",
        name: "example-unnamed",
        provider: "haryai"
      }
    ]);
    expect(fetchMock.mock.calls[0]?.[0]).toBe("https://api.haryai.com/v1/models");
    expect(
      new Headers(fetchMock.mock.calls[0]?.[1]?.headers).get("Authorization")
    ).toBe("Bearer test-key");
  });

  it("reads tool support and context windows from one discovery", async () => {
    const fetchMock = mockChatFetch(chatJsonResponse(LISTING));
    const provider = new HaryAIProvider(KEY, { fetchFn: fetchMock });
    expect(await provider.hasToolSupport("deepseek-flash")).toBe(true);
    expect(await provider.hasToolSupport("example-unnamed")).toBe(true);
    expect(await provider.getContextWindow("deepseek-flash")).toBe(1048576);
    expect(await provider.getContextWindow("example-unnamed")).toBeNull();
    expect(await provider.hasToolSupport("unlisted-model")).toBe(true);
    expect(await provider.getContextWindow("unlisted-model")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([401, 500])(
    "keeps model discovery empty on HTTP %s",
    async (status) => {
      const provider = new HaryAIProvider(KEY, {
        fetchFn: mockChatFetch(new Response("unavailable", { status }))
      });
      expect(await provider.getAvailableLanguageModels()).toEqual([]);
      expect(await provider.hasToolSupport("deepseek-flash")).toBe(true);
    }
  );

  it("keeps discovery failures from breaking the model picker", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new Error("offline"));
    const provider = new HaryAIProvider(KEY, { fetchFn: fetchMock });
    expect(await provider.getAvailableLanguageModels()).toEqual([]);
    const malformed = new HaryAIProvider(KEY, {
      fetchFn: mockChatFetch(new Response("not JSON"))
    });
    expect(await malformed.getAvailableLanguageModels()).toEqual([]);
  });

  it("probes /v1/models with a bearer key for credential checks", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response("{}", { status: 200 })
    );
    const result = await checkCredential("HARYAI_API_KEY", "test-key", {
      fetchImpl
    });
    expect(result.status).toBe("valid");
    expect(fetchImpl.mock.calls[0]?.[0]).toBe("https://api.haryai.com/v1/models");
    expect(fetchImpl.mock.calls[0]?.[1]?.headers).toEqual({
      Authorization: "Bearer test-key"
    });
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
    const provider = new HaryAIProvider(KEY, { fetchFn: fetchMock });
    const messages: Message[] = [{ role: "user", content: "Find hello" }];
    const result = await provider.generateMessage({
      messages,
      model: "deepseek-flash",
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
      "https://api.haryai.com/v1/chat/completions"
    );
    expect(requestBodyOf(fetchMock, chatCall).model).toBe("deepseek-flash");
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
    const provider = new HaryAIProvider(KEY, { fetchFn: fetchMock });
    const items = [];
    for await (const item of provider.generateMessages({
      messages: [{ role: "user", content: "Find hello" }],
      model: "deepseek-flash"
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
