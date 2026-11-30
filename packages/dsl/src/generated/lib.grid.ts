// Auto-generated — do not edit manually

import { createNode, Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ImageRef } from "../types.js";

// Slice Image Grid — lib.grid.SliceImageGrid
export type SliceImageGridInputs = {
  /** The image to slice into a grid. */
  image: Connectable<ImageRef>;
  /** Number of columns in the grid. 0 auto-derives from rows, or falls back to a 3x3 grid when rows is also 0. */
  columns?: Connectable<number>;
  /** Number of rows in the grid. 0 auto-derives from columns, or falls back to a 3x3 grid when columns is also 0. */
  rows?: Connectable<number>;
};

export interface SliceImageGridOutputs {
  output: ImageRef[];
}

/**
 * Slice an image into a grid of tiles.
 * image, grid, slice, tiles
 *
 * Use cases:
 * - Prepare large images for processing in smaller chunks
 * - Create image puzzles or mosaic effects
 * - Distribute image processing tasks across multiple workers
 */
export function sliceImageGrid(inputs: SliceImageGridInputs, options?: NodeOptions): NodeWithOutputs<SliceImageGridOutputs, "output"> {
  return createNode("lib.grid.SliceImageGrid", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"list[image]"}, defaultOutput: "output" });
}
