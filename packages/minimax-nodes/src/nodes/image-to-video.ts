import { BaseNode, isRecord, prop } from "@nodetool-ai/node-sdk";
import type { NodeClass } from "@nodetool-ai/node-sdk";
import type { ProcessingContext } from "@nodetool-ai/runtime";
import { loadMediaRefBytes } from "@nodetool-ai/runtime";
import {
  bytesToBase64,
  generateVideo,
  inferImageMime,
  MINIMAX_I2V_MODELS,
  MINIMAX_VIDEO_DURATIONS,
  MINIMAX_VIDEO_RESOLUTIONS,
  videoRefFromBytes,
  videoRenderSettings
} from "../minimax-base.js";
import type { MinimaxVideoRequest } from "../minimax-base.js";

/** Output handles MinimaxImageToVideoNode.process() emits. */
type MinimaxImageToVideoNodeOutputs = {
  output: { type: string; data: string };
};

export class MinimaxImageToVideoNode extends BaseNode {
  static readonly nodeType = "minimax.ImageToVideo";
  static readonly body = "content_card";
  static readonly title = "MiniMax Image to Video";
  static readonly description =
    "Animate a still image into a video using MiniMax Hailuo and Director " +
    "models. The image becomes the first frame (or the character reference " +
    "for S2V-01).\n" +
    "video, generation, image-to-video, i2v, hailuo, minimax\n\n" +
    "Use cases:\n" +
    "- Bring a photo or render to life\n" +
    "- Add motion to product or character art\n" +
    "- Create animated intros from a key frame";
  static readonly metadataOutputTypes = { output: "video" };
  static readonly inlineFields: string[] = [];
  static readonly inputFields: string[] = ["image", "end_image", "prompt"];
  static readonly requiredSettings = ["MINIMAX_API_KEY"];
  static readonly autoSaveAsset = true;

  @prop({
    type: "enum",
    default: "MiniMax-Hailuo-02",
    title: "Model",
    description: "The MiniMax video model to use.",
    values: MINIMAX_I2V_MODELS
  })
  declare model: any;

  @prop({
    type: "image",
    default: { type: "image", uri: "", asset_id: null, data: null },
    title: "Image",
    description:
      "The image to use as the first frame of the video (S2V-01 uses it as " +
      "a character reference instead)."
  })
  declare image: any;

  @prop({
    type: "image",
    required: false,
    default: { type: "image", uri: "", asset_id: null, data: null },
    title: "End Image",
    description:
      "Optional frame the video ends on. Only MiniMax-Hailuo-02 takes one."
  })
  declare end_image: any;

  @prop({
    type: "str",
    default: "",
    title: "Prompt",
    description:
      "Optional text prompt guiding the motion. Director models support camera " +
      "moves like [Push in], [Pan left], [Truck left]."
  })
  declare prompt: any;

  @prop({
    type: "int",
    default: 6,
    title: "Duration",
    description: "Video duration in seconds.",
    values: MINIMAX_VIDEO_DURATIONS
  })
  declare duration: any;

  @prop({
    type: "enum",
    default: "768P",
    title: "Resolution",
    description: "Output resolution.",
    values: MINIMAX_VIDEO_RESOLUTIONS
  })
  declare resolution: any;

  async process(
    context?: ProcessingContext
  ): Promise<MinimaxImageToVideoNodeOutputs> {
    const imageBytes = isRecord(this.image)
      ? await loadMediaRefBytes(this.image, context)
      : null;
    if (!imageBytes || imageBytes.length === 0) {
      throw new Error("An input image is required");
    }
    const mime = inferImageMime(imageBytes);

    const model = String(this.model ?? "MiniMax-Hailuo-02");
    const dataUrl = `data:${mime};base64,${bytesToBase64(imageBytes)}`;
    const body: MinimaxVideoRequest = {
      model,
      ...videoRenderSettings(
        model,
        Number(this.duration ?? 6),
        String(this.resolution ?? "768P")
      )
    };
    if (model === "S2V-01") {
      // S2V-01 animates a character reference, not a first frame, and
      // rejects first_frame_image.
      body.subject_reference = [{ type: "character", image: [dataUrl] }];
    } else {
      body.first_frame_image = dataUrl;
    }
    const endBytes = isRecord(this.end_image)
      ? await loadMediaRefBytes(this.end_image, context)
      : null;
    if (endBytes && endBytes.length > 0) {
      if (model !== "MiniMax-Hailuo-02") {
        throw new Error(`MiniMax model ${model} takes no end frame`);
      }
      body.last_frame_image = `data:${inferImageMime(endBytes)};base64,${bytesToBase64(endBytes)}`;
    }
    const prompt = String(this.prompt ?? "");
    if (prompt) body.prompt = prompt;

    if (!context) {
      throw new Error("MiniMax Image to Video requires a processing context");
    }
    const bytes = await generateVideo(
      context,
      body,
      "image_to_video",
      this.__node_id || undefined
    );
    return { output: videoRefFromBytes(bytes) };
  }
}

export const IMAGE_TO_VIDEO_NODES: readonly NodeClass[] = [
  MinimaxImageToVideoNode
];
