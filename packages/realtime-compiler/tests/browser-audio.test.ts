import { describe, expect, it } from "vitest";
import {
  AudioQuantumFifo,
  BrowserAudioSession,
  createSharedParamBuffer,
  floatToInt32Bits,
  int32BitsToFloat,
  selectParamTransport,
  SharedParamReader,
  SharedParamWriter,
  type BrowserAudioContextLike,
  type BrowserAudioWorkletNodeLike,
  type LiveDescriptor,
  type MainToWorkletMessage,
  type WorkletToMainMessage,
} from "../src/index.js";

describe("AudioQuantumFifo (design 10.1 variable render quantum)", () => {
  function generateReference(channels: number, totalQuanta: number): Float32Array[] {
    const quantum = 128;
    const totalFrames = totalQuanta * quantum;
    const ref = Array.from({ length: channels }, () => new Float32Array(totalFrames));
    for (let q = 0; q < totalQuanta; ++q) {
      for (let c = 0; c < channels; ++c) {
        for (let f = 0; f < quantum; ++f) {
          const idx = q * quantum + f;
          ref[c][idx] = Math.fround(Math.sin((idx + 1) * (c + 1) * 0.0137));
        }
      }
    }
    return ref;
  }

  function renderWithBlockSizes(
    channels: number,
    ref: Float32Array[],
    blockSizes: readonly number[],
  ): Float32Array[] {
    const quantum = 128;
    const totalFrames = ref[0].length;
    const fifo = new AudioQuantumFifo(channels, quantum, 4096);
    const out = Array.from({ length: channels }, () => new Float32Array(totalFrames));
    let producedQuanta = 0;
    const planarScratch = new Float32Array(channels * quantum);

    const produce = (): Float32Array => {
      const base = producedQuanta * quantum;
      for (let c = 0; c < channels; ++c) {
        planarScratch.set(ref[c].subarray(base, base + quantum), c * quantum);
      }
      ++producedQuanta;
      return planarScratch;
    };

    let cursor = 0;
    let sizeIdx = 0;
    while (cursor < totalFrames) {
      const requested = Math.min(blockSizes[sizeIdx % blockSizes.length], totalFrames - cursor);
      ++sizeIdx;
      const slice = Array.from({ length: channels }, () => new Float32Array(requested));
      expect(fifo.renderBlock(slice, produce)).toBe(true);
      for (let c = 0; c < channels; ++c) {
        out[c].set(slice[c], cursor);
      }
      cursor += requested;
    }
    return out;
  }

  it.each([
    ["mono 64", 1, [64]],
    ["stereo 64", 2, [64]],
    ["stereo 96", 2, [96]],
    ["stereo 100 (non-power-of-two)", 2, [100]],
    ["stereo 128 (aligned fast path)", 2, [128]],
    ["stereo 192", 2, [192]],
    ["stereo 256", 2, [256]],
    ["stereo 300", 2, [300]],
    ["stereo 512", 2, [512]],
    ["stereo mixed sequence", 2, [37, 219, 1, 128, 63, 257, 192, 127]],
  ])("produces bit-identical output for %s", (_label, channels, sizes) => {
    const ref = generateReference(channels, 32);
    const rendered = renderWithBlockSizes(channels, ref, sizes);
    for (let c = 0; c < channels; ++c) {
      expect(new Uint8Array(rendered[c].buffer)).toEqual(new Uint8Array(ref[c].buffer));
    }
  });

  it("rejects blocks larger than fifo capacity minus one quantum and invalid construction", () => {
    const fifo = new AudioQuantumFifo(2, 128, 256);
    const oversized = [new Float32Array(200), new Float32Array(200)];
    expect(fifo.renderBlock(oversized, () => new Float32Array(256))).toBe(false);
    expect(() => new AudioQuantumFifo(3, 128)).toThrow(RangeError);
    expect(() => new AudioQuantumFifo(2, 128, 128)).toThrow(RangeError);
  });
});

