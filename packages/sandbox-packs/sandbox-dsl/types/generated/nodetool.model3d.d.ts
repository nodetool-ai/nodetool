// Built from @nodetool-ai/dsl by scripts/build.mjs — do not edit
import { Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ImageRef, ModelRef } from "../types.js";
export type LoadModel3DFileInputs = {
    /** Path to the 3D model file to read */
    path?: Connectable<string>;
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
export declare function loadModel3DFile(inputs: LoadModel3DFileInputs, options?: NodeOptions): NodeWithOutputs<LoadModel3DFileOutputs, "output">;
export type SaveModel3DInputs = {
    /** The 3D model to save */
    model?: Connectable<unknown>;
    /** Write the file into this workflow's workspace folder and number it (name_1, name_2, …) instead of overwriting. Turn this off to choose a folder yourself. */
    save_to_workspace?: Connectable<boolean>;
    /** Folder where the file will be saved */
    folder?: Connectable<string>;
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
    filename?: Connectable<string>;
    /** Overwrite the file if it already exists, otherwise file will be renamed */
    overwrite?: Connectable<boolean>;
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
export declare function saveModel3D(inputs: SaveModel3DInputs, options?: NodeOptions): NodeWithOutputs<SaveModel3DOutputs>;
export type FormatConverterInputs = {
    /** The 3D model to convert */
    model?: Connectable<unknown>;
    /** Target format for conversion. Currently only glb → gltf is supported. */
    output_format?: Connectable<"glb" | "gltf">;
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
export declare function formatConverter(inputs: FormatConverterInputs, options?: NodeOptions): NodeWithOutputs<FormatConverterOutputs, "output">;
export type GetModel3DMetadataInputs = {
    /** The 3D model to analyze */
    model?: Connectable<unknown>;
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
export declare function getModel3DMetadata(inputs: GetModel3DMetadataInputs, options?: NodeOptions): NodeWithOutputs<GetModel3DMetadataOutputs, "output">;
export type Transform3DInputs = {
    /** The 3D model to transform */
    model?: Connectable<unknown>;
    /** Translation along X axis */
    translate_x?: Connectable<number>;
    /** Translation along Y axis */
    translate_y?: Connectable<number>;
    /** Translation along Z axis */
    translate_z?: Connectable<number>;
    /** Rotation around X axis in degrees */
    rotate_x?: Connectable<number>;
    /** Rotation around Y axis in degrees */
    rotate_y?: Connectable<number>;
    /** Rotation around Z axis in degrees */
    rotate_z?: Connectable<number>;
    /** Scale factor along X axis */
    scale_x?: Connectable<number>;
    /** Scale factor along Y axis */
    scale_y?: Connectable<number>;
    /** Scale factor along Z axis */
    scale_z?: Connectable<number>;
    /** Uniform scale factor (applied after axis scales) */
    uniform_scale?: Connectable<number>;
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
export declare function transform3D(inputs: Transform3DInputs, options?: NodeOptions): NodeWithOutputs<Transform3DOutputs, "output">;
export type DecimateInputs = {
    /** The 3D model to decimate */
    model?: Connectable<unknown>;
    /** Target ratio of faces to keep (0.5 = 50% reduction). Ignored when target_vertices is set. */
    target_ratio?: Connectable<number>;
    /** Approximate target vertex count. Overrides target_ratio when > 0. */
    target_vertices?: Connectable<number>;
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
export declare function decimate(inputs: DecimateInputs, options?: NodeOptions): NodeWithOutputs<DecimateOutputs, "output">;
export type Boolean3DInputs = {
    /** First 3D model (base) */
    model_a?: Connectable<unknown>;
    /** Second 3D model (tool) */
    model_b?: Connectable<unknown>;
    /** Boolean operation to perform */
    operation?: Connectable<"union" | "difference" | "intersection">;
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
export declare function boolean3D(inputs: Boolean3DInputs, options?: NodeOptions): NodeWithOutputs<Boolean3DOutputs, "output">;
export type RecalculateNormalsInputs = {
    /** The 3D model to process */
    model?: Connectable<unknown>;
    /** Shading mode: smooth, flat, or auto (uses mesh default) */
    mode?: Connectable<"smooth" | "flat" | "auto">;
    /** Fix inconsistent face winding (inverted faces) */
    fix_winding?: Connectable<boolean>;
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
export declare function recalculateNormals(inputs: RecalculateNormalsInputs, options?: NodeOptions): NodeWithOutputs<RecalculateNormalsOutputs, "output">;
export type CenterMeshInputs = {
    /** The 3D model to center */
    model?: Connectable<unknown>;
    /** Use geometric centroid (True) or bounding box center (False) */
    use_centroid?: Connectable<boolean>;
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
export declare function centerMesh(inputs: CenterMeshInputs, options?: NodeOptions): NodeWithOutputs<CenterMeshOutputs, "output">;
export type FlipNormalsInputs = {
    /** The 3D model to process */
    model?: Connectable<unknown>;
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
export declare function flipNormals(inputs: FlipNormalsInputs, options?: NodeOptions): NodeWithOutputs<FlipNormalsOutputs, "output">;
export type NormalizeModel3DInputs = {
    /** The 3D model to normalize */
    model?: Connectable<unknown>;
    /** How to center the model before optional scaling */
    center_mode?: Connectable<"bounds" | "centroid" | "none">;
    /** Explicit orientation normalization preset */
    axis_preset?: Connectable<"keep" | "z_to_y" | "y_to_z">;
    /** Scale the model uniformly so its longest bounds dimension matches the target size */
    scale_to_size?: Connectable<boolean>;
    /** Longest bounds dimension after optional uniform scaling */
    target_size?: Connectable<number>;
    /** Translate the mesh so the chosen ground axis minimum becomes zero */
    place_on_ground?: Connectable<boolean>;
    /** Axis treated as the up/ground direction for placement */
    ground_axis?: Connectable<"y" | "z">;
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
export declare function normalizeModel3D(inputs: NormalizeModel3DInputs, options?: NodeOptions): NodeWithOutputs<NormalizeModel3DOutputs, "output">;
export type ExtractLargestComponentInputs = {
    /** The 3D model to clean up */
    model?: Connectable<unknown>;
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
export declare function extractLargestComponent(inputs: ExtractLargestComponentInputs, options?: NodeOptions): NodeWithOutputs<ExtractLargestComponentOutputs, "output">;
export type RepairMeshInputs = {
    /** The 3D model to repair */
    model?: Connectable<unknown>;
    /** Merge exact or near-duplicate vertices before other cleanup */
    merge_duplicate_vertices?: Connectable<boolean>;
    /** Drop triangles with repeated vertices or near-zero area */
    remove_degenerate_faces?: Connectable<boolean>;
    /** Tolerance used for near-duplicate vertex welding and degenerate checks */
    position_tolerance?: Connectable<number>;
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
export declare function repairMesh(inputs: RepairMeshInputs, options?: NodeOptions): NodeWithOutputs<RepairMeshOutputs, "output">;
export type MergeMeshesInputs = {
    /** List of 3D models to merge */
    models?: Connectable<unknown[]>;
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
export declare function mergeMeshes(inputs: MergeMeshesInputs, options?: NodeOptions): NodeWithOutputs<MergeMeshesOutputs, "output">;
export type TextTo3DInputs = {
    /** The 3D generation model to use */
    model?: Connectable<ModelRef<"model_3d_model">>;
    /** Text description of the 3D model to generate */
    prompt?: Connectable<string>;
    /** Elements to avoid in the generated model */
    negative_prompt?: Connectable<string>;
    /** Art style for the model (e.g., 'realistic', 'cartoon', 'low-poly') */
    art_style?: Connectable<string>;
    /** Output format for the 3D model */
    output_format?: Connectable<"glb" | "obj" | "fbx" | "usdz">;
    /** Generate PBR textures after shape generation (Meshy only; adds a second API call) */
    enable_textures?: Connectable<boolean>;
    /** Random seed for reproducibility (-1 for random) */
    seed?: Connectable<number>;
    /** Timeout in seconds for API calls (0 = use provider default) */
    timeout_seconds?: Connectable<number>;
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
export declare function textTo3D(inputs: TextTo3DInputs, options?: NodeOptions): NodeWithOutputs<TextTo3DOutputs, "output">;
export type ImageTo3DInputs = {
    /** The 3D generation model to use */
    model?: Connectable<ModelRef<"model_3d_model">>;
    /** Input image to convert to 3D */
    image: Connectable<ImageRef>;
    /** Optional text prompt to guide the 3D generation */
    prompt?: Connectable<string>;
    /** Output format for the 3D model */
    output_format?: Connectable<"glb" | "obj" | "fbx" | "usdz">;
    /** Random seed for reproducibility (-1 for random) */
    seed?: Connectable<number>;
    /** Timeout in seconds for API calls (0 = use provider default) */
    timeout_seconds?: Connectable<number>;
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
export declare function imageTo3D(inputs: ImageTo3DInputs, options?: NodeOptions): NodeWithOutputs<ImageTo3DOutputs, "output">;
export type RenderToImageInputs = {
    /** The 3D model to render (GLB or glTF with embedded buffers) */
    model?: Connectable<unknown>;
    /** Output image width in pixels */
    width?: Connectable<number>;
    /** Output image height in pixels */
    height?: Connectable<number>;
    /** Horizontal camera orbit angle in degrees (0 looks along -Z) */
    azimuth?: Connectable<number>;
    /** Camera angle above the horizon in degrees */
    elevation?: Connectable<number>;
    /** Vertical field of view in degrees */
    fov?: Connectable<number>;
    /** Distance multiplier on the auto-framed camera: above 1 moves closer, below 1 farther */
    zoom?: Connectable<number>;
    /** Lighting preset: studio (key/fill/rim), soft (hemisphere), or flat (ambient only) */
    lighting?: Connectable<"studio" | "soft" | "flat">;
    /** Multiplier applied to all lights in the preset */
    light_intensity?: Connectable<number>;
    /** Background color (CSS color); ignored when Transparent is on */
    background_color?: Connectable<string>;
    /** Render on a transparent background (PNG alpha) */
    transparent?: Connectable<boolean>;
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
export declare function renderToImage(inputs: RenderToImageInputs, options?: NodeOptions): NodeWithOutputs<RenderToImageOutputs, "output">;
