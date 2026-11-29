// Auto-generated — do not edit manually

import { createNode, Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ImageRef } from "../types.js";

// SVG Document — lib.svg.Document
export type DocumentInputs = {
  /** List of SVG elements */
  elements?: Connectable<unknown[]>;
  /** Document width */
  width?: Connectable<number>;
  /** Document height */
  height?: Connectable<number>;
  /** SVG viewBox attribute */
  viewBox?: Connectable<string>;
};

export interface DocumentOutputs {
  output: any;
}

/**
 * Combine SVG elements into a complete SVG document.
 * svg, document, combine
 *
 * Use cases:
 * - Combine multiple SVG elements into a single document
 * - Set document-level properties like viewBox and dimensions
 * - Export complete SVG documents
 */
export function document(inputs: DocumentInputs, options?: NodeOptions): NodeWithOutputs<DocumentOutputs, "output"> {
  return createNode("lib.svg.Document", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"svg"}, defaultOutput: "output" });
}

// SVG to Image — lib.svg.SVGToImage
export type SVGToImageInputs = {
  /** List of SVG elements */
  elements?: Connectable<unknown[]>;
  /** Document width */
  width?: Connectable<number>;
  /** Document height */
  height?: Connectable<number>;
  /** SVG viewBox attribute */
  viewBox?: Connectable<string>;
  /** Scale factor for rasterization */
  scale?: Connectable<number>;
};

export interface SVGToImageOutputs {
  output: ImageRef;
}

/**
 * Create an SVG document and convert it to a raster image in one step.
 * svg, document, raster, convert
 *
 * Use cases:
 * - Create and rasterize SVG documents in a single operation
 * - Generate image files from SVG elements
 * - Convert vector graphics to bitmap format with custom dimensions
 */
export function svgToImage(inputs: SVGToImageInputs, options?: NodeOptions): NodeWithOutputs<SVGToImageOutputs, "output"> {
  return createNode("lib.svg.SVGToImage", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}
