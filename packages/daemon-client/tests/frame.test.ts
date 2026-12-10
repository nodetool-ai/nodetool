import { describe, expect, it } from "vitest";

import {
  boundsAfterWelcome,
  boundsBeforeWelcome,
  encodeFrame,
  FRAME_FIXED_BYTES,
  FrameDecoder,
  FrameError,
  FrameType,
  MAX_FRAME_LEN_BEFORE_WELCOME,
  MAX_HEADER_BYTES,
  type Frame,
  type FrameBounds
} from "../src/frame.js";

function codeOf(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    return error instanceof FrameError ? error.code : `not a FrameError: ${String(error)}`;
  }
  return undefined;
}

// A header object whose compact JSON is exactly `size` bytes: {"p":"xxx..."}.
function headerOfSize(size: number): Record<string, unknown> {
  return { p: "x".repeat(size - '{"p":""}'.length) };
}

// A frame whose frameLen is exactly `frameLen`, with header {} and filler payload.
function frameOfLen(frameLen: number): Frame {
  return { type: FrameType.request, header: {}, payload: new Uint8Array(frameLen - FRAME_FIXED_BYTES - 2).fill(0x5a) };
}

function prefix(frameLen: number, headerLen: number): Buffer {
  const out = Buffer.alloc(12);
  out.writeUInt32LE(frameLen, 0);
  out.writeUInt8(FrameType.request, 4);
  out.writeUInt32LE(headerLen, 8);
  return out;
}

