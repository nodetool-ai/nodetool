import type { ImageModelTask, VideoModelTask } from "./useModelsByProvider";

/** The model task a node's `model` property must support, by node type. */
export const IMAGE_TASK_BY_NODE_TYPE: Record<
  string,
  ImageModelTask | ImageModelTask[]
> = {
  "nodetool.image.TextToImage": "text_to_image",
  "nodetool.image.ImageToImage": "image_to_image",
  "nodetool.image.Upscale": "upscale",
  "nodetool.image.RemoveBackground": "remove_background",
  "nodetool.image.EstimateDepth": "estimate_depth",
  "nodetool.image.Segment": "segment",
  "nodetool.image.Relight": ["image_to_image", "relight"],
  "nodetool.image.Vectorize": "vectorize",
  "nodetool.image.GenerateLayeredSvg": "svg_layering",
  "nodetool.image.VideoToImage": "video_to_image",
  "nodetool.image.DecomposeLayers": "layer_decomposition",
  "nodetool.image.PerceptionMap": "dense_perception"
};

export const VIDEO_TASK_BY_NODE_TYPE: Record<string, VideoModelTask> = {
  "nodetool.video.TextToVideo": "text_to_video",
  "nodetool.video.ImageToVideo": "image_to_video",
  "nodetool.video.ReferenceToVideo": "reference_to_video",
  "nodetool.video.VideoToVideo": "video_to_video",
  "nodetool.video.LipSync": "lip_sync"
};

const STRICT_MODEL_TASKS = new Set<string>([
  "image_edit",
  "inpainting",
  "outpaint",
  "upscale",
  "remove_background",
  "relight",
  "vectorize",
  "segment",
  "estimate_depth",
  "svg_layering",
  "video_to_image",
  "layer_decomposition",
  "dense_perception",
  "video_to_video",
  "extend_video",
  "upscale_video",
  "interpolate_video",
  "outpaint_video",
  "matte_video",
  "reference_to_video",
  "audio_to_video",
  "lip_sync"
]);

/** Match the model picker: undeclared tasks pass only for basic generation. */
export const modelMatchesTask = (
  supportedTasks: string[] | null | undefined,
  task: string
): boolean => {
  if (!supportedTasks || supportedTasks.length === 0) {
    return !STRICT_MODEL_TASKS.has(task);
  }
  return supportedTasks.includes(task);
};
