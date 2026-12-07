/**
 * Voice handling shared by the TTS providers that resell other vendors'
 * speech models (FAL, KIE, AtlasCloud, Replicate, Comfy Cloud).
 *
 * Every TTS call carries one `voice` string: a preset name from the model's
 * voice list, or a free-form voice id the caller typed (a cloned voice, a
 * Voice Library voice). These helpers put that string in the field each
 * endpoint names it by, so a voice id set on a script speaker reaches the
 * vendor request whichever provider serves the model.
 */

import type { ModelInputField } from "./manifest-models.js";
import {
  ELEVENLABS_VOICE_NAMES,
  resolveElevenLabsVoiceId
} from "./elevenlabs-voices.js";

/** True for a reseller model id that runs an ElevenLabs voice model. */
export function isElevenLabsModelId(modelId: string): boolean {
  return /elevenlabs|eleven-v\d|eleven_v\d/i.test(modelId);
}

/**
 * The voice to send for `modelId`. ElevenLabs models take voice ids, so a
 * NodeTool voice name ("Elara") or a retired Default voice becomes the id
 * ElevenLabs serves now. Any other voice passes through unchanged. An empty
 * voice stays empty so the endpoint's own default applies.
 */
export function vendorVoice(
  modelId: string,
  voice: string | undefined
): string | undefined {
  const trimmed = voice?.trim();
  if (!trimmed) return undefined;
  return isElevenLabsModelId(modelId)
    ? resolveElevenLabsVoiceId(trimmed)
    : trimmed;
}

/**
 * The preset voices to offer for a reseller model. An ElevenLabs model whose
 * endpoint takes any voice id (`acceptsAnyVoiceId`, or no declared list) lists
 * the NodeTool voice names first, so the picker offers the same voices as the
 * direct ElevenLabs provider, then any ids the reseller declares. An endpoint
 * with a closed list offers that list alone.
 */
export function resellerVoiceList(
  modelId: string,
  declared: readonly string[] | undefined,
  acceptsAnyVoiceId = false
): string[] | undefined {
  const presets = declared ?? [];
  if (
    isElevenLabsModelId(modelId) &&
    (acceptsAnyVoiceId || presets.length === 0)
  ) {
    return [...new Set([...ELEVENLABS_VOICE_NAMES, ...presets])];
  }
  return presets.length > 0 ? [...presets] : undefined;
}

/** Field names a text-to-speech endpoint takes its spoken text under, in preference order. */
const TEXT_FIELDS = ["text", "prompt", "script", "gen_text", "input"] as const;

/** Field names a text-to-speech endpoint takes its voice under, in preference order. */
const VOICE_FIELDS = ["voice", "voice_id", "speaker", "voice_name"] as const;

/** Free-form voice id fields that sit beside an enumerated preset field. */
const CUSTOM_VOICE_FIELDS = ["custom_voice", "voice_id"] as const;

export interface ManifestSpeechArgs {
  text: string;
  voice?: string;
  speed?: number;
  language?: string;
  instructions?: string;
}

export interface ManifestSpeechOptions {
  /**
   * The endpoint accepts any voice id in its preset field, whatever list the
   * manifest declares. KIE documents this for its ElevenLabs models.
   */
  acceptsAnyVoiceId?: boolean;
}

/**
 * Shape a text-to-speech request from a manifest's declared inputs.
 *
 * - The text goes in the first text field the model declares.
 * - The voice goes in the first voice field it declares. A preset list is
 *   matched case-insensitively. A voice outside the list goes to a free-form
 *   sibling field (`custom_voice`, `voice_id`) when the model has one, and to
 *   the preset field itself when `acceptsAnyVoiceId` is set. Otherwise it
 *   fails before the paid request, naming the presets.
 * - Dialogue models get one turn: `dialogue: [{ text, voice }]`, or Gemini's
 *   `speakers` plus `dialogue_turns`.
 *
 * An empty `fields` list (a model the manifest does not describe) sends
 * `text` and `voice`.
 */
export function buildManifestSpeechInput(
  modelId: string,
  fields: readonly ModelInputField[],
  args: ManifestSpeechArgs,
  options: ManifestSpeechOptions = {}
): Record<string, unknown> {
  const voice = args.voice?.trim() || undefined;
  if (fields.length === 0) {
    const input: Record<string, unknown> = { text: args.text };
    if (voice) input.voice = vendorVoice(modelId, voice);
    if (args.speed != null) input.speed = args.speed;
    return input;
  }
  const byName = new Map(fields.map((f) => [f.name, f]));
  const input: Record<string, unknown> = {};

  if (byName.has("speakers") && byName.has("dialogue_turns")) {
    const speaker = "Speaker 1";
    input.speakers = [
      { speaker_id: speaker, ...(voice && { voice_name: voice }) }
    ];
    input.dialogue_turns = [{ speaker_id: speaker, text: args.text }];
  } else if (byName.has("dialogue")) {
    const turnVoice = vendorVoice(modelId, voice);
    input.dialogue = [
      { text: args.text, ...(turnVoice && { voice: turnVoice }) }
    ];
  } else {
    const textField = TEXT_FIELDS.find((name) => byName.has(name)) ?? "text";
    input[textField] = args.text;
    if (voice) placeVoice(modelId, byName, input, voice, options);
  }

  if (args.speed != null && byName.has("speed")) input.speed = args.speed;
  if (args.language) {
    const languageField = ["language", "language_code"].find((name) =>
      byName.has(name)
    );
    if (languageField) input[languageField] = args.language;
  }
  if (args.instructions && byName.has("instructions")) {
    input.instructions = args.instructions;
  }
  return input;
}

function placeVoice(
  modelId: string,
  byName: ReadonlyMap<string, ModelInputField>,
  input: Record<string, unknown>,
  voice: string,
  options: ManifestSpeechOptions
): void {
  const resolved = vendorVoice(modelId, voice) ?? voice;
  const field = VOICE_FIELDS.map((name) => byName.get(name)).find(
    (f) => f !== undefined
  );
  if (!field) {
    const custom = CUSTOM_VOICE_FIELDS.find((name) => byName.has(name));
    if (custom) {
      input[custom] = resolved;
      return;
    }
    throw new Error(
      `${modelId} takes no voice, so "${voice}" cannot be used. Pick a speech model with voices, or clear the voice.`
    );
  }
  const presets = field.enumValues ?? [];
  if (presets.length === 0) {
    input[field.name] = resolved;
    return;
  }
  // A preset is matched as typed first: a closed ElevenLabs list on a
  // reseller names retired voices ("Roger") the resolver would turn into ids.
  const match =
    findPreset(presets, voice) ??
    (resolved !== voice ? findPreset(presets, resolved) : undefined);
  if (match) {
    input[field.name] = match;
    return;
  }
  const custom = CUSTOM_VOICE_FIELDS.find(
    (name) => name !== field.name && byName.has(name)
  );
  if (custom) {
    input[custom] = resolved;
    return;
  }
  if (options.acceptsAnyVoiceId) {
    input[field.name] = resolved;
    return;
  }
  throw new Error(
    `${modelId} has no voice "${voice}". Use one of: ${presets.join(", ")}`
  );
}

function findPreset(
  presets: readonly string[],
  voice: string
): string | undefined {
  const lower = voice.toLowerCase();
  return presets.find((p) => p.toLowerCase() === lower);
}
