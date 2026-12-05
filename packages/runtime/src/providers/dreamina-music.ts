import { randomUUID } from "node:crypto";
import { PROVIDER_IDS } from "@nodetool-ai/protocol";
import type { EncodedAudioResult, MusicModel, TextToMusicParams } from "./types.js";

/**
 * Dreamina's AI music, built on the same web API as images and video. The page
 * calls it `generate_instrumental` (no lyrics, with or without a model key)
 * and `generate_song` (a model from `audio_generate/get_common_config`,
 * optional lyrics and vocal gender).
 * This module holds the request shapes. The provider supplies the signed
 * transport, so the module has no browser dependency of its own.
 */
export interface DreaminaMusicApi {
  callApi<T>(path: string, body: unknown): Promise<T>;
  submitAndAwait(body: Record<string, unknown>, submitId: string, timeoutMs: number, signal?: AbortSignal): Promise<DreaminaMusicRecord>;
  download(url: string, signal?: AbortSignal): Promise<Uint8Array>;
  appId: number;
  daVersion: string;
}

export interface DreaminaMusicRecord {
  item_list?: Array<{
    audio?: { origin_audio?: { url?: string; audio_url?: string; format?: string; duration_ms?: number } };
    common_attr?: { item_urls?: string[] };
  }>;
}

interface SongOption {
  key: string;
  enum_val?: { string_value?: string[] | null; int_value?: number[] | null; default_val_idx?: number | null; struct_value?: Array<{ source_value: string }> | null };
  bool_val?: boolean;
  music_config?: { max_prompt_length?: number; max_lyrics_length?: number; max_prompt_length_map?: Partial<Record<"instrumental" | "prompt_only" | "prompt_with_lyrics", number>> };
}
interface SongModelConfig { model_req_key: string; model_name: string; model_status?: number; options?: SongOption[] }

/** The one model id that needs no Dreamina model key. */
export const DREAMINA_INSTRUMENTAL_MODEL = "instrumental";

/** A music model id with this suffix renders the model's instrumental mode: no vocals, no lyrics. */
export const DREAMINA_INSTRUMENTAL_SUFFIX = ":instrumental";

/**
 * The keyless instrumental model, then the account's music models captured
 * from the `song` scene of `audio_generate/get_common_config`, each also in
 * its instrumental mode. Listing must not wait on the browser tab, so the
 * provider serves this list. Object literals keep it readable by the
 * marketing model directory generator. Generation reads the live config,
 * which holds the prompt and lyrics limits.
 */
const MUSIC_MODELS: readonly MusicModel[] = [
  { id: DREAMINA_INSTRUMENTAL_MODEL, name: "Dreamina Instrumental", provider: PROVIDER_IDS.DREAMINA, supportedTasks: ["text_to_music"] },
  { id: "minimax_music_3", name: "MiniMax Music 3.0", provider: PROVIDER_IDS.DREAMINA, supportedTasks: ["text_to_music"] },
  { id: "minimax_music_3:instrumental", name: "MiniMax Music 3.0 Instrumental", provider: PROVIDER_IDS.DREAMINA, supportedTasks: ["text_to_music"] },
  { id: "mureka_music_8", name: "Mureka V8", provider: PROVIDER_IDS.DREAMINA, supportedTasks: ["text_to_music"] },
  { id: "mureka_music_8:instrumental", name: "Mureka V8 Instrumental", provider: PROVIDER_IDS.DREAMINA, supportedTasks: ["text_to_music"] }
];

const MUSIC_MIN_VERSION = "3.2.3";
/** The web app's draft schema for a music model key on instrumental tracks and `music_config` on songs (`AudioMusicConfig`). */
const MUSIC_CONFIG_MIN_VERSION = "3.3.34";
const MUSIC_TIMEOUT_MS = 5 * 60_000;
const CONFIG_TTL_MS = 5 * 60_000;
const DEFAULT_DURATION_SECONDS = 10;
const ONLINE = 0;

const MIME_BY_FORMAT: Record<string, string> = { wav: "audio/wav", mp3: "audio/mpeg", m4a: "audio/mp4", aac: "audio/aac", flac: "audio/flac" };

/** Lyrics travel as a rich prompt: one paragraph node per line, each holding one text node. */
function lyricsNode(lyrics: string): Record<string, unknown> {
  const lines = lyrics.split(/\r?\n/).map((line) => line.trimEnd());
  return {
    type: "",
    id: randomUUID(),
    children: lines.map((content) => ({ type: "paragraph", id: randomUUID(), children: [{ type: "text", id: randomUUID(), content }] }))
  };
}

