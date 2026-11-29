// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode } from "../guest-core.js";
import type { ImageRef, VideoRef } from "../../types.js";

// Render 3D With Blender — nodetool.blender.RenderImage
export type RenderImageInputs = {
  /** The 3D model to render (GLB or glTF with embedded buffers) */
  model?: unknown;
  /** Whose camera renders: auto (the scene's first camera when the model has one, else an orbit camera), scene (the scene's first camera; an error when the model has none), or orbit (always an orbit camera from the props below) */
  camera_mode?: "auto" | "scene" | "orbit";
  /** Output image width in pixels */
  width?: number;
  /** Output image height in pixels */
  height?: number;
  /** Horizontal camera orbit angle in degrees (0 looks along -Z) */
  azimuth?: number;
  /** Camera angle above the horizon in degrees */
  elevation?: number;
  /** Vertical field of view in degrees */
  fov?: number;
  /** Distance multiplier on the auto-framed camera: above 1 moves closer, below 1 farther */
  zoom?: number;
  /** Lighting preset used when the scene carries no lights of its own: studio (key/fill/rim), soft (hemisphere), or flat (ambient only) */
  lighting?: "studio" | "soft" | "flat";
  /** Multiplier applied to all lights in the preset; ignored when the scene carries its own lights */
  light_intensity?: number;
  /** Background color (hex); ignored when Transparent is on */
  background_color?: string;
  /** Render on a transparent background (PNG alpha) */
  transparent?: boolean;
  /** Render engine: EEVEE (fast preview quality) or Cycles (slower, higher quality) */
  engine?: "eevee" | "cycles";
  /** Render samples per pixel; higher is cleaner and slower */
  samples?: number;
  /** Denoise the render (Cycles; EEVEE ignores it) */
  denoise?: boolean;
  /** Render scale in percent of Width × Height */
  resolution_percentage?: number;
  /** Maximum render time in seconds */
  timeout?: number;
};

export interface RenderImageOutputs {
  image: ImageRef;
}

/**
 * Render a 3D model (GLB/glTF) to an image with Blender (EEVEE or Cycles) — higher quality than the preview renderer, with scene cameras and lights honored.
 * 3d, render, image, camera, light, blender, eevee, cycles, snapshot, thumbnail
 *
 * Use cases:
 * - Turn generated 3D models into high-quality images
 * - Render a scene with its authored cameras and lights
 * - Feed rendered views into image models (img2img, upscaling)
 */
export function renderImage(inputs: RenderImageInputs): Promise<RenderImageOutputs> {
  return callNode<RenderImageOutputs>("nodetool.blender.RenderImage", inputs);
}

// Render 3D Passes With Blender — nodetool.blender.RenderPasses
export type RenderPassesInputs = {
  /** The 3D model to render (GLB or glTF with embedded buffers) */
  model?: unknown;
  /** Whose camera renders: auto (the scene's first camera when the model has one, else an orbit camera), scene (the scene's first camera; an error when the model has none), or orbit (always an orbit camera from the props below) */
  camera_mode?: "auto" | "scene" | "orbit";
  /** Output image width in pixels */
  width?: number;
  /** Output image height in pixels */
  height?: number;
  /** Horizontal camera orbit angle in degrees (0 looks along -Z) */
  azimuth?: number;
  /** Camera angle above the horizon in degrees */
  elevation?: number;
  /** Vertical field of view in degrees */
  fov?: number;
  /** Distance multiplier on the auto-framed camera: above 1 moves closer, below 1 farther */
  zoom?: number;
  /** Lighting preset used when the scene carries no lights of its own: studio (key/fill/rim), soft (hemisphere), or flat (ambient only) */
  lighting?: "studio" | "soft" | "flat";
  /** Multiplier applied to all lights in the preset; ignored when the scene carries its own lights */
  light_intensity?: number;
  /** Background color (hex); ignored when Transparent is on */
  background_color?: string;
  /** Render on a transparent background (PNG alpha) */
  transparent?: boolean;
  /** Render engine: EEVEE (fast preview quality) or Cycles (slower, higher quality) */
  engine?: "eevee" | "cycles";
  /** Render samples per pixel; higher is cleaner and slower */
  samples?: number;
  /** Denoise the render (Cycles; EEVEE ignores it) */
  denoise?: boolean;
  /** Render scale in percent of Width × Height */
  resolution_percentage?: number;
  /** Passes to produce: color (beauty), depth (view-axis distance), normal (camera-space), mask (binary foreground) */
  passes?: string[];
  /** Depth encoding: png16 (normalized between depth_near and depth_far, background 65535) or exr (raw float, background +inf) */
  depth_format?: "png16" | "exr";
  /** Maximum render time in seconds */
  timeout?: number;
};

