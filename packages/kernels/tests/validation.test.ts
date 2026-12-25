import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  Kernels,
  loadWasmKernels,
  NT_OK,
  type KernelArg,
  type KernelBackend
} from "../src/index.js";
import { instantiateWasmKernels } from "../src/wasm.js";

let k: Kernels;
beforeAll(async () => {
  k = await loadWasmKernels();
});

function recordingBackend(
  overrides?: Partial<Record<string, (...args: readonly KernelArg[]) => number>>
): { backend: KernelBackend; calls: { name: string; args: readonly KernelArg[] }[] } {
  const calls: { name: string; args: readonly KernelArg[] }[] = [];
  const backend: KernelBackend = {
    kind: "native",
    call(name, args) {
      calls.push({ name, args });
      const handler = overrides?.[name];
      return handler ? handler(...args) : NT_OK;
    }
  };
  return { backend, calls };
}

describe("wasm backend pointer and buffer bounds", () => {
  it("converts signed i32 malloc pointers above 2 GiB to unsigned offsets", async () => {
    const signedHighPtr = -2147483632; // 0x80000010 as signed i32
    const unsignedHighPtr = signedHighPtr >>> 0;
    const memory = new WebAssembly.Memory({ initial: 1 });
    const malloc = vi.fn(() => signedHighPtr);
    const free = vi.fn(() => undefined);
    const kernelFn = vi.fn(() => NT_OK);

    const compileSpy = vi
      .spyOn(WebAssembly, "compile")
      .mockResolvedValue({} as WebAssembly.Module);
    const instantiateSpy = vi
      .spyOn(WebAssembly, "instantiate")
      .mockResolvedValue({
        exports: { memory, malloc, free, nt_test_high_ptr: kernelFn }
      } as unknown as WebAssembly.Instance);
    const subarraySpy = vi.spyOn(Uint8Array.prototype, "subarray");

    try {
      const backend = await instantiateWasmKernels(new Uint8Array(0));
      const out = new Uint8Array(0);
      expect(backend.call("nt_test_high_ptr", [{ out }])).toBe(NT_OK);
      expect(kernelFn).toHaveBeenCalledWith(unsignedHighPtr);
      expect(free).toHaveBeenCalledWith(unsignedHighPtr);
      expect(subarraySpy).toHaveBeenCalledWith(unsignedHighPtr, unsignedHighPtr);
    } finally {
      subarraySpy.mockRestore();
      instantiateSpy.mockRestore();
      compileSpy.mockRestore();
    }
  });

  it("rejects buffers larger than the 32-bit WebAssembly address space before malloc", async () => {
    const memory = new WebAssembly.Memory({ initial: 1 });
    const malloc = vi.fn(() => 64);
    const free = vi.fn(() => undefined);
    const kernelFn = vi.fn(() => NT_OK);

    const compileSpy = vi
      .spyOn(WebAssembly, "compile")
      .mockResolvedValue({} as WebAssembly.Module);
    const instantiateSpy = vi
      .spyOn(WebAssembly, "instantiate")
      .mockResolvedValue({
        exports: { memory, malloc, free, nt_test_oversized: kernelFn }
      } as unknown as WebAssembly.Instance);

    try {
      const backend = await instantiateWasmKernels(new Uint8Array(0));
      const oversized = Object.create(Uint8Array.prototype, {
        byteLength: { value: 0x100000000 }
      }) as Uint8Array;
      expect(() => backend.call("nt_test_oversized", [{ in: oversized }])).toThrow(RangeError);
      expect(malloc).not.toHaveBeenCalled();
    } finally {
      instantiateSpy.mockRestore();
      compileSpy.mockRestore();
    }
  });
});

describe("resample size_t overflow checks", () => {
  it("rejects outputs that would wrap 32-bit size_t or exceed WASM memory", () => {
    // 4096 * 1048576 === 2^32 (wraps to 0 in uint32_t)
    expect(() => k.resample(new Float32Array(4096), 1, 1, 1048576)).toThrow(RangeError);
    // 4096 * 1048577 === 2^32 + 4096 (wraps to 4096 in uint32_t)
    expect(() => k.resample(new Float32Array(4096), 1, 1, 1048577)).toThrow(RangeError);
    // 3000 * 1000000 === 3e9 (exceeds 32-bit WASM float32 buffer capacity)
    expect(() => k.resample(new Float32Array(3000), 1, 1, 1000000)).toThrow(RangeError);
    // Stereo buffer whose byteLength exceeds 0xffffffff (1000 * 600000 * 2 * 4 > 2^32)
    expect(() => k.resample(new Float32Array(2000), 2, 1, 600000)).toThrow(RangeError);
    // Extreme rate ratio producing Infinity output frames
    expect(() => k.resample(new Float32Array(1), 1, 1e-320, 1536000)).toThrow(RangeError);
  });
});

