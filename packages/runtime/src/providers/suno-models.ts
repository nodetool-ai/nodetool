/**
 * Suno model catalog for the tasks Suno's MCP server offers:
 *
 * - Songs (`text_to_music`, `music_cover`, `music_extend`): `audio-create`,
 *   `audio-covers-create`, `audio-extensions-create`
 * - Stem separation (`stem_separation`): `audio-stems-create`, `two` or `twelve`
 * - Speech (`text_to_speech`): `speech-create`
 * - Sound effects and loops (`text_to_sound`): `sounds-create`
 *
 * Model ids keep the keys the earlier Chrome-tab provider used, so saved
 * workflows still resolve. `mcpModel` is the version name the MCP tools take.
 */
import { PROVIDER_IDS } from "@nodetool-ai/protocol";
import type { MusicModel, SoundModel, TTSModel } from "./types.js";

export interface SunoModelSpec {
  /** NodeTool model id, Suno's internal key, e.g. `chirp-junco`. */
  readonly id: string;
  /** Human-readable name shown in NodeTool pickers. */
  readonly name: string;
  /** Version name the MCP `model` argument takes, e.g. `v6.1`. */
  readonly mcpModel: string;
}

/** Default Suno song model (`v6.1`). */
export const SUNO_DEFAULT_MODEL = "chirp-junco";

/** Suno speech model id. */
export const SUNO_SPEECH_MODEL = "suno-speech";

/** Suno sound-effects model id. */
export const SUNO_SOUNDS_MODEL = "suno-sounds";

/** Suno stem-separation model ids: 12 parts (`twelve`) or vocals + instrumental (`two`). */
export const SUNO_STEMS_ALL_MODEL = "suno-stems-all";
export const SUNO_STEMS_VOCALS_MODEL = "suno-stems-vocals";

export const SUNO_MODEL_SPECS: readonly SunoModelSpec[] = [
  { id: "chirp-junco", name: "Suno v6.1", mcpModel: "v6.1" },
  { id: "chirp-junco-wild", name: "Suno v6.1 Wild", mcpModel: "v6.1-wild" },
  { id: "chirp-hawk", name: "Suno v6", mcpModel: "v6" },
  { id: "chirp-hawk-wild", name: "Suno v6 Wild", mcpModel: "v6-wild" },
  { id: "chirp-goose", name: "Suno v6 Mini", mcpModel: "v6-mini" }
];

export const SUNO_STEM_MODELS: readonly MusicModel[] = [
  {
    id: SUNO_STEMS_ALL_MODEL,
    name: "Suno Stems (All Instruments)",
    provider: PROVIDER_IDS.SUNO,
    supportedTasks: ["stem_separation"]
  },
  {
    id: SUNO_STEMS_VOCALS_MODEL,
    name: "Suno Stems (Vocals + Instrumental)",
    provider: PROVIDER_IDS.SUNO,
    supportedTasks: ["stem_separation"]
  }
];

export const SUNO_SONG_MODELS: readonly MusicModel[] = [
  {
    id: "chirp-junco",
    name: "Suno v6.1",
    provider: PROVIDER_IDS.SUNO,
    supportedTasks: ["text_to_music", "music_cover", "music_extend"]
  },
  {
    id: "chirp-junco-wild",
    name: "Suno v6.1 Wild",
    provider: PROVIDER_IDS.SUNO,
    supportedTasks: ["text_to_music", "music_cover", "music_extend"]
  },
  {
    id: "chirp-hawk",
    name: "Suno v6",
    provider: PROVIDER_IDS.SUNO,
    supportedTasks: ["text_to_music", "music_cover", "music_extend"]
  },
  {
    id: "chirp-hawk-wild",
    name: "Suno v6 Wild",
    provider: PROVIDER_IDS.SUNO,
    supportedTasks: ["text_to_music", "music_cover", "music_extend"]
  },
  {
    id: "chirp-goose",
    name: "Suno v6 Mini",
    provider: PROVIDER_IDS.SUNO,
    supportedTasks: ["text_to_music", "music_cover", "music_extend"]
  }
];

export const SUNO_MUSIC_MODELS: readonly MusicModel[] = [
  ...SUNO_SONG_MODELS,
  ...SUNO_STEM_MODELS
];

export const SUNO_TTS_MODELS: readonly TTSModel[] = [
  {
    id: SUNO_SPEECH_MODEL,
    name: "Suno Speech",
    provider: PROVIDER_IDS.SUNO,
    capabilities: ["instruction_control"]
  }
];

export const SUNO_SOUND_MODELS: readonly SoundModel[] = [
  {
    id: SUNO_SOUNDS_MODEL,
    name: "Suno Sounds",
    provider: PROVIDER_IDS.SUNO,
    supportedTasks: ["text_to_sound"]
  }
];