export interface RenderPassesOutputs {
  color: ImageRef;
  depth: ImageRef;
  depth_near: number;
  depth_far: number;
  normal: ImageRef;
  mask: ImageRef;
}

/**
 * Render a 3D model (GLB/glTF) to control passes with Blender: beauty color, 16-bit or EXR depth with near/far range, camera-space normals, and a binary foreground mask.
 * 3d, render, depth, normal, mask, passes, controlnet, blender, camera, light
 *
 * Use cases:
 * - Feed video models with camera-consistent frames and control passes from the same scene
 * - Read per-pixel depth with a known near/far range
 * - Mask the foreground for compositing
 */
export function renderPasses(inputs: RenderPassesInputs): Promise<RenderPassesOutputs> {
  return callNode<RenderPassesOutputs>("nodetool.blender.RenderPasses", inputs);
}

// Render 3D Animation With Blender — nodetool.blender.RenderAnimation
export type RenderAnimationInputs = {
  /** The 3D model to render (GLB or glTF with embedded buffers) */
  model?: unknown;
  /** Whose camera renders: auto (the scene's first camera when the model has one, else an orbit camera), scene (the scene's first camera; an error when the model has none), or orbit (always an orbit camera from the props below; with no glTF animation it sweeps orbit_degrees across the range) */
  camera_mode?: "auto" | "scene" | "orbit";
  /** Output video width in pixels */
  width?: number;
  /** Output video height in pixels */
  height?: number;
  /** Horizontal camera orbit angle in degrees (0 looks along -Z) */
  azimuth?: number;
  /** Camera angle above the horizon in degrees */
  elevation?: number;
  /** Vertical field of view in degrees */
  fov?: number;
  /** Distance multiplier on the auto-framed camera: above 1 moves closer, below 1 farther */
  zoom?: number;
  /** Lighting preset used when the scene carries no lights of its own: studio (key/fill/rim), soft (hemisphere), or flat (ambient only) */
  lighting?: "studio" | "soft" | "flat";
  /** Multiplier applied to all lights in the preset; ignored when the scene carries its own lights */
  light_intensity?: number;
  /** Background color (hex); ignored when Transparent is on */
  background_color?: string;
  /** Render on a transparent background (video alpha; container support varies) */
  transparent?: boolean;
  /** Render engine: EEVEE (fast preview quality) or Cycles (slower, higher quality) */
  engine?: "eevee" | "cycles";
  /** Render samples per pixel; higher is cleaner and slower */
  samples?: number;
  /** Denoise the render (Cycles; EEVEE ignores it) */
  denoise?: boolean;
  /** Render scale in percent of Width × Height */
  resolution_percentage?: number;
  /** First frame in the glTF timeline (timestamp t seconds lands on round(t * fps)) */
  frame_start?: number;
  /** Last frame rendered, inclusive */
  frame_end?: number;
  /** Scene frames per second; glTF animation timestamps map onto this timeline */
  fps?: number;
  /** Camera sweep in degrees across the range when the model has no animation and Camera Mode is orbit */
  orbit_degrees?: number;
  /** Maximum render time in seconds */
  timeout?: number;
};

export interface RenderAnimationOutputs {
  video: VideoRef;
}

/**
 * Render a 3D model (GLB/glTF) to a video with Blender: glTF animations play on their timeline, or the orbit camera sweeps across the frame range.
 * 3d, render, animation, video, camera, orbit, blender, eevee, cycles
 *
 * Use cases:
 * - Turn an animated 3D model into a video
 * - Sweep the camera around a static scene for a turntable clip
 * - Feed camera-consistent frames into video models
 */
