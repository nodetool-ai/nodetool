import { describe, expect, it } from "vitest";
import { decodeWav, encodeWav, resampleLinear } from "../src/wav.js";

function bytesOf(buf: Buffer): Uint8Array {
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

describe("wav encode/decode", () => {
  it("round-trips Float32 samples at unit gain", () => {
    const input = new Float32Array([0, 0.5, -0.5, 1, -1, 0.25]);
    const decoded = decodeWav(bytesOf(encodeWav(input, 16000)));

    expect(decoded.sampleRate).toBe(16000);
    expect(decoded.numChannels).toBe(1);
    expect(decoded.samples.length).toBe(input.length);
    for (let i = 0; i < input.length; i++) {
      // encode scales by 0x7fff and decode divides by 0x7fff, so full-scale
      // ±1 must round-trip without clipping past the [-1, 1] range.
      expect(decoded.samples[i]).toBeCloseTo(input[i], 3);
    }
    expect(decoded.samples[3]).toBeCloseTo(1, 4);
    expect(decoded.samples[4]).toBeCloseTo(-1, 4);
  });

  it("does not read past an over-declared data chunk", () => {
    const input = new Float32Array([0.1, 0.2, 0.3, 0.4]);
    const bytes = bytesOf(encodeWav(input, 16000));
    // Corrupt the declared data-chunk size (uint32 LE at byte 40) to a value
    // far larger than the buffer — a streamed/truncated WAV pattern.
    new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).setUint32(
      40,
      0xffffffff,
      true
    );

    expect(() => decodeWav(bytes)).not.toThrow();
    expect(decodeWav(bytes).samples.length).toBe(input.length);
  });

  it("throws a descriptive Error instead of RangeError on short or malformed WAV headers", () => {
    for (const shortBytes of [new Uint8Array(0), new Uint8Array(3), new Uint8Array(11)]) {
      expect(() => decodeWav(shortBytes)).toThrow(/header too short/i);
      expect(() => decodeWav(shortBytes)).not.toThrow(RangeError);
    }

    const nonWave = Buffer.from("RIFF\x24\x00\x00\x00WEBPfmt ", "binary");
    expect(() => decodeWav(bytesOf(nonWave))).toThrow(/RIFF\/WAVE/i);

    // Truncated fmt chunk (declared size 4) followed by a data chunk.
    const truncatedFmt = Buffer.alloc(32);
    truncatedFmt.write("RIFF", 0);
    truncatedFmt.writeUInt32LE(24, 4);
    truncatedFmt.write("WAVE", 8);
    truncatedFmt.write("fmt ", 12);
    truncatedFmt.writeUInt32LE(4, 16);
    truncatedFmt.write("data", 24);
    truncatedFmt.writeUInt32LE(0, 28);
    expect(() => decodeWav(bytesOf(truncatedFmt))).toThrow(/fmt chunk is truncated/i);
    expect(() => decodeWav(bytesOf(truncatedFmt))).not.toThrow(RangeError);

    // Zero channels and zero sample rate headers.
    const zeroChannels = bytesOf(encodeWav(new Float32Array([0.1, 0.2]), 16000));
    new DataView(zeroChannels.buffer, zeroChannels.byteOffset, zeroChannels.byteLength).setUint16(
      22,
      0,
      true
    );
    expect(() => decodeWav(zeroChannels)).toThrow(/channel count/i);
    expect(() => decodeWav(zeroChannels)).not.toThrow(RangeError);

    const zeroRate = bytesOf(encodeWav(new Float32Array([0.1, 0.2]), 16000));
    new DataView(zeroRate.buffer, zeroRate.byteOffset, zeroRate.byteLength).setUint32(
      24,
      0,
      true
    );
    expect(() => decodeWav(zeroRate)).toThrow(/sample rate/i);
    expect(() => decodeWav(zeroRate)).not.toThrow(RangeError);
  });

  it("rejects non-positive or non-finite sample rates in resampleLinear", () => {
    const samples = new Float32Array([0.1, 0.2, 0.3, 0.4]);
    for (const bad of [0, -16000, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => resampleLinear(samples, bad, 16000)).toThrow(/source sample rate/i);
      expect(() => resampleLinear(samples, bad, 16000)).not.toThrow(RangeError);
      expect(() => resampleLinear(samples, 16000, bad)).toThrow(/target sample rate/i);
      expect(() => resampleLinear(samples, 16000, bad)).not.toThrow(RangeError);
    }
    expect(resampleLinear(new Float32Array(0), 44100, 16000).length).toBe(0);
  });
});
