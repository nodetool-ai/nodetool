// Built from @nodetool-ai/dsl by scripts/build.mjs — do not edit
import { Connectable, NodeWithOutputs, NodeOptions } from "../core.js";
import type { ImageRef } from "../types.js";
export type OffsetInputs = {
    /** Input image */
    image: Connectable<ImageRef>;
    /** Offset X */
    dx?: Connectable<number>;
    /** Offset Y */
    dy?: Connectable<number>;
    /** 0 clamp / 1 repeat / 2 mirror */
    wrap?: Connectable<number>;
};
export interface OffsetOutputs {
    output: ImageRef;
}
/**
 * Translate the image by (dx, dy) UV units with selectable wrap.
 * image, offset, translate, shift
 */
export declare function offset(inputs: OffsetInputs, options?: NodeOptions): NodeWithOutputs<OffsetOutputs, "output">;
export type PadInputs = {
    /** Input image */
    image: Connectable<ImageRef>;
    /** × source width */
    left?: Connectable<number>;
    /** × source height */
    top?: Connectable<number>;
    /** × source width */
    right?: Connectable<number>;
    /** × source height */
    bottom?: Connectable<number>;
    /** Fill color */
    color?: Connectable<unknown>;
};
export interface PadOutputs {
    output: ImageRef;
}
/**
 * Pad with empty / coloured space on each side. Output enlarges to fit.
 * image, pad, border, expand, frame
 */
export declare function pad(inputs: PadInputs, options?: NodeOptions): NodeWithOutputs<PadOutputs, "output">;
export type TileInputs = {
    /** Input image */
    image: Connectable<ImageRef>;
    /** Tiles X */
    tiles_x?: Connectable<number>;
    /** Tiles Y */
    tiles_y?: Connectable<number>;
    /** 0 clamp / 1 repeat / 2 mirror */
    wrap?: Connectable<number>;
};
export interface TileOutputs {
    output: ImageRef;
}
/**
 * Tile the source N × M times across the same-sized canvas.
 * image, tile, repeat, pattern
 */
export declare function tile(inputs: TileInputs, options?: NodeOptions): NodeWithOutputs<TileOutputs, "output">;
export type AffineInputs = {
    /** Input image */
    image: Connectable<ImageRef>;
    /** 0 = match source */
    target_width?: Connectable<number>;
    /** 0 = match source */
    target_height?: Connectable<number>;
    m00?: Connectable<number>;
    m01?: Connectable<number>;
    tx?: Connectable<number>;
    m10?: Connectable<number>;
    m11?: Connectable<number>;
    ty?: Connectable<number>;
};
export interface AffineOutputs {
    output: ImageRef;
}
/**
 * Apply an inverse 2×3 affine matrix. Each output UV maps to source (m00·u + m01·v + tx, m10·u + m11·v + ty).
 * image, affine, transform, matrix, warp
 */
export declare function affine(inputs: AffineInputs, options?: NodeOptions): NodeWithOutputs<AffineOutputs, "output">;
export type CornerPinInputs = {
    /** Input image */
    image: Connectable<ImageRef>;
    /** H00 */
    h00?: Connectable<number>;
    /** H01 */
    h01?: Connectable<number>;
    /** H02 */
    h02?: Connectable<number>;
    /** H10 */
    h10?: Connectable<number>;
    /** H11 */
    h11?: Connectable<number>;
    /** H12 */
    h12?: Connectable<number>;
    /** H20 */
    h20?: Connectable<number>;
    /** H21 */
    h21?: Connectable<number>;
};
export interface CornerPinOutputs {
    output: ImageRef;
}
/**
 * Perspective warp via an inverse 3×3 homography (H22 fixed at 1).
 * image, perspective, corner pin, homography, warp
 */
export declare function cornerPin(inputs: CornerPinInputs, options?: NodeOptions): NodeWithOutputs<CornerPinOutputs, "output">;
export type PolarRemapInputs = {
    /** Input image */
    image: Connectable<ImageRef>;
    /** Mode */
    mode?: Connectable<number>;
};
export interface PolarRemapOutputs {
    output: ImageRef;
}
/**
 * Convert between rectangular and polar UV space. 0 rect→polar / 1 polar→rect.
 * image, polar, warp, kaleidoscope
 */
export declare function polarRemap(inputs: PolarRemapInputs, options?: NodeOptions): NodeWithOutputs<PolarRemapOutputs, "output">;
export type DisplaceInputs = {
    /** Input image */
    image: Connectable<ImageRef>;
    /** R/G channels drive the UV offset */
    displacement?: Connectable<ImageRef>;
    /** Amount X */
    amount_x?: Connectable<number>;
    /** Amount Y */
    amount_y?: Connectable<number>;
};
export interface DisplaceOutputs {
    output: ImageRef;
}
/**
 * Per-pixel UV offset driven by a displacement map (R+G channels). Useful for ripples and glass.
 * image, displace, warp, ripple, distortion
 */
export declare function displace(inputs: DisplaceInputs, options?: NodeOptions): NodeWithOutputs<DisplaceOutputs, "output">;
export type SpherizeInputs = {
    /** Input image */
    image: Connectable<ImageRef>;
    /** negative pinches */
    amount?: Connectable<number>;
};
export interface SpherizeOutputs {
    output: ImageRef;
}
/**
 * Fisheye lens distortion centred on the source. Positive bulges out, negative pinches in.
 * image, fisheye, spherize, warp, lens
 */
export declare function spherize(inputs: SpherizeInputs, options?: NodeOptions): NodeWithOutputs<SpherizeOutputs, "output">;
