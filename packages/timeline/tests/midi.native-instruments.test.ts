import { describe, expect, it } from "vitest";
import type { MidiInstrument } from "../src/types.js";
import { instrumentTailMs } from "../src/midi/instrument.js";
import { renderAuditionNote } from "../src/midi/voice.js";
import { StateVariableFilter } from "../src/midi/engines/dsp.js";

describe("native instrument compatibility", () => {
  it.each(["modal", "future-instrument"])("keeps unsupported %s audio silent", type => {
    // A future document can cross the runtime boundary before this client knows its type.
    const instrument = { type } as unknown as MidiInstrument;
    expect(instrumentTailMs(instrument)).toBe(0);
    const samples = renderAuditionNote({ instrument, pitch: 60, velocity: 100, durationMs: 100, sampleRate: 48000 });
    expect(samples.length).toBeGreaterThan(0);
    expect(samples.every(sample => sample === 0)).toBe(true);
  });

  it("bypasses a disabled native filter exactly", () => {
    const filter = new StateVariableFilter();
    for (const value of [-0.5, 0, 0.5]) {
      expect(filter.process(value, "none", 1000, 0.2, 48000)).toBe(value);
    }
  });

  it.each(["hp24", "bp24"] as const)("cascades both stages for %s", type => {
    const filter = new StateVariableFilter();
    const single = new StateVariableFilter();
    const singleType = type === "hp24" ? "hp12" : "bp12";
    let cascadeEnergy = 0;
    let singleEnergy = 0;
    for (let frame = 0; frame < 4800; frame++) {
      const input = Math.sin(2 * Math.PI * 100 * frame / 48000);
      const output = filter.process(input, type, 1000, 0, 48000);
      expect(Number.isFinite(output)).toBe(true);
      cascadeEnergy += output * output;
      const one = single.process(input, singleType, 1000, 0, 48000);
      singleEnergy += one * one;
    }
    expect(cascadeEnergy).toBeLessThan(singleEnergy);
  });
});
