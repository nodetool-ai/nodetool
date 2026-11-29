// Auto-generated — do not edit manually

import { createNode, Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ImageRef, VideoRef, ModelRef } from "../types.js";

// Render ManimGX Scene — nodetool.manimgx.RenderScene
export type RenderSceneInputs = {
  /** ManimGX scene in Python with Manim Community Edition's API: `import manimgx as m` and a class deriving m.Scene (or m.ThreeDScene) whose construct() animates with self.play(...) and self.wait(...). Values wired into the node's dynamic inputs are `from nodetool_inputs import inputs`, a dict; image, audio and video inputs arrive as file paths. */
  code?: Connectable<string>;
  /** The Scene class to run. Empty runs the file's only scene. */
  scene_name?: Connectable<string>;
  /** Maximum run time in seconds */
  timeout?: Connectable<number>;
  /** Video width in pixels (rounded up to even) */
  width?: Connectable<number>;
  /** Video height in pixels (rounded up to even) */
  height?: Connectable<number>;
  /** Frames per second; motion keeps its timing at any rate */
  fps?: Connectable<number>;
  /** x264 encoding speed: faster presets encode sooner but write larger files */
  preset?: Connectable<"ultrafast" | "superfast" | "veryfast" | "faster" | "fast" | "medium" | "slow" | "slower" | "veryslow">;
  /** x264 constant rate factor: lower is higher quality and larger files */
  crf?: Connectable<number>;
  [name: string]: unknown;
};

export interface RenderSceneOutputs {
  video: VideoRef;
  storyboard: ImageRef[];
  report: string;
  subtitles: string;
  duration: number;
}

/**
 * Render a ManimGX scene, written in Python with Manim Community Edition's API, to an MP4 video. 2D and 3D math animation: equations (LaTeX or Typst), plots, geometry, surfaces and moving cameras, on a Rust GPU engine.
 * manim, manimgx, animation, math, 3d, explainer, equation, latex, plot, video, python
 *
 * Use cases:
 * - Animate an equation, proof or algorithm for an explainer video
 * - Turn data wired into the node into an animated chart
 * - Render 3D surfaces and camera moves for a title sequence
 */
export function renderScene(inputs: RenderSceneInputs, options?: NodeOptions): NodeWithOutputs<RenderSceneOutputs> {
  return createNode("nodetool.manimgx.RenderScene", inputs, { id: options?.id, outputNames: ["video", "storyboard", "report", "subtitles", "duration"], outputTypes: {"video":"video","storyboard":"list[image]","report":"str","subtitles":"str","duration":"float"} });
}

// Inspect ManimGX Scene — nodetool.manimgx.InspectScene
export type InspectSceneInputs = {
  /** ManimGX scene in Python with Manim Community Edition's API: `import manimgx as m` and a class deriving m.Scene (or m.ThreeDScene) whose construct() animates with self.play(...) and self.wait(...). Values wired into the node's dynamic inputs are `from nodetool_inputs import inputs`, a dict; image, audio and video inputs arrive as file paths. */
  code?: Connectable<string>;
  /** The Scene class to run. Empty runs the file's only scene. */
  scene_name?: Connectable<string>;
  /** Maximum run time in seconds */
  timeout?: Connectable<number>;
  /** Seconds from the start, or 'end', separated by commas (e.g. 0.5,2,end). Empty samples each play's end. */
  times?: Connectable<string>;
  [name: string]: unknown;
};

export interface InspectSceneOutputs {
  ok: boolean;
  problems: boolean;
  report: string;
  storyboard: ImageRef[];
  duration: number;
}

/**
 * Check a ManimGX scene without rendering video: a storyboard of key frames, the timeline of plays, and 2D layout problems such as clipped content or overlapping text.
 * manim, manimgx, inspect, storyboard, layout, check, preview, animation, python
 *
 * Use cases:
 * - Preview a scene's key frames before a full render
 * - Feed layout problems and tracebacks back to an LLM that writes the scene
 * - Grab stills at chosen times
 */
export function inspectScene(inputs: InspectSceneInputs, options?: NodeOptions): NodeWithOutputs<InspectSceneOutputs> {
  return createNode("nodetool.manimgx.InspectScene", inputs, { id: options?.id, outputNames: ["ok", "problems", "report", "storyboard", "duration"], outputTypes: {"ok":"bool","problems":"bool","report":"str","storyboard":"list[image]","duration":"float"} });
}

// Generate ManimGX Scene — nodetool.manimgx.GenerateScene
export type GenerateSceneInputs = {
  /** Model that writes the scene. A vision model also reads the storyboard. */
  model?: Connectable<ModelRef<"language_model">>;
  /** What to animate. Wired dynamic inputs reach the scene as `inputs`. */
  prompt?: Connectable<string>;
  /** Write-and-inspect rounds before rendering */
  max_attempts?: Connectable<number>;
  /** Show the model the storyboard pictures with layout problems (needs a vision model) */
  send_storyboard?: Connectable<boolean>;
  /** Video width in pixels */
  width?: Connectable<number>;
  /** Video height in pixels */
  height?: Connectable<number>;
  /** Frames per second */
  fps?: Connectable<number>;
  /** Maximum seconds for each ManimGX run */
  timeout?: Connectable<number>;
  [name: string]: unknown;
};

export interface GenerateSceneOutputs {
  video: VideoRef;
  code: string;
  storyboard: ImageRef[];
  report: string;
  attempts: number;
}

/**
 * Describe a math or 3D animation and get a video: a language model writes a ManimGX scene, ManimGX inspects it, and the model fixes errors and layout problems from the report and storyboard before the final render.
 * manim, manimgx, animation, math, explainer, generate, llm, agent, 3d, video, python
 *
 * Use cases:
 * - Explain a formula, theorem or algorithm as a short animation
 * - Make a 3D visualization from a sentence
 * - Draft a scene to refine in a RenderScene node
 */
export function generateScene(inputs: GenerateSceneInputs, options?: NodeOptions): NodeWithOutputs<GenerateSceneOutputs> {
  return createNode("nodetool.manimgx.GenerateScene", inputs, { id: options?.id, outputNames: ["video", "code", "storyboard", "report", "attempts"], outputTypes: {"video":"video","code":"str","storyboard":"list[image]","report":"str","attempts":"int"} });
}
