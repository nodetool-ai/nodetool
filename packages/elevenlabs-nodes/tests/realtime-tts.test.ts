import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `vi.mock` factories are hoisted above the module body, and the `ws` mock
 * is pulled in while the runtime's python-websocket-bridge is evaluated —
 * before this file's own declarations initialize. So the mock and the state
 * it records live in `vi.hoisted`, which runs first by construction.
 */
const {
  sentMessages,
  lifecycleEvents,
  wsUrls,
  wsInstances,
  mockConfig,
  MockWebSocket
} = await vi.hoisted(async () => {
  const { EventEmitter } = await import("node:events");

  const sentMessages: Array<Record<string, unknown>> = [];
  const lifecycleEvents: string[] = [];
  const wsUrls: string[] = [];
  const wsInstances: MockWebSocket[] = [];

  type MockConfig = {
    onConstruct?: (ws: MockWebSocket) => void;
    onSend?: (ws: MockWebSocket, parsed: Record<string, unknown>) => boolean;
  };
  const mockConfig: MockConfig = {};

  class MockWebSocket extends EventEmitter {
    static readonly OPEN = 1;
    static readonly CLOSED = 3;

    readyState = 0;
    closedCount = 0;
    terminatedCount = 0;

    constructor(url: string, _opts?: Record<string, unknown>) {
      super();
      wsUrls.push(url);
      wsInstances.push(this);

      if (mockConfig.onConstruct) {
        mockConfig.onConstruct(this);
        return;
      }

      setTimeout(() => {
        this.readyState = MockWebSocket.OPEN;
        this.emit("open");
      }, 0);
    }

    send(payload: string): void {
      const parsed = JSON.parse(payload) as Record<string, unknown>;
      sentMessages.push(parsed);

      if (mockConfig.onSend?.(this, parsed)) {
        return;
      }

      // Respond to EOS (empty text) with isFinal
      if (parsed.text === "") {
        lifecycleEvents.push("eos");
        setTimeout(() => {
          this.emit(
            "message",
            Buffer.from(JSON.stringify({ isFinal: true }))
          );
        }, 0);
        return;
      }

      // Respond to non-init text with an audio chunk
      const text = parsed.text as string | undefined;
      if (text && text.trim() && text !== " ") {
        setTimeout(() => {
          this.emit(
            "message",
            Buffer.from(
              JSON.stringify({
                audio: "ZmFrZS1hdWRpbw==", // base64: "fake-audio"
                isFinal: false
              })
            )
          );
        }, 0);
      }
    }

    close(): void {
      this.closedCount += 1;
      lifecycleEvents.push("close");
      this.readyState = MockWebSocket.CLOSED;
      setTimeout(() => {
        this.emit("close", 1000, Buffer.from(""));
      }, 0);
    }

    terminate(): void {
      this.terminatedCount += 1;
      lifecycleEvents.push("terminate");
      this.readyState = MockWebSocket.CLOSED;
    }
  }

  return {
    sentMessages,
    lifecycleEvents,
    wsUrls,
    wsInstances,
    mockConfig,
    MockWebSocket
  };
});

vi.mock("ws", () => ({
  WebSocket: MockWebSocket
}));

import {
  RealtimeTextToSpeechNode,
  TTS_CONNECT_TIMEOUT_MS,
  TTS_FINALIZE_TIMEOUT_MS
} from "../src/nodes/realtime-tts.js";

