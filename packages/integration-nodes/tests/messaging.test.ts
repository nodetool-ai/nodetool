import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";
import { getNodeMetadata } from "@nodetool-ai/node-sdk";
import {
  DiscordBotTrigger,
  TelegramBotTrigger,
  MESSAGING_NODES
} from "@nodetool-ai/integration-nodes";

const originalFetch = global.fetch;
const mockFetch = vi.fn();
global.fetch = mockFetch;

function metadataDefaults(NodeCls: any) {
  const metadata = getNodeMetadata(NodeCls);
  return Object.fromEntries(
    metadata.properties
      .filter((prop) => Object.prototype.hasOwnProperty.call(prop, "default"))
      .map((prop) => [prop.name, prop.default])
  );
}

function expectMetadataDefaults(NodeCls: any) {
  expect(new NodeCls().serialize()).toEqual(metadataDefaults(NodeCls));
}

afterAll(() => {
  global.fetch = originalFetch;
});

// ---------------------------------------------------------------------------
// DiscordBotTrigger
// ---------------------------------------------------------------------------
describe("DiscordBotTrigger", () => {
  beforeEach(() => mockFetch.mockReset());

  it("has correct metadata", () => {
    expect(DiscordBotTrigger.nodeType).toBe(
      "messaging.discord.DiscordBotTrigger"
    );
    expect(DiscordBotTrigger.title).toBe("Discord Bot Trigger");
  });

  it("returns expected defaults", () => {
    expectMetadataDefaults(DiscordBotTrigger);
  });

  it("validates token via Discord API", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ id: "123", username: "TestBot" })
    });

    const node = new DiscordBotTrigger();
    node.assign({
      token: "test-token",
      channel_id: "ch-456"
    });
    const result = await node.process();

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url, opts] = mockFetch.mock.calls[0];
    expect(url).toBe("https://discord.com/api/v10/users/@me");
    expect(opts.headers.Authorization).toBe("Bot test-token");

    expect(result.status).toBe("configured");
    expect(result.bot_id).toBe("123");
    expect(result.bot_username).toBe("TestBot");
    expect(result.channel_id).toBe("ch-456");
  });

  it("reads token from secrets", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ id: "1", username: "Bot" })
    });

    const node = new DiscordBotTrigger();
    node.setDynamic("_secrets", { DISCORD_BOT_TOKEN: "secret-token" });
    await node.process();

    const [, opts] = mockFetch.mock.calls[0];
    expect(opts.headers.Authorization).toBe("Bot secret-token");
  });

  it("handles token validation failure", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 401,
      text: async () => "Unauthorized"
    });

    const node = new DiscordBotTrigger();
    node.assign({ token: "bad-token" });
    await expect(node.process()).rejects.toThrow(
      /token validation failed.*401/i
    );
  });
});


