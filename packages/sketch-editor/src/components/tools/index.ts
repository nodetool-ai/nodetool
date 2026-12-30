import type { SketchStoreApi } from "../state/useSketchStore.js";
/**
 * Sketch tool handlers – barrel export and factory.
 *
 * Each tool class implements the ToolHandler interface from ./types.
 * The `getToolHandler` factory returns the correct handler for a given tool,
 * caching instances so state (e.g. last stroke end for Shift+click) persists.
 */

import type { SketchTool } from "../types/index.js";
import { isShapeTool } from "../types/index.js";
import type { ToolHandler } from "./types.js";

export type {
  ToolHandler,
  ToolContext,
  ToolPointerEvent,
  StrokeEndOptions,
  ToolDefinition,
  ToolIconComponent
} from "./types.js";

export {
  selectionCombineMode,
  selectionCombineModeFromSnapshot,
  captureModifiers,
  shapeConstraintFromRefs,
  type ModifierSnapshot
} from "./modifierIntent.js";

export {
  applySelectionFinalization,
  scheduleSelectionFinalization
} from "./selectionFinalization.js";

export { buildToolContext } from "./buildToolContext.js";

export { createPreviewSession, type PreviewSession } from "./previewSession.js";

export { ColorPickerTool, sampleColorHex } from "./ColorPickerTool.js";
export { MoveTool } from "./MoveTool.js";
export { TransformTool } from "./TransformTool.js";
export { FillTool } from "./FillTool.js";
export { ShapeTool } from "./ShapeTool.js";
export { GradientTool } from "./GradientTool.js";
export { CropTool } from "./CropTool.js";
export { SelectTool } from "./SelectTool.js";
export { BrushTool } from "./BrushTool.js";
export { PencilTool } from "./PencilTool.js";
export { EraserTool } from "./EraserTool.js";
export { BlurTool } from "./BlurTool.js";
export { CloneStampTool } from "./CloneStampTool.js";
export { AdjustTool } from "./AdjustTool.js";
export { SegmentTool } from "./SegmentTool.js";

import { ColorPickerTool } from "./ColorPickerTool.js";
import { MoveTool } from "./MoveTool.js";
import { TransformTool } from "./TransformTool.js";
import { FillTool } from "./FillTool.js";
import { ShapeTool } from "./ShapeTool.js";
import { GradientTool } from "./GradientTool.js";
import { CropTool } from "./CropTool.js";
import { SelectTool } from "./SelectTool.js";
import { BrushTool } from "./BrushTool.js";
import { PencilTool } from "./PencilTool.js";
import { EraserTool } from "./EraserTool.js";
import { BlurTool } from "./BlurTool.js";
import { CloneStampTool } from "./CloneStampTool.js";
import { AdjustTool } from "./AdjustTool.js";
import { SegmentTool } from "./SegmentTool.js";

export function createToolHandlers(editor: SketchStoreApi): (tool: SketchTool) => ToolHandler {
  const toolHandlerCache = new Map<string, ToolHandler>();

  /**
   * Returns the ToolHandler instance for the given tool.
   * Instances are cached so mutable state (like lastStrokeEnd) persists
   * across pointer events within a single editor session.
   */
  return function getToolHandler(tool: SketchTool): ToolHandler {
    // Shape tools share a single ShapeTool instance
    const key = isShapeTool(tool) ? "shape" : tool;

    let handler = toolHandlerCache.get(key);
    if (handler) {
      return handler;
    }

    switch (key) {
      case "eyedropper":
        handler = new ColorPickerTool();
        break;
      case "move":
        handler = new MoveTool(editor);
        break;
      case "transform":
        handler = new TransformTool(editor);
        break;
      case "fill":
        handler = new FillTool();
        break;
      case "shape":
        handler = new ShapeTool(editor);
        break;
      case "gradient":
        handler = new GradientTool();
        break;
      case "crop":
        handler = new CropTool(editor);
        break;
      case "select":
        handler = new SelectTool(editor);
        break;
      case "brush":
        handler = new BrushTool();
        break;
      case "pencil":
        handler = new PencilTool();
        break;
      case "eraser":
        handler = new EraserTool();
        break;
      case "blur":
        handler = new BlurTool();
        break;
      case "clone_stamp":
        handler = new CloneStampTool();
        break;
      case "adjust":
        handler = new AdjustTool();
        break;
      case "segment":
        handler = new SegmentTool();
        break;
      default:
        // Fallback: return a no-op handler
        handler = { toolId: tool };
        break;
    }

    toolHandlerCache.set(key, handler);
    return handler;
  };
}