describe("extractChannel bounds checks", () => {
  it("validates channel index even when channels === 1", () => {
    const mono = new Float32Array([0.25, -0.5, 0.75]);
    expect(k.extractChannel(mono, 1, 0)).toBe(mono);
    for (const index of [-1, 1, 2, 0.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => k.extractChannel(mono, 1, index)).toThrow(RangeError);
    }
  });
});

describe("uint32_t argument clamping", () => {
  it("clamps NaN, infinities, and >0xffffffff for imageRankFilter", () => {
    const { backend, calls } = recordingBackend();
    const recorded = new Kernels(backend);
    const rgba = new Uint8Array(4);

    recorded.imageRankFilter(rgba, 1, 1, Number.NaN, Number.NaN);
    recorded.imageRankFilter(rgba, 1, 1, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY);
    recorded.imageRankFilter(rgba, 1, 1, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY);
    recorded.imageRankFilter(rgba, 1, 1, 100, 0x100000000);

    expect(calls.map((c) => [c.args[4], c.args[5]])).toEqual([
      [0, 0],
      [0, 0],
      [25, 0xffffffff],
      [25, 0xffffffff]
    ]);
    expect(k.imageRankFilter(new Uint8Array([10, 20, 30, 255]), 1, 1, Number.NaN, Number.NaN)).toEqual(
      new Uint8Array([10, 20, 30, 255])
    );
  });

  it("clamps NaN, infinities, and >0xffffffff for bitcrush and bitcrushBlock", () => {
    const { backend, calls } = recordingBackend({
      nt_audio_bitcrush_state_len: () => 2
    });
    const recorded = new Kernels(backend);
    const samples = new Float32Array([0.2, 0.8, -0.5, 0.1]);
    const state = new Float64Array(2);

    const inputs = [
      Number.NaN,
      Number.NEGATIVE_INFINITY,
      0,
      Number.POSITIVE_INFINITY,
      0x100000000,
      0x100000002
    ];
    const expected = [1, 1, 1, 0xffffffff, 0xffffffff, 0xffffffff];

    for (const reduction of inputs) {
      recorded.bitcrush(samples, 1, 8, reduction);
    }
    const batchReductions = calls
      .filter((c) => c.name === "nt_audio_bitcrush")
      .map((c) => c.args[5]);
    expect(batchReductions).toEqual(expected);

    for (const reduction of inputs) {
      recorded.bitcrushBlock(state, samples, 1, 8, reduction);
    }
    const blockReductions = calls
      .filter((c) => c.name === "nt_audio_bitcrush_block")
      .map((c) => c.args[6]);
    expect(blockReductions).toEqual(expected);

    // Verify in WASM that large/infinite reductions hold the first sample instead of wrapping to 0/1.
    for (const reduction of [Number.POSITIVE_INFINITY, 0x100000000]) {
      const out = k.bitcrush(samples, 1, 8, reduction);
      expect(out[1]).toBe(out[0]);
      expect(out[2]).toBe(out[0]);
      expect(out[3]).toBe(out[0]);

      const wasmState = k.createBitcrushState(1, 44100);
      const blockOut = k.bitcrushBlock(wasmState, samples, 1, 8, reduction);
      expect(blockOut).toEqual(out);
    }
  });
});

describe("count and channels validation", () => {
  it("rejects invalid channels in createBiquadState", () => {
    expect(k.createBiquadState(1).length).toBe(4);
    expect(k.createBiquadState(2).length).toBe(8);
    for (const channels of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 0x100000000]) {
      expect(() => k.createBiquadState(channels)).toThrow(RangeError);
    }
  });

  it("rejects invalid count in oscillator, lfo, and gate", () => {
    const oscState = k.createOscillatorState(1);
    const oscParams = {
      waveform: "sine" as const,
      frequency: 440,
      amplitude: 1,
      pulseWidth: 0.5,
      fmAmount: 0
    };
    const lfoState = new Float64Array(2);
    const lfoParams = {
      waveform: "sine" as const,
      rateHz: 2,
      depth: 1,
      offset: 0
    };

    expect(k.oscillator(oscState, oscParams, 44100, 0).length).toBe(0);
    expect(k.lfo(lfoState, lfoParams, 44100, 0).length).toBe(0);
    expect(k.gate(0, 0.1, 0.1, 1, 44100, 0).length).toBe(0);

    for (const count of [
      -1,
      -0.5,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      0x100000000
    ]) {
      expect(() => k.oscillator(oscState, oscParams, 44100, count)).toThrow(RangeError);
      expect(() => k.lfo(lfoState, lfoParams, 44100, count)).toThrow(RangeError);
      expect(() => k.gate(0, 0.1, 0.1, 1, 44100, count)).toThrow(RangeError);
    }
  });
});
