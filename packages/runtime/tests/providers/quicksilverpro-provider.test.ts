import { describe, it, expect, vi } from "vitest";
import { QuickSilverProProvider } from "../../src/providers/quicksilverpro-provider.js";
import { checkCredential } from "../../src/providers/credential-check.js";
import type { Message } from "../../src/providers/types.js";
import {
  chatJsonResponse,
  chatSSEResponse,
  mockChatFetch,
  requestBodyOf
} from "./helpers/compat-fetch.js";

/** A `/v1/models` listing shaped like QuickSilver Pro's live response. */
const LISTING = {
  object: "list",
  data: [
    {
      id: "deepseek-v4.1-flash-1214",
      object: "model",
      owned_by: "quicksilverpro",
      architecture: {
        input_modalities: ["text", "image"],
        output_modalities: ["text"]
      },
      supported_apis: ["chat.completions", "responses"],
      context_length: 1048576
    },
    {
      id: "gpt-oss-120b",
      object: "model",
      owned_by: "quicksilverpro",
      architecture: { input_modalities: ["text"], output_modalities: ["text"] },
      supported_apis: ["chat.completions", "responses"],
      context_length: 131072
    },
    { id: "bare-model" },
    {
      id: "qwen3-asr",
      architecture: { input_modalities: ["audio"], output_modalities: ["text"] },
      supported_apis: ["audio.transcriptions"]
    },
    {
      id: "jev-1.13",
      architecture: { input_modalities: ["text"], output_modalities: ["text"] },
      supported_apis: ["systemone"],
      context_length: 32000
    },
    {
      id: "flux.2-pro",
      architecture: { input_modalities: ["text"], output_modalities: ["image"] },
      supported_apis: ["images.generations"]
    },
    { id: "gpt-oss-120b", supported_apis: ["chat.completions"] },
    { id: "" },
    { unrelated: "invalid" }
  ]
};

const KEY = { QUICKSILVERPRO_API_KEY: "test-key" };

describe("QuickSilverProProvider", () => {
  it("requires a QuickSilver Pro key", () => {
    expect(() => new QuickSilverProProvider({})).toThrow(
      "QUICKSILVERPRO_API_KEY is required"
    );
    expect(QuickSilverProProvider.requiredSecrets()).toEqual([
      "QUICKSILVERPRO_API_KEY"
    ]);
    const provider = new QuickSilverProProvider(KEY);
    expect(provider.provider).toBe("quicksilverpro");
    expect(provider.getContainerEnv()).toEqual(KEY);
  });

  it("discovers distinct chat models, skipping speech, decision and image rows", async () => {
    const fetchMock = mockChatFetch(chatJsonResponse(LISTING));
    const provider = new QuickSilverProProvider(KEY, { fetchFn: fetchMock });
    const ids = ["deepseek-v4.1-flash-1214", "gpt-oss-120b", "bare-model"];
    expect(await provider.getAvailableLanguageModels()).toEqual(
      ids.map((id) => ({ id, name: id, provider: "quicksilverpro" }))
    );
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "https://api.quicksilverpro.io/v1/models"
    );
    expect(
      new Headers(fetchMock.mock.calls[0]?.[1]?.headers).get("Authorization")
    ).toBe("Bearer test-key");
  });

  it("reads tool support and context windows from one discovery", async () => {
    const fetchMock = mockChatFetch(chatJsonResponse(LISTING));
    const provider = new QuickSilverProProvider(KEY, { fetchFn: fetchMock });
    expect(await provider.hasToolSupport("deepseek-v4.1-flash-1214")).toBe(
      true
    );
    expect(await provider.hasToolSupport("bare-model")).toBe(true);
    expect(await provider.getContextWindow("deepseek-v4.1-flash-1214")).toBe(
      1048576
    );
    expect(await provider.getContextWindow("gpt-oss-120b")).toBe(131072);
    expect(await provider.getContextWindow("bare-model")).toBeNull();
    expect(await provider.getContextWindow("unlisted-model")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([401, 500])(
    "keeps model discovery empty on HTTP %s",
    async (status) => {
      const provider = new QuickSilverProProvider(KEY, {
        fetchFn: mockChatFetch(new Response("unavailable", { status }))
      });
      expect(await provider.getAvailableLanguageModels()).toEqual([]);
      expect(await provider.hasToolSupport("deepseek-v4.1-flash-1214")).toBe(true);
    }
  );

  it("keeps discovery failures from breaking the model picker", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new Error("offline"));
    const provider = new QuickSilverProProvider(KEY, { fetchFn: fetchMock });
    expect(await provider.getAvailableLanguageModels()).toEqual([]);
    const malformed = new QuickSilverProProvider(KEY, {
      fetchFn: mockChatFetch(new Response("not JSON"))
    });
    expect(await malformed.getAvailableLanguageModels()).toEqual([]);
  });

  it("probes /v1/models with a bearer key for credential checks", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("{}", { status: 200 }))
      .mockResolvedValueOnce(new Response("{}", { status: 401 }));
    const check = () =>
      checkCredential("QUICKSILVERPRO_API_KEY", "test-key", { fetchImpl });
    expect((await check()).status).toBe("valid");
    expect((await check()).status).toBe("invalid");
    expect(fetchImpl.mock.calls[0]?.[0]).toBe(
      "https://api.quicksilverpro.io/v1/models"
    );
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
    const provider = new QuickSilverProProvider(KEY, { fetchFn: fetchMock });
    const messages: Message[] = [{ role: "user", content: "Find hello" }];
    const result = await provider.generateMessage({
      messages,
      model: "deepseek-v4.1-flash-1214",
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
      "https://api.quicksilverpro.io/v1/chat/completions"
    );
    expect(requestBodyOf(fetchMock, chatCall).model).toBe(
      "deepseek-v4.1-flash-1214"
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
    const provider = new QuickSilverProProvider(KEY, { fetchFn: fetchMock });
    const items = [];
    for await (const item of provider.generateMessages({
      messages: [{ role: "user", content: "Find hello" }],
      model: "deepseek-v4.1-flash-1214"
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
