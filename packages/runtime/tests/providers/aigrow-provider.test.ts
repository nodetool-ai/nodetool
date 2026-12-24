import { describe, it, expect, vi } from "vitest";
import { AigrowProvider } from "../../src/providers/aigrow-provider.js";
import { checkCredential } from "../../src/providers/credential-check.js";
import type { Message } from "../../src/providers/types.js";
import {
  chatJsonResponse,
  chatSSEResponse,
  mockChatFetch,
  requestBodyOf
} from "./helpers/compat-fetch.js";

/** A `/v1/models` listing shaped like AIGROW's live response. */
const LISTING = {
  object: "list",
  data: [
    {
      id: "claude-haiku-5.5",
      object: "model",
      owned_by: "aigrow",
      name: "Claude Haiku 5.5",
      context_length: 1000000,
      architecture: {
        input_modalities: ["text", "image", "file"],
        output_modalities: ["text"]
      },
      supported_parameters: ["max_tokens", "tools", "tool_choice"]
    },
    {
      id: "example-text-only",
      object: "model",
      owned_by: "aigrow",
      architecture: { output_modalities: ["text"] },
      supported_parameters: ["max_tokens"]
    },
    {
      id: "gpt-image-2.6-flare",
      object: "model",
      owned_by: "aigrow",
      architecture: { output_modalities: ["image"] }
    },
    {
      id: "claude-haiku-5.5",
      object: "model",
      architecture: { output_modalities: ["text"] }
    },
    { id: "" },
    { unrelated: "invalid" }
  ]
};

const KEY = { AIGROW_API_KEY: "test-key" };

describe("AigrowProvider", () => {
  it("requires an AIGROW key", () => {
    expect(() => new AigrowProvider({})).toThrow("AIGROW_API_KEY is required");
    expect(AigrowProvider.requiredSecrets()).toEqual(["AIGROW_API_KEY"]);
    const provider = new AigrowProvider(KEY);
    expect(provider.provider).toBe("aigrow");
    expect(provider.getContainerEnv()).toEqual(KEY);
  });

  it("discovers distinct chat models with their names, skipping image rows", async () => {
    const fetchMock = mockChatFetch(chatJsonResponse(LISTING));
    const provider = new AigrowProvider(KEY, { fetchFn: fetchMock });
    expect(await provider.getAvailableLanguageModels()).toEqual([
      {
        id: "claude-haiku-5.5",
        name: "Claude Haiku 5.5",
        provider: "aigrow"
      },
      {
        id: "example-text-only",
        name: "example-text-only",
        provider: "aigrow"
      }
    ]);
    expect(fetchMock.mock.calls[0]?.[0]).toBe("https://aigrow.gg/v1/models");
    expect(
      new Headers(fetchMock.mock.calls[0]?.[1]?.headers).get("Authorization")
    ).toBe("Bearer test-key");
  });

  it("reads tool support and context windows from one discovery", async () => {
    const fetchMock = mockChatFetch(chatJsonResponse(LISTING));
    const provider = new AigrowProvider(KEY, { fetchFn: fetchMock });
    expect(await provider.hasToolSupport("claude-haiku-5.5")).toBe(true);
    expect(await provider.hasToolSupport("example-text-only")).toBe(false);
    expect(await provider.getContextWindow("claude-haiku-5.5")).toBe(1000000);
    expect(await provider.getContextWindow("example-text-only")).toBeNull();
    expect(await provider.hasToolSupport("unlisted-model")).toBe(true);
    expect(await provider.getContextWindow("unlisted-model")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([401, 500])(
    "keeps model discovery empty on HTTP %s",
    async (status) => {
      const provider = new AigrowProvider(KEY, {
        fetchFn: mockChatFetch(new Response("unavailable", { status }))
      });
      expect(await provider.getAvailableLanguageModels()).toEqual([]);
      expect(await provider.hasToolSupport("claude-haiku-5.5")).toBe(true);
    }
  );

  it("keeps discovery failures from breaking the model picker", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new Error("offline"));
    const provider = new AigrowProvider(KEY, { fetchFn: fetchMock });
    expect(await provider.getAvailableLanguageModels()).toEqual([]);
    const malformed = new AigrowProvider(KEY, {
      fetchFn: mockChatFetch(new Response("not JSON"))
    });
    expect(await malformed.getAvailableLanguageModels()).toEqual([]);
  });

  it("probes /v1/models with a bearer key for credential checks", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response("{}", { status: 200 })
    );
    const result = await checkCredential("AIGROW_API_KEY", "ag_test", {
      fetchImpl
    });
    expect(result.status).toBe("valid");
    expect(fetchImpl.mock.calls[0]?.[0]).toBe("https://aigrow.gg/v1/models");
    expect(fetchImpl.mock.calls[0]?.[1]?.headers).toEqual({
      Authorization: "Bearer ag_test"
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
    const provider = new AigrowProvider(KEY, { fetchFn: fetchMock });
    const messages: Message[] = [{ role: "user", content: "Find hello" }];
    const result = await provider.generateMessage({
      messages,
      model: "claude-haiku-5.5",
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
      "https://aigrow.gg/v1/chat/completions"
    );
    expect(requestBodyOf(fetchMock, chatCall).model).toBe("claude-haiku-5.5");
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
    const provider = new AigrowProvider(KEY, { fetchFn: fetchMock });
    const items = [];
    for await (const item of provider.generateMessages({
      messages: [{ role: "user", content: "Find hello" }],
      model: "claude-haiku-5.5"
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
