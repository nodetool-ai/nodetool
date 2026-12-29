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
  nextInputOrStop,
  RealtimeAgentNode,
  RealtimeTranscriptionNode,
  StopSignal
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

  it("encodes native Float32Array audio chunks as PCM16 base64 rather than decimal strings", async () => {
    MockWebSocket.reply = (event) => {
      if (event.type === "input_audio_buffer.commit") {
        return [{ type: "response.done" }];
      }
      return [];
    };

    const node = new RealtimeAgentNode();
    const emitted: Emitted = [];
    const samples = new Float32Array([0.25, -0.5, 0.75]);
    const inputs = streamOf([
      {
        type: "chunk",
        content: samples,
        content_type: "audio",
        content_metadata: {
          encoding: "pcm16le",
          sample_rate: 24000,
          channels: 1
        },
        done: false
      }
    ]);

    await settle(node.run(inputs as any, collector(emitted) as any));

    const appended = sockets[0].sent.find(
      (e) => e.type === "input_audio_buffer.append"
    );
    expect(appended).toBeDefined();
    expect(String(appended?.audio)).not.toContain(",");
    const decoded = Buffer.from(String(appended?.audio), "base64");
    expect(decoded.byteLength).toBe(samples.length * 2);
    expect(decoded.readInt16LE(0)).toBe(Math.round(0.25 * 0x7fff));
    expect(decoded.readInt16LE(2)).toBe(Math.round(-0.5 * 0x7fff));
    expect(decoded.readInt16LE(4)).toBe(Math.round(0.75 * 0x7fff));
  });

  it("interrupts an idle input iterator immediately when the socket fails", async () => {
    MockWebSocket.reply = (event) => {
      if (event.type === "session.update") {
        return [{ type: "error", error: { message: "socket died while idle" } }];
      }
      return [];
    };

    let iteratorReturned = false;
    const idleInputs = {
      any() {
        return {
          [Symbol.asyncIterator]() {
            return {
              next() {
                return new Promise<IteratorResult<[string, unknown]>>(() => {});
              },
              return() {
                iteratorReturned = true;
                return Promise.resolve({ done: true as const, value: undefined });
              }
            };
          }
        };
      },
      async *stream() {},
      async first() {
        return undefined;
      }
    };

    const node = new RealtimeAgentNode();
    await expect(
      settle(node.run(idleInputs as any, collector([]) as any))
    ).rejects.toThrow(/OpenAI Realtime error: socket died while idle/);
    expect(iteratorReturned).toBe(true);
    expect(unhandled).toEqual([]);
  });

  it("waits for a later response.done after an earlier response already completed", async () => {
    let responseCount = 0;
    MockWebSocket.reply = (event, ws) => {
      if (event.type === "response.create") {
        responseCount += 1;
        if (responseCount === 1) {
          return [
            { type: "response.created", response: { id: "resp_1" } },
            { type: "response.text.delta", delta: "First." },
            { type: "response.done", response: { id: "resp_1" } }
          ];
        }
        // Second response arrives slowly after the input stream has ended.
        setTimeout(() => {
          ws.serverSend({ type: "response.created", response: { id: "resp_2" } });
          ws.serverSend({ type: "response.text.delta", delta: " Second." });
          ws.serverSend({ type: "response.done", response: { id: "resp_2" } });
        }, 200);
      }
      return [];
    };

    const node = new RealtimeAgentNode();
    node.assign({ voice: "none" });
    const emitted: Emitted = [];
    const inputs = streamOf(
      [
        { type: "chunk", content: "Turn 1", content_type: "text", done: false },
        { type: "chunk", content: "Turn 2", content_type: "text", done: false }
      ],
      50
    );

    await settle(node.run(inputs as any, collector(emitted) as any));

    expect(emitted[emitted.length - 1]).toEqual(["text", "First. Second."]);
  });

  it("rejects when a response times out instead of returning partial output", async () => {
    MockWebSocket.reply = (event) => {
      if (event.type === "response.create") {
        return [{ type: "response.text.delta", delta: "incomplete" }];
      }
      return [];
    };

    const node = new RealtimeAgentNode();
    node.assign({ voice: "none" });
    const emitted: Emitted = [];
    const inputs = streamOf([
      { type: "chunk", content: "Hello", content_type: "text", done: false }
    ]);

    const runPromise = node.run(inputs as any, collector(emitted) as any);
    let caught: unknown;
    const settled = runPromise.catch((err: unknown) => {
      caught = err;
    });
    await vi.advanceTimersByTimeAsync(11_000);
    await settled;
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toMatch(/timed out waiting for response completion/i);
  });

  it("ASTRA-R2-PKG-1: aborting a connecting socket retains a temporary error handler until close", async () => {
    const controller = new AbortController();
    const origClose = MockWebSocket.prototype.close;
    let closeInvoked = false;
    let delayedErrorEmitted = false;
    let errorListenersAtClose = -1;

    MockWebSocket.prototype.close = function (this: InstanceType<typeof MockWebSocket>) {
      closeInvoked = true;
      errorListenersAtClose = this.listenerCount("error");
      this.readyState = MockWebSocket.CLOSED;
      // Simulate ws abortHandshake() emitting an async 'error' before 'close'.
      setTimeout(() => {
        delayedErrorEmitted = true;
        this.emit("error", new Error("WebSocket was closed before the connection was established"));
        this.emit("close", 1006, Buffer.from(""));
      }, 5);
    };

    // Delay the open event by using a custom socket that stays CONNECTING.
    const node = new RealtimeAgentNode();
    try {
      const runPromise = node.run(
        streamOf([{ type: "chunk", content: "hi", content_type: "text", done: false }]) as any,
        collector([]) as any,
        { signal: controller.signal } as any
      );
      // Abort synchronously while socket is still CONNECTING (before 0ms open timer).
      await Promise.resolve();
      controller.abort(new Error("cancelled while connecting"));
      await expect(runPromise).rejects.toThrow(/cancelled while connecting/i);
      await vi.advanceTimersByTimeAsync(20);
      expect(closeInvoked).toBe(true);
      expect(errorListenersAtClose).toBeGreaterThan(0);
      expect(delayedErrorEmitted).toBe(true);
      expect(sockets[0].listenerCount("error")).toBe(0);
      expect(unhandled).toEqual([]);
    } finally {
      MockWebSocket.prototype.close = origClose;
    }
  });

  it("ASTRA-R2-PKG-2: rejects when socket closes prematurely while a response is outstanding", async () => {
    MockWebSocket.reply = (event, ws) => {
      if (event.type === "response.create") {
        setTimeout(() => {
          ws.serverSend({ type: "response.text.delta", delta: "partial" });
          ws.readyState = MockWebSocket.CLOSED;
          ws.emit("close", 1006, Buffer.from(""));
        }, 10);
      }
      return [];
    };

    const node = new RealtimeAgentNode();
    node.assign({ voice: "none" });
    const emitted: Emitted = [];
    const inputs = streamOf([
      { type: "chunk", content: "Hello", content_type: "text", done: false }
    ]);

    await expect(
      settle(node.run(inputs as any, collector(emitted) as any))
    ).rejects.toThrow(/closed before response completed/i);
    expect(emitted.some(([slot]) => slot === "text")).toBe(false);
    expect(
      emitted.some(([slot, val]) => slot === "chunk" && (val as { done?: boolean }).done)
    ).toBe(false);
  });

  it("ASTRA-R2-PKG-3: waits for response.created and response.done after a server VAD commit", async () => {
    MockWebSocket.reply = (event, ws) => {
      if (event.type === "input_audio_buffer.append") {
        // Server VAD commits immediately, but response.created arrives after input ends.
        ws.serverSend({ type: "input_audio_buffer.committed" });
        setTimeout(() => {
          ws.serverSend({ type: "response.created", response: { id: "resp_vad_1" } });
          ws.serverSend({ type: "response.text.delta", delta: "VAD reply" });
          ws.serverSend({ type: "response.done", response: { id: "resp_vad_1" } });
        }, 120);
      }
      return [];
    };

    const node = new RealtimeAgentNode();
    node.assign({ voice: "none" });
    const emitted: Emitted = [];
    const inputs = streamOf([
      {
        type: "chunk",
        content: Buffer.from([0, 0]).toString("base64"),
        content_type: "audio",
        done: false
      }
    ]);

    await settle(node.run(inputs as any, collector(emitted) as any));
    expect(sockets[0].sent.filter((e) => e.type === "input_audio_buffer.commit")).toHaveLength(0);
    expect(emitted[emitted.length - 1]).toEqual(["text", "VAD reply"]);
  });

  it("ASTRA-R2-PKG-18: nextInputOrStop detaches listeners after each chunk", async () => {
    const stop = new StopSignal();
    let maxListeners = 0;
    const totalChunks = 500;
    let index = 0;
    const iter: AsyncIterator<number> = {
      async next() {
        maxListeners = Math.max(maxListeners, stop.listenerCount);
        if (index < totalChunks) {
          index += 1;
          return { done: false, value: index };
        }
        return { done: true, value: undefined };
      }
    };

    let readCount = 0;
    while (true) {
      const res = await nextInputOrStop(iter, stop);
      if (res === null || res.done) break;
      readCount += 1;
      expect(stop.listenerCount).toBe(0);
    }
    expect(readCount).toBe(totalChunks);
    expect(maxListeners).toBeLessThanOrEqual(1);
    expect(stop.listenerCount).toBe(0);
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

  it("encodes native Float32Array stereo audio chunks to mono PCM16 base64", async () => {
    MockWebSocket.reply = (event) => {
      if (event.type === "input_audio_buffer.commit") {
        return [
          { type: "input_audio_buffer.committed" },
          {
            type: "conversation.item.input_audio_transcription.completed",
            transcript: "native audio ok"
          }
        ];
      }
      return [];
    };

    const node = new RealtimeTranscriptionNode();
    const emitted: Emitted = [];
    // Stereo interleaved: frame0=(0.5, 0.5) -> 0.5, frame1=(-1.0, 0.0) -> -0.5
    const stereo = new Float32Array([0.5, 0.5, -1.0, 0.0]);
    const inputs = streamOf([
      {
        type: "chunk",
        content: stereo,
        content_type: "audio",
        content_metadata: {
          encoding: "pcm16le",
          sample_rate: 24000,
          channels: 2
        },
        done: false
      }
    ]);

    await settle(node.run(inputs as any, collector(emitted) as any));

    const appended = sockets[0].sent.find(
      (e) => e.type === "input_audio_buffer.append"
    );
    const pcm = Buffer.from(String(appended?.audio), "base64");
    expect(pcm.byteLength).toBe(4);
    expect(pcm.readInt16LE(0)).toBe(Math.round(0.5 * 0x7fff));
    expect(pcm.readInt16LE(2)).toBe(Math.round(-0.5 * 0x7fff));
    expect(emitted[emitted.length - 1]).toEqual(["text", "native audio ok"]);
  });

  it("interrupts an idle input iterator immediately on socket error", async () => {
    MockWebSocket.reply = (event) => {
      if (event.type === "session.update") {
        return [{ type: "error", error: { message: "stt idle failure" } }];
      }
      return [];
    };

    let returned = false;
    const idleInputs = {
      any() {
        return {
          [Symbol.asyncIterator]() {
            return {
              next() {
                return new Promise<IteratorResult<[string, unknown]>>(() => {});
              },
              return() {
                returned = true;
                return Promise.resolve({ done: true as const, value: undefined });
              }
            };
          }
        };
      },
      async *stream() {},
      async first() {
        return undefined;
      }
    };

    const node = new RealtimeTranscriptionNode();
    await expect(
      settle(node.run(idleInputs as any, collector([]) as any))
    ).rejects.toThrow(/OpenAI Realtime error: stt idle failure/);
    expect(returned).toBe(true);
    expect(unhandled).toEqual([]);
  });

  it("rejects instead of returning partial transcript when final transcription times out", async () => {
    MockWebSocket.reply = (event) => {
      if (event.type === "input_audio_buffer.commit") {
        return [{ type: "input_audio_buffer.committed" }];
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

    const runPromise = node.run(inputs as any, collector(emitted) as any);
    let caught: unknown;
    const settled = runPromise.catch((err: unknown) => {
      caught = err;
    });
    await vi.advanceTimersByTimeAsync(6000);
    await settled;
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toMatch(/timed out waiting for final transcript/i);
    expect(emitted.some(([slot]) => slot === "text")).toBe(false);
  });

  it("waits for the final committed segment even when an earlier segment completes first", async () => {
    let appends = 0;
    MockWebSocket.reply = (event, ws) => {
      if (event.type === "input_audio_buffer.append") {
        appends += 1;
        if (appends === 1) {
          // Server VAD commits segment 1 immediately, but its transcript lags.
          return [{ type: "input_audio_buffer.committed" }];
        }
      }
      if (event.type === "input_audio_buffer.commit") {
        // Segment 1 finishes BEFORE segment 2's committed ack arrives.
        setTimeout(() => {
          ws.serverSend({
            type: "conversation.item.input_audio_transcription.completed",
            transcript: "first part"
          });
        }, 10);
        setTimeout(() => {
          ws.serverSend({ type: "input_audio_buffer.committed" });
        }, 30);
        setTimeout(() => {
          ws.serverSend({
            type: "conversation.item.input_audio_transcription.completed",
            transcript: "second part"
          });
        }, 60);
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
        },
        {
          type: "chunk",
          content: Buffer.from([3, 4]).toString("base64"),
          content_type: "audio",
          done: false
        }
      ],
      20
    );

    await settle(node.run(inputs as any, collector(emitted) as any));
    expect(emitted[emitted.length - 1]).toEqual(["text", "first part second part"]);
  });

  it("ASTRA-R2-PKG-2: rejects when transcription socket closes prematurely before final transcript", async () => {
    MockWebSocket.reply = (event, ws) => {
      if (event.type === "input_audio_buffer.commit") {
        setTimeout(() => {
          ws.serverSend({ type: "input_audio_buffer.committed" });
          ws.readyState = MockWebSocket.CLOSED;
          ws.emit("close", 1006, Buffer.from(""));
        }, 10);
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

    await expect(
      settle(node.run(inputs as any, collector(emitted) as any))
    ).rejects.toThrow(/closed before final transcript completed/i);
    expect(emitted.some(([slot]) => slot === "text")).toBe(false);
    expect(
      emitted.some(([slot, val]) => slot === "chunk" && (val as { done?: boolean }).done)
    ).toBe(false);
  });
});
