/**
 * ColorPickerTool samples a pixel for the canvas that received the gesture.
 *
 * Uses `sampleCompositeColor` from the shared sampling contract so
 * display-only chrome (checkerboard background) never leaks into
 * the sampled result. This is the same readback path used by magic wand,
 * clone-stamp source preview, and any future readback helpers.
 *
 * Also exports `sampleColorHex` so the dispatcher can delegate Alt+click
 * color sampling without duplicating the pixel readback logic.
 */

import type {
  ToolHandler,
  ToolContext,
  ToolPointerEvent,
  ToolDefinition
} from "./types.js";
import type { Point } from "../types/index.js";
import { sampleCompositeColor } from "../painting/sampleDocument.js";
import { ColorizeIcon } from "@nodetool-ai/ui/icons";

/**
 * Sample the composite color at a document-space point.
 *
 * Delegates to the shared `sampleCompositeColor` utility which uses
 * `readbackComposite` (no checkerboard, no border, no display chrome).
 *
 * @returns A hex color string (e.g. "#ff0000") or null if sampling failed.
 */
export function sampleColorHex(ctx: ToolContext, docPoint: Point): string | null {
  return sampleCompositeColor(ctx, docPoint);
}

export class ColorPickerTool implements ToolHandler {
  readonly toolId = "eyedropper" as const;

  onDown(ctx: ToolContext, event: ToolPointerEvent): boolean | void {
    const hex = sampleColorHex(ctx, event.point);
    if (hex) {
      ctx.onEyedropperPick?.(hex);
    }
    return false;
  }
}

export const definition: ToolDefinition = {
  tool: "eyedropper",
  label: "Color picker",
  Icon: ColorizeIcon,
  group: "painting"
};