describe("frame codec", () => {
  it("round-trips every frame type", () => {
    for (let type = FrameType.hello; type <= FrameType.retire; type += 1) {
      const frame: Frame = { type: type as FrameType, header: { id: 1, method: "documents.save" }, payload: new Uint8Array([0, 1, 2, 255]) };
      const decoder = new FrameDecoder(boundsAfterWelcome());
      const [out] = decoder.feed(encodeFrame(frame, boundsAfterWelcome()));
      expect(out.type).toBe(type);
      expect(out.header).toEqual(frame.header);
      expect([...out.payload]).toEqual([0, 1, 2, 255]);
      expect(() => decoder.finish()).not.toThrow();
    }
  });

  it("encodes and decodes at the bounds and refuses one byte more", () => {
    const before = boundsBeforeWelcome();
    expect(before.maxFrameLen).toBe(64 * 1024);
    expect(boundsAfterWelcome().maxFrameLen).toBe(8 + 1024 * 1024 + 64 * 1024 * 1024);
    expect(boundsAfterWelcome(Number.MAX_SAFE_INTEGER).maxFrameLen).toBe(0xffffffff);
    const atBound = encodeFrame(frameOfLen(MAX_FRAME_LEN_BEFORE_WELCOME), before);
    expect(atBound.length).toBe(4 + MAX_FRAME_LEN_BEFORE_WELCOME);
    expect(new FrameDecoder(before).feed(atBound)).toHaveLength(1);
    expect(codeOf(() => encodeFrame(frameOfLen(MAX_FRAME_LEN_BEFORE_WELCOME + 1), before))).toBe("frame_too_long");

    const small: FrameBounds = boundsAfterWelcome(4096);
    const full = encodeFrame({ type: FrameType.response, header: headerOfSize(MAX_HEADER_BYTES), payload: new Uint8Array(4096) }, small);
    expect(full.length).toBe(4 + small.maxFrameLen);
    expect(new FrameDecoder(small).feed(full)[0].payload.length).toBe(4096);
    expect(
      codeOf(() => encodeFrame({ type: FrameType.response, header: headerOfSize(MAX_HEADER_BYTES), payload: new Uint8Array(4097) }, small))
    ).toBe("frame_too_long");
    expect(codeOf(() => encodeFrame({ type: FrameType.request, header: headerOfSize(MAX_HEADER_BYTES + 1), payload: new Uint8Array() }, boundsAfterWelcome()))).toBe(
      "header_too_long"
    );
  });

  it("refuses a header that is not an object or holds a lone surrogate", () => {
    const after = boundsAfterWelcome();
    const empty = new Uint8Array();
    expect(codeOf(() => encodeFrame({ type: FrameType.request, header: [] as unknown as Record<string, unknown>, payload: empty }, after))).toBe(
      "header_not_object"
    );
    expect(codeOf(() => encodeFrame({ type: FrameType.request, header: { name: "a\ud800b" }, payload: empty }, after))).toBe("header_not_json");
    expect(codeOf(() => encodeFrame({ type: FrameType.request, header: { ["k\udc00"]: 1 }, payload: empty }, after))).toBe("header_not_json");
    expect(codeOf(() => encodeFrame({ type: FrameType.request, header: { n: 1n }, payload: empty }, after))).toBe("header_not_json");
    // A surrogate pair is one code point and passes.
    expect(codeOf(() => encodeFrame({ type: FrameType.request, header: { name: "😀" }, payload: empty }, after))).toBeUndefined();
  });

  it("delivers each frame at its last byte when fed one byte at a time", () => {
    const a = encodeFrame({ type: FrameType.hello, header: { x: "one" }, payload: new Uint8Array([9, 8, 7]) }, boundsBeforeWelcome());
    const c = encodeFrame({ type: FrameType.goodbye, header: { reason: "client_exit" }, payload: new Uint8Array() }, boundsBeforeWelcome());
    const stream = Buffer.concat([a, c]);
    const decoder = new FrameDecoder();
    const frames: Frame[] = [];
    for (let i = 0; i < stream.length; i += 1) {
      const out = decoder.feed(stream.subarray(i, i + 1));
      const completes = i + 1 === a.length || i + 1 === stream.length;
      expect(out.length).toBe(completes ? 1 : 0);
      frames.push(...out);
      if (!completes) {
        expect(decoder.buffered()).toBeGreaterThan(0);
      }
    }
    expect(frames.map((f) => f.type)).toEqual([FrameType.hello, FrameType.goodbye]);
    expect([...frames[0].payload]).toEqual([9, 8, 7]);

    // A bad length is caught as soon as its 4 bytes arrive.
    const bad = new FrameDecoder();
    const p = prefix(5, 0);
    for (let i = 0; i < 3; i += 1) {
      expect(bad.feed(p.subarray(i, i + 1))).toEqual([]);
    }
    expect(codeOf(() => bad.feed(p.subarray(3, 4)))).toBe("frame_too_short");
  });

  it("keeps a partial third frame of one read", () => {
    const after = boundsAfterWelcome();
    const a = encodeFrame({ type: FrameType.response, header: { id: 1 }, payload: new Uint8Array([1]) }, after);
    const b = encodeFrame({ type: FrameType.event, header: { sub: 1 }, payload: new Uint8Array([2, 2]) }, after);
    const c = encodeFrame({ type: FrameType.response, header: { id: 2 }, payload: new Uint8Array() }, after);
    const decoder = new FrameDecoder(after);
    const frames = decoder.feed(Buffer.concat([a, b, c.subarray(0, 5)]));
    expect(frames.map((f) => f.header)).toEqual([{ id: 1 }, { sub: 1 }]);
    expect(decoder.buffered()).toBe(5);
    expect(decoder.feed(c.subarray(5))[0].header).toEqual({ id: 2 });
  });

  it("reports EOF inside a frame as final, and EOF between frames as clean", () => {
    const bytes = encodeFrame({ type: FrameType.request, header: { id: 3 }, payload: new Uint8Array(32) }, boundsAfterWelcome());
    for (const cut of [1, 4, 11, 12, bytes.length - 1]) {
      const decoder = new FrameDecoder(boundsAfterWelcome());
      expect(decoder.feed(bytes.subarray(0, cut))).toEqual([]);
      expect(codeOf(() => decoder.finish())).toBe("truncated");
      expect(codeOf(() => decoder.feed(new Uint8Array()))).toBe("truncated");
    }
    expect(codeOf(() => new FrameDecoder().finish())).toBeUndefined();
  });

  it("refuses a frame above the bound from the prefix alone", () => {
    const decoder = new FrameDecoder(boundsAfterWelcome());
    expect(decoder.feed(prefix(boundsAfterWelcome().maxFrameLen, 2))).toEqual([]);
    expect(codeOf(() => new FrameDecoder(boundsAfterWelcome()).feed(prefix(boundsAfterWelcome().maxFrameLen + 1, 2)))).toBe("frame_too_long");
  });
});
