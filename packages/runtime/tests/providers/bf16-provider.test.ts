import { describe, it, expect, vi } from "vitest";
import { BF16Provider } from "../../src/providers/bf16-provider.js";
import { checkCredential } from "../../src/providers/credential-check.js";
import type { Message } from "../../src/providers/types.js";
import {
  chatJsonResponse,
  chatSSEResponse,
  mockChatFetch,
  requestBodyOf
} from "./helpers/compat-fetch.js";

/** A `/v1/models` listing shaped like bf16.ai's live response. */
const LISTING = {
  object: "list",
  data: [
    {
      id: "bf16/auto",
      object: "model",
      owned_by: "bf16",
      name: "Smart Router (Balanced verification index & latency)",
      context_length: 1048576,
      context_window: 1048576,
      output_modalities: ["text"],
      supports_tools: true
    },
    {
      id: "deepseek/deepseek-v4.1-flash-uncensored",
      object: "model",
      owned_by: "deepseek",
      name: "DeepSeek V4.1 Flash 1214 (Uncensored)",
      context_length: 1048576,
      context_window: 1048576,
      output_modalities: ["text"],
      supports_tools: true,
      supported_parameters: ["tools", "tool_choice", "reasoning_effort"]
    },
    {
      id: "zai-org/glm-5.3-uncensored",
      object: "model",
      owned_by: "glm",
      name: "GLM-5.3 Flagship (Uncensored)",
      context_window: 262144,
      output_modalities: ["text"],
      supports_tools: false
    },
    {
      id: "qwen/qwen4-35b-a3b-uncensored",
      object: "model",
      owned_by: "qwen",
      output_modalities: ["text"],
      supported_parameters: ["max_tokens", "temperature"]
    },
    {
      id: "example/image-model",
      output_modalities: ["image"]
    },
    {
      id: "bf16/auto",
      object: "model",
      output_modalities: ["text"]
    },
    { id: "" },
    { unrelated: "invalid" }
  ]
};

const KEY = { BF16_API_KEY: "test-key" };

describe("BF16Provider", () => {
  it("requires a bf16.ai key", () => {
    expect(() => new BF16Provider({})).toThrow("BF16_API_KEY is required");
    expect(BF16Provider.requiredSecrets()).toEqual(["BF16_API_KEY"]);
    const provider = new BF16Provider(KEY);
    expect(provider.provider).toBe("bf16");
    expect(provider.getContainerEnv()).toEqual(KEY);
  });

  it("discovers distinct chat models with their names, skipping non-text rows", async () => {
    const fetchMock = mockChatFetch(chatJsonResponse(LISTING));
    const provider = new BF16Provider(KEY, { fetchFn: fetchMock });
    expect(await provider.getAvailableLanguageModels()).toEqual([
      {
        id: "bf16/auto",
        name: "Smart Router (Balanced verification index & latency)",
        provider: "bf16"
      },
      {
        id: "deepseek/deepseek-v4.1-flash-uncensored",
        name: "DeepSeek V4.1 Flash 1214 (Uncensored)",
        provider: "bf16"
      },
      {
        id: "zai-org/glm-5.3-uncensored",
        name: "GLM-5.3 Flagship (Uncensored)",
        provider: "bf16"
      },
      {
        id: "qwen/qwen4-35b-a3b-uncensored",
        name: "qwen/qwen4-35b-a3b-uncensored",
        provider: "bf16"
      }
    ]);
    expect(fetchMock.mock.calls[0]?.[0]).toBe("https://api.bf16.ai/v1/models");
    expect(
      new Headers(fetchMock.mock.calls[0]?.[1]?.headers).get("Authorization")
    ).toBe("Bearer test-key");
  });

  it("reads tool support and context windows from one discovery", async () => {
    const fetchMock = mockChatFetch(chatJsonResponse(LISTING));
    const provider = new BF16Provider(KEY, { fetchFn: fetchMock });
    expect(await provider.hasToolSupport("bf16/auto")).toBe(true);
    expect(
      await provider.hasToolSupport("deepseek/deepseek-v4.1-flash-uncensored")
    ).toBe(true);
    expect(await provider.hasToolSupport("zai-org/glm-5.3-uncensored")).toBe(
      false
    );
    expect(await provider.hasToolSupport("qwen/qwen4-35b-a3b-uncensored")).toBe(
      false
    );
    expect(await provider.getContextWindow("bf16/auto")).toBe(1048576);
    expect(await provider.getContextWindow("zai-org/glm-5.3-uncensored")).toBe(
      262144
    );
    expect(
      await provider.getContextWindow("qwen/qwen4-35b-a3b-uncensored")
    ).toBeNull();
    expect(await provider.hasToolSupport("unlisted-model")).toBe(true);
    expect(await provider.getContextWindow("unlisted-model")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([401, 500])(
    "keeps model discovery empty on HTTP %s",
    async (status) => {
      const provider = new BF16Provider(KEY, {
        fetchFn: mockChatFetch(new Response("unavailable", { status }))
      });
      expect(await provider.getAvailableLanguageModels()).toEqual([]);
      expect(await provider.hasToolSupport("bf16/auto")).toBe(true);
    }
  );

  it("keeps discovery failures from breaking the model picker", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new Error("offline"));
    const provider = new BF16Provider(KEY, { fetchFn: fetchMock });
    expect(await provider.getAvailableLanguageModels()).toEqual([]);
    const malformed = new BF16Provider(KEY, {
      fetchFn: mockChatFetch(new Response("not JSON"))
    });
    expect(await malformed.getAvailableLanguageModels()).toEqual([]);
  });

  it("probes /v1/me with a bearer key for credential checks", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response("{}", { status: 200 })
    );
    const result = await checkCredential("BF16_API_KEY", "sk-bf16-v1-test", {
      fetchImpl
    });
    expect(result.status).toBe("valid");
    expect(fetchImpl.mock.calls[0]?.[0]).toBe("https://api.bf16.ai/v1/me");
    expect(fetchImpl.mock.calls[0]?.[1]?.headers).toEqual({
      Authorization: "Bearer sk-bf16-v1-test"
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
    const provider = new BF16Provider(KEY, { fetchFn: fetchMock });
    const messages: Message[] = [{ role: "user", content: "Find hello" }];
    const result = await provider.generateMessage({
      messages,
      model: "deepseek/deepseek-v4.1-flash-uncensored",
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
      "https://api.bf16.ai/v1/chat/completions"
    );
    expect(requestBodyOf(fetchMock, chatCall).model).toBe(
      "deepseek/deepseek-v4.1-flash-uncensored"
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
    const provider = new BF16Provider(KEY, { fetchFn: fetchMock });
    const items = [];
    for await (const item of provider.generateMessages({
      messages: [{ role: "user", content: "Find hello" }],
      model: "bf16/auto"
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
