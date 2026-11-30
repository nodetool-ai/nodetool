// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode } from "../guest-core.js";
import type { ImageRef } from "../../types.js";

// SVG Document — lib.svg.Document
export type DocumentInputs = {
  /** List of SVG elements */
  elements?: unknown[];
  /** Document width */
  width?: number;
  /** Document height */
  height?: number;
  /** SVG viewBox attribute */
  viewBox?: string;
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
export function document(inputs: DocumentInputs): Promise<DocumentOutputs> {
  return callNode<DocumentOutputs>("lib.svg.Document", inputs);
}

// SVG to Image — lib.svg.SVGToImage
export type SVGToImageInputs = {
  /** List of SVG elements */
  elements?: unknown[];
  /** Document width */
  width?: number;
  /** Document height */
  height?: number;
  /** SVG viewBox attribute */
  viewBox?: string;
  /** Scale factor for rasterization */
  scale?: number;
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
export function svgToImage(inputs: SVGToImageInputs): Promise<SVGToImageOutputs> {
  return callNode<SVGToImageOutputs>("lib.svg.SVGToImage", inputs);
}
