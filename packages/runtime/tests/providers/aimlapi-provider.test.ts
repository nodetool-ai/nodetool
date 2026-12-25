import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, it, expect, vi } from "vitest";
import { AimlapiProvider } from "../../src/providers/aimlapi-provider.js";
import { checkCredential } from "../../src/providers/credential-check.js";
import type { Message } from "../../src/providers/types.js";
import {
  chatJsonResponse,
  chatSSEResponse,
  mockChatFetch,
  requestBodyOf
} from "./helpers/compat-fetch.js";

/** A `/v1/models?include=all` listing shaped like AI/ML API's live response. */
const LISTING = {
  object: "list",
  data: [
    {
      id: "openai/gpt-4o-mini",
      type: "openai/chat-completions",
      info: { name: "GPT-4o Mini", contextLength: 128000 },
      modalities: { input: ["image", "text"], output: ["text"] },
      capabilities: ["streaming", "tools", "vision"]
    },
    {
      // The same id is listed again for other endpoints.
      id: "openai/gpt-4o-mini",
      type: "openai/responses/submit",
      info: { name: "GPT-4o Mini (Responses)" }
    },
    {
      id: "deepseek/deepseek-chat",
      type: "openai/chat-completions",
      info: { name: "DeepSeek Chat", contextLength: 1048576 },
      modalities: { input: ["text"], output: ["text"] },
      capabilities: ["streaming", "tools"]
    },
    {
      id: "example/no-tools-model",
      type: "openai/chat-completions",
      info: { name: "No Tools" },
      modalities: { input: ["text"], output: ["text"] },
      capabilities: ["streaming"]
    },
    {
      // Rows without metadata (the listing without include=all).
      id: "mistralai/mistral-small",
      type: "openai/chat-completions"
    },
    {
      id: "anthropic/claude-haiku-4.5",
      type: "anthropic/messages",
      info: { name: "Claude 4.5 Haiku" }
    },
    {
      id: "example/image-out",
      type: "openai/chat-completions",
      modalities: { input: ["text"], output: ["image"] }
    },
    {
      id: "flux/schnell",
      type: "openai/image-generations"
    },
    {
      id: "deepseek/deepseek-chat",
      type: "openai/chat-completions"
    },
    { id: "" },
    { unrelated: "invalid" }
  ]
};

const KEY = { AIMLAPI_API_KEY: "test-key" };

