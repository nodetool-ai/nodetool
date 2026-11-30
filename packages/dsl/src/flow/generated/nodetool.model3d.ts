// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode } from "../guest-core.js";
import type { ImageRef, ModelRef } from "../../types.js";

// Load Model 3D File — nodetool.model3d.LoadModel3DFile
export type LoadModel3DFileInputs = {
  /** Path to the 3D model file to read */
  path?: string;
};

export interface LoadModel3DFileOutputs {
  output: any;
}

/**
 * Load a 3D model file from disk.
 * 3d, mesh, model, input, load, file, obj, glb, stl, ply
 *
 * Use cases:
 * - Load 3D models for processing
 * - Import meshes from CAD software
 * - Read 3D assets for a workflow
 */
export function loadModel3DFile(inputs: LoadModel3DFileInputs): Promise<LoadModel3DFileOutputs> {
  return callNode<LoadModel3DFileOutputs>("nodetool.model3d.LoadModel3DFile", inputs);
}

// Save Model 3D — nodetool.model3d.SaveModel3D
export type SaveModel3DInputs = {
  /** The 3D model to save */
  model?: unknown;
  /** Write the file into this workflow's workspace folder and number it (name_1, name_2, …) instead of overwriting. Turn this off to choose a folder yourself. */
  save_to_workspace?: boolean;
  /** Folder where the file will be saved */
  folder?: string;
  /**
   * The name of the 3D model file.
   * You can use time and date variables to create unique names:
   * %Y - Year
   * %m - Month
   * %d - Day
   * %H - Hour
   * %M - Minute
   * %S - Second
   */
  filename?: string;
  /** Overwrite the file if it already exists, otherwise file will be renamed */
  overwrite?: boolean;
};

export interface SaveModel3DOutputs {
  output: any;
  path: string;
}

/**
 * Save a 3D model into the project folder, or to a folder on disk.
 * 3d, mesh, model, output, save, file, export, asset
 *
 * Use cases:
 * - Save processed 3D models
 * - Export meshes to different formats
 * - Archive 3D model results
 */
export function saveModel3D(inputs: SaveModel3DInputs): Promise<SaveModel3DOutputs> {
  return callNode<SaveModel3DOutputs>("nodetool.model3d.SaveModel3D", inputs);
}

// Format Converter — nodetool.model3d.FormatConverter
export type FormatConverterInputs = {
  /** The 3D model to convert */
  model?: unknown;
  /** Target format for conversion. Currently only glb → gltf is supported. */
  output_format?: "glb" | "gltf";
};

export interface FormatConverterOutputs {
  output: any;
}

/**
 * Convert a 3D model between supported formats.
 * 3d, mesh, model, convert, format, glb, gltf, export
 *
 * Currently supported conversions: glb → gltf. Other targets are not yet implemented.
 *
 * Use cases:
 * - Convert GLB to textual glTF for inspection
 * - Export models as glTF for tool compatibility
 */
export function formatConverter(inputs: FormatConverterInputs): Promise<FormatConverterOutputs> {
  return callNode<FormatConverterOutputs>("nodetool.model3d.FormatConverter", inputs);
}

// Get Model 3D Metadata — nodetool.model3d.GetModel3DMetadata
export type GetModel3DMetadataInputs = {
  /** The 3D model to analyze */
  model?: unknown;
};

export interface GetModel3DMetadataOutputs {
  output: Record<string, any>;
}

/**
 * Get metadata about a 3D model.
 * 3d, mesh, model, metadata, info, properties
 *
 * Use cases:
 * - Get vertex and face counts for processing decisions
 * - Analyze model properties
 * - Gather information for model cataloging
 */
export function getModel3DMetadata(inputs: GetModel3DMetadataInputs): Promise<GetModel3DMetadataOutputs> {
  return callNode<GetModel3DMetadataOutputs>("nodetool.model3d.GetModel3DMetadata", inputs);
}

// Transform 3D — nodetool.model3d.Transform3D
export type Transform3DInputs = {
  /** The 3D model to transform */
  model?: unknown;
  /** Translation along X axis */
  translate_x?: number;
  /** Translation along Y axis */
  translate_y?: number;
  /** Translation along Z axis */
  translate_z?: number;
  /** Rotation around X axis in degrees */
  rotate_x?: number;
  /** Rotation around Y axis in degrees */
  rotate_y?: number;
  /** Rotation around Z axis in degrees */
  rotate_z?: number;
  /** Scale factor along X axis */
  scale_x?: number;
  /** Scale factor along Y axis */
  scale_y?: number;
  /** Scale factor along Z axis */
  scale_z?: number;
  /** Uniform scale factor (applied after axis scales) */
  uniform_scale?: number;
};

