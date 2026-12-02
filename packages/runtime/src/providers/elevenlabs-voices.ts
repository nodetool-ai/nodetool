/**
 * ElevenLabs voices that NodeTool offers by name.
 *
 * ElevenLabs retires its Default voices on December 31, 2026, and accounts
 * created since March 2026 cannot use them at all. The names below are the
 * replacements ElevenLabs suggests for each retired voice:
 * https://elevenlabs.io/docs/help-center/product/voices/my-voices/what-are-default-voices
 *
 * Saved workflows still hold retired names ("Aria") and retired ids, so
 * `resolveElevenLabsVoiceId` maps both to the replacement voice.
 */

/** Voice name → voice id. */
export const ELEVENLABS_VOICE_ID_MAP: Readonly<Record<string, string>> = {
  Alicia: "BFd5oBc2DDna33pSi4Gf",
  Baxter: "jSuBIjxMKhqIfb0wCK1F",
  Caleb: "AaOhDHYJ1XLZk74lXhdE",
  Callum: "fs2OqxduwXgp9foh2xjK",
  Darian: "gOupLcAkjEnguROwi4oS",
  Eddie: "l7kNoIfnJKPg7779LI2t",
  Elara: "WQP7cQUF5aAS6Axh5yaa",
  Eldrin: "6WwXjDDEMyNmFG95zycZ",
  Elowen: "dvbL7qkNGZY1IqPGZAjM",
  Finley: "fnYMz3F5gMEDGMWcH1ex",
  Florence: "22N9cF8z0o7y23njdyaY",
  Jade: "g7LVvkPWALzPxOQbF6OE",
  Kaelen: "10NkTYmU7tSz3Kkl3Lex",
  Lawrence: "ktkP7Nsj67dw2zcplQYt",
  Maisie: "QtY3JBOUKEB5xzrRfOKc",
  Sawyer: "8dEUmyPMdDdK91vboYih",
  Talia: "OZ0L6eISlOejga3XjDFt",
  Warren: "7QN34D2r3hCNwbOYIeK0",
  Wyatt: "FrS6cKLB1wg4WYgPa9GW"
};

export const ELEVENLABS_VOICE_NAMES: readonly string[] = Object.keys(
  ELEVENLABS_VOICE_ID_MAP
);

/** The voice used when a caller names none. */
export const ELEVENLABS_DEFAULT_VOICE = "Elara";

/**
 * Retired Default voice → [retired id, replacement name]. Aria and Charlotte
 * have no suggested replacement and map to the default voice.
 */
const RETIRED_VOICES: Readonly<Record<string, readonly [string, string]>> = {
  Aria: ["9BWtsMINqrJLrRacOk9x", ELEVENLABS_DEFAULT_VOICE],
  Charlotte: ["XB0fDUnXU5powFXDhCwa", ELEVENLABS_DEFAULT_VOICE],
  Roger: ["CwhRBWXzGAHq8TQ4Fs17", "Darian"],
  Sarah: ["EXAVITQu4vr4xnSDxMaL", "Talia"],
  Laura: ["FGY2WhTYpPnrIDTdsKH5", "Elara"],
  Charlie: ["IKne3meq5aSn9XLyUdCD", "Baxter"],
  George: ["JBFqnCBsd6RMkjVDRZzb", "Eldrin"],
  Callum: ["N2lVS1w4EtoT3dr4eOWO", "Callum"],
  River: ["SAz9YHcvj6GT2YYXdXww", "Elowen"],
  Harry: ["SOYHLrjzK2X1ezoPC6cr", "Kaelen"],
  Liam: ["TX3LPaxmHKxFdv7VOQHJ", "Lawrence"],
  Alice: ["Xb7hH8MSUJpSbSDYk0k2", "Alicia"],
  Matilda: ["XrExE9yKIg1WjnnlVkGX", "Maisie"],
  Will: ["bIHbv24MWmeRgasZH58o", "Warren"],
  Jessica: ["cgSgspJ2msm6clMCkdW9", "Jade"],
  Eric: ["cjVigY5qzO86Huf0OWal", "Eddie"],
  Chris: ["iP95p4xoKVk53GoZ742B", "Caleb"],
  Brian: ["nPczCjzI2devNBz1zQrb", "Sawyer"],
  Daniel: ["onwK4e9ZLuTAKqWW03F9", "Finley"],
  Lily: ["pFZP5JQG7iQjIQuC4Bku", "Florence"],
  Bill: ["pqHfZKP75CvOlQylNhV4", "Wyatt"]
};

const REPLACEMENT_IDS = new Map<string, string>();
for (const [name, [retiredId, replacement]] of Object.entries(RETIRED_VOICES)) {
  const id = ELEVENLABS_VOICE_ID_MAP[replacement];
  REPLACEMENT_IDS.set(retiredId, id);
  // A current name keeps its own entry. Retired "Callum" is an id-only remap.
  if (!(name in ELEVENLABS_VOICE_ID_MAP)) REPLACEMENT_IDS.set(name, id);
}

/**
 * The voice id for a voice name, a retired Default voice name or id, or any
 * other voice id. An empty value resolves to the default voice. Anything
 * unknown passes through as a voice id.
 */
export function resolveElevenLabsVoiceId(voice?: string | null): string {
  if (!voice) return ELEVENLABS_VOICE_ID_MAP[ELEVENLABS_DEFAULT_VOICE];
  return (
    ELEVENLABS_VOICE_ID_MAP[voice] ?? REPLACEMENT_IDS.get(voice) ?? voice
  );
}

/** True when `voice` is a current voice name or a retired Default voice name. */
export function isElevenLabsVoiceName(voice: string): boolean {
  return voice in ELEVENLABS_VOICE_ID_MAP || voice in RETIRED_VOICES;
}
