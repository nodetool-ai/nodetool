import { chmod, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer as createTcpServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { Packr, unpack } from "msgpackr";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { WebSocket, WebSocketServer } from "ws";

import { startSidecar, type Sidecar } from "../src/composition.js";
import {
  dehydrateWireValue,
  FILE_REF_THRESHOLD_BYTES,
  hydrateWireArgs,
  ProviderWsBridge,
  type ProviderBridgeContext
} from "../src/provider-bridge.js";
import { FakeDaemon, fakeStore, freePort, TOKEN } from "./fake-daemon.js";

const packr = new Packr({ useRecords: false, encodeUndefinedAsNil: true });

const FAST_LINK = { probeIntervalMs: 20, probeTimeoutMs: 20, retryMs: 20, giveUpAfterMs: 60_000 };
const bearer = { Authorization: `Bearer ${TOKEN}` };

let sidecar: Sidecar;

beforeAll(async () => {
  const daemon = new FakeDaemon();
  sidecar = await startSidecar({
    config: { dataDir: "/tmp/data", port: await freePort(), token: TOKEN },
    connectDaemon: async () => daemon,
    storeOf: () => fakeStore(),
    exit: () => undefined,
    link: FAST_LINK,
    recoveryIntervalMs: 60_000
  });
  await vi.waitFor(async () => {
    const response = await fetch(`http://127.0.0.1:${sidecar.port}/health`);
    await response.arrayBuffer();
    expect(response.status).toBe(200);
  });
});

afterAll(async () => {
  await sidecar.stop();
});

describe("the sidecar provider bridge", () => {
  it("does not expose legacy HTTP /provider/* routes", async () => {
    const response = await fetch(`http://127.0.0.1:${sidecar.port}/provider/open`, {
      method: "POST",
      headers: { ...bearer, "content-type": "application/json" },
      body: JSON.stringify({ provider: "fake", args: {} })
    });
    await response.arrayBuffer();
    expect(response.status).toBe(404);
  });

  it("streams provider messages and binary image outputs over /ws using MsgPack", async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${sidecar.port}/ws`, { headers: bearer });
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });

    const frames: Array<Record<string, unknown>> = [];
    const waiters: Array<() => void> = [];
    ws.on("message", (raw, isBinary) => {
      expect(isBinary).toBe(true);
      const buf = Array.isArray(raw) ? Buffer.concat(raw) : Buffer.from(raw as ArrayBuffer);
      const msg = unpack(buf) as Record<string, unknown>;
      if (msg.type === "ping") return;
      frames.push(msg);
      for (const wake of waiters.splice(0)) wake();
    });

    const waitFor = async (predicate: () => boolean) => {
      while (!predicate()) {
        await new Promise<void>((resolve) => waiters.push(resolve));
      }
    };

    try {
      // 1. Push-streaming LLM messages over binary MsgPack
      ws.send(
        packr.pack({
          command: "provider_open",
          id: "open-1",
          provider: "fake",
          args: {
            model: "fake-model-v1",
            messages: [{ role: "user", content: "Hello over binary ws" }]
          }
        })
      );
      await waitFor(() => frames.some((f) => f.type === "provider_end"));
      const openReply = frames.find((f) => f.type === "provider_reply" && f.id === "open-1");
      expect(openReply?.ok).toBe(true);
      const cursor = openReply?.value as string;
      const chunks = frames.filter((f) => f.type === "provider_chunk" && f.cursor === cursor);
      expect(chunks.length).toBeGreaterThan(0);

      // 2. Non-streaming provider call over binary MsgPack
      ws.send(
        packr.pack({
          command: "provider_call",
          id: "msg-1",
          provider: "fake",
          method: "generateMessage",
          args: {
            model: "fake-model-v1",
            messages: [{ role: "user", content: "ping" }]
          }
        })
      );
      await waitFor(() => frames.some((f) => f.type === "provider_reply" && f.id === "msg-1"));
      const msgReply = frames.find((f) => f.type === "provider_reply" && f.id === "msg-1");
      expect(msgReply?.ok).toBe(true);
      expect((msgReply?.value as { role?: string } | undefined)?.role).toBe("assistant");

      // 3. Binary image generation returning raw Buffer/Uint8Array (no base64)
      ws.send(
        packr.pack({
          command: "provider_call",
          id: "img-1",
          provider: "fake",
          method: "runGeneration",
          args: {
            provider: "fake",
            capability: "text_to_image",
            model: "fake-image-v1",
            params: { prompt: "a binary lighthouse", width: 64, height: 64 }
          }
        })
      );
      await waitFor(() => frames.some((f) => f.type === "provider_reply" && f.id === "img-1"));
      const imgReply = frames.find((f) => f.type === "provider_reply" && f.id === "img-1");
      expect(imgReply?.ok).toBe(true);
      expect(imgReply?.value).toBeInstanceOf(Uint8Array);
      expect((imgReply?.value as Uint8Array | undefined)?.byteLength).toBeGreaterThan(0);

      // 4. Audio + catalog metadata helpers over binary MsgPack
      ws.send(
        packr.pack({
          command: "provider_call",
          id: "tts-support-1",
          provider: "fake",
          method: "supportsStreamingTTS",
          args: {}
        })
      );
      await waitFor(() => frames.some((f) => f.type === "provider_reply" && f.id === "tts-support-1"));
      const ttsSupport = frames.find((f) => f.type === "provider_reply" && f.id === "tts-support-1");
      expect(ttsSupport?.ok).toBe(true);
      expect(typeof ttsSupport?.value).toBe("boolean");

      ws.send(
        packr.pack({
          command: "provider_call",
          id: "models-1",
          provider: "fake",
          method: "getAvailableImageModels",
          args: {}
        })
      );
      await waitFor(() => frames.some((f) => f.type === "provider_reply" && f.id === "models-1"));
      const modelsReply = frames.find((f) => f.type === "provider_reply" && f.id === "models-1");
      expect(modelsReply?.ok).toBe(true);
      expect(Array.isArray(modelsReply?.value)).toBe(true);

      // 5. Streaming text_to_speech over provider_open
      ws.send(
        packr.pack({
          command: "provider_open",
          id: "tts-open-1",
          provider: "fake",
          stream: "text_to_speech",
          args: { model: "fake-tts-v1", text: "Hello audio" }
        })
      );
      await waitFor(() => frames.some((f) => f.type === "provider_reply" && f.id === "tts-open-1"));
      const ttsOpenReply = frames.find((f) => f.type === "provider_reply" && f.id === "tts-open-1");
      expect(ttsOpenReply?.ok).toBe(true);
      const ttsCursor = ttsOpenReply?.value as string;
      await waitFor(() =>
        frames.some(
          (f) => (f.type === "provider_end" || f.type === "provider_error") && f.cursor === ttsCursor
        )
      );
    } finally {
      ws.close();
    }
  });

  it("bridges bidirectional text and binary WebSocket frames over ProviderWsBridge", async () => {
    const upstream = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await new Promise<void>((resolve) => upstream.once("listening", () => resolve()));
    const address = upstream.address();
    if (!address || typeof address === "string") throw new Error("Expected numeric upstream port");

    upstream.on("connection", (client) => {
      client.on("message", (data, isBinary) => {
        if (isBinary) {
          const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
          client.send(Buffer.concat([Buffer.from([0xff]), bytes]), { binary: true });
        } else {
          client.send(`echo:${String(data)}`);
        }
      });
    });

    const sentFrames: Array<Record<string, unknown>> = [];
    const waiters: Array<() => void> = [];
    const bridge = new ProviderWsBridge(
      {
        store: fakeStore(),
        userId: "1",
        secret: async () => null,
        resolveProvider: async () =>
          ({
            openWebSocket: async () => new WebSocket(`ws://127.0.0.1:${address.port}`)
          }) as unknown as Awaited<ReturnType<ProviderBridgeContext["resolveProvider"]>>
      },
      async (message) => {
        sentFrames.push(message);
        for (const wake of waiters.splice(0)) wake();
      },
      () => undefined
    );

    const waitFor = async (predicate: () => boolean) => {
      while (!predicate()) {
        await new Promise<void>((resolve) => waiters.push(resolve));
      }
    };

    try {
      bridge.handle({
        command: "provider_open",
        id: "ws-open-1",
        provider: "openai",
        stream: "websocket",
        args: { endpoint: "realtime", model: "gpt-4o-mini-realtime-preview" }
      });
      await waitFor(() => sentFrames.some((f) => f.type === "provider_reply" && f.id === "ws-open-1"));
      const openReply = sentFrames.find((f) => f.type === "provider_reply" && f.id === "ws-open-1");
      expect(openReply?.ok).toBe(true);
      const cursor = openReply?.value as string;

      // Text round-trip
      bridge.handle({
        command: "provider_call",
        id: "ws-send-1",
        provider: "openai",
        method: "wsSend",
        args: { cursor, data: "hello" }
      });
      await waitFor(() => sentFrames.some((f) => f.type === "provider_chunk" && f.value === "echo:hello"));
      expect(sentFrames.find((f) => f.type === "provider_reply" && f.id === "ws-send-1")?.ok).toBe(true);

      // Binary round-trip
      bridge.handle({
        command: "provider_call",
        id: "ws-send-2",
        provider: "openai",
        method: "wsSend",
        args: { cursor, data: new Uint8Array([1, 2, 3]) }
      });
      await waitFor(() =>
        sentFrames.some((f) => f.type === "provider_chunk" && f.value instanceof Uint8Array)
      );
      const binChunk = sentFrames.find(
        (f) => f.type === "provider_chunk" && f.value instanceof Uint8Array
      );
      expect(binChunk?.value).toBeInstanceOf(Uint8Array);
      expect(binChunk?.value instanceof Uint8Array ? [...binChunk.value] : []).toEqual([0xff, 1, 2, 3]);

      // Close
      bridge.handle({ command: "provider_close", id: "ws-close-1", cursor });
      await waitFor(() => sentFrames.some((f) => f.type === "provider_reply" && f.id === "ws-close-1"));
      await bridge.closeAll();
    } finally {
      await new Promise<void>((resolve) => upstream.close(() => resolve()));
    }
  });

  it("hydrates __file__ and __asset__ wire refs and rejects unsafe paths", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sidecar-fileref-"));
    try {
      const sampleFile = join(dir, "sample.bin");
      await writeFile(sampleFile, new Uint8Array([10, 20, 30, 40]));

      const assetBytes = new Uint8Array([99, 98, 97]);
      const ctx: ProviderBridgeContext = {
        store: {
          ...fakeStore(),
          readAssetBytes: async ({ id }) =>
            id === "abc123"
              ? ({ asset: { id }, bytes: assetBytes } as unknown as Awaited<
                  ReturnType<NonNullable<ProviderBridgeContext["store"]["readAssetBytes"]>>
                >)
              : null
        },
        userId: "1",
        secret: async () => null,
        resolveProvider: async () => {
          throw new Error("unused");
        }
      };

      const raw = new Uint8Array([7, 8]);
      const hydrated = (await hydrateWireArgs(
        {
          direct: { __file__: sampleFile },
          nested: [{ asset: { __asset__: "asset://abc123.png" } }, raw],
          keepPlain: { __file__: sampleFile, extra: true }
        },
        ctx
      )) as {
        direct: Uint8Array;
        nested: [{ asset: Uint8Array }, Uint8Array];
        keepPlain: { __file__: string; extra: boolean };
      };

      expect(hydrated.direct).toBeInstanceOf(Uint8Array);
      expect([...hydrated.direct]).toEqual([10, 20, 30, 40]);
      expect(hydrated.nested[0].asset).toBeInstanceOf(Uint8Array);
      expect([...hydrated.nested[0].asset]).toEqual([99, 98, 97]);
      expect(hydrated.nested[1]).toBe(raw);
      expect(hydrated.keepPlain).toEqual({ __file__: sampleFile, extra: true });

      // Reject relative paths and `..` traversal
      await expect(hydrateWireArgs({ __file__: "relative/file.bin" }, ctx)).rejects.toThrow(/absolute/i);
      await expect(hydrateWireArgs({ __file__: `${dir}/../etc/passwd` }, ctx)).rejects.toThrow(/traversal/i);
      await expect(hydrateWireArgs({ __file__: `${dir}\0evil` }, ctx)).rejects.toThrow(/NUL/i);
      await expect(hydrateWireArgs({ __asset__: "missing-id" }, ctx)).rejects.toThrow(/could not be read/i);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("dehydrates blobs >= 1 MiB into validated scratchDir and keeps smaller blobs inline", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sidecar-scratch-"));
    try {
      const small = new Uint8Array(FILE_REF_THRESHOLD_BYTES - 1);
      small.fill(0x2a);
      const large = new Uint8Array(FILE_REF_THRESHOLD_BYTES);
      large[0] = 0xde;
      large[large.length - 1] = 0xad;

      const out = (await dehydrateWireValue({ small, nested: [large] }, dir)) as {
        small: Uint8Array;
        nested: [{ __file__: string }];
      };

      expect(out.small).toBe(small);
      expect(typeof out.nested[0].__file__).toBe("string");
      expect(dirname(out.nested[0].__file__)).toBe(dir);

      const diskBytes = await readFile(out.nested[0].__file__);
      expect(diskBytes.byteLength).toBe(FILE_REF_THRESHOLD_BYTES);
      expect(diskBytes[0]).toBe(0xde);
      expect(diskBytes[diskBytes.byteLength - 1]).toBe(0xad);
      if (process.platform !== "win32") {
        const info = await stat(out.nested[0].__file__);
        expect(info.mode & 0o777).toBe(0o600);
      }

      // Invalid scratchDir values must not write to disk and fall back to inline Uint8Array
      expect(await dehydrateWireValue(large, "relative/scratch")).toBe(large);
      expect(await dehydrateWireValue(large, `${dir}/../escape`)).toBe(large);
      expect(await dehydrateWireValue(large, join(dir, "does-not-exist"))).toBe(large);
      expect(await dehydrateWireValue(large, out.nested[0].__file__)).toBe(large);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("passes zero-copy __file__ / __asset__ inputs and spills large replies & stream chunks via ProviderWsBridge", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sidecar-bridge-zc-"));
    try {
      const inputFile = join(dir, "in.wav");
      await writeFile(inputFile, new Uint8Array([1, 2, 3, 4, 5]));
      const largeReply = new Uint8Array(FILE_REF_THRESHOLD_BYTES + 16);
      largeReply.fill(0x55);
      const smallChunk = new Uint8Array([9, 8, 7]);
      const largeChunk = new Uint8Array(FILE_REF_THRESHOLD_BYTES);
      largeChunk.fill(0x77);

      let observedAudio: Uint8Array | null = null;
      const sentFrames: Array<Record<string, unknown>> = [];
      const waiters: Array<() => void> = [];

      const bridge = new ProviderWsBridge(
        {
          store: fakeStore(),
          userId: "1",
          secret: async () => null,
          resolveProvider: async () =>
            ({
              audioToAudio: async (audio: Uint8Array) => {
                observedAudio = audio;
                return largeReply;
              },
              textToSpeech: async function* () {
                yield smallChunk;
                yield largeChunk;
              }
            }) as unknown as Awaited<ReturnType<ProviderBridgeContext["resolveProvider"]>>
        },
        async (message) => {
          sentFrames.push(message);
          for (const wake of waiters.splice(0)) wake();
        },
        () => undefined
      );

      const waitFor = async (predicate: () => boolean) => {
        while (!predicate()) {
          await new Promise<void>((resolve) => waiters.push(resolve));
        }
      };

      // 1. provider_call with __file__ input and scratchDir large reply spill
      bridge.handle({
        command: "provider_call",
        id: "zc-call-1",
        provider: "fake",
        method: "audioToAudio",
        scratchDir: dir,
        args: { audio: { __file__: inputFile }, options: { format: "wav" } }
      });
      await waitFor(() => sentFrames.some((f) => f.type === "provider_reply" && f.id === "zc-call-1"));
      expect(observedAudio).toBeInstanceOf(Uint8Array);
      expect(observedAudio ? [...observedAudio] : []).toEqual([1, 2, 3, 4, 5]);
      const callReply = sentFrames.find((f) => f.type === "provider_reply" && f.id === "zc-call-1");
      expect(callReply?.ok).toBe(true);
      const replyRef = callReply?.value as { __file__?: string };
      expect(typeof replyRef.__file__).toBe("string");
      expect((await readFile(replyRef.__file__!)).byteLength).toBe(largeReply.byteLength);

      // 2. provider_open stream dehydrates >= 1 MiB chunks and keeps small chunks inline
      bridge.handle({
        command: "provider_open",
        id: "zc-open-1",
        provider: "fake",
        stream: "text_to_speech",
        scratchDir: dir,
        args: { model: "tts", text: "hi" }
      });
      await waitFor(() => sentFrames.some((f) => f.type === "provider_end"));
      const openReply = sentFrames.find((f) => f.type === "provider_reply" && f.id === "zc-open-1");
      expect(openReply?.ok).toBe(true);
      const cursor = openReply?.value as string;
      const chunks = sentFrames.filter((f) => f.type === "provider_chunk" && f.cursor === cursor);
      expect(chunks).toHaveLength(2);
      const firstChunk = chunks[0]?.value;
      expect(firstChunk).toBeInstanceOf(Uint8Array);
      expect(firstChunk instanceof Uint8Array ? [...firstChunk] : []).toEqual([9, 8, 7]);
      const chunkRef = chunks[1]?.value as { __file__?: string };
      expect(typeof chunkRef.__file__).toBe("string");
      expect((await readFile(chunkRef.__file__!)).byteLength).toBe(largeChunk.byteLength);

      // 3. Path traversal in __file__ returns an error reply
      bridge.handle({
        command: "provider_call",
        id: "zc-bad-1",
        provider: "fake",
        method: "audioToAudio",
        args: { audio: { __file__: `${dir}/../secret.bin` } }
      });
      await waitFor(() => sentFrames.some((f) => f.type === "provider_reply" && f.id === "zc-bad-1"));
      const badReply = sentFrames.find((f) => f.type === "provider_reply" && f.id === "zc-bad-1");
      expect(badReply?.ok).toBe(false);
      expect(String(badReply?.error)).toMatch(/traversal/i);

      await bridge.closeAll();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("handles cancellation while an upstream WebSocket is still CONNECTING without crashing", async () => {
    // TCP server accepts connections without ever answering the HTTP upgrade,
    // keeping ws in readyState === CONNECTING (0).
    const accepted = new Set<Socket>();
    const stallServer = createTcpServer((socket) => {
      accepted.add(socket);
      socket.on("close", () => accepted.delete(socket));
      socket.on("error", () => undefined);
      socket.resume();
    });
    await new Promise<void>((resolve) => stallServer.listen(0, "127.0.0.1", () => resolve()));
    const address = stallServer.address();
    if (!address || typeof address === "string") throw new Error("Expected numeric TCP port");

    try {
      // 1. Cancelled while waiting on openPromise
      let opened = false;
      const bridge1 = new ProviderWsBridge(
        {
          store: fakeStore(),
          userId: "1",
          secret: async () => null,
          resolveProvider: async () =>
            ({
              openWebSocket: async () => {
                opened = true;
                return new WebSocket(`ws://127.0.0.1:${address.port}`);
              }
            }) as unknown as Awaited<ReturnType<ProviderBridgeContext["resolveProvider"]>>
        },
        async () => undefined,
        () => undefined
      );
      bridge1.handle({
        command: "provider_open",
        id: "ws-cancel-1",
        provider: "openai",
        stream: "websocket",
        args: {}
      });
      await vi.waitFor(() => expect(opened).toBe(true));
      await bridge1.closeAll();

      // 2. Cancelled while openWebSocket() itself is still pending, then resolves with a CONNECTING socket
      let releaseOpen!: (socket: WebSocket) => void;
      const bridge2 = new ProviderWsBridge(
        {
          store: fakeStore(),
          userId: "1",
          secret: async () => null,
          resolveProvider: async () =>
            ({
              openWebSocket: () =>
                new Promise<WebSocket>((resolve) => {
                  releaseOpen = resolve;
                })
            }) as unknown as Awaited<ReturnType<ProviderBridgeContext["resolveProvider"]>>
        },
        async () => undefined,
        () => undefined
      );
      bridge2.handle({
        command: "provider_open",
        id: "ws-cancel-2",
        provider: "openai",
        stream: "websocket",
        args: {}
      });
      await vi.waitFor(() => expect(releaseOpen).toBeDefined());
      const closing = bridge2.closeAll();
      releaseOpen(new WebSocket(`ws://127.0.0.1:${address.port}`));
      await closing;
      // Allow any async ws error events from closing a CONNECTING socket to fire.
      await new Promise((resolve) => setTimeout(resolve, 50));
    } finally {
      for (const socket of accepted) socket.destroy();
      await new Promise<void>((resolve) => stallServer.close(() => resolve()));
    }
  });

  it("delivers early upstream frames and immediate close after provider_reply without dropping or hanging", async () => {
    const upstream = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await new Promise<void>((resolve) => upstream.once("listening", () => resolve()));
    const address = upstream.address();
    if (!address || typeof address === "string") throw new Error("Expected numeric upstream port");

    upstream.on("connection", (client) => {
      client.send("early-frame-1");
      client.send("early-frame-2");
      client.close();
    });

    const sentFrames: Array<Record<string, unknown>> = [];
    const waiters: Array<() => void> = [];
    const bridge = new ProviderWsBridge(
      {
        store: fakeStore(),
        userId: "1",
        secret: async () => null,
        resolveProvider: async () =>
          ({
            openWebSocket: async () => new WebSocket(`ws://127.0.0.1:${address.port}`)
          }) as unknown as Awaited<ReturnType<ProviderBridgeContext["resolveProvider"]>>
      },
      async (message) => {
        // Delay provider_reply so upstream messages and close fire while reply is in flight.
        if (message.type === "provider_reply") {
          await new Promise((resolve) => setTimeout(resolve, 30));
        }
        sentFrames.push(message);
        for (const wake of waiters.splice(0)) wake();
      },
      () => undefined
    );

    try {
      bridge.handle({
        command: "provider_open",
        id: "ws-early-1",
        provider: "openai",
        stream: "websocket",
        args: {}
      });
      await vi.waitFor(() => expect(sentFrames.some((f) => f.type === "provider_end")).toBe(true));
      expect(sentFrames.map((f) => [f.type, f.type === "provider_chunk" ? f.value : f.ok])).toEqual([
        ["provider_reply", true],
        ["provider_chunk", "early-frame-1"],
        ["provider_chunk", "early-frame-2"],
        ["provider_end", undefined]
      ]);
      await bridge.closeAll();
    } finally {
      await new Promise<void>((resolve) => upstream.close(() => resolve()));
    }
  });

  it("catches outbound frame dehydration errors and emits provider_error without unhandled rejection", async () => {
    if (process.platform === "win32" || process.getuid?.() === 0) return;
    const readOnlyDir = await mkdtemp(join(tmpdir(), "sidecar-ro-scratch-"));
    await chmod(readOnlyDir, 0o500);
    const upstream = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await new Promise<void>((resolve) => upstream.once("listening", () => resolve()));
    const address = upstream.address();
    if (!address || typeof address === "string") throw new Error("Expected numeric upstream port");

    upstream.on("connection", (client) => {
      const large = Buffer.alloc(FILE_REF_THRESHOLD_BYTES, 0xaa);
      client.send(large, { binary: true });
    });

    const sentFrames: Array<Record<string, unknown>> = [];
    const loggedErrors: string[] = [];
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);

    const bridge = new ProviderWsBridge(
      {
        store: fakeStore(),
        userId: "1",
        secret: async () => null,
        resolveProvider: async () =>
          ({
            openWebSocket: async () => new WebSocket(`ws://127.0.0.1:${address.port}`)
          }) as unknown as Awaited<ReturnType<ProviderBridgeContext["resolveProvider"]>>
      },
      async (message) => {
        sentFrames.push(message);
      },
      (msg) => {
        loggedErrors.push(msg);
      }
    );

    try {
      bridge.handle({
        command: "provider_open",
        id: "ws-err-1",
        provider: "openai",
        stream: "websocket",
        scratchDir: readOnlyDir,
        args: {}
      });
      await vi.waitFor(() => expect(sentFrames.some((f) => f.type === "provider_error")).toBe(true));
      expect(unhandled).toEqual([]);
      expect(loggedErrors.some((m) => m.includes("frame failed"))).toBe(true);
      expect(sentFrames.some((f) => f.type === "provider_end")).toBe(false);
      await bridge.closeAll();
    } finally {
      process.off("unhandledRejection", onUnhandled);
      await new Promise<void>((resolve) => upstream.close(() => resolve()));
      await chmod(readOnlyDir, 0o700);
      await rm(readOnlyDir, { recursive: true, force: true });
    }
  });
});