export interface Transform3DOutputs {
  output: any;
}

/**
 * Apply translation, rotation, and scaling to a 3D model.
 * 3d, mesh, model, transform, translate, rotate, scale, move
 *
 * Use cases:
 * - Position models in 3D space
 * - Scale models to specific dimensions
 * - Rotate models for proper orientation
 */
export function transform3D(inputs: Transform3DInputs): Promise<Transform3DOutputs> {
  return callNode<Transform3DOutputs>("nodetool.model3d.Transform3D", inputs);
}

// Decimate — nodetool.model3d.Decimate
export type DecimateInputs = {
  /** The 3D model to decimate */
  model?: unknown;
  /** Target ratio of faces to keep (0.5 = 50% reduction). Ignored when target_vertices is set. */
  target_ratio?: number;
  /** Approximate target vertex count. Overrides target_ratio when > 0. */
  target_vertices?: number;
};

export interface DecimateOutputs {
  output: any;
}

/**
 * Reduce polygon count while preserving shape using meshoptimizer-backed simplification.
 * 3d, mesh, model, decimate, simplify, reduce, polygon, optimize, LOD
 *
 * Set target_vertices > 0 to target an exact vertex count instead of a ratio.
 *
 * Use cases:
 * - Create level-of-detail (LOD) versions
 * - Optimize models for real-time rendering
 * - Reduce file size for web deployment
 * - Prepare models for mobile/VR applications
 */
export function decimate(inputs: DecimateInputs): Promise<DecimateOutputs> {
  return callNode<DecimateOutputs>("nodetool.model3d.Decimate", inputs);
}

// Boolean 3D — nodetool.model3d.Boolean3D
export type Boolean3DInputs = {
  /** First 3D model (base) */
  model_a?: unknown;
  /** Second 3D model (tool) */
  model_b?: unknown;
  /** Boolean operation to perform */
  operation?: "union" | "difference" | "intersection";
};

export interface Boolean3DOutputs {
  output: any;
}

/**
 * Perform boolean operations on 3D meshes.
 * 3d, mesh, model, boolean, union, difference, intersection, combine, subtract
 *
 * Current limits:
 * - First honest pass supports GLB triangle meshes only
 * - Boolean output preserves geometry, not full material/attribute fidelity
 *
 * Use cases:
 * - Combine multiple objects (union)
 * - Cut holes in objects (difference)
 * - Find overlapping regions (intersection)
 * - Hard-surface modeling operations
 * - 3D printing preparation
 */
export function boolean3D(inputs: Boolean3DInputs): Promise<Boolean3DOutputs> {
  return callNode<Boolean3DOutputs>("nodetool.model3d.Boolean3D", inputs);
}

// Recalculate Normals — nodetool.model3d.RecalculateNormals
export type RecalculateNormalsInputs = {
  /** The 3D model to process */
  model?: unknown;
  /** Shading mode: smooth, flat, or auto (uses mesh default) */
  mode?: "smooth" | "flat" | "auto";
  /** Fix inconsistent face winding (inverted faces) */
  fix_winding?: boolean;
};

export interface RecalculateNormalsOutputs {
  output: any;
}

/**
 * Recalculate mesh normals for proper shading.
 * 3d, mesh, model, normals, fix, shading, smooth, flat, faces
 *
 * Use cases:
 * - Fix inverted or broken normals
 * - Switch between smooth and flat shading
 * - Repair imported meshes with bad normals
 * - Prepare models for rendering
 */
export function recalculateNormals(inputs: RecalculateNormalsInputs): Promise<RecalculateNormalsOutputs> {
  return callNode<RecalculateNormalsOutputs>("nodetool.model3d.RecalculateNormals", inputs);
}

// Center Mesh — nodetool.model3d.CenterMesh
export type CenterMeshInputs = {
  /** The 3D model to center */
  model?: unknown;
  /** Use geometric centroid (True) or bounding box center (False) */
  use_centroid?: boolean;
};

export interface CenterMeshOutputs {
  output: any;
}

/**
 * Center a mesh at the origin.
 * 3d, mesh, model, center, origin, align
 *
 * Use cases:
 * - Center models for consistent positioning
 * - Prepare models for rotation
 * - Align multiple models
 */
export function centerMesh(inputs: CenterMeshInputs): Promise<CenterMeshOutputs> {
  return callNode<CenterMeshOutputs>("nodetool.model3d.CenterMesh", inputs);
}

// Flip Normals — nodetool.model3d.FlipNormals
export type FlipNormalsInputs = {
  /** The 3D model to process */
  model?: unknown;
};

