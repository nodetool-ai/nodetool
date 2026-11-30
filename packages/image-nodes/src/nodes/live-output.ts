/**
 * Live video/picture output sink (realtime design section 6.1, RT-Q2).
 *
 * Q2 decision: `nodetool.output.Output` remains the generic batch workflow
 * output, while `nodetool.live.VideoOut` marks the live render presentation
 * target that pulls a live render region.
 */

import {
  BaseNode,
  prop,
  type ImageRef,
  type LiveRenderOutputDescriptor,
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

export class VideoOutNode extends BaseNode {
  static readonly nodeType = "nodetool.live.VideoOut";
  static readonly title = "Video Out";
  static readonly description =
    "Live picture output sink that presents a realtime shader chain to the session window.\n    video, live, realtime, output, picture, monitor";
  static readonly metadataOutputTypes = {
    image: "image"
  };
  static readonly inlineFields: string[] = [];
  static readonly inputFields: string[] = ["image"];
  static readonly liveDescriptor: LiveRenderOutputDescriptor = {
    kind: "render-output",
    input: "image",
    colorSpace: "srgb"
  };

  @prop({
    type: "image",
    default: EMPTY_IMAGE_REF,
    title: "Image",
    description: "The image or shader output to present in the live picture window."
  })
  declare image: ImageRef;

  async process(): Promise<{ image: ImageRef }> {
    return { image: this.image ?? EMPTY_IMAGE_REF };
  }
}

export const LIVE_VIDEO_OUTPUT_NODES: readonly NodeClass[] = tagAsBrowserGpu([
  VideoOutNode
]);
