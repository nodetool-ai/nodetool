import { describe, expect, it } from "vitest";
import { DREAMINA_SEED_AUDIO_MODELS, seedAudioNode } from "../../src/providers/dreamina-audio.js";

describe("Dreamina Seed Audio models", () => {
  it("lists Seed Audio 1.5 and 1.0 by their stable NodeTool model ids", () => {
    expect(DREAMINA_SEED_AUDIO_MODELS.map((m) => [m.id, m.name, m.provider])).toEqual([
      ["seed_audio_1.5", "Seed Audio 1.5", "dreamina"],
      ["seed_audio", "Seed Audio 1.0", "dreamina"]
    ]);
  });
});

describe("Dreamina Seed Audio CLI node", () => {
  it.each([
    ["seed_audio_1.5", "seed_audio_v1_5"],
    ["seed_audio", "seed_audio_v1"]
  ])("maps %s to CLI model %s in the omni-dubbing scenario", (model, cliModel) => {
    expect(seedAudioNode({ model, text: " waves {{calm}} and a narrator " })).toEqual({
      type: "audio",
      prompt: "waves \\{{calm}} and a narrator",
      flags: { mode: "tts", model: cliModel, scenario: "omni-dubbing" }
    });
  });

  it("rejects an unknown model, an empty prompt and a prompt over the model's limit", () => {
    expect(() => seedAudioNode({ model: "seed_tts", text: "hi" })).toThrow(/Unknown Dreamina audio model: seed_tts/);
    expect(() => seedAudioNode({ model: "seed_audio", text: "   " })).toThrow(/text must not be empty/);
    expect(() => seedAudioNode({ model: "seed_audio", text: "a".repeat(3001) })).toThrow(/Seed Audio 1\.0 takes at most 3000 characters, not 3001/);
    expect(seedAudioNode({ model: "seed_audio", text: "a".repeat(3000) }).flags.model).toBe("seed_audio_v1");
    expect(seedAudioNode({ model: "seed_audio_1.5", text: "a".repeat(3001) }).flags.model).toBe("seed_audio_v1_5");
    expect(() => seedAudioNode({ model: "seed_audio_1.5", text: "a".repeat(10_001) })).toThrow(/Seed Audio 1\.5 takes at most 10000 characters, not 10001/);
  });
});
