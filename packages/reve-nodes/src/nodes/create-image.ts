import { BaseNode, prop } from "@nodetool-ai/node-sdk";
import type { NodeClass } from "@nodetool-ai/node-sdk";
import {
  normalizeTestTimeScaling,
  postprocessingArray,
  reveGenerate,
  reveImageToRef,
  REVE_ASPECT_RATIOS,
  REVE_POSTPROCESSING,
  REVE_TEST_TIME_SCALING_DEFAULT,
  REVE_TEST_TIME_SCALING_MAX,
  REVE_TEST_TIME_SCALING_MIN,
  type ReveImageRef
} from "../reve-base.js";

/** Output handles CreateImageNode.process() emits. */
type CreateImageNodeOutputs = {
  output: ReveImageRef;
};

export class CreateImageNode extends BaseNode {
  static readonly nodeType = "reve.CreateImage";
  static readonly body = "content_card";
  static readonly title = "Create Image";
  static readonly description =
    "Generate an image from a text prompt using Reve.\n" +
    "image, generate, text-to-image, reve\n\n" +
    "Use cases:\n" +
    "- Produce images with strong prompt adherence\n" +
    "- Render legible typography and posters\n" +
    "- Create on-brand marketing visuals";
  static readonly metadataOutputTypes = { output: "image" };
  static readonly inlineFields: string[] = [];
  static readonly inputFields: string[] = ["prompt"];
  static readonly requiredSettings = ["REVE_API_KEY"];
  static readonly autoSaveAsset = true;

  @prop({
    type: "str",
    default: "",
    title: "Prompt",
    description: "Text description of the image to generate (max 2560 chars)."
  })
  declare prompt: any;

  @prop({
    type: "enum",
    default: "3:2",
    title: "Aspect Ratio",
    description: "Proportions of the generated image.",
    values: [...REVE_ASPECT_RATIOS]
  })
  declare aspect_ratio: any;

  @prop({
    type: "enum",
    default: "latest",
    title: "Version",
    description: "Model version to use.",
    values: ["latest", "reve-create@20250915"]
  })
  declare version: any;

  @prop({
    type: "enum",
    default: "none",
    title: "Postprocessing",
    description: "Optional postprocessing operation applied to the result.",
    values: [...REVE_POSTPROCESSING]
  })
  declare postprocessing: any;

  @prop({
    type: "int",
    default: REVE_TEST_TIME_SCALING_DEFAULT,
    title: "Test Time Scaling",
    description: "Effort multiplier for quality (1-15). Higher costs more.",
    min: REVE_TEST_TIME_SCALING_MIN,
    max: REVE_TEST_TIME_SCALING_MAX
  })
  declare test_time_scaling: any;

  async process(
    context?: Parameters<BaseNode["process"]>[0]
  ): Promise<CreateImageNodeOutputs> {
    const prompt = String(this.prompt ?? "");
    if (!prompt) throw new Error("Prompt is required");

    if (!context) {
      throw new Error("Reve Create Image requires a processing context");
    }
    const result = await reveGenerate(
      context,
      "create",
      {
        prompt,
        aspect_ratio: String(this.aspect_ratio ?? "3:2"),
        version: String(this.version ?? "latest"),
        postprocessing: postprocessingArray(this.postprocessing),
        test_time_scaling: normalizeTestTimeScaling(this.test_time_scaling)
      },
      this.__node_id || undefined
    );

    return { output: await reveImageToRef(result.image) };
  }
}

export const CREATE_IMAGE_NODES: readonly NodeClass[] = [CreateImageNode];
