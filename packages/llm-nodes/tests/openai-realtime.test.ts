import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { sockets, MockWebSocket } = await vi.hoisted(async () => {
  const { EventEmitter } = await import("node:events");

  type Reply = (
    sent: Record<string, unknown>,
    socket: MockWebSocket
  ) => Array<Record<string, unknown>>;

  class MockWebSocket extends EventEmitter {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSED = 3;
    static reply: Reply = () => [];

    readyState = MockWebSocket.CONNECTING;
    readonly sent: Array<Record<string, unknown>> = [];

    constructor(
      readonly url: string,
      readonly opts?: { headers?: Record<string, string> }
    ) {
      super();
      sockets.push(this);
      setTimeout(() => {
        this.readyState = MockWebSocket.OPEN;
        this.emit("open");
      }, 0);
    }

    serverSend(event: Record<string, unknown>): void {
      this.emit("message", Buffer.from(JSON.stringify(event)));
    }

    send(payload: string): void {
      const event = JSON.parse(payload) as Record<string, unknown>;
      this.sent.push(event);
      const replies = MockWebSocket.reply(event, this);
      for (const reply of replies) {
        setTimeout(() => this.serverSend(reply), 0);
      }
    }

    close(): void {
      this.readyState = MockWebSocket.CLOSED;
      setTimeout(() => this.emit("close", 1000, Buffer.from("")), 0);
    }
  }

  const sockets: MockWebSocket[] = [];
  return { sockets, MockWebSocket };
});

vi.mock("ws", () => ({ WebSocket: MockWebSocket }));

import {
  RealtimeAgentNode,
  RealtimeTranscriptionNode
} from "../src/nodes/openai.js";

type Emitted = Array<[string, unknown]>;

function streamOf(items: unknown[], delayMs = 0) {
  return {
    async *any() {
      for (const item of items) {
        if (delayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, delayMs));
        }
        yield ["chunk", item] as [string, unknown];
      }
    },
    async *stream() {},
    async first() {
      return undefined;
    }
  };
}

