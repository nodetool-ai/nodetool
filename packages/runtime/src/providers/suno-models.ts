/**
 * Suno (`suno.com`) model catalog across all supported modalities:
 *
 * - Music & editing (`text_to_music`, `music_cover`, `music_extend`,
 *   `music_inpaint`) from `/a/api/billing/info/`
 * - Stem separation (`stem_separation`) via Suno's Extract Stems dialog
 * - Speech (`text_to_speech`) via Suno's Speech tab
 * - Sound effects & loops (`text_to_sound`) via Suno's Sounds tab
 * - Visuals (`text_to_image`, `image_to_image`, `text_to_video`,
 *   `image_to_video`, `extend_video`) from `/a/api/visual/models`
 *
 * Static catalogs let model pickers list Suno models without attaching to the
 * user's Chrome tab; live account responses refresh music and visual models
 * once a call runs.
 */
import { PROVIDER_IDS } from "@nodetool-ai/protocol";
import type {
  ImageModel,
  MusicInpaintMode,
  MusicModel,
  SoundModel,
  TTSModel,
  VideoModel
} from "./types.js";

export interface SunoModelSpec {
  /** Suno internal model key (`mv` / `external_key`), e.g. `chirp-junco`. */
  readonly id: string;
  /** Human-readable name shown in NodeTool pickers. */
  readonly name: string;
  /** Untranslated short version label shown in Suno's model picker (`v6.1`). */
  readonly menuLabel: string;
  /** Whether Suno tags this model as Pro. */
  readonly requiresPro: boolean;
}

export interface SunoImageModelSpec {
  readonly id: string;
  readonly name: string;
  readonly aspectRatios: readonly string[];
  readonly maxReferenceImages: number;
  readonly maxPromptChars: number;
}

export interface SunoVideoModelSpec {
  readonly id: string;
  readonly name: string;
  readonly aspectRatios: readonly string[];
  readonly durations: readonly number[];
  readonly defaultDurationSec: number;
  readonly resolutions: readonly string[];
  readonly defaultResolution: string;
  readonly maxReferenceImages: number;
  readonly maxPromptChars: number;
}

/** Default Suno song model (`v6.1`). */
export const SUNO_DEFAULT_MODEL = "chirp-junco";

/** Default Suno speech model id. */
export const SUNO_SPEECH_MODEL = "suno-speech";

/** Default Suno sound-effects model id. */
export const SUNO_SOUNDS_MODEL = "suno-sounds";

/** Suno stem-separation model ids (12-instrument Auto split vs 2-stem Vocals + Instrumental). */
export const SUNO_STEMS_ALL_MODEL = "suno-stems-all";
export const SUNO_STEMS_VOCALS_MODEL = "suno-stems-vocals";

/** Default Suno visual image and video model ids. */
export const SUNO_DEFAULT_IMAGE_MODEL = "image-1";
export const SUNO_DEFAULT_VIDEO_MODEL = "video-2";

export const SUNO_MUSIC_TASKS: readonly string[] = [
  "text_to_music",
  "music_cover",
  "music_extend",
  "music_inpaint"
];

export const SUNO_INPAINT_MODES: readonly MusicInpaintMode[] = [
  "replace",
  "layer"
];

export const SUNO_MODEL_SPECS: readonly SunoModelSpec[] = [
  {
    id: "chirp-junco",
    name: "Suno v6.1",
    menuLabel: "v6.1",
    requiresPro: true
  },
  {
    id: "chirp-junco-wild",
    name: "Suno v6.1 Wild",
    menuLabel: "v6.1-wild",
    requiresPro: true
  },
  {
    id: "chirp-hawk",
    name: "Suno v6",
    menuLabel: "v6",
    requiresPro: true
  },
  {
    id: "chirp-hawk-wild",
    name: "Suno v6 Wild",
    menuLabel: "v6-wild",
    requiresPro: true
  },
  {
    id: "chirp-goose",
    name: "Suno v6 Mini",
    menuLabel: "v6-mini",
    requiresPro: false
  }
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

export const SUNO_MUSIC_MODELS: readonly MusicModel[] = [
  ...SUNO_MODEL_SPECS.map((spec) => ({
    id: spec.id,
    name: spec.name,
    provider: PROVIDER_IDS.SUNO,
    supportedTasks: [...SUNO_MUSIC_TASKS],
    inpaintModes: [...SUNO_INPAINT_MODES]
  })),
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

export const SUNO_IMAGE_MODEL_SPECS: readonly SunoImageModelSpec[] = [
  {
    id: "image-1",
    name: "Suno Image Fast",
    aspectRatios: ["1:1", "9:16", "16:9"],
    maxReferenceImages: 4,
    maxPromptChars: 800
  },
  {
    id: "image-2",
    name: "Suno Image Standard",
    aspectRatios: ["1:1", "9:16", "16:9"],
    maxReferenceImages: 4,
    maxPromptChars: 47_199
  },
  {
    id: "image-4",
    name: "Suno Image Max",
    aspectRatios: ["1:1", "9:16", "16:9"],
    maxReferenceImages: 4,
    maxPromptChars: 47_199
  }
];

export const SUNO_IMAGE_MODELS: readonly ImageModel[] = SUNO_IMAGE_MODEL_SPECS.map(
  (spec) => ({
    id: spec.id,
    name: spec.name,
    provider: PROVIDER_IDS.SUNO,
    supportedTasks: ["text_to_image", "image_to_image"],
    aspectRatios: [...spec.aspectRatios]
  })
);

const SUNO_VIDEO_DURATIONS = [5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15] as const;
const SUNO_VIDEO_ASPECTS = ["9:16", "1:1", "16:9", "4:3", "3:4"] as const;

export const SUNO_VIDEO_MODEL_SPECS: readonly SunoVideoModelSpec[] = [
  {
    id: "video-1",
    name: "Suno Video Fast (480p)",
    aspectRatios: SUNO_VIDEO_ASPECTS,
    durations: SUNO_VIDEO_DURATIONS,
    defaultDurationSec: 5,
    resolutions: ["480p"],
    defaultResolution: "480p",
    maxReferenceImages: 9,
    maxPromptChars: 30_000
  },
  {
    id: "video-2",
    name: "Suno Video Standard (720p)",
    aspectRatios: SUNO_VIDEO_ASPECTS,
    durations: SUNO_VIDEO_DURATIONS,
    defaultDurationSec: 5,
    resolutions: ["720p"],
    defaultResolution: "720p",
    maxReferenceImages: 9,
    maxPromptChars: 30_000
  }
];

export const SUNO_VIDEO_MODELS: readonly VideoModel[] = SUNO_VIDEO_MODEL_SPECS.map(
  (spec) => ({
    id: spec.id,
    name: spec.name,
    provider: PROVIDER_IDS.SUNO,
    supportedTasks: ["text_to_video", "image_to_video", "extend_video"],
    durations: [...spec.durations],
    resolutions: [...spec.resolutions],
    aspectRatios: [...spec.aspectRatios]
  })
);
