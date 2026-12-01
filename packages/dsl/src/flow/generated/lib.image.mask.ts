// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode } from "../guest-core.js";
import type { ImageRef } from "../../types.js";

// Apply Mask — lib.image.mask.Apply
export type ApplyInputs = {
  /** Input image */
  image: ImageRef;
  /** Coverage in alpha channel */
  mask?: ImageRef;
  /** Invert mask */
  invert?: number;
};

export interface ApplyOutputs {
  output: ImageRef;
}

/**
 * Multiply a coverage mask (read from mask.a) into the source's alpha. RGB unchanged.
 * image, mask, apply, alpha
 */
export function apply(inputs: ApplyInputs): Promise<ApplyOutputs> {
  return callNode<ApplyOutputs>("lib.image.mask.Apply", inputs);
}

// Mask From Image — lib.image.mask.FromImage
export type FromImageInputs = {
  /** Input image */
  image: ImageRef;
  /** Source channel */
  mode?: number;
  /** Invert */
  invert?: number;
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
export function fromImage(inputs: FromImageInputs): Promise<FromImageOutputs> {
  return callNode<FromImageOutputs>("lib.image.mask.FromImage", inputs);
}

// Invert Mask — lib.image.mask.Invert
export type InvertInputs = {
  /** Input image */
  image: ImageRef;
};

export interface InvertOutputs {
  output: ImageRef;
}

/**
 * Invert mask alpha (coverage → 1 − coverage).
 * image, mask, invert, alpha
 */
export function invert(inputs: InvertInputs): Promise<InvertOutputs> {
  return callNode<InvertOutputs>("lib.image.mask.Invert", inputs);
}
