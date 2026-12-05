import { randomUUID } from "node:crypto";
import { PROVIDER_IDS } from "@nodetool-ai/protocol";
import { musicUrlOf, type DreaminaMusicApi } from "./dreamina-music.js";
import type { EncodedAudioResult, TextToSpeechParams, TTSModel } from "./types.js";

/**
 * Dreamina's Seed Audio models: one prompt in, one track out with voices,
 * sound effects, ambience and music. The web app lists them in the `tts`
 * scene of `audio_generate/get_common_config` and submits a `text_to_speech`
 * ability in `unified_edit` mode, with the prompt as a text entry of
 * `unified_edit_input.meta_list`. The provider supplies the signed transport.
 */

/** [model_req_key, name, longest prompt in characters], from the live `tts` scene config. */
const SEED_AUDIO: Array<[string, string, number]> = [
  ["seed_audio_1.5", "Seed Audio 1.5", 10_000],
  ["seed_audio", "Seed Audio 1.0", 2_000]
];

/** The web app's draft schema for a `text_to_speech` ability in `unified_edit` mode (`AudioTTSUnifiedEdit`). */
const UNIFIED_EDIT_MIN_VERSION = "3.3.27";
const AUDIO_COMPONENT_MIN_VERSION = "3.2.3";
const SEED_AUDIO_TIMEOUT_MS = 5 * 60_000;

const MIME_BY_FORMAT: Record<string, string> = { wav: "audio/wav", mp3: "audio/mpeg", m4a: "audio/mp4", aac: "audio/aac", flac: "audio/flac" };

export const DREAMINA_SEED_AUDIO_MODELS: readonly TTSModel[] = SEED_AUDIO.map(([id, name]) => ({ id, name, provider: PROVIDER_IDS.DREAMINA }));

export function seedAudioDraftFor(model: string, prompt: string, daVersion: string): string {
  const id = (): string => randomUUID();
  const ability = {
    type: "",
    id: id(),
    min_version: UNIFIED_EDIT_MIN_VERSION,
    text: "",
    voice_name: "",
    mode: "unified_edit",
    model_req_key: model,
    unified_edit_input: {
      type: "",
      id: id(),
      material_list: [],
      meta_list: [{ type: "", id: id(), meta_type: "text", text: prompt }]
    }
  };
  const component = {
    type: "audio_base_component",
    id: id(),
    min_version: AUDIO_COMPONENT_MIN_VERSION,
    aigc_mode: "workbench",
    metadata: { type: "", id: id(), created_platform: 3, created_platform_version: "", created_time_in_ms: String(Date.now()), created_did: "" },
    generate_type: "generate_tts",
    abilities: { type: "", id: id(), text_to_speech: ability }
  };
  return JSON.stringify({ type: "draft", id: id(), min_version: UNIFIED_EDIT_MIN_VERSION, min_features: [], is_from_tsn: true, version: daVersion, main_component_id: component.id, component_list: [component] });
}

/** Generate one Seed Audio track. The prompt describes the whole track: speech, effects, ambience and music. */
export async function generateSeedAudio(api: DreaminaMusicApi, params: TextToSpeechParams): Promise<EncodedAudioResult> {
  const entry = SEED_AUDIO.find(([id]) => id === params.model);
  if (!entry) throw new Error(`Unknown Dreamina audio model: ${params.model}. Use one of ${SEED_AUDIO.map(([id]) => id).join(", ")}`);
  const [model, name, longest] = entry;
  const prompt = params.text?.trim();
  if (!prompt) throw new Error("text must not be empty");
  if (prompt.length > longest) throw new Error(`${name} takes at most ${longest} characters, not ${prompt.length}`);

  const submitId = randomUUID();
  const record = await api.submitAndAwait({
    extend: { root_model: model },
    submit_id: submitId,
    metrics_extra: JSON.stringify({ isDefaultSeed: 1, originSubmitId: submitId, isRegenerate: false }),
    draft_content: seedAudioDraftFor(model, prompt, api.daVersion),
    http_common_info: { aid: api.appId }
  }, submitId, SEED_AUDIO_TIMEOUT_MS, params.signal);
  const found = musicUrlOf(record);
  if (!found) throw new Error("Dreamina finished without audio");
  return { data: await api.download(found.url, params.signal), mimeType: MIME_BY_FORMAT[found.format] ?? `audio/${found.format}` };
}
