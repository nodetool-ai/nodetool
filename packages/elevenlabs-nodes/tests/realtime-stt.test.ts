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
  wsInstances,
  mockConfig,
  MockWebSocket
} = await vi.hoisted(async () => {
  const { EventEmitter } = await import("node:events");

  const sentMessages: Array<Record<string, unknown>> = [];
  const lifecycleEvents: string[] = [];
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

    constructor(_url: string, _opts?: Record<string, unknown>) {
      super();
      wsInstances.push(this);

      if (mockConfig.onConstruct) {
        mockConfig.onConstruct(this);
        return;
      }

      setTimeout(() => {
        this.readyState = MockWebSocket.OPEN;
        this.emit("open");
        setTimeout(() => {
          this.emit(
            "message",
            Buffer.from(JSON.stringify({ message_type: "session_started" }))
          );
        }, 0);
      }, 0);
    }

    send(payload: string): void {
      const parsed = JSON.parse(payload) as Record<string, unknown>;
      sentMessages.push(parsed);

      if (mockConfig.onSend?.(this, parsed)) {
        return;
      }

      if (parsed.commit === true) {
        lifecycleEvents.push("commit");
        setTimeout(() => {
          this.emit(
            "message",
            Buffer.from(
              JSON.stringify({
                message_type: "committed_transcript",
                text: "final transcript"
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
    wsInstances,
    mockConfig,
    MockWebSocket
  };
});

vi.mock("ws", () => ({
  WebSocket: MockWebSocket
}));

import { RealtimeSpeechToTextNode } from "../src/nodes/realtime-stt.js";

describe("RealtimeSpeechToTextNode", () => {
  const originalApiKey = process.env.ELEVENLABS_API_KEY;

  beforeEach(() => {
    process.env.ELEVENLABS_API_KEY = "test-key";
    sentMessages.length = 0;
    lifecycleEvents.length = 0;
    wsInstances.length = 0;
    mockConfig.onConstruct = undefined;
    mockConfig.onSend = undefined;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalApiKey === undefined) {
      delete process.env.ELEVENLABS_API_KEY;
    } else {
      process.env.ELEVENLABS_API_KEY = originalApiKey;
    }
  });

  it("flushes the final segment before closing and clears the flush timeout", async () => {
    const clearTimeoutSpy = vi.spyOn(globalThis, "clearTimeout");
    const node = new RealtimeSpeechToTextNode();
    const emitted: Array<Record<string, unknown>> = [];

    await node.run(
      {
        async *any() {
          yield [
            "chunk",
            { content: "YWJj", content_type: "audio", done: false }
          ] as [string, unknown];
          yield [
            "chunk",
            { content: "", content_type: "audio", done: true }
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

    expect(clearTimeoutSpy).toHaveBeenCalled();
    expect(sentMessages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          message_type: "input_audio_chunk",
          audio_base_64: "YWJj",
          commit: false
        }),
        expect.objectContaining({
          message_type: "input_audio_chunk",
          audio_base_64: "",
          commit: true
        })
      ])
    );
    expect(lifecycleEvents).toEqual(["commit", "close"]);
    expect(emitted).toEqual([
      {
        type: "chunk",
        content: "final transcript",
        done: false,
        content_type: "text"
      },
      {
        type: "chunk",
        content: "",
        done: true,
        content_type: "text"
      }
    ]);
  });

  it("handles pipelined session_started and transcript frames emitted synchronously on open", async () => {
    mockConfig.onConstruct = (ws) => {
      setTimeout(() => {
        ws.readyState = MockWebSocket.OPEN;
        ws.emit("open");
        // Emitted synchronously in the same tick as open (TCP coalescing).
        ws.emit(
          "message",
          Buffer.from(JSON.stringify({ message_type: "session_started" }))
        );
        ws.emit(
          "message",
          Buffer.from(
            JSON.stringify({
              message_type: "partial_transcript",
              text: "early partial"
            })
          )
        );
      }, 0);
    };

    const node = new RealtimeSpeechToTextNode();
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
          emitted.push(value as Record<string, unknown>);
        },
        complete() {}
      }
    );

    expect(emitted.map((c) => [c.content, c.done])).toEqual([
      ["early partial", false],
      ["final transcript", false],
      ["", true]
    ]);
  });

  it("rejects instead of hanging when WebSocket closes or errors during handshake", async () => {
    // Case 1: close before open
    mockConfig.onConstruct = (ws) => {
      setTimeout(() => {
        ws.readyState = MockWebSocket.CLOSED;
        ws.emit("close", 1006, Buffer.from("reset"));
      }, 0);
    };

    const node = new RealtimeSpeechToTextNode();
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
    ).rejects.toThrow("closed before session started (code 1006: reset)");

    // Case 2: open followed by close before session_started
    mockConfig.onConstruct = (ws) => {
      setTimeout(() => {
        ws.readyState = MockWebSocket.OPEN;
        ws.emit("open");
        ws.readyState = MockWebSocket.CLOSED;
        ws.emit("close", 1008, Buffer.from("Unauthorized"));
      }, 0);
    };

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
    ).rejects.toThrow("closed before session started (code 1008: Unauthorized)");

    // Case 3: auth_error JSON frame instead of session_started
    wsInstances.length = 0;
    mockConfig.onConstruct = (ws) => {
      setTimeout(() => {
        ws.readyState = MockWebSocket.OPEN;
        ws.emit("open");
        ws.emit(
          "message",
          Buffer.from(
            JSON.stringify({
              message_type: "auth_error",
              error: "Invalid API key"
            })
          )
        );
      }, 0);
    };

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
    ).rejects.toThrow("Transcription error: Invalid API key");
    expect(wsInstances[0].closedCount).toBe(1);
  });

  it("serializes async transcript emit calls so close never overtakes in-flight chunks", async () => {
    mockConfig.onSend = (ws, parsed) => {
      if (parsed.commit === true) {
        ws.emit(
          "message",
          Buffer.from(
            JSON.stringify({
              message_type: "partial_transcript",
              text: "first"
            })
          )
        );
        ws.emit(
          "message",
          Buffer.from(
            JSON.stringify({
              message_type: "committed_transcript",
              text: "second"
            })
          )
        );
        ws.readyState = MockWebSocket.CLOSED;
        ws.emit("close", 1000, Buffer.from(""));
        return true;
      }
      return false;
    };

    const node = new RealtimeSpeechToTextNode();
    const emitted: Array<Record<string, unknown>> = [];

    await node.run(
      {
        async *any() {
          yield [
            "chunk",
            { content: "YWJj", content_type: "audio", done: false }
          ] as [string, unknown];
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
          if (item.content === "first") {
            await new Promise((r) => setTimeout(r, 25));
          }
          emitted.push(item);
        },
        complete() {}
      }
    );

    expect(emitted.map((c) => [c.content, c.done])).toEqual([
      ["first", false],
      ["second", false],
      ["", true]
    ]);
  });

  it("avoids unhandled rejections when consumer fails during producer wait and closes WS on errors", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);

    try {
      // Consumer receives server error while producer awaits next chunk.
      mockConfig.onConstruct = (ws) => {
        setTimeout(() => {
          ws.readyState = MockWebSocket.OPEN;
          ws.emit("open");
          ws.emit(
            "message",
            Buffer.from(JSON.stringify({ message_type: "session_started" }))
          );
          setTimeout(() => {
            ws.emit(
              "message",
              Buffer.from(
                JSON.stringify({
                  message_type: "quota_error",
                  error: "Quota exceeded"
                })
              )
            );
          }, 5);
        }, 0);
      };

      const node = new RealtimeSpeechToTextNode();
      await expect(
        node.run(
          {
            async *any() {
              await new Promise((r) => setTimeout(r, 40));
              yield ["chunk", { content: "YWJj", done: false }] as [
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
      ).rejects.toThrow("Transcription error: Quota exceeded");

      expect(wsInstances[0].closedCount).toBe(1);
      await new Promise((r) => setTimeout(r, 20));
      expect(unhandled).toEqual([]);

      // Producer throws -> WebSocket is closed and error propagates.
      wsInstances.length = 0;
      mockConfig.onConstruct = undefined;
      await expect(
        node.run(
          {
            async *any() {
              yield [
                "chunk",
                { content: "YWJj", content_type: "audio", done: false }
              ] as [string, unknown];
              throw new Error("mic failed");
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
      ).rejects.toThrow("mic failed");

      expect(wsInstances[0].closedCount).toBe(1);
      expect(unhandled).toEqual([]);

      // Abnormal server close before client closes -> rejects.
      wsInstances.length = 0;
      mockConfig.onSend = (ws) => {
        ws.readyState = MockWebSocket.CLOSED;
        ws.emit("close", 1011, Buffer.from("server crash"));
        return true;
      };
      await expect(
        node.run(
          {
            async *any() {
              yield [
                "chunk",
                { content: "YWJj", content_type: "audio", done: false }
              ] as [string, unknown];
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
      ).rejects.toThrow("closed abnormally (code 1011: server crash)");
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });
});