function collector(emitted: Emitted, delayMs = 0) {
  return {
    async emit(slot: string, value: unknown) {
      if (delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
      emitted.push([slot, value]);
    },
    complete() {}
  };
}

async function settle<T>(promise: Promise<T>): Promise<T> {
  let done = false;
  let result: { ok: true; value: T } | { ok: false; error: unknown } = {
    ok: false,
    error: new Error("unsettled")
  };
  promise.then(
    (value) => {
      done = true;
      result = { ok: true, value };
    },
    (error: unknown) => {
      done = true;
      result = { ok: false, error };
    }
  );
  for (let i = 0; i < 500 && !done; i++) {
    await vi.advanceTimersByTimeAsync(10);
  }
  if (!done) throw new Error("run did not settle");
  if (!result.ok) throw result.error;
  return result.value;
}

describe("RealtimeAgentNode", () => {
  const originalKey = process.env.OPENAI_API_KEY;
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => {
    unhandled.push(reason);
  };

  beforeEach(() => {
    vi.useFakeTimers();
    process.env.OPENAI_API_KEY = "test-key";
    sockets.length = 0;
    unhandled.length = 0;
    MockWebSocket.reply = () => [];
    process.on("unhandledRejection", onUnhandled);
  });

  afterEach(() => {
    process.off("unhandledRejection", onUnhandled);
    vi.useRealTimers();
    if (originalKey === undefined) {
      delete process.env.OPENAI_API_KEY;
    } else {
      process.env.OPENAI_API_KEY = originalKey;
    }
  });

  it("does not send empty audio commit on text-only sessions and clears its wait timer", async () => {
    MockWebSocket.reply = (event) => {
      if (event.type === "response.create") {
        return [
          { type: "response.text.delta", delta: "Hello" },
          { type: "response.text.delta", delta: " world" },
          { type: "response.done" }
        ];
      }
      if (event.type === "input_audio_buffer.commit") {
        return [
          {
            type: "error",
            error: { message: "buffer too small" }
          }
        ];
      }
      return [];
    };

    const node = new RealtimeAgentNode();
    node.assign({ voice: "none" });
    const emitted: Emitted = [];
    const inputs = streamOf([
      { type: "chunk", content: "Hi", content_type: "text", done: false },
      { type: "chunk", content: "", content_type: "text", done: true }
    ]);

    await settle(node.run(inputs as any, collector(emitted) as any));

    expect(sockets).toHaveLength(1);
    const types = sockets[0].sent.map((e) => e.type);
    expect(types).toContain("conversation.item.create");
    expect(types).toContain("response.create");
    expect(types).not.toContain("input_audio_buffer.commit");

    // Advance past close's 0ms callback; no 10s wait timer should remain.
    await vi.advanceTimersByTimeAsync(1);
    expect(vi.getTimerCount()).toBe(0);

    expect(emitted).toEqual([
      ["chunk", { type: "chunk", content: "Hello", done: false, content_type: "text" }],
      ["chunk", { type: "chunk", content: " world", done: false, content_type: "text" }],
      ["chunk", { type: "chunk", content: "", done: true, content_type: "text" }],
      ["text", "Hello world"]
    ]);
    expect(unhandled).toEqual([]);
  });

  it("drains slow delta emits in order before emitting done and text", async () => {
    MockWebSocket.reply = (event) => {
      if (event.type === "response.create") {
        return [
          { type: "response.text.delta", delta: "first" },
          { type: "response.text.delta", delta: "second" },
          { type: "response.done" }
        ];
      }
      return [];
    };

    const node = new RealtimeAgentNode();
    const emitted: Emitted = [];
    const inputs = streamOf([
      { type: "chunk", content: "go", content_type: "text", done: false }
    ]);

    await settle(node.run(inputs as any, collector(emitted, 25) as any));

    expect(emitted.map(([slot, val]) => [slot, typeof val === "string" ? val : (val as any).content ?? ""])).toEqual([
      ["chunk", "first"],
      ["chunk", "second"],
      ["chunk", ""],
      ["text", "firstsecond"]
    ]);
    expect((emitted[2][1] as { done: boolean }).done).toBe(true);
  });

  it("surfaces server errors during input streaming without unhandled rejections", async () => {
    MockWebSocket.reply = (event) => {
      if (event.type === "session.update") {
        return [{ type: "error", error: { message: "invalid session" } }];
      }
      return [];
    };

    const node = new RealtimeAgentNode();
    const emitted: Emitted = [];
    // Delayed input ensures the error arrives while producer awaits inputs.any().
    const inputs = streamOf(
      [{ type: "chunk", content: "hi", content_type: "text", done: false }],
      50
    );

    await expect(
      settle(node.run(inputs as any, collector(emitted) as any))
    ).rejects.toThrow(/OpenAI Realtime error: invalid session/);
    await vi.advanceTimersByTimeAsync(10);
    expect(unhandled).toEqual([]);
  });

  it("commits audio when appended and skips duplicate commit after server VAD commit", async () => {
    MockWebSocket.reply = (event) => {
      if (event.type === "input_audio_buffer.commit") {
        return [
          {
            type: "response.audio.delta",
            delta: Buffer.from([1, 2, 3, 4]).toString("base64")
          },
          { type: "response.audio_transcript.delta", delta: "spoken" },
          { type: "response.done" }
        ];
      }
      return [];
    };

    const node = new RealtimeAgentNode();
    const emitted: Emitted = [];
    const inputs = streamOf([
      {
        type: "chunk",
        content: Buffer.from([0, 0]).toString("base64"),
        content_type: "audio",
        done: false
      }
    ]);

    await settle(node.run(inputs as any, collector(emitted, 10) as any));

    const types = sockets[0].sent.map((e) => e.type);
    expect(types.filter((t) => t === "input_audio_buffer.commit")).toHaveLength(1);
    const doneIdx = emitted.findIndex(
      ([slot, val]) => slot === "chunk" && (val as { done?: boolean }).done
    );
    const audioIdx = emitted.findIndex(([slot]) => slot === "audio");
    expect(audioIdx).toBeGreaterThanOrEqual(0);
    expect(audioIdx).toBeLessThan(doneIdx);
    expect(emitted[emitted.length - 1]).toEqual(["text", "spoken"]);
  });
});

describe("RealtimeTranscriptionNode", () => {
  const originalKey = process.env.OPENAI_API_KEY;
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => {
    unhandled.push(reason);
  };

  beforeEach(() => {
    vi.useFakeTimers();
    process.env.OPENAI_API_KEY = "test-key";
    sockets.length = 0;
    unhandled.length = 0;
    MockWebSocket.reply = () => [];
    process.on("unhandledRejection", onUnhandled);
  });

  afterEach(() => {
    process.off("unhandledRejection", onUnhandled);
    vi.useRealTimers();
    if (originalKey === undefined) {
      delete process.env.OPENAI_API_KEY;
    } else {
      process.env.OPENAI_API_KEY = originalKey;
    }
  });

  it("transcribes audio, drains slow emits before done/text, and clears its wait timer", async () => {
    MockWebSocket.reply = (event) => {
      if (event.type === "input_audio_buffer.commit") {
        return [
          {
            type: "conversation.item.input_audio_transcription.completed",
            transcript: "hello world"
          }
        ];
      }
      return [];
    };

    const node = new RealtimeTranscriptionNode();
    const emitted: Emitted = [];
    const inputs = streamOf([
      {
        type: "chunk",
        content: Buffer.from([1, 2]).toString("base64"),
        content_type: "audio",
        done: false
      }
    ]);

    await settle(node.run(inputs as any, collector(emitted, 20) as any));

    await vi.advanceTimersByTimeAsync(1);
    expect(vi.getTimerCount()).toBe(0);
    expect(emitted).toEqual([
      [
        "chunk",
        { type: "chunk", content: "hello world", done: false, content_type: "text" }
      ],
      ["chunk", { type: "chunk", content: "", done: true, content_type: "text" }],
      ["text", "hello world"]
    ]);
    expect(unhandled).toEqual([]);
  });

  it("skips empty commit and timeout when no audio is received", async () => {
    const node = new RealtimeTranscriptionNode();
    const emitted: Emitted = [];
    const inputs = streamOf([
      { type: "chunk", content: "ignored", content_type: "text", done: false }
    ]);

    await settle(node.run(inputs as any, collector(emitted) as any));

    const types = sockets[0].sent.map((e) => e.type);
    expect(types).not.toContain("input_audio_buffer.commit");
    await vi.advanceTimersByTimeAsync(1);
    expect(vi.getTimerCount()).toBe(0);
    expect(emitted).toEqual([
      ["chunk", { type: "chunk", content: "", done: true, content_type: "text" }],
      ["text", ""]
    ]);
  });

  it("surfaces server errors during streaming without unhandled rejections", async () => {
    MockWebSocket.reply = (event) => {
      if (event.type === "session.update") {
        return [{ type: "error", error: { message: "bad transcription config" } }];
      }
      return [];
    };

    const node = new RealtimeTranscriptionNode();
    const emitted: Emitted = [];
    const inputs = streamOf(
      [
        {
          type: "chunk",
          content: Buffer.from([1, 2]).toString("base64"),
          content_type: "audio",
          done: false
        }
      ],
      50
    );

    await expect(
      settle(node.run(inputs as any, collector(emitted) as any))
    ).rejects.toThrow(/OpenAI Realtime error: bad transcription config/);
    await vi.advanceTimersByTimeAsync(10);
    expect(unhandled).toEqual([]);
  });
});
