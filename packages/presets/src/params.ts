import { resolveNodetoolDelegate } from "@nodetool-ai/protocol";
import type { PresetMode } from "./schema.js";

/** Resolve a managed nodetool model id to its delegate for family lookup. */
export function resolvePresetModelId(
  provider: string,
  model: string,
  mode: PresetMode
): string {
  if (provider !== "nodetool") {
    return model;
  }
  const task =
    mode === "video"
      ? "text_to_video"
      : mode === "image_edit"
        ? "image_to_image"
        : mode === "image"
          ? "text_to_image"
          : mode === "video_edit"
            ? "video_to_video"
            : mode;
  return resolveNodetoolDelegate(model, task)?.model ?? model;
}

/** Settings forwarded by the generic generation paths, shared with ejection. */
export function presetParameterKeys(mode: string): readonly string[] {
  return mode === "image"
    ? ["width", "height", "aspect_ratio", "resolution", "seed"]
    : mode === "image_edit"
      ? [
          "width",
          "height",
          "strength",
          "num_inference_steps",
          "seed",
          "aspect_ratio",
          "resolution"
        ]
      : [
          "aspect_ratio",
          "resolution",
          "duration_seconds",
          "num_inference_steps"
        ];
}
