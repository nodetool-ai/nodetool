/**
 * Live render feedback node (realtime design sections 5.3, 9.4, 9.5, 11.3, RT-F37).
 *
 * `FrameDelay` breaks render cycles by providing the previous frame's texture
 * from a double-buffered feedback pair. Defaults to `rgba16float` to avoid
 * banding in recursive feedback chains.
 */

import {
  BaseNode,
  prop,
  type ImageRef,
  type LiveShaderDescriptor,
  type NodeClass
} from "@nodetool-ai/node-sdk";
import { tagAsBrowserGpu } from "@nodetool-ai/nodes-utils";

const EMPTY_IMAGE_REF: ImageRef = {
  type: "image",
  uri: "",
  asset_id: null,
  data: null,
  metadata: null
};

export class FrameDelayNode extends BaseNode {
  static readonly nodeType = "nodetool.live.FrameDelay";
  static readonly title = "Frame Delay";
  static readonly description =
    "Delays a live image stream by one frame for texture feedback loops (defaults to rgba16float to avoid banding).\n    image, video, live, realtime, feedback, delay";
  static readonly metadataOutputTypes = {
    output: "image"
  };
  static readonly inlineFields: string[] = [];
  static readonly inputFields: string[] = ["source"];
  static readonly liveDescriptor: LiveShaderDescriptor = {
    kind: "shader",
    module: "feedback.frameDelay@1",
    output: "output",
    textureInputs: {
      source: { colorSpace: "linear", alpha: "premultiplied" }
    },
    uniforms: [],
    texture: {
      format: "rgba16float",
      colorSpace: "linear",
      alpha: "premultiplied",
      size: { kind: "session" }
    },
    retention: "volatile",
    delayedInputs: true,
    formatProperty: "format"
  };

  @prop({
    type: "image",
    default: EMPTY_IMAGE_REF,
    title: "Source",
    description: "Image stream to capture for the next frame."
  })
  declare source: ImageRef;

  @prop({
    type: "enum",
    default: "rgba16float",
    values: ["rgba16float", "rgba8unorm"],
    title: "Format",
    description: "Feedback texture pair format (rgba16float avoids banding)."
  })
  declare format: "rgba16float" | "rgba8unorm";

  async process(): Promise<{ output: ImageRef }> {
    return { output: this.source ?? EMPTY_IMAGE_REF };
  }
}

export const LIVE_FEEDBACK_IMAGE_NODES: readonly NodeClass[] = tagAsBrowserGpu([
  FrameDelayNode
]);
