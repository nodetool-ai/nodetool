import { describe, expect, it } from "vitest";
import {
  ELEVENLABS_DEFAULT_VOICE,
  ELEVENLABS_VOICE_ID_MAP,
  ELEVENLABS_VOICE_NAMES,
  isElevenLabsVoiceName,
  resolveElevenLabsVoiceId
} from "../../src/providers/elevenlabs-voices.js";

/** Default voice ids ElevenLabs retires on December 31, 2026. */
const RETIRED_IDS = [
  "9BWtsMINqrJLrRacOk9x",
  "CwhRBWXzGAHq8TQ4Fs17",
  "EXAVITQu4vr4xnSDxMaL",
  "FGY2WhTYpPnrIDTdsKH5",
  "IKne3meq5aSn9XLyUdCD",
  "JBFqnCBsd6RMkjVDRZzb",
  "N2lVS1w4EtoT3dr4eOWO",
  "SAz9YHcvj6GT2YYXdXww",
  "SOYHLrjzK2X1ezoPC6cr",
  "TX3LPaxmHKxFdv7VOQHJ",
  "XB0fDUnXU5powFXDhCwa",
  "Xb7hH8MSUJpSbSDYk0k2",
  "XrExE9yKIg1WjnnlVkGX",
  "bIHbv24MWmeRgasZH58o",
  "cgSgspJ2msm6clMCkdW9",
  "cjVigY5qzO86Huf0OWal",
  "iP95p4xoKVk53GoZ742B",
  "nPczCjzI2devNBz1zQrb",
  "onwK4e9ZLuTAKqWW03F9",
  "pFZP5JQG7iQjIQuC4Bku",
  "pqHfZKP75CvOlQylNhV4"
];

const currentIds = new Set(Object.values(ELEVENLABS_VOICE_ID_MAP));

describe("ElevenLabs voices", () => {
  it("offers no retired Default voice id", () => {
    expect(RETIRED_IDS.filter((id) => currentIds.has(id))).toEqual([]);
  });

  it("offers each voice once", () => {
    expect(currentIds.size).toBe(ELEVENLABS_VOICE_NAMES.length);
  });

  it("resolves a current name to its id", () => {
    expect(resolveElevenLabsVoiceId("Eldrin")).toBe("6WwXjDDEMyNmFG95zycZ");
  });

  it("resolves an empty voice to the default voice", () => {
    const id = ELEVENLABS_VOICE_ID_MAP[ELEVENLABS_DEFAULT_VOICE];
    expect(id).toBeTruthy();
    expect(resolveElevenLabsVoiceId(undefined)).toBe(id);
    expect(resolveElevenLabsVoiceId("")).toBe(id);
  });

  it("maps every retired id to a current voice", () => {
    for (const id of RETIRED_IDS) {
      expect(currentIds.has(resolveElevenLabsVoiceId(id))).toBe(true);
    }
  });

  it("maps retired names to the suggested replacement", () => {
    expect(resolveElevenLabsVoiceId("George")).toBe(ELEVENLABS_VOICE_ID_MAP.Eldrin);
    expect(resolveElevenLabsVoiceId("Brian")).toBe(ELEVENLABS_VOICE_ID_MAP.Sawyer);
    expect(resolveElevenLabsVoiceId("Aria")).toBe(
      ELEVENLABS_VOICE_ID_MAP[ELEVENLABS_DEFAULT_VOICE]
    );
    // The new Callum shares the retired voice's name.
    expect(resolveElevenLabsVoiceId("N2lVS1w4EtoT3dr4eOWO")).toBe(
      ELEVENLABS_VOICE_ID_MAP.Callum
    );
  });

  it("passes any other value through as a voice id", () => {
    expect(resolveElevenLabsVoiceId("customVoiceId123")).toBe("customVoiceId123");
  });

  it("recognises current and retired names only", () => {
    expect(isElevenLabsVoiceName("Elara")).toBe(true);
    expect(isElevenLabsVoiceName("Aria")).toBe(true);
    expect(isElevenLabsVoiceName("customVoiceId123")).toBe(false);
  });
});