describe("SharedParamTable (design 14.5 lock-free seqlock)", () => {
  it("round-trips exact float32 bit patterns and skips unchanged revisions", () => {
    const sab = createSharedParamBuffer(16);
    const writer = new SharedParamWriter(sab);
    const reader = new SharedParamReader(sab);

    writer.configureSlots([10, 42], [440, 0.25]);
    const received = new Map<number, number>();
    const first = reader.readUpdated((slot, value) => received.set(slot, value));
    expect(first).toEqual({ applied: 2, contended: 0 });
    expect(received.get(10)).toBe(440);
    expect(received.get(42)).toBe(0.25);

    const revBefore = writer.getRevision(10);
    expect(writer.setSlotValue(10, 440)).toBe(true);
    expect(writer.getRevision(10)).toBe(revBefore);
    expect(reader.readUpdated(() => { throw new Error("unexpected read"); })).toEqual({
      applied: 0,
      contended: 0,
    });

    const target = Math.fround(880.125);
    expect(writer.setSlotValue(10, target)).toBe(true);
    expect(writer.getRevision(10)).toBe(revBefore + 1);
    const second = reader.readUpdated((slot, value) => received.set(slot, value));
    expect(second).toEqual({ applied: 1, contended: 0 });
    expect(floatToInt32Bits(received.get(10) ?? 0)).toBe(floatToInt32Bits(target));
    expect(int32BitsToFloat(floatToInt32Bits(-0))).toBe(-0);
  });

  it("never blocks on a held seqlock write and preserves the prior value", () => {
    const sab = createSharedParamBuffer(8);
    const writer = new SharedParamWriter(sab);
    const reader = new SharedParamReader(sab);

    writer.configureSlots([5], [1.0]);
    const latest = new Map<number, number>();
    reader.readUpdated((slot, value) => latest.set(slot, value));
    expect(latest.get(5)).toBe(1.0);

    expect(writer.holdWriteForTest(5)).toBe(true);
    const whileHeld = reader.readUpdated((slot, value) => latest.set(slot, value));
    expect(whileHeld.contended).toBe(1);
    expect(whileHeld.applied).toBe(0);
    expect(latest.get(5)).toBe(1.0);

    expect(writer.releaseWriteForTest(5)).toBe(true);
    expect(writer.setSlotValue(5, 2.5)).toBe(true);
    const afterRelease = reader.readUpdated((slot, value) => latest.set(slot, value));
    expect(afterRelease).toEqual({ applied: 1, contended: 0 });
    expect(latest.get(5)).toBe(2.5);
  });

  it("rejects non-finite values and corrupt headers", () => {
    const sab = createSharedParamBuffer(4);
    const writer = new SharedParamWriter(sab);
    expect(writer.setSlotValue(0, Number.NaN)).toBe(false);
    expect(writer.setSlotValue(0, Number.POSITIVE_INFINITY)).toBe(false);

    const corrupt = new SharedArrayBuffer(64);
    expect(() => new SharedParamReader(corrupt)).toThrow(/Invalid SharedParamTable header/);
  });
});