describe("RealtimeTextToSpeechNode", () => {
  const originalApiKey = process.env.ELEVENLABS_API_KEY;

  beforeEach(() => {
    process.env.ELEVENLABS_API_KEY = "test-key";
    sentMessages.length = 0;
    lifecycleEvents.length = 0;
    wsUrls.length = 0;
    wsInstances.length = 0;
    mockConfig.onConstruct = undefined;
    mockConfig.onSend = undefined;
  });

  afterEach(() => {
    if (originalApiKey === undefined) {
      delete process.env.ELEVENLABS_API_KEY;
    } else {
      process.env.ELEVENLABS_API_KEY = originalApiKey;
    }
  });

  it("sends text input and receives audio chunks", async () => {
    const node = new RealtimeTextToSpeechNode();
    const emitted: Array<Record<string, unknown>> = [];

    await node.run(
      {
        async *any() {
          yield [
            "chunk",
            {
              content: "Hello world",
              content_type: "text",
              done: false
            }
          ] as [string, unknown];
          yield [
            "chunk",
            {
              content: "",
              content_type: "text",
              done: true
            }
          ] as [string, unknown];
        },
        async *stream() {},
        async first() {
          return undefined;
        }
      },
      {
        async emit(_slot: string, value: unknown) {
          emitted.push(value as Record<string, unknown>);
        },
        complete() {}
      }
    );

    // Should have sent init message, text content, and EOS
    expect(sentMessages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ text: " " }), // init
        expect.objectContaining({ text: "Hello world " }), // content + trailing space
        expect.objectContaining({ text: "" }) // EOS
      ])
    );

    const audioChunks = emitted.filter((c) => !c.done);
    const finalChunk = emitted.find((c) => c.done === true);

    expect(audioChunks.length).toBeGreaterThan(0);
    expect(audioChunks[0]).toMatchObject({
      type: "chunk",
      done: false,
      content_type: "audio"
    });
    expect(finalChunk).toMatchObject({
      type: "chunk",
      content: "",
      done: true,
      content_type: "audio"
    });
  });

  it("throws when API key is missing", async () => {
    delete process.env.ELEVENLABS_API_KEY;
    const node = new RealtimeTextToSpeechNode();

    await expect(
      node.run(
        {
          async *any() {},
          async *stream() {},
          async first() {
            return undefined;
          }
        },
        {
          async emit() {},
          complete() {}
        }
      )
    ).rejects.toThrow("ELEVENLABS_API_KEY");
  });

  it("throws when voice_id is empty", async () => {
    const node = new RealtimeTextToSpeechNode();
    node.voice_id = "";

    await expect(
      node.run(
        {
          async *any() {},
          async *stream() {},
          async first() {
            return undefined;
          }
        },
        {
          async emit() {},
          complete() {}
        }
      )
    ).rejects.toThrow("voice_id is required");
  });

  it("uses a custom voice_id in the WebSocket URL", async () => {
    const node = new RealtimeTextToSpeechNode();
    node.voice_id = "customVoiceId123";

    await node.run(
      {
        async *any() {
          yield ["chunk", { content: "", done: true }] as [string, unknown];
        },
        async *stream() {},
        async first() {
          return undefined;
        }
      },
      {
        async emit() {},
        complete() {}
      }
    );

    expect(wsUrls.some((u) => u.includes("customVoiceId123"))).toBe(true);
  });

  it("includes voice_settings in the init message", async () => {
    const node = new RealtimeTextToSpeechNode();
    node.stability = 0.9;
    node.similarity_boost = 0.6;

    await node.run(
      {
        async *any() {
          yield ["chunk", { content: "", done: true }] as [string, unknown];
        },
        async *stream() {},
        async first() {
          return undefined;
        }
      },
      {
        async emit() {},
        complete() {}
      }
    );

    const initMsg = sentMessages[0];
    expect(initMsg).toMatchObject({
      text: " ",
      voice_settings: expect.objectContaining({
        stability: 0.9,
        similarity_boost: 0.6
      })
    });
  });

  it("uses connected voice_id input and never speaks voice_id as TTS text", async () => {
    const node = new RealtimeTextToSpeechNode();
    node.voice_id = "defaultFallbackVoice";

    await node.run(
      {
        async *any() {
          yield ["voice_id", "connectedVoice999"] as [string, unknown];
          yield [
            "chunk",
            { content: "Speak this only", done: false }
          ] as [string, unknown];
          yield ["chunk", { content: "", done: true }] as [string, unknown];
        },
        async *stream() {},
        async first(name: string) {
          return name === "voice_id" ? "connectedVoice999" : undefined;
        }
      },
      {
        async emit() {},
        complete() {}
      }
    );

    expect(wsUrls).toHaveLength(1);
    expect(wsUrls[0]).toContain("/v1/text-to-speech/connectedVoice999/stream-input?");
    expect(wsUrls[0]).not.toContain("defaultFallbackVoice");
    expect(
      sentMessages.some((m) => String(m.text ?? "").includes("connectedVoice999"))
    ).toBe(false);
    expect(sentMessages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ text: "Speak this only " })
      ])
    );
  });

  it("encodes voice_id in the WebSocket URL and rejects dot path segments", async () => {
    const node = new RealtimeTextToSpeechNode();
    node.voice_id = "../../secret?foo=bar#frag";

    await node.run(
      {
        async *any() {
          yield ["chunk", { content: "", done: true }] as [string, unknown];
        },
        async *stream() {},
        async first() {
          return undefined;
        }
      },
      {
        async emit() {},
        complete() {}
      }
    );

    expect(wsUrls).toHaveLength(1);
    const parsed = new URL(wsUrls[0]);
    expect(parsed.pathname).toBe(
      `/v1/text-to-speech/${encodeURIComponent("../../secret?foo=bar#frag")}/stream-input`
    );
    expect(parsed.searchParams.has("foo")).toBe(false);
    expect(parsed.hash).toBe("");

    node.voice_id = "..";
    await expect(
      node.run(
        {
          async *any() {},
          async *stream() {},
          async first() {
            return undefined;
          }
        },
        {
          async emit() {},
          complete() {}
        }
      )
    ).rejects.toThrow("Invalid voice_id");
  });

  it("serializes async emit calls and emits audio carried on isFinal frames", async () => {
    mockConfig.onSend = (ws, parsed) => {
      if (parsed.text === "") {
        ws.emit(
          "message",
          Buffer.from(JSON.stringify({ audio: "chunk-1", isFinal: false }))
        );
        ws.emit(
          "message",
          Buffer.from(JSON.stringify({ audio: "chunk-2", isFinal: true }))
        );
        ws.readyState = MockWebSocket.CLOSED;
        ws.emit("close", 1000, Buffer.from(""));
        return true;
      }
      return true;
    };

    const node = new RealtimeTextToSpeechNode();
    const emitted: Array<Record<string, unknown>> = [];

    await node.run(
      {
        async *any() {
          yield ["chunk", { content: "", done: true }] as [string, unknown];
        },
        async *stream() {},
        async first() {
          return undefined;
        }
      },
      {
        async emit(_slot: string, value: unknown) {
          const item = value as Record<string, unknown>;
          if (item.content === "chunk-1") {
            await new Promise((r) => setTimeout(r, 25));
          }
          emitted.push(item);
        },
        complete() {}
      }
    );

    expect(emitted.map((c) => [c.content, c.done])).toEqual([
      ["chunk-1", false],
      ["chunk-2", false],
      ["", true]
    ]);
  });

  it("rejects on ElevenLabs JSON error frames and abnormal WebSocket close codes", async () => {
    mockConfig.onSend = (ws, parsed) => {
      if (parsed.text === "") {
        ws.emit(
          "message",
          Buffer.from(
            JSON.stringify({
              error: "invalid_voice",
              message: "Voice not found"
            })
          )
        );
        return true;
      }
      return true;
    };

    const node = new RealtimeTextToSpeechNode();
    await expect(
      node.run(
        {
          async *any() {
            yield ["chunk", { content: "", done: true }] as [string, unknown];
          },
          async *stream() {},
          async first() {
            return undefined;
          }
        },
        {
          async emit() {},
          complete() {}
        }
      )
    ).rejects.toThrow("ElevenLabs TTS error: invalid_voice: Voice not found");
    expect(wsInstances[0].closedCount).toBe(1);

    wsInstances.length = 0;
    mockConfig.onSend = (ws, parsed) => {
      if (parsed.text === "") {
        ws.readyState = MockWebSocket.CLOSED;
        ws.emit("close", 1008, Buffer.from("Policy Violation"));
        return true;
      }
      return true;
    };

    await expect(
      node.run(
        {
          async *any() {
            yield ["chunk", { content: "", done: true }] as [string, unknown];
          },
          async *stream() {},
          async first() {
            return undefined;
          }
        },
        {
          async emit() {},
          complete() {}
        }
      )
    ).rejects.toThrow("closed abnormally (code 1008: Policy Violation)");
  });

  it("avoids unhandled rejections when consumer errors during producer wait and closes WS on producer throw", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);

    try {
      mockConfig.onSend = (ws, parsed) => {
        if (parsed.text === " ") {
          setTimeout(() => {
            ws.emit("error", new Error("socket boom"));
          }, 5);
          return true;
        }
        return true;
      };

      const node = new RealtimeTextToSpeechNode();
      await expect(
        node.run(
          {
            async *any() {
              await new Promise((r) => setTimeout(r, 40));
              yield ["chunk", { content: "late", done: false }] as [
                string,
                unknown
              ];
            },
            async *stream() {},
            async first() {
              return undefined;
            }
          },
          {
            async emit() {},
            complete() {}
          }
        )
      ).rejects.toThrow("socket boom");

      expect(wsInstances[0].closedCount).toBe(1);
      await new Promise((r) => setTimeout(r, 20));
      expect(unhandled).toEqual([]);

      // Producer throw closes WebSocket without leaking it.
      wsInstances.length = 0;
      mockConfig.onSend = undefined;
      await expect(
        node.run(
          {
            async *any() {
              yield ["chunk", { content: "hi", done: false }] as [
                string,
                unknown
              ];
              throw new Error("producer boom");
            },
            async *stream() {},
            async first() {
              return undefined;
            }
          },
          {
            async emit() {},
            complete() {}
          }
        )
      ).rejects.toThrow("producer boom");

      expect(wsInstances[0].closedCount).toBe(1);
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("rejects if WebSocket closes before opening", async () => {
    mockConfig.onConstruct = (ws) => {
      setTimeout(() => {
        ws.readyState = MockWebSocket.CLOSED;
        ws.emit("close", 1006, Buffer.from("connection reset"));
      }, 0);
    };

    const node = new RealtimeTextToSpeechNode();
    await expect(
      node.run(
        {
          async *any() {},
          async *stream() {},
          async first() {
            return undefined;
          }
        },
        {
          async emit() {},
          complete() {}
        }
      )
    ).rejects.toThrow("closed before opening (code 1006: connection reset)");
  });

  it("aborts during handshake, streaming, or finalization when context.signal aborts", async () => {
    // 1. Abort while waiting for handshake open.
    mockConfig.onConstruct = () => {
      // Never emit open.
    };
    const connectAbort = new AbortController();
    const node = new RealtimeTextToSpeechNode();
    const connectRun = node.run(
      {
        async *any() {},
        async *stream() {},
        async first() {
          return undefined;
        }
      },
      {
        async emit() {},
        complete() {}
      },
      { signal: connectAbort.signal, getSecret: async () => "test-key" } as never
    );
    await new Promise((r) => setTimeout(r, 10));
    connectAbort.abort(new Error("user cancelled connect"));
    await expect(connectRun).rejects.toThrow("user cancelled connect");
    expect(wsInstances[0].terminatedCount + wsInstances[0].closedCount).toBeGreaterThan(0);

    // 2. Abort while waiting for finalization (isFinal never arrives).
    wsInstances.length = 0;
    mockConfig.onConstruct = undefined;
    mockConfig.onSend = (_ws, parsed) => parsed.text === "";
    const finalizeAbort = new AbortController();
    const finalizeRun = node.run(
      {
        async *any() {
          yield ["chunk", { content: "hi", done: false }] as [string, unknown];
          yield ["chunk", { content: "", done: true }] as [string, unknown];
        },
        async *stream() {},
        async first() {
          return undefined;
        }
      },
      {
        async emit() {},
        complete() {}
      },
      { signal: finalizeAbort.signal, getSecret: async () => "test-key" } as never
    );
    await new Promise((r) => setTimeout(r, 15));
    finalizeAbort.abort(new Error("user cancelled finalize"));
    await expect(finalizeRun).rejects.toThrow("user cancelled finalize");
    expect(wsInstances[0].closedCount + wsInstances[0].terminatedCount).toBeGreaterThan(0);
  });

  it("times out bounded handshake and finalization waits when provider stalls", async () => {
    vi.useFakeTimers();
    try {
      // 1. Handshake never opens.
      mockConfig.onConstruct = () => {};
      const node = new RealtimeTextToSpeechNode();
      const connectRun = node.run(
        {
          async *any() {},
          async *stream() {},
          async first() {
            return undefined;
          }
        },
        {
          async emit() {},
          complete() {}
        }
      );
      let connectErr: unknown;
      const connectSettled = connectRun.catch((err: unknown) => {
        connectErr = err;
      });
      await vi.advanceTimersByTimeAsync(TTS_CONNECT_TIMEOUT_MS + 100);
      await connectSettled;
      expect(connectErr).toBeInstanceOf(Error);
      expect((connectErr as Error).message).toMatch(/timed out while connecting/i);
      expect(vi.getTimerCount()).toBe(0);

      // 2. Provider opens but never sends isFinal after EOS.
      wsInstances.length = 0;
      mockConfig.onConstruct = undefined;
      mockConfig.onSend = (_ws, parsed) => parsed.text === "";
      const finalizeRun = node.run(
        {
          async *any() {
            yield ["chunk", { content: "hi", done: false }] as [string, unknown];
            yield ["chunk", { content: "", done: true }] as [string, unknown];
          },
          async *stream() {},
          async first() {
            return undefined;
          }
        },
        {
          async emit() {},
          complete() {}
        }
      );
      let finalizeErr: unknown;
      const finalizeSettled = finalizeRun.catch((err: unknown) => {
        finalizeErr = err;
      });
      await vi.advanceTimersByTimeAsync(TTS_FINALIZE_TIMEOUT_MS + 500);
      await finalizeSettled;
      expect(finalizeErr).toBeInstanceOf(Error);
      expect((finalizeErr as Error).message).toMatch(/timed out waiting for final audio/i);
      expect(wsInstances[0].closedCount).toBeGreaterThan(0);
      await vi.advanceTimersByTimeAsync(10);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ASTRA-R2-PKG-17: rejects when WebSocket closes with code 1000 without emitting isFinal", async () => {
    mockConfig.onSend = (ws, parsed) => {
      if (parsed.text === "") {
        setTimeout(() => {
          ws.readyState = MockWebSocket.CLOSED;
          ws.emit("close", 1000, Buffer.from(""));
        }, 0);
        return true;
      }
      return false;
    };

    const node = new RealtimeTextToSpeechNode();
    const emitted: Array<Record<string, unknown>> = [];

    await expect(
      node.run(
        {
          async *any() {
            yield ["chunk", { content: "hello", done: false }] as [string, unknown];
            yield ["chunk", { content: "", done: true }] as [string, unknown];
          },
          async *stream() {},
          async first() {
            return undefined;
          }
        },
        {
          async emit(_slot: string, value: unknown) {
            emitted.push(value as Record<string, unknown>);
          },
          complete() {}
        }
      )
    ).rejects.toThrow(/closed before final audio chunk was received/i);
    expect(emitted.some((c) => c.done === true)).toBe(false);
  });

  it("ASTRA-R2-PKG-18: handles long streaming input without retaining per-chunk stop handlers", async () => {
    const node = new RealtimeTextToSpeechNode();
    const emitted: Array<Record<string, unknown>> = [];
    const totalChunks = 500;

    await node.run(
      {
        async *any() {
          for (let i = 0; i < totalChunks; i++) {
            yield ["chunk", { content: `word${i}`, done: false }] as [string, unknown];
          }
          yield ["chunk", { content: "", done: true }] as [string, unknown];
        },
        async *stream() {},
        async first() {
          return undefined;
        }
      },
      {
        async emit(_slot: string, value: unknown) {
          emitted.push(value as Record<string, unknown>);
        },
        complete() {}
      }
    );

    expect(sentMessages.filter((m) => String(m.text ?? "").startsWith("word"))).toHaveLength(
      totalChunks
    );
    expect(emitted.some((c) => c.done === true)).toBe(true);
  });
});