export function renderAnimation(inputs: RenderAnimationInputs): Promise<RenderAnimationOutputs> {
  return callNode<RenderAnimationOutputs>("nodetool.blender.RenderAnimation", inputs);
}

// Bake 3D Timeline Clip — nodetool.blender.BakeTimelineClip
export type BakeTimelineClipInputs = {
  /** The glTF the clip draws (GLB or glTF with embedded buffers) */
  model?: unknown;
  /** Model time in seconds for each output frame, already resolved for the clip's in point, speed, time remap and animation speed */
  frame_times?: unknown[];
  /** The camera of each output frame, in the render_animation camera vocabulary; one entry per frame time */
  cameras?: unknown[];
  /** glTF animation to play; empty leaves every animation playing, which is what a 3D clip does by default */
  animation_name?: string;
  /** Output video width in pixels */
  width?: number;
  /** Output video height in pixels */
  height?: number;
  /** Sequence frames per second; the bake plays at this rate */
  fps?: number;
  /** Maximum bake time in seconds */
  timeout?: number;
};

export interface BakeTimelineClipOutputs {
  video: VideoRef;
}

/**
 * Render one timeline 3D clip to video with Blender, one still per output frame at the clip's own model time and camera.
 * 3d, timeline, bake, blender, render, video
 */
export function bakeTimelineClip(inputs: BakeTimelineClipInputs): Promise<BakeTimelineClipOutputs> {
  return callNode<BakeTimelineClipOutputs>("nodetool.blender.BakeTimelineClip", inputs);
}

// Prepare 3D Model For Engine — nodetool.blender.PrepareForEngine
export type PrepareForEngineInputs = {
  /** The 3D model to prepare (GLB or glTF with embedded buffers) */
  model?: unknown;
  /** Face budget every mesh is decimated toward; meshes already under it are left alone */
  target_faces?: number;
  /** UV-unwrap every mesh (smart project) before baking; baking projects missing UVs anyway */
  unwrap?: boolean;
  /** Maps to bake into the materials at Bake Resolution: none, ao (occlusion multiplied into base color), normal (tangent-space normal map), or both */
  bake?: "none" | "ao" | "normal" | "both";
  /** Width and height in pixels of each baked map */
  bake_resolution?: number;
  /** How many LODs to emit alongside the model, at halving face targets (LOD 1 is half the prepared faces, LOD 2 a quarter, and so on) */
  lod_count?: number;
  /** Maximum preparation time in seconds */
  timeout?: number;
};

export interface PrepareForEngineOutputs {
  model: any;
  lods: any[];
}

/**
 * Prepare a 3D model (GLB/glTF) for a game engine with Blender: decimate to a face budget, unwrap UVs, bake AO and normal maps, and emit LODs at halving face counts.
 * 3d, mesh, decimate, unwrap, bake, lod, glb, game, engine, blender
 *
 * Use cases:
 * - Shrink a generated mesh to a face budget for a game engine
 * - Bake AO and normal maps into the materials
 * - Emit LODs alongside the prepared model
 */
export function prepareForEngine(inputs: PrepareForEngineInputs): Promise<PrepareForEngineOutputs> {
  return callNode<PrepareForEngineOutputs>("nodetool.blender.PrepareForEngine", inputs);
}

// Export 3D Model With Blender — nodetool.blender.ExportModel
export type ExportModelInputs = {
  /** The 3D model to export (GLB or glTF with embedded buffers) */
  model?: unknown;
  /** Export format: fbx, obj, or usd (OBJ is geometry-only, no .mtl; GLB stays a Model3DRef — see Prepare For Engine) */
  format?: "fbx" | "obj" | "usd";
  /** Maximum export time in seconds */
  timeout?: number;
};

export interface ExportModelOutputs {
  file: any;
}

/**
 * Export a 3D model (GLB/glTF) to FBX, OBJ, or USD with Blender, persisted as a stored asset.
 * 3d, mesh, model, export, fbx, obj, usd, file, blender
 *
 * Use cases:
 * - Hand a generated mesh to a game engine as FBX
 * - Export an OBJ for tools without glTF support
 * - Export USD for pipelines built on it
 */
export function exportModel(inputs: ExportModelInputs): Promise<ExportModelOutputs> {
  return callNode<ExportModelOutputs>("nodetool.blender.ExportModel", inputs);
}