// ---------------------------------------------------------------------------
// TelegramBotTrigger
// ---------------------------------------------------------------------------
describe("TelegramBotTrigger", () => {
  beforeEach(() => mockFetch.mockReset());

  it("has correct metadata", () => {
    expect(TelegramBotTrigger.nodeType).toBe(
      "messaging.telegram.TelegramBotTrigger"
    );
    expect(TelegramBotTrigger.title).toBe("Telegram Bot Trigger");
  });

  it("returns expected defaults", () => {
    expectMetadataDefaults(TelegramBotTrigger);
  });

  it("validates token via getMe", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        ok: true,
        result: { id: 111, username: "TestBot" }
      })
    });

    const node = new TelegramBotTrigger();
    node.assign({
      token: "tg-token",
      chat_id: 42
    });
    const result = await node.process();

    const [url] = mockFetch.mock.calls[0];
    expect(url).toBe("https://api.telegram.org/bottg-token/getMe");

    expect(result.status).toBe("configured");
    expect(result.bot_id).toBe(111);
    expect(result.bot_username).toBe("TestBot");
    expect(result.chat_id).toBe(42);
  });

  it("reads token from secrets", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        ok: true,
        result: { id: 1, username: "B" }
      })
    });

    const node = new TelegramBotTrigger();
    node.setDynamic("_secrets", { TELEGRAM_BOT_TOKEN: "secret-tg" });
    await node.process();

    const [url] = mockFetch.mock.calls[0];
    expect(url).toContain("botsecret-tg");
  });

  it("handles getMe failure (HTTP error)", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 401,
      text: async () => "Unauthorized"
    });

    const node = new TelegramBotTrigger();
    node.assign({ token: "bad" });
    await expect(node.process()).rejects.toThrow(
      /token validation failed.*401/i
    );
  });

  it("handles getMe failure (ok: false in response)", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ ok: false, description: "Invalid token" })
    });

    const node = new TelegramBotTrigger();
    node.assign({ token: "bad" });
    await expect(node.process()).rejects.toThrow(/getMe failed/i);
  });

  it.each([
    "123:abc/deleteWebhook#",
    "123:abc/sendMessage?chat_id=1&text=hi#",
    "123:abc/../other",
    "123:abc?foo=bar",
    "123:abc\r\nX-Injected: 1"
  ])("rejects Telegram token with URL/path injection characters: %j", async (badToken) => {
    const node = new TelegramBotTrigger();
    node.assign({ token: badToken });
    const err = await node.process().catch((e: unknown) => e as Error);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toMatch(/invalid telegram bot token/i);
    // Must not echo the raw token into error messages or logs.
    expect(err.message).not.toContain(badToken);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("disables HTTP redirects on token validation requests", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ ok: true, result: { id: 1, username: "B" } })
    });
    const tg = new TelegramBotTrigger();
    tg.assign({ token: "123456:ABC-def_789" });
    await tg.process();
    expect(mockFetch.mock.calls[0][1]).toMatchObject({ redirect: "error" });

    mockFetch.mockReset();
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ id: "1", username: "D" })
    });
    const dc = new DiscordBotTrigger();
    dc.assign({ token: "discord-tok" });
    await dc.process();
    expect(mockFetch.mock.calls[0][1]).toMatchObject({ redirect: "error" });
  });

  it.each([
    "secret-tok\r\nX-Injected: 1",
    "secret-tok\nline2",
    "secret tok with spaces",
    "secret\0null",
    "secret-tok-\u0100"
  ])("rejects Discord token with invalid header characters without leaking it: %j", async (badToken) => {
    const node = new DiscordBotTrigger();
    node.assign({ token: badToken });
    const err = await node.process().catch((e: unknown) => e as Error);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toMatch(/invalid discord bot token/i);
    expect(err.message).not.toContain(badToken);
    expect(err.message).not.toContain("secret");
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("trims whitespace around tokens and falls back to secrets when prop is blank", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ id: "1", username: "DiscordBot" })
    });
    const dc = new DiscordBotTrigger();
    dc.assign({ token: "   " });
    dc.setDynamic("_secrets", { DISCORD_BOT_TOKEN: "  discord-trimmed \n" });
    await dc.process();
    expect(mockFetch.mock.calls[0][1].headers.Authorization).toBe(
      "Bot discord-trimmed"
    );

    mockFetch.mockReset();
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ ok: true, result: { id: 2, username: "TgBot" } })
    });
    const tg = new TelegramBotTrigger();
    tg.assign({ token: "  123:abc_def-9  \n" });
    await tg.process();
    expect(mockFetch.mock.calls[0][0]).toBe(
      "https://api.telegram.org/bot123:abc_def-9/getMe"
    );
  });

  it("wires context.signal and timeout into Discord and Telegram fetch calls", async () => {
    const dcController = new AbortController();
    mockFetch.mockImplementationOnce(
      (_url: string, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener(
            "abort",
            () => reject(init.signal?.reason ?? new Error("aborted")),
            { once: true }
          );
          dcController.abort(new Error("workflow cancelled"));
        })
    );
    const dc = new DiscordBotTrigger();
    dc.assign({ token: "discord-tok" });
    await expect(
      dc.process({ signal: dcController.signal } as never)
    ).rejects.toThrow("workflow cancelled");

    const tgController = new AbortController();
    mockFetch.mockImplementationOnce(
      (_url: string, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener(
            "abort",
            () => reject(init.signal?.reason ?? new Error("aborted")),
            { once: true }
          );
          tgController.abort(new Error("tg cancelled"));
        })
    );
    const tg = new TelegramBotTrigger();
    tg.assign({ token: "123:abc" });
    await expect(
      tg.process({ signal: tgController.signal } as never)
    ).rejects.toThrow("tg cancelled");

    vi.useFakeTimers();
    try {
      mockFetch.mockImplementationOnce(
        (_url: string, init?: RequestInit) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener(
              "abort",
              () => reject(init.signal?.reason ?? new Error("timed out")),
              { once: true }
            );
          })
      );
      const slowDc = new DiscordBotTrigger();
      slowDc.assign({ token: "discord-tok" });
      const pending = slowDc.process();
      const caught = pending.catch((err: unknown) => err as Error);
      await vi.advanceTimersByTimeAsync(15_000);
      const err = await caught;
      expect(err).toBeInstanceOf(Error);
      expect(err.message).toMatch(/timed out/i);
    } finally {
      vi.useRealTimers();
    }
  });

  it("bounds error response body reads and cancels oversized streams", async () => {
    let pulled = 0;
    const cancel = vi.fn(async () => undefined);
    const chunk = new TextEncoder().encode("x".repeat(2048));
    const oversizedBody = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(chunk);
        if (pulled >= 100) controller.close();
      },
      cancel
    });

    mockFetch.mockResolvedValueOnce(
      new Response(oversizedBody, { status: 502 })
    );
    const dc = new DiscordBotTrigger();
    dc.assign({ token: "discord-tok" });
    const err = await dc.process().catch((e: unknown) => e as Error);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toContain("Discord token validation failed (502):");
    expect(err.message.endsWith("...")).toBe(true);
    expect(err.message.length).toBeLessThan(4200);
    expect(pulled).toBeLessThan(10);
    expect(cancel).toHaveBeenCalledTimes(1);

    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 500,
      text: async () => "y".repeat(10_000)
    });
    const tg = new TelegramBotTrigger();
    tg.assign({ token: "123:abc" });
    const tgErr = await tg.process().catch((e: unknown) => e as Error);
    expect(tgErr).toBeInstanceOf(Error);
    expect(tgErr.message).toContain("Telegram token validation failed (500):");
    expect(tgErr.message.endsWith("...")).toBe(true);
    expect(tgErr.message.length).toBeLessThan(4200);
  });
});