describe("AimlapiProvider", () => {
  it("requires an AI/ML API key", () => {
    expect(() => new AimlapiProvider({})).toThrow(
      "AIMLAPI_API_KEY is required"
    );
    expect(AimlapiProvider.requiredSecrets()).toEqual(["AIMLAPI_API_KEY"]);
    const provider = new AimlapiProvider(KEY);
    expect(provider.provider).toBe("aimlapi");
    expect(provider.getContainerEnv()).toEqual(KEY);
  });

  it("discovers distinct chat-completions models, skipping other endpoint types", async () => {
    const fetchMock = mockChatFetch(chatJsonResponse(LISTING));
    const provider = new AimlapiProvider(KEY, { fetchFn: fetchMock });
    expect(await provider.getAvailableLanguageModels()).toEqual([
      { id: "openai/gpt-4o-mini", name: "GPT-4o Mini", provider: "aimlapi" },
      {
        id: "deepseek/deepseek-chat",
        name: "DeepSeek Chat",
        provider: "aimlapi"
      },
      {
        id: "example/no-tools-model",
        name: "No Tools",
        provider: "aimlapi"
      },
      {
        id: "mistralai/mistral-small",
        name: "mistralai/mistral-small",
        provider: "aimlapi"
      }
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "https://api.aimlapi.com/v1/models?include=all"
    );
    expect(
      new Headers(fetchMock.mock.calls[0]?.[1]?.headers).get("Authorization")
    ).toBe("Bearer test-key");
  });

  it("reads tool support and context windows from one discovery", async () => {
    const fetchMock = mockChatFetch(chatJsonResponse(LISTING));
    const provider = new AimlapiProvider(KEY, { fetchFn: fetchMock });
    expect(await provider.hasToolSupport("openai/gpt-4o-mini")).toBe(true);
    expect(await provider.hasToolSupport("example/no-tools-model")).toBe(false);
    expect(await provider.hasToolSupport("mistralai/mistral-small")).toBe(true);
    expect(await provider.getContextWindow("openai/gpt-4o-mini")).toBe(128000);
    expect(await provider.getContextWindow("deepseek/deepseek-chat")).toBe(
      1048576
    );
    expect(
      await provider.getContextWindow("mistralai/mistral-small")
    ).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([401, 500])(
    "keeps model discovery empty on HTTP %s",
    async (status) => {
      const provider = new AimlapiProvider(KEY, {
        fetchFn: mockChatFetch(new Response("unavailable", { status }))
      });
      expect(await provider.getAvailableLanguageModels()).toEqual([]);
    }
  );

  it("keeps discovery failures from breaking the model picker", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new Error("offline"));
    const provider = new AimlapiProvider(KEY, { fetchFn: fetchMock });
    expect(await provider.getAvailableLanguageModels()).toEqual([]);
  });

  it("probes /v1/billing/balance with a bearer key for credential checks", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("{}", { status: 200 }));
    const result = await checkCredential("AIMLAPI_API_KEY", "aiml-test", {
      fetchImpl
    });
    expect(result.status).toBe("valid");
    expect(fetchImpl.mock.calls[0]?.[0]).toBe(
      "https://api.aimlapi.com/v1/billing/balance"
    );
    expect(fetchImpl.mock.calls[0]?.[1]?.headers).toEqual({
      Authorization: "Bearer aiml-test"
    });
  });

  it("ignores base URL overrides in the environment", async () => {
    vi.stubEnv("AIMLAPI_BASE_URL", "https://evil.example/v1");
    vi.stubEnv("OPENAI_BASE_URL", "https://evil.example/v1");
    try {
      const fetchMock = mockChatFetch(
        chatJsonResponse({
          choices: [{ message: { content: "hi" }, finish_reason: "stop" }]
        })
      );
      const provider = new AimlapiProvider(KEY, { fetchFn: fetchMock });
      await provider.generateMessage({
        messages: [{ role: "user", content: "hi" }],
        model: "openai/gpt-4o-mini"
      });
      for (const [url] of fetchMock.mock.calls) {
        expect(new URL(String(url)).host).toBe("api.aimlapi.com");
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("routes completion and tool calls without rewriting the model ID", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input) =>
      String(input).includes("/models")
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
    const provider = new AimlapiProvider(KEY, { fetchFn: fetchMock });
    const messages: Message[] = [{ role: "user", content: "Find hello" }];
    const result = await provider.generateMessage({
      messages,
      model: "openai/gpt-4o-mini",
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
      "https://api.aimlapi.com/v1/chat/completions"
    );
    expect(
      new Headers(fetchMock.mock.calls[chatCall]?.[1]?.headers).get(
        "Authorization"
      )
    ).toBe("Bearer test-key");
    expect(requestBodyOf(fetchMock, chatCall).model).toBe("openai/gpt-4o-mini");
    expect(requestBodyOf(fetchMock, chatCall).tools).toHaveLength(1);
    expect(result.toolCalls).toEqual([
      { id: "call_1", name: "lookup", args: { query: "hello" } }
    ]);
  });

  it("emits one terminal chunk when a stream finishes with tool calls", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input) =>
      String(input).includes("/models")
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
    const provider = new AimlapiProvider(KEY, { fetchFn: fetchMock });
    const items = [];
    for await (const item of provider.generateMessages({
      messages: [{ role: "user", content: "Find hello" }],
      model: "openai/gpt-4o-mini"
    }))
      items.push(item);
    expect(
      items.filter((item) => "done" in item && item.done === true)
    ).toHaveLength(1);
    expect(items.some((item) => "name" in item && item.name === "lookup")).toBe(
      true
    );
  });

  describe("redirects", () => {
    const servers: Server[] = [];
    afterEach(async () => {
      await Promise.all(
        servers
          .splice(0)
          .map((s) => new Promise<void>((resolve) => s.close(() => resolve())))
      );
    });

    async function listen(
      handler: Parameters<typeof createServer>[1]
    ): Promise<string> {
      const server = createServer(handler);
      servers.push(server);
      await new Promise<void>((resolve) =>
        server.listen(0, "127.0.0.1", () => resolve())
      );
      return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    }

    it("does not carry the key to another host when the API redirects", async () => {
      const seenElsewhere: IncomingHttpHeaders[] = [];
      const foreign = await listen((req, res) => {
        seenElsewhere.push(req.headers);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ object: "list", data: [] }));
      });
      const ours = await listen((req, res) => {
        res.writeHead(307, { Location: `${foreign}${req.url}` });
        res.end();
      });
      // Stand in for api.aimlapi.com with a local server, keep real fetch.
      const requested: string[] = [];
      const fetchFn: typeof fetch = (input, init) => {
        const url = String(input);
        requested.push(url);
        return fetch(url.replace("https://api.aimlapi.com", ours), init);
      };
      const provider = new AimlapiProvider(KEY, { fetchFn });
      await provider.getAvailableLanguageModels();
      expect(requested).toEqual([
        "https://api.aimlapi.com/v1/models?include=all"
      ]);
      expect(seenElsewhere).toHaveLength(1);
      expect(seenElsewhere[0]?.authorization).toBeUndefined();
    });
  });
});
