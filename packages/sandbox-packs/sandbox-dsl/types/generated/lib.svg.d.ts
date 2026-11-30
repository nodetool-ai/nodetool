// Built from @nodetool-ai/dsl by scripts/build.mjs — do not edit
import { Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ImageRef } from "../types.js";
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
export declare function document(inputs: DocumentInputs, options?: NodeOptions): NodeWithOutputs<DocumentOutputs, "output">;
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
export declare function svgToImage(inputs: SVGToImageInputs, options?: NodeOptions): NodeWithOutputs<SVGToImageOutputs, "output">;