interface MusicDraftInput {
  kind: "generate_instrumental" | "generate_song";
  prompt: string;
  /** Left out for models without a duration option: they choose the length. */
  durationSeconds?: number;
  modelKey?: string;
  lyrics?: string;
  /** A song's `music_config.gender`. Set for models that offer the gender option. */
  gender?: string;
}

function semverAtLeast(version: string, floor: string): string {
  const parts = (v: string): number[] => v.split(".").map(Number);
  const [a, b] = [parts(version), parts(floor)];
  for (let i = 0; i < 3; i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0) ? version : floor;
  }
  return version;
}

export function musicDraftFor(input: MusicDraftInput, daVersion: string): string {
  const id = (): string => randomUUID();
  // From the web app's draft classes: a model key on an instrumental track or
  // a `music_config` on a song needs the AudioMusicConfig schema and feature,
  // and a song with a model key declares Text2SongSupportModel.
  const musicConfig = input.kind === "generate_song" && input.gender !== undefined;
  const instrumentalKey = input.kind === "generate_instrumental" && Boolean(input.modelKey);
  const needsMusicConfig = musicConfig || instrumentalKey;
  const minVersion = needsMusicConfig ? MUSIC_CONFIG_MIN_VERSION : MUSIC_MIN_VERSION;
  const ability: Record<string, unknown> = { type: "", id: id(), ...(needsMusicConfig && { min_version: MUSIC_CONFIG_MIN_VERSION }), prompt: input.prompt };
  if (input.durationSeconds !== undefined) { ability.duration = input.durationSeconds; }
  ability.title = "";
  if (input.kind === "generate_song") {
    ability.tags = [];
    ability.model_req_key = input.modelKey;
    if (input.lyrics) { ability.lyrics = lyricsNode(input.lyrics); }
    if (musicConfig) { ability.music_config = { gender: input.gender }; }
  } else if (input.modelKey) {
    ability.model_req_key = input.modelKey;
  }
  const minFeatures = [
    ...(input.kind === "generate_song" && input.modelKey ? ["AIGC_GenerateType_Text2SongSupportModel"] : []),
    ...(needsMusicConfig ? ["AIGC_Audio_MusicConfig"] : [])
  ];
  const component = {
    type: "audio_base_component",
    id: id(),
    min_version: MUSIC_MIN_VERSION,
    min_features: minFeatures,
    aigc_mode: "workbench",
    metadata: { type: "", id: id(), created_platform: 3, created_platform_version: "", created_time_in_ms: String(Date.now()), created_did: "" },
    generate_type: input.kind,
    abilities: { type: "", id: id(), [input.kind]: ability }
  };
  return JSON.stringify({ type: "draft", id: id(), min_version: minVersion, min_features: [], is_from_tsn: true, version: semverAtLeast(daVersion, minVersion), main_component_id: component.id, component_list: [component] });
}

function songOption(model: SongModelConfig, key: string): SongOption | undefined {
  return model.options?.find((o) => o.key === key);
}

function songEnum(model: SongModelConfig, key: string): number[] {
  const values = songOption(model, key)?.enum_val?.int_value;
  return Array.isArray(values) ? values : [];
}

/** The longest prompt the model takes for this kind of track, when its config says. */
function promptLimit(model: SongModelConfig, kind: "instrumental" | "prompt_only" | "prompt_with_lyrics"): number | undefined {
  const config = songOption(model, "music")?.music_config;
  return config?.max_prompt_length_map?.[kind] ?? config?.max_prompt_length;
}

/** First audio URL on a finished record: the original track, then the item's file list. */
export function musicUrlOf(record: DreaminaMusicRecord): { url: string; format: string } | undefined {
  const item = record.item_list?.[0];
  const original = item?.audio?.origin_audio;
  const url = original?.url ?? original?.audio_url ?? item?.common_attr?.item_urls?.[0];
  return url ? { url, format: (original?.format ?? "wav").toLowerCase() } : undefined;
}

export interface DreaminaMusic {
  models(): Promise<MusicModel[]>;
  generate(params: TextToMusicParams): Promise<EncodedAudioResult>;
}

