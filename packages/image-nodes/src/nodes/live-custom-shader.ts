/**
 * Custom WGSL fragment shader node for realtime live graphs (realtime design
 * section 9.6, RT-F44, RT-R7).
 *
 * The node takes user WGSL defining `fn fragment(uv: vec2f) -> vec4f`. The
 * realtime compiler wraps it with the fullscreen vertex shader, standard
 * uniforms (`time`, `dt`, `resolution`, `beats`, `frame`, `param0`..`param3`,
 * `color`), a linear sampler (`linearSampler`), and bound textures
 * (`image0`..`image3`), recording deterministic line offsets so native WGSL
 * compilation diagnostics map back to the user's source line and column.
 */

import {
  BaseNode,
  prop,
  type ImageRef,
  type LiveCustomShaderDescriptor,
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

export const DEFAULT_CUSTOM_SHADER_WGSL = `fn fragment(uv: vec2f) -> vec4f {
  let pulse = 0.5 + 0.5 * sin(uniforms.time);
  let alpha = clamp(uniforms.color.a, 0.0, 1.0);
  let rgb = vec3f(uv.x, uv.y, pulse) * uniforms.color.rgb * alpha;
  return vec4f(rgb, alpha);
}`;

const OPTIONAL_TEXTURE_INPUT = {
  colorSpace: "encoded-sdr" as const,
  alpha: "premultiplied" as const,
  optional: true as const
};

export class CustomShaderNode extends BaseNode {
  static readonly nodeType = "nodetool.live.CustomShader";
  static readonly title = "Custom Shader";
  static readonly description =
    "Custom WGSL fragment shader node with standard time, resolution, bound textures, and uniform parameters.\n    shader, wgsl, fragment, custom, live, realtime, gpu";
  static readonly metadataOutputTypes = {
    output: "image"
  };
  static readonly inlineFields: string[] = [];
  static readonly inputFields: string[] = [
    "image0",
    "image1",
    "image2",
    "image3",
    "param0",
    "param1",
    "param2",
    "param3",
    "color"
  ];
  static readonly liveDescriptor: LiveCustomShaderDescriptor = {
    kind: "custom-shader",
    sourceProperty: "code",
    defaultSource: DEFAULT_CUSTOM_SHADER_WGSL,
    output: "output",
    textureInputs: {
      image0: OPTIONAL_TEXTURE_INPUT,
      image1: OPTIONAL_TEXTURE_INPUT,
      image2: OPTIONAL_TEXTURE_INPUT,
      image3: OPTIONAL_TEXTURE_INPUT
    },
    uniforms: [
      { property: "param0", default: 0 },
      { property: "param1", default: 0 },
      { property: "param2", default: 0 },
      { property: "param3", default: 0 },
      { property: "color", default: [1, 1, 1, 1] }
    ],
    texture: {
      format: "rgba8unorm",
      colorSpace: "encoded-sdr",
      alpha: "premultiplied",
      size: { kind: "session" }
    },
    retention: "volatile"
  };

  @prop({
    type: "str",
    default: DEFAULT_CUSTOM_SHADER_WGSL,
    title: "WGSL Code",
    description:
      "WGSL fragment function defining `fn fragment(uv: vec2f) -> vec4f`. Standard inputs: `uniforms.{time,dt,resolution,beats,frame,param0..param3,color}`, `linearSampler`, and `image0`..`image3`."
  })
  declare code: string;

  @prop({
    type: "image",
    default: EMPTY_IMAGE_REF,
    title: "Image 0",
    description: "Optional texture bound as `image0`."
  })
  declare image0: ImageRef;

  @prop({
    type: "image",
    default: EMPTY_IMAGE_REF,
    title: "Image 1",
    description: "Optional texture bound as `image1`."
  })
  declare image1: ImageRef;

  @prop({
    type: "image",
    default: EMPTY_IMAGE_REF,
    title: "Image 2",
    description: "Optional texture bound as `image2`."
  })
  declare image2: ImageRef;

  @prop({
    type: "image",
    default: EMPTY_IMAGE_REF,
    title: "Image 3",
    description: "Optional texture bound as `image3`."
  })
  declare image3: ImageRef;

  @prop({
    type: "float",
    default: 0,
    title: "Param 0",
    description: "Uniform float exposed as `uniforms.param0`."
  })
  declare param0: number;

  @prop({
    type: "float",
    default: 0,
    title: "Param 1",
    description: "Uniform float exposed as `uniforms.param1`."
  })
  declare param1: number;

  @prop({
    type: "float",
    default: 0,
    title: "Param 2",
    description: "Uniform float exposed as `uniforms.param2`."
  })
  declare param2: number;

  @prop({
    type: "float",
    default: 0,
    title: "Param 3",
    description: "Uniform float exposed as `uniforms.param3`."
  })
  declare param3: number;

  @prop({
    type: "list[float]",
    default: [1, 1, 1, 1],
    title: "Color",
    description: "Uniform vec4f exposed as `uniforms.color`."
  })
  declare color: number[];

  async process(): Promise<{ output: ImageRef }> {
    return { output: this.image0 ?? EMPTY_IMAGE_REF };
  }
}

export const LIVE_CUSTOM_SHADER_NODES: readonly NodeClass[] = tagAsBrowserGpu([
  CustomShaderNode
]);
