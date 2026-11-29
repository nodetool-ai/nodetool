// Auto-generated — do not edit manually
// Guest surface: every call bridges to the host through
// "@nodetool-ai/sandbox-nodetool/flow" — see ../guest-core.ts.

import { callNode } from "../guest-core.js";
import type { ImageRef } from "../../types.js";

// Offset — lib.image.warp.Offset
export type OffsetInputs = {
  /** Input image */
  image: ImageRef;
  /** Offset X */
  dx?: number;
  /** Offset Y */
  dy?: number;
  /** 0 clamp / 1 repeat / 2 mirror */
  wrap?: number;
};

export interface OffsetOutputs {
  output: ImageRef;
}

/**
 * Translate the image by (dx, dy) UV units with selectable wrap.
 * image, offset, translate, shift
 */
export function offset(inputs: OffsetInputs): Promise<OffsetOutputs> {
  return callNode<OffsetOutputs>("lib.image.warp.Offset", inputs);
}

// Pad — lib.image.warp.Pad
export type PadInputs = {
  /** Input image */
  image: ImageRef;
  /** × source width */
  left?: number;
  /** × source height */
  top?: number;
  /** × source width */
  right?: number;
  /** × source height */
  bottom?: number;
  /** Fill color */
  color?: unknown;
};

export interface PadOutputs {
  output: ImageRef;
}

/**
 * Pad with empty / coloured space on each side. Output enlarges to fit.
 * image, pad, border, expand, frame
 */
export function pad(inputs: PadInputs): Promise<PadOutputs> {
  return callNode<PadOutputs>("lib.image.warp.Pad", inputs);
}

// Tile — lib.image.warp.Tile
export type TileInputs = {
  /** Input image */
  image: ImageRef;
  /** Tiles X */
  tiles_x?: number;
  /** Tiles Y */
  tiles_y?: number;
  /** 0 clamp / 1 repeat / 2 mirror */
  wrap?: number;
};

export interface TileOutputs {
  output: ImageRef;
}

/**
 * Tile the source N × M times across the same-sized canvas.
 * image, tile, repeat, pattern
 */
export function tile(inputs: TileInputs): Promise<TileOutputs> {
  return callNode<TileOutputs>("lib.image.warp.Tile", inputs);
}

// Affine — lib.image.warp.Affine
export type AffineInputs = {
  /** Input image */
  image: ImageRef;
  /** 0 = match source */
  target_width?: number;
  /** 0 = match source */
  target_height?: number;
  m00?: number;
  m01?: number;
  tx?: number;
  m10?: number;
  m11?: number;
  ty?: number;
};

export interface AffineOutputs {
  output: ImageRef;
}

/**
 * Apply an inverse 2×3 affine matrix. Each output UV maps to source (m00·u + m01·v + tx, m10·u + m11·v + ty).
 * image, affine, transform, matrix, warp
 */
export function affine(inputs: AffineInputs): Promise<AffineOutputs> {
  return callNode<AffineOutputs>("lib.image.warp.Affine", inputs);
}

// Corner Pin — lib.image.warp.CornerPin
export type CornerPinInputs = {
  /** Input image */
  image: ImageRef;
  /** H00 */
  h00?: number;
  /** H01 */
  h01?: number;
  /** H02 */
  h02?: number;
  /** H10 */
  h10?: number;
  /** H11 */
  h11?: number;
  /** H12 */
  h12?: number;
  /** H20 */
  h20?: number;
  /** H21 */
  h21?: number;
};

export interface CornerPinOutputs {
  output: ImageRef;
}

/**
 * Perspective warp via an inverse 3×3 homography (H22 fixed at 1).
 * image, perspective, corner pin, homography, warp
 */
export function cornerPin(inputs: CornerPinInputs): Promise<CornerPinOutputs> {
  return callNode<CornerPinOutputs>("lib.image.warp.CornerPin", inputs);
}

// Polar Remap — lib.image.warp.PolarRemap
export type PolarRemapInputs = {
  /** Input image */
  image: ImageRef;
  /** Mode */
  mode?: number;
};

export interface PolarRemapOutputs {
  output: ImageRef;
}

/**
 * Convert between rectangular and polar UV space. 0 rect→polar / 1 polar→rect.
 * image, polar, warp, kaleidoscope
 */
export function polarRemap(inputs: PolarRemapInputs): Promise<PolarRemapOutputs> {
  return callNode<PolarRemapOutputs>("lib.image.warp.PolarRemap", inputs);
}

// Displace — lib.image.warp.Displace
export type DisplaceInputs = {
  /** Input image */
  image: ImageRef;
  /** R/G channels drive the UV offset */
  displacement?: ImageRef;
  /** Amount X */
  amount_x?: number;
  /** Amount Y */
  amount_y?: number;
};

export interface DisplaceOutputs {
  output: ImageRef;
}

/**
 * Per-pixel UV offset driven by a displacement map (R+G channels). Useful for ripples and glass.
 * image, displace, warp, ripple, distortion
 */
export function displace(inputs: DisplaceInputs): Promise<DisplaceOutputs> {
  return callNode<DisplaceOutputs>("lib.image.warp.Displace", inputs);
}

// Spherize — lib.image.warp.Spherize
export type SpherizeInputs = {
  /** Input image */
  image: ImageRef;
  /** negative pinches */
  amount?: number;
};

export interface SpherizeOutputs {
  output: ImageRef;
}

/**
 * Fisheye lens distortion centred on the source. Positive bulges out, negative pinches in.
 * image, fisheye, spherize, warp, lens
 */
export function spherize(inputs: SpherizeInputs): Promise<SpherizeOutputs> {
  return callNode<SpherizeOutputs>("lib.image.warp.Spherize", inputs);
}
