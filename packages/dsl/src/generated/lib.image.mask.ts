// Auto-generated — do not edit manually

import { createNode, Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ImageRef } from "../types.js";

// Apply Mask — lib.image.mask.Apply
export type ApplyInputs = {
  /** Input image */
  image: Connectable<ImageRef>;
  /** Coverage in alpha channel */
  mask?: Connectable<ImageRef>;
  /** Invert mask */
  invert?: Connectable<number>;
};

export interface ApplyOutputs {
  output: ImageRef;
}

/**
 * Multiply a coverage mask (read from mask.a) into the source's alpha. RGB unchanged.
 * image, mask, apply, alpha
 */
export function apply(inputs: ApplyInputs, options?: NodeOptions): NodeWithOutputs<ApplyOutputs, "output"> {
  return createNode("lib.image.mask.Apply", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}

// Mask From Image — lib.image.mask.FromImage
export type FromImageInputs = {
  /** Input image */
  image: Connectable<ImageRef>;
  /** Source channel */
  mode?: Connectable<number>;
  /** Invert */
  invert?: Connectable<number>;
};

export interface FromImageOutputs {
  output: ImageRef;
}

/**
 * Derive a mask from an image channel.
 * image, mask, alpha, channel
 *
 * Modes: 0 alpha / 1 luminance / 2 R / 3 G / 4 B / 5 max channel.
 */
export function fromImage(inputs: FromImageInputs, options?: NodeOptions): NodeWithOutputs<FromImageOutputs, "output"> {
  return createNode("lib.image.mask.FromImage", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}

// Invert Mask — lib.image.mask.Invert
export type InvertInputs = {
  /** Input image */
  image: Connectable<ImageRef>;
};

export interface InvertOutputs {
  output: ImageRef;
}

/**
 * Invert mask alpha (coverage → 1 − coverage).
 * image, mask, invert, alpha
 */
export function invert(inputs: InvertInputs, options?: NodeOptions): NodeWithOutputs<InvertOutputs, "output"> {
  return createNode("lib.image.mask.Invert", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"image"}, defaultOutput: "output" });
}