// ---------------------------------------------------------------------------
// MESSAGING_NODES export
// ---------------------------------------------------------------------------
describe("MESSAGING_NODES", () => {
  it("exports both trigger nodes", () => {
    expect(MESSAGING_NODES).toHaveLength(2);
    const types = MESSAGING_NODES.map((n) => n.nodeType);
    expect(types).toContain("messaging.discord.DiscordBotTrigger");
    expect(types).toContain("messaging.telegram.TelegramBotTrigger");
  });
});


// ---------------------------------------------------------------------------
// Declared props must be wired
// ---------------------------------------------------------------------------
describe("trigger props the stub never reads", () => {
  const propNames = (NodeCls: any): string[] =>
    getNodeMetadata(NodeCls).properties.map((p) => p.name);

  it("DiscordBotTrigger declares no max_events", () => {
    expect(propNames(DiscordBotTrigger)).not.toContain("max_events");
  });

  it("TelegramBotTrigger declares no polling knobs", () => {
    const names = propNames(TelegramBotTrigger);
    expect(names).not.toContain("max_events");
    expect(names).not.toContain("poll_timeout_seconds");
    expect(names).not.toContain("poll_interval_seconds");
  });

  it("keeps the props process() actually reads", () => {
    expect(propNames(DiscordBotTrigger)).toEqual(
      expect.arrayContaining(["token", "channel_id", "allow_bot_messages"])
    );
    expect(propNames(TelegramBotTrigger)).toEqual(
      expect.arrayContaining([
        "token",
        "chat_id",
        "allow_bot_messages",
        "include_edited_messages"
      ])
    );
  });
});
