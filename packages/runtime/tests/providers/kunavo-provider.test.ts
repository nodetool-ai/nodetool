import { describe, expect, it, vi } from "vitest";
import { checkCredential } from "../../src/providers/credential-check.js";
import { KunavoProvider } from "../../src/providers/kunavo-provider.js";
import {
  chatJsonResponse,
  chatSSEResponse,
  mockChatFetch,
  requestBodyOf
} from "./helpers/compat-fetch.js";

const KEY = { KUNAVO_API_KEY: "test-key" };
const MODEL = "claude-haiku-4-5";
const CHAT = {
  id: MODEL,
  name: "Claude Haiku 4.5",
  context_length: 200000,
  kunavo: { endpoint: "chat", capabilities: ["function", "streaming"] }
};
const MODELS = "https://api.kunavo.com/v1/models";

describe("KunavoProvider", () => {
  it("requires its own key and checks it without generating a response", async () => {
    expect(() => new KunavoProvider({})).toThrow("KUNAVO_API_KEY is required");
    expect(KunavoProvider.requiredSecrets()).toEqual(["KUNAVO_API_KEY"]);
    expect(new KunavoProvider(KEY).getContainerEnv()).toEqual(KEY);
    const fetchImpl = mockChatFetch(new Response("", { status: 401 }));
    const result = await checkCredential("KUNAVO_API_KEY", KEY.KUNAVO_API_KEY, {
      fetchImpl
    });
    expect(result.status).toBe("invalid");
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe(MODELS);
    expect(new Headers(init?.headers).get("Authorization")).toBe(
      "Bearer test-key"
    );
  });

  it("lists unique chat routes and reads tools and context from the same response", async () => {
    const data = [
      CHAT,
      { id: MODEL, kunavo: { endpoint: "chat" } },
      {
        id: "plain",
        name: "",
        kunavo: {
          endpoint: "chat",
          capabilities: ["streaming"],
          context_window: 8192
        }
      },
      { id: "unknown-limit", kunavo: { endpoint: "chat", context_window: -1 } },
      {
        id: "gpt-image",
        kunavo: { endpoint: "image", capabilities: ["function"] }
      },
      { id: "looks-like-chat", kunavo: { endpoint: "video" } },
      { id: "old", kunavo: {} },
      { id: "missing" },
      { id: "malformed", kunavo: null },
      { id: "", kunavo: { endpoint: "chat" } }
    ];
    const fetchFn = mockChatFetch(chatJsonResponse({ object: "list", data }));
    const provider = new KunavoProvider(KEY, { fetchFn });
    expect(await provider.getAvailableLanguageModels()).toEqual([
      { id: MODEL, name: CHAT.name, provider: "kunavo" },
      { id: "plain", name: "plain", provider: "kunavo" },
      { id: "unknown-limit", name: "unknown-limit", provider: "kunavo" }
    ]);
    expect(await provider.hasToolSupport(MODEL)).toBe(true);
    expect(await provider.hasToolSupport("plain")).toBe(false);
    expect(await provider.hasToolSupport("unknown-limit")).toBe(false);
    expect(await provider.getContextWindow(MODEL)).toBe(200000);
    expect(await provider.getContextWindow("plain")).toBe(8192);
    expect(await provider.getContextWindow("unknown-limit")).toBeNull();
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe(MODELS);
    expect(new Headers(init?.headers).get("Authorization")).toBe(
      "Bearer test-key"
    );
  });

  it("shares lazy discovery across lookups and drops stale metadata on refresh", async () => {
    const fetchFn = mockChatFetch(
      chatJsonResponse({ data: [{ id: MODEL, kunavo: { endpoint: "chat" } }] })
    );
    fetchFn.mockResolvedValueOnce(chatJsonResponse({ data: [CHAT] }));
    const provider = new KunavoProvider(KEY, { fetchFn });
    expect(
      await Promise.all([
        provider.hasToolSupport(MODEL),
        provider.getContextWindow(MODEL)
      ])
    ).toEqual([true, 200000]);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    await provider.getAvailableLanguageModels();
    expect(await provider.hasToolSupport(MODEL)).toBe(false);
    expect(await provider.getContextWindow(MODEL)).toBeNull();
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it("forgets stale discovery metadata when an explicit refresh throws", async () => {
    const row = { ...CHAT, kunavo: { endpoint: "chat", capabilities: [] } };
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(chatJsonResponse({ data: [row] }))
      .mockRejectedValueOnce(new Error("offline"));
    const provider = new KunavoProvider(KEY, { fetchFn });
    expect(await provider.hasToolSupport(MODEL)).toBe(false);
    expect(await provider.getContextWindow(MODEL)).toBe(200000);
    expect(await provider.getAvailableLanguageModels()).toEqual([]);
    expect(await provider.hasToolSupport(MODEL)).toBe(true);
    expect(await provider.getContextWindow(MODEL)).toBeNull();
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it("keeps discovery empty when the catalog is unavailable or malformed", async () => {
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("", { status: 401 }))
      .mockResolvedValueOnce(chatJsonResponse({ data: null }))
      .mockRejectedValueOnce(new Error("offline"));
    const provider = new KunavoProvider(KEY, { fetchFn });
    for (let attempt = 0; attempt < 3; attempt++) {
      expect(await provider.getAvailableLanguageModels()).toEqual([]);
    }
  });

  it("routes chat and streams to the same endpoint with the catalog model id", async () => {
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        chatJsonResponse({
          choices: [{ message: { content: "Hello" }, finish_reason: "stop" }]
        })
      )
      .mockResolvedValueOnce(
        chatSSEResponse([
          { choices: [{ delta: { content: "Hello" }, finish_reason: null }] },
          { choices: [{ delta: {}, finish_reason: "stop" }] }
        ])
      );
    const provider = new KunavoProvider(KEY, { fetchFn });
    const request = {
      messages: [{ role: "user" as const, content: "Hi" }],
      model: MODEL
    };
    expect((await provider.generateMessage(request)).content).toBe("Hello");
    let terminalChunks = 0;
    for await (const chunk of provider.generateMessages(request)) {
      if ("done" in chunk && chunk.done) terminalChunks++;
    }
    expect(terminalChunks).toBe(1);
    expect(fetchFn).toHaveBeenCalledTimes(2);
    for (const [i, [url, init]] of fetchFn.mock.calls.entries()) {
      expect(url).toBe("https://api.kunavo.com/v1/chat/completions");
      expect(requestBodyOf(fetchFn, i).model).toBe(MODEL);
      expect(new Headers(init?.headers).get("Authorization")).toBe(
        "Bearer test-key"
      );
    }
  });
});
