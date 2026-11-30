// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode } from "../guest-core.js";
import type { ImageRef } from "../../types.js";

// Render Sketch — nodetool.sketch.RenderSketch
export type RenderSketchInputs = {
  /** The sketch document to render. */
  sketch?: unknown;
};

export interface RenderSketchOutputs {
  image: ImageRef;
  mask: ImageRef;
}

/**
 * Render a sketch document to a flat image (plus its mask layer when one is set).
 * sketch, render, flatten, image, mask
 *
 * Use cases:
 * - Use a hand-drawn sketch as input for image generation (img2img, ControlNet-style guidance)
 * - Produce an inpainting mask painted in the sketch editor
 * - Turn editor compositions into workflow images without manual exporting
 */
export function renderSketch(inputs: RenderSketchInputs): Promise<RenderSketchOutputs> {
  return callNode<RenderSketchOutputs>("nodetool.sketch.RenderSketch", inputs);
}

// Sketch Layers — nodetool.sketch.SketchLayers
export type SketchLayersInputs = {
  /** The sketch document to split into layer images. */
  sketch?: unknown;
};

export interface SketchLayersOutputs {
  layers: ImageRef[];
  names: string[];
}

/**
 * Extract each visible layer of a sketch document as a separate image.
 * sketch, layers, split, extract
 *
 * Use cases:
 * - Process foreground/background layers through different pipelines
 * - Batch-restyle each layer of a composition independently
 * - Feed named layers into compositing or animation nodes
 */
export function sketchLayers(inputs: SketchLayersInputs): Promise<SketchLayersOutputs> {
  return callNode<SketchLayersOutputs>("nodetool.sketch.SketchLayers", inputs);
}

// Create Sketch — nodetool.sketch.CreateSketch
export type CreateSketchInputs = {
  /** The image to place on the sketch's base layer. */
  image?: ImageRef;
  /** Name of the new sketch document. */
  name?: string;
};

export interface CreateSketchOutputs {
  output: any;
}

/**
 * Create a new sketch document from an image, ready to edit in the sketch editor.
 * sketch, create, image, editor, handoff
 *
 * Use cases:
 * - Hand a generated image to the sketch editor for manual touch-up
 * - Start a paint-over from a photo or render
 * - Round-trip: generate, refine by hand, feed back into the workflow
 */
export function createSketch(inputs: CreateSketchInputs): Promise<CreateSketchOutputs> {
  return callNode<CreateSketchOutputs>("nodetool.sketch.CreateSketch", inputs);
}
