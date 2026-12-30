import { describe, expect, it } from "vitest";
/**
 * The export's master limiter, a port of native MasterLimiter: transparent
 * under the -1 dBTP ceiling with its look-ahead removed, and holding a loud
 * mix under the ceiling.
 */
import {
  limitStereo,
  masterLimiterOn
} from "../../src/components/render/masterLimiter.js";

const RATE = 48000;

function sine(amplitude: number, frames: number, hz = 440): Float32Array {
  const out = new Float32Array(frames);
  for (let i = 0; i < frames; ++i) {
    out[i] = amplitude * Math.sin((2 * Math.PI * hz * i) / RATE);
  }
  return out;
}

describe("masterLimiter", () => {
  it("is on unless the document turns it off", () => {
    expect(masterLimiterOn(undefined)).toBe(true);
    expect(masterLimiterOn({ volumeDb: 0 })).toBe(true);
    expect(masterLimiterOn({ volumeDb: 0, limiter: false })).toBe(false);
  });

  it("passes a quiet mix unchanged and in time", () => {
    const left = sine(0.5, RATE / 10);
    const right = sine(0.25, RATE / 10, 220);
    const [inL, inR] = [Float32Array.from(left), Float32Array.from(right)];
    limitStereo(left, right, RATE);
    expect(left).toEqual(inL);
    expect(right).toEqual(inR);
  });

  it("holds a loud mix at the ceiling", () => {
    const left = sine(2, RATE / 2);
    const right = sine(2, RATE / 2);
    limitStereo(left, right, RATE);
    const ceiling = Math.pow(10, -1 / 20);
    const peak = Math.max(
      ...Array.from(left.subarray(RATE / 10)).map(Math.abs)
    );
    expect(peak).toBeLessThanOrEqual(ceiling);
    expect(peak).toBeGreaterThan(ceiling * 0.9);
  });
});