export interface FlipNormalsOutputs {
  output: any;
}

/**
 * Flip all face normals of a mesh.
 * 3d, mesh, model, normals, flip, invert, inside_out
 *
 * Use cases:
 * - Fix inside-out meshes
 * - Invert normals for specific rendering effects
 * - Repair meshes from incompatible software
 */
export function flipNormals(inputs: FlipNormalsInputs): Promise<FlipNormalsOutputs> {
  return callNode<FlipNormalsOutputs>("nodetool.model3d.FlipNormals", inputs);
}

// Normalize Model 3D — nodetool.model3d.NormalizeModel3D
export type NormalizeModel3DInputs = {
  /** The 3D model to normalize */
  model?: unknown;
  /** How to center the model before optional scaling */
  center_mode?: "bounds" | "centroid" | "none";
  /** Explicit orientation normalization preset */
  axis_preset?: "keep" | "z_to_y" | "y_to_z";
  /** Scale the model uniformly so its longest bounds dimension matches the target size */
  scale_to_size?: boolean;
  /** Longest bounds dimension after optional uniform scaling */
  target_size?: number;
  /** Translate the mesh so the chosen ground axis minimum becomes zero */
  place_on_ground?: boolean;
  /** Axis treated as the up/ground direction for placement */
  ground_axis?: "y" | "z";
};

export interface NormalizeModel3DOutputs {
  output: any;
}

/**
 * Normalize a 3D model with explicit axis cleanup, centering, optional uniform scaling, and optional ground placement.
 * 3d, mesh, model, normalize, center, scale, orient, ground
 *
 * Current limits:
 * - First honest pass supports GLB geometry cleanup only
 * - Axis normalization is explicit (`keep`, `z_to_y`, `y_to_z`), not auto-detected
 *
 * Use cases:
 * - Standardize imported GLB orientation
 * - Fit meshes into a predictable size box
 * - Center models before downstream processing
 * - Place meshes onto a chosen ground axis
 */
export function normalizeModel3D(inputs: NormalizeModel3DInputs): Promise<NormalizeModel3DOutputs> {
  return callNode<NormalizeModel3DOutputs>("nodetool.model3d.NormalizeModel3D", inputs);
}

// Extract Largest Component — nodetool.model3d.ExtractLargestComponent
export type ExtractLargestComponentInputs = {
  /** The 3D model to clean up */
  model?: unknown;
};

export interface ExtractLargestComponentOutputs {
  output: any;
}

/**
 * Keep only the largest disconnected triangle component of a 3D mesh.
 * 3d, mesh, model, cleanup, component, connected, floater, islands
 *
 * Current limits:
 * - First honest pass supports GLB triangle geometry only
 * - Output rebuilds triangle geometry and does not preserve all original attributes/material setup
 *
 * Use cases:
 * - Remove disconnected floaters from AI-generated meshes
 * - Keep the primary object from noisy geometry
 * - Clean up multi-island outputs before downstream processing
 */
export function extractLargestComponent(inputs: ExtractLargestComponentInputs): Promise<ExtractLargestComponentOutputs> {
  return callNode<ExtractLargestComponentOutputs>("nodetool.model3d.ExtractLargestComponent", inputs);
}

// Repair Mesh — nodetool.model3d.RepairMesh
export type RepairMeshInputs = {
  /** The 3D model to repair */
  model?: unknown;
  /** Merge exact or near-duplicate vertices before other cleanup */
  merge_duplicate_vertices?: boolean;
  /** Drop triangles with repeated vertices or near-zero area */
  remove_degenerate_faces?: boolean;
  /** Tolerance used for near-duplicate vertex welding and degenerate checks */
  position_tolerance?: number;
};

export interface RepairMeshOutputs {
  output: any;
}

/**
 * Apply conservative mesh cleanup passes to remove obviously broken GLB triangle geometry.
 * 3d, mesh, model, repair, cleanup, weld, degenerate, duplicate
 *
 * Current limits:
 * - First honest pass supports GLB triangle geometry only
 * - Repair is intentionally conservative: near-duplicate vertex merge plus degenerate-face removal
 * - Output rebuilds triangle geometry and does not preserve all original attributes/material setup
 *
 * Use cases:
 * - Clean up noisy AI-generated meshes before export
 * - Weld tiny duplicate seams in simple geometry
 * - Remove zero-area or collapsed triangles
 */
export function repairMesh(inputs: RepairMeshInputs): Promise<RepairMeshOutputs> {
  return callNode<RepairMeshOutputs>("nodetool.model3d.RepairMesh", inputs);
}

// Merge Meshes — nodetool.model3d.MergeMeshes
export type MergeMeshesInputs = {
  /** List of 3D models to merge */
  models?: unknown[];
};

