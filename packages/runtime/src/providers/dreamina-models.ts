/**
 * Dreamina's model catalog, from `dreamina-canvas model ls`. Listing models
 * must not start a program or need a sign-in, so the provider serves this
 * list. The ids are NodeTool's own and stay stable, because saved workflows
 * and presets hold them. Each entry names the CLI's model for its id.
 */
import { PROVIDER_IDS } from "@nodetool-ai/protocol";
import type { ImageModel, VideoModel, VideoRecreateMode } from "./types.js";

export const DREAMINA_IMAGE_RATIOS = ["1:1", "3:4", "16:9", "4:3", "9:16", "2:3", "3:2", "21:9"];
export const DREAMINA_VIDEO_RATIOS = ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"];

/** [id, name, the CLI's model, most source images, resolutions] */
const IMAGE: Array<[string, string, string, number, string[]]> = [
  ["high_aes_general_v50p_large", "Seedream 5.0 Pro", "seedream_5.0_pro", 10, ["1.5k", "2k", "4k"]],
  ["dreamina_gpt_image_2_5_flare", "GPT Image 2.5 Flare", "dreamina_gpt_image_2_5_flare", 16, ["1k", "2k", "4k"]],
  ["dreamina_gpt_image_2_5_sunburst", "GPT Image 2.5 Sunburst", "dreamina_gpt_image_2_5_sunburst", 16, ["1k", "2k", "4k"]],
  ["gpt_image_2", "GPT Image 2", "gpt_image_2", 6, ["1k", "2k", "4k"]],
  ["gemini_3_image_pro", "Nano Banana Pro", "gemini_3_image_pro", 6, ["1k", "2k", "4k"]],
  ["high_aes_general_v50", "Seedream 5.0 Lite", "seedream_5.0_lite", 6, ["2k", "4k"]],
  ["high_aes_general_v43", "Seedream 4.7", "seedream_4.7", 6, ["2k", "4k"]],
  ["high_aes_general_v40l", "Seedream 4.5", "seedream_4.5", 6, ["2k", "4k"]]
];

/** The most images, videos and audios one clip takes as references. */
interface ReferenceLimits { images: number; videos: number; audios: number }
const SEEDANCE_2_5: ReferenceLimits = { images: 30, videos: 10, audios: 10 };
const SEEDANCE_2_0: ReferenceLimits = { images: 9, videos: 3, audios: 3 };

/** [id, name, the CLI's model, reference limits or null, shortest and longest clip in seconds, resolutions] */
const VIDEO: Array<[string, string, string, ReferenceLimits | null, [number, number], string[]]> = [
  ["dreamina_seedance_45_pro_draft", "Dreamina Seedance 2.5 (for preview)", "seedance_2.5_draft", SEEDANCE_2_5, [4, 30], ["480p"]],
  ["dreamina_seedance_45_pro", "Dreamina Seedance 2.5", "seedance_2.5", SEEDANCE_2_5, [4, 30], ["480p", "720p", "1080p", "4k"]],
  ["dreamina_seedance_40_mini", "Dreamina Seedance 2.0 Mini", "seedance_2.0_mini", SEEDANCE_2_0, [4, 15], ["480p", "720p"]],
  ["dreamina_seedance_40", "Dreamina Seedance 2.0 Fast", "seedance_2.0_fast", SEEDANCE_2_0, [4, 15], ["480p", "720p"]],
  ["dreamina_seedance_40_pro", "Dreamina Seedance 2.0", "seedance_2.0", SEEDANCE_2_0, [4, 15], ["480p", "720p", "1080p", "4k"]],
  ["dreamina_ic_generate_video_model_vgfm_3.0_fast", "Dreamina Seedance 1.0 Fast", "seedance_pro_fast", null, [5, 10], ["720p", "1080p"]]
];

/** What the CLI takes for one image model. */
export interface DreaminaImageSpec { cliModel: string; name: string; maxSources: number; resolutions: readonly string[] }
/** What the CLI takes for one video model. */
export interface DreaminaVideoSpec { cliModel: string; name: string; references: ReferenceLimits | null; shortest: number; longest: number; resolutions: readonly string[] }

export const DREAMINA_IMAGE_SPECS: ReadonlyMap<string, DreaminaImageSpec> = new Map(
  IMAGE.map(([id, name, cliModel, maxSources, resolutions]) => [id, { cliModel, name, maxSources, resolutions }])
);
export const DREAMINA_VIDEO_SPECS: ReadonlyMap<string, DreaminaVideoSpec> = new Map(
  VIDEO.map(([id, name, cliModel, references, [shortest, longest], resolutions]) => [id, { cliModel, name, references, shortest, longest, resolutions }])
);

export const DREAMINA_IMAGE_MODELS: readonly ImageModel[] = IMAGE.map(([id, name, , , resolutions]) => ({
  id,
  name,
  provider: PROVIDER_IDS.DREAMINA,
  supportedTasks: ["text_to_image", "image_to_image"],
  aspectRatios: DREAMINA_IMAGE_RATIOS,
  resolutions
}));

/**
 * Video recreate models ("recast"), captured from the web app's recreate
 * panel. The CLI does not offer them, so they run through `dreamina-web.ts`.
 * They take a source video and keep its length, so they list no durations.
 * [model_req_key, name, recreate modes]
 */
const RECAST: Array<[string, string, VideoRecreateMode[]]> = [
  ["dreamina_seedance_45_pro_recast", "Dreamina Seedance 2.5 Recreate", ["creative_remix", "object_swap", "motion_transfer"]],
  ["dreamina_wan_30_recast", "Dreamina Recreate Lite", ["object_swap", "motion_transfer"]]
];

/** The recreate modes each recast model offers. */
export const DREAMINA_RECAST_MODES: ReadonlyMap<string, readonly VideoRecreateMode[]> = new Map(RECAST.map(([id, , modes]) => [id, modes]));

/** Every Dreamina video model takes a first frame image, except the recast models. */
export const DREAMINA_VIDEO_MODELS: readonly VideoModel[] = [
  ...VIDEO.map(([id, name, , references, [shortest, longest], resolutions]): VideoModel => ({
    id,
    name,
    provider: PROVIDER_IDS.DREAMINA,
    supportedTasks: references ? ["text_to_video", "image_to_video", "reference_to_video"] : ["text_to_video", "image_to_video"],
    durations: Array.from({ length: longest - shortest + 1 }, (_, i) => shortest + i),
    resolutions,
    aspectRatios: DREAMINA_VIDEO_RATIOS
  })),
  ...RECAST.map(([id, name]): VideoModel => ({
    id,
    name,
    provider: PROVIDER_IDS.DREAMINA,
    supportedTasks: ["video_to_video"],
    resolutions: ["480p", "720p", "1080p"]
  }))
];
