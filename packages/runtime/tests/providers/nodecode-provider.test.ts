import { describe, it, expect, vi } from "vitest";
import { NodecodeProvider } from "../../src/providers/nodecode-provider.js";
import { checkCredential } from "../../src/providers/credential-check.js";
import type { Message } from "../../src/providers/types.js";
import {
  chatJsonResponse,
  chatSSEResponse,
  mockChatFetch,
  requestBodyOf
} from "./helpers/compat-fetch.js";

/** Nodecode's public `/v1/models` response, trimmed, plus malformed rows. */
const LISTING = {
  object: "list",
  data: [
    {
      id: "nodecode-cyber-v1",
      object: "model",
      owned_by: "nodecode",
      name: "Cyber v1 (security model)",
      kind: "chat",
      context_length: 1048576,
      max_output_tokens: 131072
    },
    {
      id: "nodecode-decide-v1",
      object: "model",
      owned_by: "nodecode",
      name: "Decide v1 (classifier model)",
      kind: "chat",
      context_length: 32768
    },
    {
      id: "nodecode-image-v1",
      object: "model",
      owned_by: "nodecode",
      name: "Image v1 (image model)",
      kind: "image",
      context_length: null
    },
    { id: "bare-chat-model", kind: "chat", context_length: null },
    { id: "nodecode-cyber-v1", kind: "chat" },
    { id: "row-without-kind" },
    { id: "" },
    { unrelated: "invalid" }
  ]
};

const KEY = { NODECODE_API_KEY: "test-key" };

describe("NodecodeProvider", () => {
  it("requires a Nodecode key", () => {
    expect(() => new NodecodeProvider({})).toThrow(
      "NODECODE_API_KEY is required"
    );
    expect(NodecodeProvider.requiredSecrets()).toEqual(["NODECODE_API_KEY"]);
    const provider = new NodecodeProvider(KEY);
    expect(provider.provider).toBe("nodecode");
    expect(provider.getContainerEnv()).toEqual(KEY);
  });

  it("lists distinct chat models, skipping the classifier and image models", async () => {
    const fetchMock = mockChatFetch(chatJsonResponse(LISTING));
    const provider = new NodecodeProvider(KEY, { fetchFn: fetchMock });
    expect(await provider.getAvailableLanguageModels()).toEqual([
      {
        id: "nodecode-cyber-v1",
        name: "Cyber v1 (security model)",
        provider: "nodecode"
      },
      { id: "bare-chat-model", name: "bare-chat-model", provider: "nodecode" }
    ]);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "https://api.nodecode.ai/v1/models"
    );
    expect(
      new Headers(fetchMock.mock.calls[0]?.[1]?.headers).get("Authorization")
    ).toBe("Bearer test-key");
  });

  it("reads tool support and context windows from one discovery", async () => {
    const fetchMock = mockChatFetch(chatJsonResponse(LISTING));
    const provider = new NodecodeProvider(KEY, { fetchFn: fetchMock });
    expect(await provider.hasToolSupport("nodecode-cyber-v1")).toBe(true);
    expect(await provider.hasToolSupport("unlisted-model")).toBe(true);
    expect(await provider.getContextWindow("nodecode-cyber-v1")).toBe(1048576);
    expect(await provider.getContextWindow("bare-chat-model")).toBeNull();
    expect(await provider.getContextWindow("unlisted-model")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([401, 500])(
    "keeps model discovery empty on HTTP %s",
    async (status) => {
      const provider = new NodecodeProvider(KEY, {
        fetchFn: mockChatFetch(new Response("unavailable", { status }))
      });
      expect(await provider.getAvailableLanguageModels()).toEqual([]);
      expect(await provider.hasToolSupport("nodecode-cyber-v1")).toBe(true);
    }
  );

  it("keeps discovery failures from breaking the model picker", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new Error("offline"));
    const provider = new NodecodeProvider(KEY, { fetchFn: fetchMock });
    expect(await provider.getAvailableLanguageModels()).toEqual([]);
    const malformed = new NodecodeProvider(KEY, {
      fetchFn: mockChatFetch(new Response("not JSON"))
    });
    expect(await malformed.getAvailableLanguageModels()).toEqual([]);
  });

  it("checks a key against an endpoint that requires one", async () => {
    const fetchMock = mockChatFetch(new Response("{}", { status: 401 }));
    const result = await checkCredential("NODECODE_API_KEY", "bad-key", {
      fetchImpl: fetchMock
    });
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "https://api.nodecode.ai/v1/usage"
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
    const provider = new NodecodeProvider(KEY, { fetchFn: fetchMock });
    const messages: Message[] = [{ role: "user", content: "Find hello" }];
    const result = await provider.generateMessage({
      messages,
      model: "nodecode-cyber-v1",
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
      "https://api.nodecode.ai/v1/chat/completions"
    );
    expect(requestBodyOf(fetchMock, chatCall).model).toBe(
      "nodecode-cyber-v1"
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
    const provider = new NodecodeProvider(KEY, { fetchFn: fetchMock });
    const items = [];
    for await (const item of provider.generateMessages({
      messages: [{ role: "user", content: "Find hello" }],
      model: "nodecode-cyber-v1"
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