export interface MergeMeshesOutputs {
  output: any;
}

/**
 * Merge multiple meshes into a single GLB scene.
 * 3d, mesh, model, merge, combine, concatenate
 *
 * Current limits:
 * - First honest pass supports GLB input only
 * - This node performs scene merge, not boolean union
 *
 * Use cases:
 * - Combine multiple parts into one model
 * - Merge imported components
 * - Prepare models for downstream processing
 */
export function mergeMeshes(inputs: MergeMeshesInputs): Promise<MergeMeshesOutputs> {
  return callNode<MergeMeshesOutputs>("nodetool.model3d.MergeMeshes", inputs);
}

// Text To 3D — nodetool.model3d.TextTo3D
export type TextTo3DInputs = {
  /** The 3D generation model to use */
  model?: ModelRef<"model_3d_model">;
  /** Text description of the 3D model to generate */
  prompt?: string;
  /** Elements to avoid in the generated model */
  negative_prompt?: string;
  /** Art style for the model (e.g., 'realistic', 'cartoon', 'low-poly') */
  art_style?: string;
  /** Output format for the 3D model */
  output_format?: "glb" | "obj" | "fbx" | "usdz";
  /** Generate PBR textures after shape generation (Meshy only; adds a second API call) */
  enable_textures?: boolean;
  /** Random seed for reproducibility (-1 for random) */
  seed?: number;
  /** Timeout in seconds for API calls (0 = use provider default) */
  timeout_seconds?: number;
};

export interface TextTo3DOutputs {
  output: any;
}

/**
 * Generate 3D models from text prompts using AI providers (Meshy, Rodin).
 * 3d, generation, AI, text-to-3d, t3d, mesh, create
 *
 * Use cases:
 * - Create 3D models from text descriptions
 * - Generate game assets from prompts
 * - Prototype 3D concepts quickly
 * - Create 3D content for AR/VR
 */
export function textTo3D(inputs: TextTo3DInputs): Promise<TextTo3DOutputs> {
  return callNode<TextTo3DOutputs>("nodetool.model3d.TextTo3D", inputs);
}

// Image To 3D — nodetool.model3d.ImageTo3D
export type ImageTo3DInputs = {
  /** The 3D generation model to use */
  model?: ModelRef<"model_3d_model">;
  /** Input image to convert to 3D */
  image: ImageRef;
  /** Optional text prompt to guide the 3D generation */
  prompt?: string;
  /** Output format for the 3D model */
  output_format?: "glb" | "obj" | "fbx" | "usdz";
  /** Random seed for reproducibility (-1 for random) */
  seed?: number;
  /** Timeout in seconds for API calls (0 = use provider default) */
  timeout_seconds?: number;
};

export interface ImageTo3DOutputs {
  output: any;
}

/**
 * Generate 3D models from images using AI providers (Meshy, Rodin).
 * 3d, generation, AI, image-to-3d, i3d, mesh, reconstruction
 *
 * Use cases:
 * - Convert product photos to 3D models
 * - Create 3D assets from concept art
 * - Generate 3D characters from drawings
 * - Reconstruct objects from images
 */
export function imageTo3D(inputs: ImageTo3DInputs): Promise<ImageTo3DOutputs> {
  return callNode<ImageTo3DOutputs>("nodetool.model3d.ImageTo3D", inputs);
}

// Render 3D To Image — nodetool.model3d.RenderToImage
export type RenderToImageInputs = {
  /** The 3D model to render (GLB or glTF with embedded buffers) */
  model?: unknown;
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
  /** Lighting preset: studio (key/fill/rim), soft (hemisphere), or flat (ambient only) */
  lighting?: "studio" | "soft" | "flat";
  /** Multiplier applied to all lights in the preset */
  light_intensity?: number;
  /** Background color (CSS color); ignored when Transparent is on */
  background_color?: string;
  /** Render on a transparent background (PNG alpha) */
  transparent?: boolean;
};

export interface RenderToImageOutputs {
  output: ImageRef;
}

/**
 * Render a 3D model (GLB/glTF) to an image with an orbit camera and studio lighting — no grid, axes, or gizmos.
 * 3d, render, image, camera, light, snapshot, thumbnail, turntable
 *
 * Use cases:
 * - Turn generated 3D models into shareable images
 * - Produce thumbnails for 3D asset libraries
 * - Feed rendered views into image models (img2img, upscaling)
 */
export function renderToImage(inputs: RenderToImageInputs): Promise<RenderToImageOutputs> {
  return callNode<RenderToImageOutputs>("nodetool.model3d.RenderToImage", inputs);
}
