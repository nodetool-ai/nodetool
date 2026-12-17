/**
 * Which listed models a picker task accepts. The model listing routes filter
 * on the server with these rules and the web app reads the same ones, so a
 * picker shows what the server sends.
 */

/**
 * Specialized tasks. These are reliably detectable and mutually exclusive, so
 * only a model that declares one qualifies. A model with no declared tasks
 * matches only basic generation.
 */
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

/** Whether a model declaring `supportedTasks` runs `task`. */
export function modelMatchesTask(
  supportedTasks: readonly string[] | null | undefined,
  task: string
): boolean {
  if (!supportedTasks || supportedTasks.length === 0) {
    return !STRICT_MODEL_TASKS.has(task);
  }
  return supportedTasks.includes(task);
}

/** An image picker for several tasks lists a model that runs any of them. */
export function imageModelMatchesTasks(
  supportedTasks: readonly string[] | null | undefined,
  tasks: readonly string[]
): boolean {
  return (
    tasks.length === 0 ||
    tasks.some((task) => modelMatchesTask(supportedTasks, task))
  );
}

/**
 * A video picker for several tasks lists a model that runs all of them. A
 * model that declares no tasks qualifies only for a single task.
 */
export function videoModelMatchesTasks(
  supportedTasks: readonly string[] | null | undefined,
  tasks: readonly string[]
): boolean {
  if (tasks.length === 0) return true;
  if (tasks.length > 1 && !supportedTasks?.length) return false;
  return tasks.every((task) => modelMatchesTask(supportedTasks, task));
}
