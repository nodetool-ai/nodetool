import { PROVIDER_IDS } from "@nodetool-ai/protocol";
import { escapeDreaminaPrompt, type DreaminaNode } from "./dreamina-cli.js";
import type { TextToSpeechParams, TTSModel } from "./types.js";

/**
 * Dreamina's Seed Audio models: one prompt in, one track out with voices,
 * sound effects, ambience and music. The CLI offers them as text to speech in
 * the `omni-dubbing` scenario.
 */

/** [id, name, the CLI's model, longest prompt in characters], from `dreamina-canvas model ls --type audio`. */
const SEED_AUDIO: Array<[string, string, string, number]> = [
  ["seed_audio_1.5", "Seed Audio 1.5", "seed_audio_v1_5", 10_000],
  ["seed_audio", "Seed Audio 1.0", "seed_audio_v1", 3_000]
];

export const DREAMINA_SEED_AUDIO_MODELS: readonly TTSModel[] = SEED_AUDIO.map(([id, name]) => ({ id, name, provider: PROVIDER_IDS.DREAMINA }));

/** One Seed Audio track as a CLI node. The prompt describes the whole track: speech, effects, ambience and music. */
export function seedAudioNode(params: Pick<TextToSpeechParams, "model" | "text">): Omit<DreaminaNode, "title"> {
  const entry = SEED_AUDIO.find(([id]) => id === params.model);
  if (!entry) throw new Error(`Unknown Dreamina audio model: ${params.model}. Use one of ${SEED_AUDIO.map(([id]) => id).join(", ")}`);
  const [, name, model, longest] = entry;
  const prompt = params.text?.trim();
  if (!prompt) throw new Error("text must not be empty");
  if (prompt.length > longest) throw new Error(`${name} takes at most ${longest} characters, not ${prompt.length}`);
  return { type: "audio", prompt: escapeDreaminaPrompt(prompt), flags: { mode: "tts", model, scenario: "omni-dubbing" } };
}
