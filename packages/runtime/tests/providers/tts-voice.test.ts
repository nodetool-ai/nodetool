import { describe, expect, it } from "vitest";
import {
  buildManifestSpeechInput,
  isElevenLabsModelId,
  resellerVoiceList,
  vendorVoice
} from "../../src/providers/tts-voice.js";
import type { ModelInputField } from "../../src/providers/manifest-models.js";

const str = (name: string): ModelInputField => ({ name, type: "str" });
const presets = (name: string, values: string[]): ModelInputField => ({
  name,
  type: "enum",
  enumValues: values
});

describe("tts-voice", () => {
  it("recognizes ElevenLabs model ids across resellers", () => {
    for (const id of [
      "elevenlabs/v3",
      "fal-ai/elevenlabs/tts/eleven-v3",
      "elevenlabs/text-to-speech-turbo-2-5",
      "elevenlabs/v3/text-to-speech"
    ]) {
      expect(isElevenLabsModelId(id)).toBe(true);
    }
    expect(isElevenLabsModelId("minimax/speech-2.8-hd")).toBe(false);
  });

  it("maps ElevenLabs names to ids and passes other voices through", () => {
    expect(vendorVoice("elevenlabs/v3", "Elara")).toBe("WQP7cQUF5aAS6Axh5yaa");
    expect(vendorVoice("elevenlabs/v3", "anyVoiceId")).toBe("anyVoiceId");
    expect(vendorVoice("minimax/speech-2.8-hd", " Wise_Woman ")).toBe("Wise_Woman");
    expect(vendorVoice("elevenlabs/v3", "  ")).toBeUndefined();
  });

  it("offers NodeTool voices only where the ElevenLabs endpoint takes any id", () => {
    expect(resellerVoiceList("elevenlabs/v3", undefined)?.[0]).toBe("Alicia");
    expect(resellerVoiceList("elevenlabs/v3", ["Rachel"])).toEqual(["Rachel"]);
    expect(resellerVoiceList("elevenlabs/v3", ["abc"], true)).toContain("Elara");
    expect(resellerVoiceList("other/tts", undefined)).toBeUndefined();
  });

  it("sends text and voice for a model the manifest does not describe", () => {
    expect(
      buildManifestSpeechInput("x/y", [], { text: "hi", voice: "v", speed: 1.1 })
    ).toEqual({ text: "hi", voice: "v", speed: 1.1 });
  });

  it("routes a voice outside the presets to a free-form field", () => {
    const fields = [str("prompt"), presets("voice", ["Luna"]), str("custom_voice")];
    expect(buildManifestSpeechInput("r/c", fields, { text: "hi", voice: "luna" }))
      .toEqual({ prompt: "hi", voice: "Luna" });
    expect(buildManifestSpeechInput("r/c", fields, { text: "hi", voice: "id9" }))
      .toEqual({ prompt: "hi", custom_voice: "id9" });
  });

  it("matches a closed ElevenLabs list as typed before resolving retired names", () => {
    const fields = [str("prompt"), presets("voice", ["Rachel", "Roger"])];
    expect(
      buildManifestSpeechInput("elevenlabs/v3", fields, { text: "hi", voice: "Roger" })
    ).toEqual({ prompt: "hi", voice: "Roger" });
  });

  it("refuses a voice for a model with no voice field", () => {
    expect(() =>
      buildManifestSpeechInput("a/b", [str("text")], { text: "hi", voice: "v" })
    ).toThrow(/takes no voice/);
  });
});
