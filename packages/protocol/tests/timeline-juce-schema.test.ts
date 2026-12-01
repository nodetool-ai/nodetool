import { describe, expect, it } from "vitest";
import { JUCE_DEVICE_IDS, midiInstrument, timelineDocument } from "../src/api-schemas/timeline.js";

describe("saved JUCE instruments", () => {
  it.each(JUCE_DEVICE_IDS)("preserves %s and its opaque state on a MIDI track", device => {
    const instrument = { type: "juce", device, state: "AAEC/w==", gainDb: -6 };
    const track = { id: "keys", name: "Keys", type: "midi", index: 0, heightPx: 80, visible: true, locked: false, instrument };
    expect(timelineDocument.parse({ tracks: [track], clips: [], markers: [] }).tracks[0].instrument).toEqual(instrument);
  });
  it("reports an unknown device clearly", () => {
    const result = midiInstrument.safeParse({ type: "juce", device: "missing-synth", state: "", gainDb: 0 });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues).toEqual(expect.arrayContaining([expect.objectContaining({ path: ["device"], message: expect.stringContaining("Unknown JUCE device") })]));
    }
  });
  it.each(["%%%", "data:audio/wav;base64,AA==", "A"])("rejects malformed state %s", state => {
    expect(midiInstrument.safeParse({ type: "juce", device: "prophetx", state, gainDb: 0 }).success).toBe(false);
  });
  it("accepts empty default state and rejects invalid gain", () => {
    expect(midiInstrument.parse({ type: "juce", device: "prophetx", state: "", gainDb: 0 })).toEqual({ type: "juce", device: "prophetx", state: "", gainDb: 0 });
    expect(midiInstrument.safeParse({ type: "juce", device: "prophetx", state: "", gainDb: 25 }).success).toBe(false);
  });
});
