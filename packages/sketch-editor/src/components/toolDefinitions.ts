/**
 * Shared Tool Definitions
 *
 * Single source of truth for tool metadata used across SketchToolbar,
 * SketchCanvasContextMenu, and SketchToolTopBar.
 *
 * Each tool file exports its own `definition` object. This module
 * assembles them into the canonical lists and lookup helpers.
 * Adding a new tool only requires creating a single tool file with
 * a `definition` export.
 */

import { ACTION_MAP, type SketchActionId } from "./shortcuts/actionRegistry.js";
import type { SketchTool, SelectToolMode } from "./types/index.js";
import type { ToolDefinition, ToolIconComponent } from "./tools/types.js";

export type { ToolDefinition, ToolIconComponent };

// ─── Import definitions from individual tool files ────────────────────────

import { definition as moveDef } from "./tools/MoveTool.js";
import { definition as transformDef } from "./tools/TransformTool.js";
import { definition as selectDef } from "./tools/SelectTool.js";
import { definition as brushDef } from "./tools/BrushTool.js";
import { definition as pencilDef } from "./tools/PencilTool.js";
import { definition as eraserDef } from "./tools/EraserTool.js";
import { definition as fillDef } from "./tools/FillTool.js";
import { definition as colorPickerToolDef } from "./tools/ColorPickerTool.js";
import { definition as blurDef } from "./tools/BlurTool.js";
import { definition as cloneStampDef } from "./tools/CloneStampTool.js";
import { definition as shapeDef } from "./tools/ShapeTool.js";
import { definition as gradientDef } from "./tools/GradientTool.js";
import { definition as cropDef } from "./tools/CropTool.js";
import { definition as adjustDef } from "./tools/AdjustTool.js";
import { definition as segmentDef } from "./tools/SegmentTool.js";

// ─── Definitions ──────────────────────────────────────────────────────────────

export const PAINTING_TOOLS: ToolDefinition[] = [
  moveDef,
  transformDef,
  selectDef,
  brushDef,
  pencilDef,
  eraserDef,
  fillDef,
  colorPickerToolDef,
  blurDef,
  cloneStampDef
];

export const SHAPE_TOOLS: ToolDefinition[] = [
  shapeDef,
  gradientDef,
  cropDef,
  adjustDef,
  segmentDef
];

export const TOOLBAR_TOOL_GROUPS: readonly ToolDefinition[][] = [
  [moveDef, transformDef, selectDef, cropDef],
  [brushDef, pencilDef, eraserDef, fillDef, colorPickerToolDef],
  [blurDef, cloneStampDef, adjustDef, gradientDef],
  [shapeDef, segmentDef]
];

/** Simple mode's rail: select, paint, erase, draw a shape, move. */
export const SIMPLE_TOOLBAR_TOOL_GROUPS: readonly ToolDefinition[][] = [
  [selectDef, brushDef, eraserDef, shapeDef, moveDef]
];

export const ALL_TOOL_DEFINITIONS: ToolDefinition[] = [
  ...PAINTING_TOOLS,
  ...SHAPE_TOOLS
];

// ─── Lookup helpers ───────────────────────────────────────────────────────────

const toolMap = new Map<SketchTool, ToolDefinition>(
  ALL_TOOL_DEFINITIONS.map((d) => [d.tool, d])
);

export function getToolDefinition(tool: SketchTool): ToolDefinition {
  return toolMap.get(tool) ?? PAINTING_TOOLS[0];
}

export function getToolShortcutActionId(
  tool: SketchTool,
  selectMode: SelectToolMode = "rectangle"
): SketchActionId | null {
  if (tool === "select") {
    return selectMode === "magic_wand"
      ? "tool-select-magic-wand"
      : "tool-select-rect";
  }

  if (tool === "segment") {
    return null;
  }

  const candidate = `tool-${tool.replaceAll("_", "-")}`;
  return ACTION_MAP.has(candidate as SketchActionId) ? (candidate as SketchActionId) : null;
}

// Context menu: same sections as SketchToolbar; "adjust" omitted (no quick controls).
export const CONTEXT_MENU_TOOL_GROUPS: readonly ToolDefinition[][] =
  TOOLBAR_TOOL_GROUPS.map((group) => group.filter((d) => d.tool !== "adjust"));