describe("BrowserAudioSession transport selection and IR loading", () => {
  it("selects shared-memory only when crossOriginIsolated and SharedArrayBuffer exist", () => {
    expect(selectParamTransport({ crossOriginIsolated: true, hasSharedArrayBuffer: true })).toBe(
      "shared-memory",
    );
    expect(selectParamTransport({ crossOriginIsolated: false, hasSharedArrayBuffer: true })).toBe(
      "message",
    );
    expect(selectParamTransport({ crossOriginIsolated: true, hasSharedArrayBuffer: false })).toBe(
      "message",
    );
    expect(
      selectParamTransport({
        crossOriginIsolated: true,
        hasSharedArrayBuffer: true,
        preferSharedMemory: false,
      }),
    ).toBe("message");
  });

  it("compiles a WP16 audio graph and drives params over shared-memory and message modes", async () => {
    for (const isolated of [true, false]) {
      const sentMessages: MainToWorkletMessage[] = [];
      let capturedSharedBuffer: SharedArrayBuffer | undefined;

      const fakeContext: BrowserAudioContextLike = {
        sampleRate: 48000,
        audioWorklet: { addModule: async () => {} },
      };

      const session = await BrowserAudioSession.create(fakeContext, {
        workletModuleUrl: "/worklet.js",
        crossOriginIsolated: isolated,
        hasSharedArrayBuffer: true,
        nodeFactory: (_ctx, _name, options) => {
          capturedSharedBuffer = options.processorOptions.sharedParamBuffer;
          const node: BrowserAudioWorkletNodeLike = {
            port: {
              onmessage: null,
              postMessage: (raw) => {
                const msg = raw as MainToWorkletMessage;
                sentMessages.push(msg);
                if (msg.type === "load-plan") {
                  const parsed = JSON.parse(msg.planJson) as {
                    params: { slot: number }[];
                    audio: { nodes: unknown[]; sinks: unknown[] };
                    session: { sampleRate: number; quantum: number; channels: string };
                  };
                  const reply: WorkletToMainMessage = {
                    type: "plan-loaded",
                    requestId: msg.requestId,
                    ok: true,
                    report: {
                      sampleRate: parsed.session.sampleRate,
                      quantum: parsed.session.quantum,
                      channels: parsed.session.channels === "mono" ? 1 : 2,
                      sinkCount: parsed.audio.sinks.length,
                      nodeCount: parsed.audio.nodes.length,
                      paramSlots: parsed.params.map((p) => p.slot),
                      linkedStates: 0,
                    },
                  };
                  queueMicrotask(() => {
                    node.port.onmessage?.({ data: reply } as MessageEvent);
                  });
                }
              },
            },
          };
          queueMicrotask(() => {
            node.port.onmessage?.({ data: { type: "ready" } } as MessageEvent);
          });
          return node;
        },
      });

      expect(session.paramTransport).toBe(isolated ? "shared-memory" : "message");
      expect(capturedSharedBuffer !== undefined).toBe(isolated);

      const descriptors = new Map<string, LiveDescriptor>([
        [
          "test.Osc",
          {
            kind: "dsp",
            kernel: "oscillator",
            stateVersion: 1,
            inputs: [],
            output: "audio",
            params: [
              { property: "frequency", default: 440 },
              { property: "amplitude", default: 0.5 },
            ],
          },
        ],
        ["test.AudioOut", { kind: "audio-output", input: "audio", sink: "device" }],
      ]);

      const loaded = await session.compileAndLoad({
        graph: {
          nodes: [
            { id: "osc", type: "test.Osc", properties: { frequency: 220, amplitude: 0.5 } },
            { id: "out", type: "test.AudioOut", properties: {} },
          ],
          edges: [
            { id: "e1", source: "osc", sourceHandle: "audio", target: "out", targetHandle: "audio" },
          ],
        },
        descriptors,
        outputs: ["out"],
        session: {
          sampleRate: 48000,
          quantum: 128,
          channels: "stereo",
          width: 64,
          height: 64,
          seed: 7,
        },
        revision: 1,
      });

      expect(loaded.status).toBe("ok");
      if (loaded.status !== "ok") {
        throw new Error("Expected ok compileAndLoad");
      }

      const freqSlot = loaded.plan.params.find((p) => p.field === "frequency")?.slot;
      expect(freqSlot).toBeDefined();
      sentMessages.length = 0;

      expect(session.setParam(freqSlot!, 660)).toBe(true);
      if (isolated) {
        expect(sentMessages).toHaveLength(0);
        const reader = new SharedParamReader(capturedSharedBuffer!);
        const values = new Map<number, number>();
        reader.readUpdated((slot, value) => values.set(slot, value));
        expect(values.get(freqSlot!)).toBe(660);
      } else {
        expect(sentMessages).toEqual([{ type: "param", slot: freqSlot!, value: 660 }]);
      }

      session.dispose();
    }
  });
});