export function createDreaminaMusic(api: DreaminaMusicApi): DreaminaMusic {
  let cache: { at: number; songs: SongModelConfig[] } | null = null;

  /** The account's music models. Some accounts and regions list none, and then only the keyless instrumental model works. */
  const songModels = async (): Promise<SongModelConfig[]> => {
    if (cache && Date.now() - cache.at < CONFIG_TTL_MS) return cache.songs;
    const data = await api.callApi<{ song?: { model_list?: SongModelConfig[] | null } }>("/mweb/v1/audio_generate/get_common_config", { scene_list: ["song"] });
    const songs = (data.song?.model_list ?? []).filter((m) => (m.model_status ?? ONLINE) === ONLINE);
    cache = { at: Date.now(), songs };
    return songs;
  };

  return {
    /** Served from the captured catalog, so listing never waits on the browser tab. */
    async models(): Promise<MusicModel[]> {
      return MUSIC_MODELS.map((model) => ({ ...model }));
    },

    async generate(params: TextToMusicParams): Promise<EncodedAudioResult> {
      const prompt = params.prompt?.trim();
      if (!prompt) throw new Error("prompt must not be empty");
      const lyrics = params.lyrics?.trim();
      const requestedSeconds = params.durationSeconds ?? undefined;
      if (requestedSeconds !== undefined && (!Number.isInteger(requestedSeconds) || requestedSeconds <= 0)) throw new Error(`Dreamina music takes a whole number of seconds, not ${requestedSeconds}`);

      let draft: string;
      if (params.model.id === DREAMINA_INSTRUMENTAL_MODEL) {
        if (lyrics) throw new Error("The Dreamina instrumental model takes no lyrics. Pick a vocal model to sing them");
        draft = musicDraftFor({ kind: "generate_instrumental", prompt, durationSeconds: requestedSeconds ?? DEFAULT_DURATION_SECONDS }, api.daVersion);
      } else {
        const instrumental = params.model.id.endsWith(DREAMINA_INSTRUMENTAL_SUFFIX);
        const key = instrumental ? params.model.id.slice(0, -DREAMINA_INSTRUMENTAL_SUFFIX.length) : params.model.id;
        const config = (await songModels()).find((m) => m.model_req_key === key);
        if (!config) throw new Error(`Unknown Dreamina music model: ${params.model.id}`);
        if (instrumental && songOption(config, "support_instrumental")?.bool_val !== true) throw new Error(`Dreamina model ${config.model_name} has no instrumental mode`);
        if (instrumental && lyrics) throw new Error(`${config.model_name} Instrumental takes no lyrics. Pick ${config.model_name} to sing them`);
        const limit = promptLimit(config, instrumental ? "instrumental" : lyrics ? "prompt_with_lyrics" : "prompt_only");
        if (limit !== undefined && prompt.length > limit) throw new Error(`${config.model_name} takes a prompt of at most ${limit} characters here, not ${prompt.length}`);
        const lyricsLimit = songOption(config, "music")?.music_config?.max_lyrics_length;
        if (lyrics && lyricsLimit !== undefined && lyrics.length > lyricsLimit) throw new Error(`${config.model_name} takes lyrics of at most ${lyricsLimit} characters, not ${lyrics.length}`);
        // A model without a duration option chooses the length itself, so a requested duration is not sent.
        const durations = songEnum(config, "duration");
        let durationSeconds: number | undefined;
        if (durations.length > 0) {
          durationSeconds = requestedSeconds ?? DEFAULT_DURATION_SECONDS;
          if (!durations.includes(durationSeconds)) throw new Error(`Dreamina model ${config.model_name} offers ${durations.join(", ")} second tracks, not ${durationSeconds}`);
        }
        const draftInput: MusicDraftInput = { kind: instrumental ? "generate_instrumental" : "generate_song", prompt, modelKey: config.model_req_key };
        if (durationSeconds !== undefined) { draftInput.durationSeconds = durationSeconds; }
        if (!instrumental) {
          if (lyrics) { draftInput.lyrics = lyrics; }
          const genders = songOption(config, "gender")?.enum_val?.struct_value?.map((g) => g.source_value);
          if (genders) {
            // `providerOptions.gender`: "male" or "female". The empty default lets the model choose.
            const gender = typeof params.providerOptions?.gender === "string" ? params.providerOptions.gender : "";
            if (!genders.includes(gender)) throw new Error(`Dreamina model ${config.model_name} takes gender ${genders.map((g) => JSON.stringify(g)).join(", ")}, not ${JSON.stringify(gender)}`);
            draftInput.gender = gender;
          }
        }
        draft = musicDraftFor(draftInput, api.daVersion);
      }

      const submitId = randomUUID();
      const record = await api.submitAndAwait({
        ...(params.model.id !== DREAMINA_INSTRUMENTAL_MODEL && { extend: { root_model: params.model.id.replace(DREAMINA_INSTRUMENTAL_SUFFIX, "") } }),
        submit_id: submitId,
        metrics_extra: JSON.stringify({ isDefaultSeed: 1, originSubmitId: submitId, isRegenerate: false }),
        draft_content: draft,
        http_common_info: { aid: api.appId }
      }, submitId, (params.timeoutSeconds ?? MUSIC_TIMEOUT_MS / 1000) * 1000, params.signal);
      const found = musicUrlOf(record);
      if (!found) throw new Error("Dreamina finished without audio");
      return { data: await api.download(found.url, params.signal), mimeType: MIME_BY_FORMAT[found.format] ?? `audio/${found.format}` };
    }
  };
}
