#!/usr/bin/env node
/**
 * AST codemod for migrating MUI `sx={{ ... }}` attributes and Box/Stack system
 * shorthand props to direct `@nodetool-ai/ui` primitive props (Pass 1) and
 * co-located `@layer nt.editors` CSS stylesheets (Pass 2 & Pass 3 with
 * `--extract-css`).
 *
 * Usage:
 *   node scripts/migrate-sx.mjs --dry-run --report
 *   node scripts/migrate-sx.mjs --write --package packages/sketch-editor
 *   node scripts/migrate-sx.mjs --extract-css --dry-run --report --dir web/src/editor_host
 *   node scripts/migrate-sx.mjs --extract-css --write --file web/src/components/Foo.tsx
 */

import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import ts from "typescript";
import {
  applyTextEdits,
  classifySxExpression,
  collectModuleDependencies,
  fromRoot,
  listDirectorySourceFiles,
  listPackageSourceFiles,
  packagesByLayer,
  parseSourceFile,
  slash
} from "./lib/editor-ast.mjs";

const defaultRepoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const UI_PRIMITIVE_MODULES = new Set([
  "@nodetool-ai/ui",
  "@nodetool-ai/ui/ui_primitives",
  "@nodetool-ai/ui/editor",
  "@nodetool-ai/ui-mui-compat",
  "ui_primitives",
  "editor_ui"
]);

const MUI_BOX_STACK_MODULES = new Set([
  "@mui/material",
  "@mui/material/Box",
  "@mui/material/Stack"
]);

const LAYOUT_PRIMITIVES = new Set(["FlexRow", "FlexColumn", "Stack", "Box"]);
const BOX_STACK_PRIMITIVES = new Set(["Box", "Stack"]);

const ALIGN_VALUES = new Set(["flex-start", "center", "flex-end", "stretch", "baseline"]);
const JUSTIFY_VALUES = new Set([
  "flex-start",
  "center",
  "flex-end",
  "space-between",
  "space-around",
  "space-evenly"
]);
const SPACING_PROP_KEYS = new Set([
  "p", "px", "py", "pt", "pb", "pl", "pr",
  "m", "mx", "my", "mt", "mb", "ml", "mr"
]);
const MUI_SHORTHAND_EXTRACT_PROPS = new Set([
  "p", "px", "py", "pt", "pb", "pl", "pr",
  "m", "mx", "my", "mt", "mb", "ml", "mr",
  "bgcolor", "display", "alignItems", "justifyContent", "gap",
  "width", "height", "minWidth", "maxWidth", "minHeight", "maxHeight",
  "flex", "flexShrink", "flexGrow", "overflow", "borderRadius", "position"
]);
const HTML_INTRINSIC_SIZING_TAGS = new Set(["canvas", "img", "video", "svg", "iframe"]);

const THEME_SPACING_CSS_KEYS = new Set([
  ...SPACING_PROP_KEYS,
  "marginX", "marginY", "paddingX", "paddingY",
  "gap", "rowGap", "columnGap",
  "padding", "paddingTop", "paddingBottom", "paddingLeft", "paddingRight", "paddingInline", "paddingBlock",
  "margin", "marginTop", "marginBottom", "marginLeft", "marginRight", "marginInline", "marginBlock"
]);

const CSS_SPACING_PROPS = new Set([
  "padding", "padding-top", "padding-right", "padding-bottom", "padding-left",
  "padding-inline", "padding-block", "padding-inline-start", "padding-inline-end",
  "padding-block-start", "padding-block-end",
  "margin", "margin-top", "margin-right", "margin-bottom", "margin-left",
  "margin-inline", "margin-block", "margin-inline-start", "margin-inline-end",
  "margin-block-start", "margin-block-end",
  "gap", "row-gap", "column-gap", "grid-gap", "grid-row-gap", "grid-column-gap"
]);

const CSS_RADIUS_PROPS = new Set([
  "border-radius",
  "border-top-left-radius", "border-top-right-radius",
  "border-bottom-left-radius", "border-bottom-right-radius",
  "border-start-start-radius", "border-start-end-radius",
  "border-end-start-radius", "border-end-end-radius"
]);

const BORDER_SHORTHAND_KEYS = new Set([
  "border", "borderTop", "borderRight", "borderBottom", "borderLeft"
]);

/**
 * MUI System sizing properties where numeric values in (0, 1] denote percentages
 * (e.g. `0.5` -> `50%`, `1` -> `100%`), matching `@mui/system/sizing`.
 */
const SIZING_CSS_KEYS = new Set([
  "width",
  "maxWidth",
  "minWidth",
  "height",
  "maxHeight",
  "minHeight",
  "size"
]);

const UNITLESS_CSS_PROPERTIES = new Set([
  "animationIterationCount",
  "aspectRatio",
  "borderImageOutset",
  "borderImageSlice",
  "borderImageWidth",
  "boxFlex",
  "boxFlexGroup",
  "boxOrdinalGroup",
  "columnCount",
  "columns",
  "fillOpacity",
  "flex",
  "flexGrow",
  "flexNegative",
  "flexOrder",
  "flexPositive",
  "flexShrink",
  "floodOpacity",
  "fontWeight",
  "gridArea",
  "gridColumn",
  "gridColumnEnd",
  "gridColumnSpan",
  "gridColumnStart",
  "gridRow",
  "gridRowEnd",
  "gridRowSpan",
  "gridRowStart",
  "lineClamp",
  "lineHeight",
  "opacity",
  "order",
  "orphans",
  "scale",
  "stopOpacity",
  "strokeDashoffset",
  "strokeMiterlimit",
  "strokeOpacity",
  "strokeWidth",
  "tabSize",
  "widows",
  "zIndex",
  "zoom",
  "WebkitLineClamp"
]);

const RUNTIME_GEOMETRY_PROPS = new Set([
  "left", "top", "right", "bottom", "transform",
  "width", "height", "minWidth", "maxWidth", "minHeight", "maxHeight"
]);

const MUI_BREAKPOINT_KEYS = new Set(["xs", "sm", "md", "lg", "xl"]);
const TOKEN_BREAKPOINTS = { sm: 600, md: 900, lg: 1200, xl: 1536 };

const TOKEN_ROOTS = new Set(["SPACING", "GAP", "PADDING", "MARGIN"]);
const DIMENSION_TOKEN_ROOTS = new Set(["SPACING", "CONTROL", "STUDIO_ASSISTANT_WIDTH"]);

const ALL_PADDING_PROPS = [
  "padding", "p", "px", "py", "pt", "pb", "pl", "pr",
  "paddingTop", "paddingBottom", "paddingLeft", "paddingRight", "paddingInline", "paddingBlock"
];
const ALL_MARGIN_PROPS = [
  "margin", "m", "mx", "my", "mt", "mb", "ml", "mr",
  "marginTop", "marginBottom", "marginLeft", "marginRight", "marginInline", "marginBlock"
];

/**
 * Semantic prop conflict map (W0-13): any existing attribute in the conflict
 * set for a target prop prevents mechanical `sx` -> prop conversion because
 * changing cascade order between primitive `sx` and `...props` alters rendered CSS.
 */
const SEMANTIC_CONFLICTS = new Map([
  ["width", new Set(["width", "fullWidth"])],
  ["fullWidth", new Set(["width", "fullWidth"])],
  ["height", new Set(["height", "fullHeight"])],
  ["fullHeight", new Set(["height", "fullHeight"])],
  ["align", new Set(["align", "alignItems"])],
  ["alignItems", new Set(["align", "alignItems"])],
  ["justify", new Set(["justify", "justifyContent"])],
  ["justifyContent", new Set(["justify", "justifyContent"])],
  ["wrap", new Set(["wrap", "flexWrap"])],
  ["flexWrap", new Set(["wrap", "flexWrap"])],
  ["gap", new Set(["gap", "spacing"])],
  ["spacing", new Set(["gap", "spacing", "divider"])],
  ["padding", new Set(ALL_PADDING_PROPS)],
  ["p", new Set(ALL_PADDING_PROPS)],
  ["px", new Set(["padding", "p", "px", "pl", "pr", "paddingLeft", "paddingRight", "paddingInline"])],
  ["py", new Set(["padding", "p", "py", "pt", "pb", "paddingTop", "paddingBottom", "paddingBlock"])],
  ["pt", new Set(["padding", "p", "py", "pt", "paddingTop", "paddingBlock"])],
  ["pb", new Set(["padding", "p", "py", "pb", "paddingBottom", "paddingBlock"])],
  ["pl", new Set(["padding", "p", "px", "pl", "paddingLeft", "paddingInline"])],
  ["pr", new Set(["padding", "p", "px", "pr", "paddingRight", "paddingInline"])],
  ["margin", new Set(ALL_MARGIN_PROPS)],
  ["m", new Set(ALL_MARGIN_PROPS)],
  ["mx", new Set(["margin", "m", "mx", "ml", "mr", "marginLeft", "marginRight", "marginInline"])],
  ["my", new Set(["margin", "m", "my", "mt", "mb", "marginTop", "marginBottom", "marginBlock"])],
  ["mt", new Set(["margin", "m", "my", "mt", "marginTop", "marginBlock"])],
  ["mb", new Set(["margin", "m", "my", "mb", "marginBottom", "marginBlock"])],
  ["ml", new Set(["margin", "m", "mx", "ml", "marginLeft", "marginInline"])],
  ["mr", new Set(["margin", "m", "mx", "mr", "marginRight", "marginInline"])]
]);

const PRIMITIVE_SHORTHAND_PADDING_CONFLICTS = new Set(["px", "py", "pt", "pb", "pl", "pr"]);

/**
 * Fallback set of canonical `--nt-*` custom properties matching
 * `packages/ui/src/tokens.css` (generated from `packages/ui/src/tokenSource.ts`).
 */
const FALLBACK_CANONICAL_NT_VARS = new Set([
  "--nt-space-none", "--nt-space-micro", "--nt-space-xs", "--nt-space-sm",
  "--nt-space-md", "--nt-space-lg", "--nt-space-xl", "--nt-space-xxl", "--nt-space-xxxl",
  "--nt-radius-xs", "--nt-radius-sm", "--nt-radius-md", "--nt-radius-lg",
  "--nt-radius-xl", "--nt-radius-xxl", "--nt-radius-pill", "--nt-radius-circle",
  "--nt-radius-dialog", "--nt-radius-node", "--nt-radius-buttonSmall",
  "--nt-radius-buttonLarge", "--nt-radius-control",
  "--nt-control-height-xs", "--nt-control-height-sm", "--nt-control-height-md",
  "--nt-control-height-lg", "--nt-control-height-xl",
  "--nt-control-pad-x-compact", "--nt-control-pad-x-normal",
  "--nt-icon-size-xs", "--nt-icon-size-sm", "--nt-icon-size-md", "--nt-icon-size-lg",
  "--nt-font-sans", "--nt-font-mono",
  "--nt-font-size-display", "--nt-font-size-title", "--nt-font-size-body",
  "--nt-font-size-label", "--nt-font-size-caption",
  "--nt-font-weight-normal", "--nt-font-weight-medium", "--nt-font-weight-semibold",
  "--nt-motion-fast", "--nt-motion-medium", "--nt-motion-normal",
  "--nt-motion-slow", "--nt-motion-spin", "--nt-motion-pulse",
  "--nt-focus-ring", "--nt-focus-ring-offset",
  "--nt-z-base", "--nt-z-raised", "--nt-z-dropdown", "--nt-z-sticky",
  "--nt-z-overlay", "--nt-z-modal", "--nt-z-tooltip", "--nt-z-toast",
  "--nt-z-canvas-tag-overlay",
  "--nt-shadow-alpha", "--nt-shadow-ambient", "--nt-shadow-sm", "--nt-shadow-md",
  "--nt-shadow-lg", "--nt-shadow-xl", "--nt-shadow-panel-left", "--nt-shadow-panel-right",
  "--nt-color-bg", "--nt-color-surface", "--nt-color-surface-elevated",
  "--nt-color-surface-overlay", "--nt-color-text", "--nt-color-text-secondary",
  "--nt-color-text-disabled", "--nt-color-divider", "--nt-color-primary",
  "--nt-color-primary-contrast", "--nt-color-secondary", "--nt-color-error",
  "--nt-color-warning", "--nt-color-success", "--nt-color-info",
  "--nt-color-action-hover", "--nt-color-action-selected",
  "--nt-color-action-disabled", "--nt-color-action-disabled-bg",
  "--nt-color-scrim-soft", "--nt-color-scrim", "--nt-color-scrim-strong",
  "--nt-color-overlay-subtle", "--nt-color-overlay", "--nt-color-overlay-strong",
  "--nt-color-selection", "--nt-color-selection-rect",
  "--nt-color-scroll-bg", "--nt-color-scroll-thumb", "--nt-color-scroll-hover"
]);

const canonicalNtVarsCache = new Map();

/**
 * Load the exact `--nt-*` custom property set from `packages/ui/src/tokens.css`,
 * falling back to the built-in canonical set for isolated temp workspaces.
 */
export function loadCanonicalNtVars(root = defaultRepoRoot) {
  const key = root || defaultRepoRoot;
  if (canonicalNtVarsCache.has(key)) {
    return canonicalNtVarsCache.get(key);
  }
  const tokensPath = join(key, "packages/ui/src/tokens.css");
  let vars;
  if (existsSync(tokensPath)) {
    const css = readFileSync(tokensPath, "utf8");
    vars = new Set();
    for (const match of css.matchAll(/(--nt-[A-Za-z0-9_-]+)\s*:/g)) {
      vars.add(match[1]);
    }
    if (vars.size === 0) {
      vars = new Set(FALLBACK_CANONICAL_NT_VARS);
    }
  } else {
    vars = new Set(FALLBACK_CANONICAL_NT_VARS);
  }
  canonicalNtVarsCache.set(key, vars);
  return vars;
}

/**
 * Canonical MUI / NodeTool palette paths mapped strictly to real `--nt-*`
 * variables defined in `packages/ui/src/tokenSource.ts` / `tokens.css`.
 */
export const PALETTE_PATH_TO_VAR = new Map([
  ["divider", "var(--nt-color-divider)"],
  ["text.primary", "var(--nt-color-text)"],
  ["text.secondary", "var(--nt-color-text-secondary)"],
  ["text.disabled", "var(--nt-color-text-disabled)"],
  ["background.default", "var(--nt-color-bg)"],
  ["background.paper", "var(--nt-color-surface)"],
  ["Paper.default", "var(--nt-color-surface)"],
  ["Paper.paper", "var(--nt-color-surface)"],
  ["Paper.overlay", "var(--nt-color-surface-overlay)"],
  ["primary.main", "var(--nt-color-primary)"],
  ["primary.contrastText", "var(--nt-color-primary-contrast)"],
  ["secondary.main", "var(--nt-color-secondary)"],
  ["error.main", "var(--nt-color-error)"],
  ["warning.main", "var(--nt-color-warning)"],
  ["info.main", "var(--nt-color-info)"],
  ["success.main", "var(--nt-color-success)"],
  ["action.hover", "var(--nt-color-action-hover)"],
  ["action.selected", "var(--nt-color-action-selected)"],
  ["action.disabled", "var(--nt-color-action-disabled)"],
  ["action.disabledBackground", "var(--nt-color-action-disabled-bg)"],
  ["c_scrim_soft", "var(--nt-color-scrim-soft)"],
  ["c_scrim", "var(--nt-color-scrim)"],
  ["c_scrim_strong", "var(--nt-color-scrim-strong)"],
  ["c_overlay_subtle", "var(--nt-color-overlay-subtle)"],
  ["c_overlay", "var(--nt-color-overlay)"],
  ["c_overlay_strong", "var(--nt-color-overlay-strong)"],
  ["c_selection", "var(--nt-color-selection)"],
  ["c_selection_rect", "var(--nt-color-selection-rect)"],
  ["c_scroll_bg", "var(--nt-color-scroll-bg)"],
  ["c_scroll_thumb", "var(--nt-color-scroll-thumb)"],
  ["c_scroll_hover", "var(--nt-color-scroll-hover)"],
  ["c_gray0", "var(--nt-color-bg)"],
  ["c_editor_bg_color", "var(--nt-color-bg)"],
  ["c_bg_comment", "var(--nt-color-bg)"],
  ["c_tabs_header", "var(--nt-color-surface)"],
  ["c_node_menu", "var(--nt-color-surface-overlay)"],
  ["c_editor_axis_color", "var(--nt-color-surface-overlay)"],
  ["c_hl1", "var(--nt-color-primary)"],
  ["common.white", "white"],
  ["common.black", "black"]
]);

export const SPACING_TOKEN_TO_VAR = new Map([
  ["SPACING.none", "0"],
  ["SPACING.micro", "var(--nt-space-micro)"],
  ["SPACING.xxs", "var(--nt-space-micro)"],
  ["SPACING.xs", "var(--nt-space-xs)"],
  ["SPACING.sm", "var(--nt-space-sm)"],
  ["SPACING.md", "var(--nt-space-md)"],
  ["SPACING.lg", "var(--nt-space-lg)"],
  ["SPACING.ml", "var(--nt-space-lg)"],
  ["SPACING.xl", "var(--nt-space-xl)"],
  ["SPACING.xxl", "var(--nt-space-xxl)"],
  ["SPACING.huge", "var(--nt-space-xxl)"],
  ["SPACING.xxxl", "var(--nt-space-xxxl)"],
  ["SPACING_PX.none", "0"],
  ["SPACING_PX.micro", "var(--nt-space-micro)"],
  ["SPACING_PX.xs", "var(--nt-space-xs)"],
  ["SPACING_PX.sm", "var(--nt-space-sm)"],
  ["SPACING_PX.md", "var(--nt-space-md)"],
  ["SPACING_PX.lg", "var(--nt-space-lg)"],
  ["SPACING_PX.xl", "var(--nt-space-xl)"],
  ["SPACING_PX.xxl", "var(--nt-space-xxl)"],
  ["SPACING_PX.xxxl", "var(--nt-space-xxxl)"],
  ["GAP.none", "0"],
  ["GAP.micro", "var(--nt-space-micro)"],
  ["GAP.tight", "var(--nt-space-xs)"],
  ["GAP.compact", "var(--nt-space-sm)"],
  ["GAP.normal", "var(--nt-space-md)"],
  ["GAP.comfortable", "var(--nt-space-lg)"],
  ["GAP.spacious", "var(--nt-space-xl)"],
  ["PADDING.none", "0"],
  ["PADDING.micro", "var(--nt-space-micro)"],
  ["PADDING.compact", "var(--nt-space-sm)"],
  ["PADDING.normal", "var(--nt-space-md)"],
  ["PADDING.comfortable", "var(--nt-space-lg)"],
  ["PADDING.spacious", "var(--nt-space-xl)"],
  ["PADDING.section", "var(--nt-space-xxl)"],
  ["MARGIN.none", "0"],
  ["MARGIN.micro", "var(--nt-space-micro)"],
  ["MARGIN.tight", "var(--nt-space-xs)"],
  ["MARGIN.compact", "var(--nt-space-sm)"],
  ["MARGIN.normal", "var(--nt-space-md)"],
  ["MARGIN.comfortable", "var(--nt-space-lg)"],
  ["MARGIN.spacious", "var(--nt-space-xl)"],
  ["MARGIN.section", "var(--nt-space-xxl)"]
]);

/** Canonical 4px-grid theme spacing units -> `--nt-space-*` tokens. */
export const SPACING_UNITS_TO_VAR = new Map([
  [0, "0"],
  [0.5, "var(--nt-space-micro)"],
  [1, "var(--nt-space-xs)"],
  [1.5, "var(--nt-space-sm)"],
  [2, "var(--nt-space-md)"],
  [3, "var(--nt-space-lg)"],
  [4, "var(--nt-space-xl)"],
  [6, "var(--nt-space-xxl)"],
  [8, "var(--nt-space-xxxl)"]
]);

const SPACING_PX_TO_VAR = new Map([
  [0, "0"],
  [2, "var(--nt-space-micro)"],
  [4, "var(--nt-space-xs)"],
  [6, "var(--nt-space-sm)"],
  [8, "var(--nt-space-md)"],
  [12, "var(--nt-space-lg)"],
  [16, "var(--nt-space-xl)"],
  [24, "var(--nt-space-xxl)"],
  [32, "var(--nt-space-xxxl)"]
]);

const RADIUS_PX_TO_VAR = new Map([
  [0, "0"],
  [2, "var(--nt-radius-xs)"],
  [4, "var(--nt-radius-sm)"],
  [6, "var(--nt-radius-md)"],
  [8, "var(--nt-radius-lg)"],
  [12, "var(--nt-radius-xl)"],
  [16, "var(--nt-radius-xxl)"],
  [20, "var(--nt-radius-dialog)"],
  [9999, "var(--nt-radius-pill)"]
]);

const FONT_SIZE_PX_TO_VAR = new Map([
  [11, "var(--nt-font-size-caption)"],
  [13, "var(--nt-font-size-label)"],
  [15, "var(--nt-font-size-body)"],
  [18, "var(--nt-font-size-title)"],
  [22, "var(--nt-font-size-display)"]
]);

export const BORDER_RADIUS_TO_VAR = new Map([
  ["BORDER_RADIUS.xs", "var(--nt-radius-xs)"],
  ["BORDER_RADIUS.sm", "var(--nt-radius-sm)"],
  ["BORDER_RADIUS.md", "var(--nt-radius-md)"],
  ["BORDER_RADIUS.lg", "var(--nt-radius-lg)"],
  ["BORDER_RADIUS.xl", "var(--nt-radius-xl)"],
  ["BORDER_RADIUS.xxl", "var(--nt-radius-xxl)"],
  ["BORDER_RADIUS.pill", "var(--nt-radius-pill)"],
  ["BORDER_RADIUS.circle", "var(--nt-radius-circle)"],
  ["BORDER_RADIUS.dialog", "var(--nt-radius-dialog)"],
  ["BORDER_RADIUS.node", "var(--nt-radius-node)"],
  ["BORDER_RADIUS.buttonSmall", "var(--nt-radius-buttonSmall)"],
  ["BORDER_RADIUS.buttonLarge", "var(--nt-radius-buttonLarge)"]
]);

export const CONTROL_TOKEN_TO_VAR = new Map([
  ["CONTROL.height.xs", "var(--nt-control-height-xs)"],
  ["CONTROL.height.sm", "var(--nt-control-height-sm)"],
  ["CONTROL.height.md", "var(--nt-control-height-md)"],
  ["CONTROL.height.lg", "var(--nt-control-height-lg)"],
  ["CONTROL.height.xl", "var(--nt-control-height-xl)"],
  ["CONTROL.paddingX.compact", "var(--nt-control-pad-x-compact)"],
  ["CONTROL.paddingX.normal", "var(--nt-control-pad-x-normal)"],
  ["CONTROL.radius", "var(--nt-radius-control)"]
]);

const NUMERIC_TOKEN_VALUES = new Map([
  ["CONTROL.height.xs", 24],
  ["CONTROL.height.sm", 28],
  ["CONTROL.height.md", 32],
  ["CONTROL.height.lg", 36],
  ["CONTROL.height.xl", 44],
  ["CONTROL.paddingX.compact", 8],
  ["CONTROL.paddingX.normal", 12],
  ["ICON_SIZE.xs", 14],
  ["ICON_SIZE.sm", 16],
  ["ICON_SIZE.md", 18],
  ["ICON_SIZE.lg", 20],
  ["STUDIO_ASSISTANT_WIDTH", 320]
]);

export const ICON_SIZE_TOKEN_TO_VAR = new Map([
  ["ICON_SIZE.xs", "var(--nt-icon-size-xs)"],
  ["ICON_SIZE.sm", "var(--nt-icon-size-sm)"],
  ["ICON_SIZE.md", "var(--nt-icon-size-md)"],
  ["ICON_SIZE.lg", "var(--nt-icon-size-lg)"]
]);

export const FONT_WEIGHT_TOKEN_TO_VAR = new Map([
  ["FONT_WEIGHT.normal", "var(--nt-font-weight-normal)"],
  ["FONT_WEIGHT.medium", "var(--nt-font-weight-medium)"],
  ["FONT_WEIGHT.semibold", "var(--nt-font-weight-semibold)"]
]);

export const FONT_SIZE_TOKEN_TO_VAR = new Map([
  ["FONT_SIZE_SANS.display", "var(--nt-font-size-display)"],
  ["FONT_SIZE_SANS.title", "var(--nt-font-size-title)"],
  ["FONT_SIZE_SANS.body", "var(--nt-font-size-body)"],
  ["FONT_SIZE_SANS.label", "var(--nt-font-size-label)"],
  ["FONT_SIZE_SANS.caption", "var(--nt-font-size-caption)"],
  ["FONT_SIZE_MONO.code", "var(--nt-font-size-label)"],
  ["FONT_SIZE_MONO.strong", "var(--nt-font-size-label)"],
  ["FONT_SIZE_MONO.label", "var(--nt-font-size-label)"],
  ["FONT_SIZE_MONO.caption", "var(--nt-font-size-caption)"]
]);

export const MOTION_TOKEN_TO_CSS = new Map([
  ["MOTION.fast", "var(--nt-motion-fast) ease"],
  ["MOTION.normal", "var(--nt-motion-normal) ease"],
  ["MOTION.slow", "var(--nt-motion-slow) ease"],
  ["MOTION.border", "border-color var(--nt-motion-normal) ease"],
  ["MOTION.opacity", "opacity var(--nt-motion-medium) ease"],
  ["MOTION.transform", "transform var(--nt-motion-fast) ease"],
  ["MOTION.shadow", "box-shadow var(--nt-motion-normal) ease"],
  ["MOTION.background", "background-color var(--nt-motion-medium) ease"],
  ["MOTION.all", "all var(--nt-motion-normal) ease"],
  ["MOTION.spin", "var(--nt-motion-spin) linear"],
  ["MOTION.pulse", "var(--nt-motion-pulse) ease-in-out"],
  ["MOTION.none", "none"]
]);

export const Z_INDEX_TOKEN_TO_VAR = new Map([
  ["Z_INDEX.base", "var(--nt-z-base)"],
  ["Z_INDEX.raised", "var(--nt-z-raised)"],
  ["Z_INDEX.dropdown", "var(--nt-z-dropdown)"],
  ["Z_INDEX.sticky", "var(--nt-z-sticky)"],
  ["Z_INDEX.overlay", "var(--nt-z-overlay)"],
  ["Z_INDEX.modal", "var(--nt-z-modal)"],
  ["Z_INDEX.tooltip", "var(--nt-z-tooltip)"],
  ["Z_INDEX.toast", "var(--nt-z-toast)"],
  ["Z_INDEX.canvasTagOverlay", "var(--nt-z-canvas-tag-overlay)"]
]);

export const TYPOGRAPHY_SPECS = new Map([
  [
    "TYPOGRAPHY.sans.title",
    [
      "font-size: var(--nt-font-size-title);",
      "font-weight: var(--nt-font-weight-semibold);",
      "font-family: var(--nt-font-sans);",
      "line-height: 1.3;"
    ]
  ],
  [
    "TYPOGRAPHY.sans.body",
    [
      "font-size: var(--nt-font-size-body);",
      "font-weight: var(--nt-font-weight-normal);",
      "font-family: var(--nt-font-sans);",
      "line-height: 1.45;"
    ]
  ],
  [
    "TYPOGRAPHY.sans.label",
    [
      "font-size: var(--nt-font-size-label);",
      "font-weight: var(--nt-font-weight-medium);",
      "font-family: var(--nt-font-sans);",
      "line-height: 1.35;"
    ]
  ],
  [
    "TYPOGRAPHY.sans.caption",
    [
      "font-size: var(--nt-font-size-caption);",
      "font-weight: var(--nt-font-weight-normal);",
      "font-family: var(--nt-font-sans);",
      "line-height: 1.4;"
    ]
  ],
  [
    "TYPOGRAPHY.mono.code",
    [
      "font-size: var(--nt-font-size-label);",
      "font-weight: var(--nt-font-weight-normal);",
      "font-family: var(--nt-font-mono);",
      "line-height: 1.5;"
    ]
  ],
  [
    "TYPOGRAPHY.mono.strong",
    [
      "font-size: var(--nt-font-size-label);",
      "font-weight: var(--nt-font-weight-semibold);",
      "font-family: var(--nt-font-mono);",
      "line-height: 1.5;"
    ]
  ],
  [
    "TYPOGRAPHY.mono.label",
    [
      "font-size: var(--nt-font-size-label);",
      "font-weight: var(--nt-font-weight-medium);",
      "font-family: var(--nt-font-mono);",
      "line-height: 1.35;"
    ]
  ],
  [
    "TYPOGRAPHY.mono.caption",
    [
      "font-size: var(--nt-font-size-caption);",
      "font-weight: var(--nt-font-weight-normal);",
      "font-family: var(--nt-font-mono);",
      "line-height: 1.4;"
    ]
  ],
  [
    "EYEBROW",
    [
      "font-size: var(--nt-font-size-caption);",
      "font-weight: var(--nt-font-weight-normal);",
      "font-family: var(--nt-font-sans);",
      "line-height: 1.4;",
      "text-transform: uppercase;",
      "letter-spacing: 0.06em;"
    ]
  ]
]);

export const LEGACY_CSS_VAR_TO_NT = new Map([
  ["--fontSizeGiant", "--nt-font-size-display"],
  ["--fontSizeBig", "--nt-font-size-title"],
  ["--fontSizeNormal", "--nt-font-size-body"],
  ["--fontSizeSmall", "--nt-font-size-label"],
  ["--fontSizeSmaller", "--nt-font-size-caption"],
  ["--fontFamily1", "--nt-font-sans"],
  ["--fontFamily2", "--nt-font-mono"],
  ["--spacing-none", "--nt-space-none"],
  ["--spacing-micro", "--nt-space-micro"],
  ["--spacing-xs", "--nt-space-xs"],
  ["--spacing-sm", "--nt-space-sm"],
  ["--spacing-md", "--nt-space-md"],
  ["--spacing-lg", "--nt-space-lg"],
  ["--spacing-xl", "--nt-space-xl"],
  ["--spacing-xxl", "--nt-space-xxl"],
  ["--spacing-xxxl", "--nt-space-xxxl"],
  ["--rounded-xs", "--nt-radius-xs"],
  ["--rounded-sm", "--nt-radius-sm"],
  ["--rounded-md", "--nt-radius-md"],
  ["--rounded-lg", "--nt-radius-lg"],
  ["--rounded-xl", "--nt-radius-xl"],
  ["--rounded-xxl", "--nt-radius-xxl"],
  ["--rounded-pill", "--nt-radius-pill"],
  ["--rounded-circle", "--nt-radius-circle"],
  ["--rounded-dialog", "--nt-radius-dialog"],
  ["--rounded-node", "--nt-radius-node"],
  ["--rounded-buttonSmall", "--nt-radius-buttonSmall"],
  ["--rounded-buttonLarge", "--nt-radius-buttonLarge"],
  ["--motion-fast", "--nt-motion-fast"],
  ["--motion-medium", "--nt-motion-medium"],
  ["--motion-normal", "--nt-motion-normal"],
  ["--motion-slow", "--nt-motion-slow"],
  ["--motion-spin", "--nt-motion-spin"],
  ["--motion-pulse", "--nt-motion-pulse"],
  ["--shadow-ambient", "--nt-shadow-ambient"],
  ["--shadow-sm", "--nt-shadow-sm"],
  ["--shadow-md", "--nt-shadow-md"],
  ["--shadow-lg", "--nt-shadow-lg"],
  ["--shadow-xl", "--nt-shadow-xl"],
  ["--shadow-panel-left", "--nt-shadow-panel-left"],
  ["--shadow-panel-right", "--nt-shadow-panel-right"],
  ["--palette-divider", "--nt-color-divider"],
  ["--palette-text-primary", "--nt-color-text"],
  ["--palette-text-secondary", "--nt-color-text-secondary"],
  ["--palette-text-disabled", "--nt-color-text-disabled"],
  ["--palette-background-default", "--nt-color-bg"],
  ["--palette-background-paper", "--nt-color-surface"],
  ["--palette-primary-main", "--nt-color-primary"],
  ["--palette-primary-contrastText", "--nt-color-primary-contrast"],
  ["--palette-secondary-main", "--nt-color-secondary"],
  ["--palette-error-main", "--nt-color-error"],
  ["--palette-warning-main", "--nt-color-warning"],
  ["--palette-success-main", "--nt-color-success"],
  ["--palette-info-main", "--nt-color-info"],
  ["--palette-action-hover", "--nt-color-action-hover"],
  ["--palette-action-selected", "--nt-color-action-selected"],
  ["--palette-action-disabled", "--nt-color-action-disabled"],
  ["--palette-action-disabledBackground", "--nt-color-action-disabled-bg"],
  ["--palette-c_scrim_soft", "--nt-color-scrim-soft"],
  ["--palette-c_scrim", "--nt-color-scrim"],
  ["--palette-c_scrim_strong", "--nt-color-scrim-strong"],
  ["--palette-c_overlay_subtle", "--nt-color-overlay-subtle"],
  ["--palette-c_overlay", "--nt-color-overlay"],
  ["--palette-c_overlay_strong", "--nt-color-overlay-strong"],
  ["--palette-c_selection", "--nt-color-selection"],
  ["--palette-c_selection_rect", "--nt-color-selection-rect"],
  ["--palette-c_scroll_bg", "--nt-color-scroll-bg"],
  ["--palette-c_scroll_thumb", "--nt-color-scroll-thumb"],
  ["--palette-c_scroll_hover", "--nt-color-scroll-hover"],
  ["--c_editor_bg_color", "--nt-color-bg"],
  ["--c_scroll_bg", "--nt-color-scroll-bg"],
  ["--c_scroll_thumb", "--nt-color-scroll-thumb"],
  ["--c_scroll_hover", "--nt-color-scroll-hover"],
  ["--c_selection", "--nt-color-selection"]
]);

/** Exact raw hex / rgba matches from `TOKEN_COLORS_DARK` -> `--nt-color-*`. */
export const RAW_COLOR_TO_NT = new Map([
  ["#08090a", "var(--nt-color-bg)"],
  ["#101113", "var(--nt-color-surface)"],
  ["#17181b", "var(--nt-color-surface-overlay)"],
  ["#f7f8f8", "var(--nt-color-text)"],
  ["#8a8f98", "var(--nt-color-text-secondary)"],
  ["#3d68a8", "var(--nt-color-primary)"],
  ["#e879f9", "var(--nt-color-secondary)"],
  ["#ff5555", "var(--nt-color-error)"],
  ["#ffb86c", "var(--nt-color-warning)"],
  ["#50fa7b", "var(--nt-color-success)"],
  ["#22d3ee", "var(--nt-color-info)"],
  ["#8eaca777", "var(--nt-color-selection)"],
  ["#cdcdcd33", "var(--nt-color-selection-rect)"],
  ["#27292e", "var(--nt-color-scroll-thumb)"],
  ["#3a3d44", "var(--nt-color-scroll-hover)"],
  ["rgba(247,248,248,0.38)", "var(--nt-color-text-disabled)"],
  ["rgba(255,255,255,0.08)", "var(--nt-color-divider)"],
  ["rgba(255,255,255,0.02)", "var(--nt-color-action-hover)"],
  ["rgba(255,255,255,0.05)", "var(--nt-color-action-selected)"],
  ["rgba(255,255,255,0.3)", "var(--nt-color-action-disabled)"],
  ["rgba(255,255,255,0.1)", "var(--nt-color-action-disabled-bg)"],
  ["rgba(0,0,0,0.3)", "var(--nt-color-scrim-soft)"],
  ["rgba(0,0,0,0.6)", "var(--nt-color-scrim)"],
  ["rgba(0,0,0,0.85)", "var(--nt-color-scrim-strong)"],
  ["rgba(255,255,255,0.03)", "var(--nt-color-overlay-subtle)"],
  ["rgba(255,255,255,0.06)", "var(--nt-color-overlay)"],
  ["rgba(255,255,255,0.15)", "var(--nt-color-overlay-strong)"]
]);

const THEME_DIRECT_PROP_TO_VAR = new Map([
  ["fontFamily1", "var(--nt-font-sans)"],
  ["fontFamily2", "var(--nt-font-mono)"],
  ["fontSizeGiant", "var(--nt-font-size-display)"],
  ["fontSizeBig", "var(--nt-font-size-title)"],
  ["fontSizeNormal", "var(--nt-font-size-body)"],
  ["fontSizeSmall", "var(--nt-font-size-label)"],
  ["fontSizeSmaller", "var(--nt-font-size-caption)"],
  ["vars.fontSizeGiant", "var(--nt-font-size-display)"],
  ["vars.fontSizeBig", "var(--nt-font-size-title)"],
  ["vars.fontSizeNormal", "var(--nt-font-size-body)"],
  ["vars.fontSizeSmall", "var(--nt-font-size-label)"],
  ["vars.fontSizeSmaller", "var(--nt-font-size-caption)"],
  ["typography.fontFamily", "var(--nt-font-sans)"],
  ["typography.fontWeightRegular", "var(--nt-font-weight-normal)"],
  ["typography.fontWeightMedium", "var(--nt-font-weight-medium)"],
  ["typography.fontWeightBold", "var(--nt-font-weight-semibold)"],
  ["rounded.xs", "var(--nt-radius-xs)"],
  ["rounded.sm", "var(--nt-radius-sm)"],
  ["rounded.md", "var(--nt-radius-md)"],
  ["rounded.lg", "var(--nt-radius-lg)"],
  ["rounded.xl", "var(--nt-radius-xl)"],
  ["rounded.xxl", "var(--nt-radius-xxl)"],
  ["rounded.pill", "var(--nt-radius-pill)"],
  ["rounded.circle", "var(--nt-radius-circle)"],
  ["rounded.dialog", "var(--nt-radius-dialog)"],
  ["rounded.node", "var(--nt-radius-node)"],
  ["rounded.buttonSmall", "var(--nt-radius-buttonSmall)"],
  ["rounded.buttonLarge", "var(--nt-radius-buttonLarge)"],
  ["shape.borderRadius", "var(--nt-radius-sm)"]
]);

const SHADOW_KEY_TO_VAR = new Map([
  ["ambient", "var(--nt-shadow-ambient)"],
  ["sm", "var(--nt-shadow-sm)"],
  ["md", "var(--nt-shadow-md)"],
  ["lg", "var(--nt-shadow-lg)"],
  ["xl", "var(--nt-shadow-xl)"],
  ["panelLeft", "var(--nt-shadow-panel-left)"],
  ["panelRight", "var(--nt-shadow-panel-right)"]
]);

const CLEANABLE_TOKEN_IMPORTS = new Set([
  "SPACING", "SPACING_PX", "GAP", "PADDING", "MARGIN",
  "BORDER_RADIUS", "CONTROL", "ICON_SIZE", "MOTION", "Z_INDEX",
  "FONT_WEIGHT", "FONT_SIZE_SANS", "FONT_SIZE_MONO",
  "TYPOGRAPHY", "EYEBROW", "SHADOW", "getSpacingPx", "reducedMotion", "focusRing",
  "STUDIO_ASSISTANT_WIDTH"
]);

export function unwrapExpr(node) {
  let current = node;
  while (current && (
    ts.isParenthesizedExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isTypeAssertionExpression(current) ||
    ts.isSatisfiesExpression(current)
  )) {
    current = current.expression;
  }
  return current;
}

export function propertyKey(name) {
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) { return name.text; }
  return undefined;
}

function collectBindingNames(nameNode, out) {
  if (!nameNode) { return; }
  if (ts.isIdentifier(nameNode)) {
    out.add(nameNode.text);
  } else if (ts.isObjectBindingPattern(nameNode) || ts.isArrayBindingPattern(nameNode)) {
    for (const el of nameNode.elements) {
      if (ts.isBindingElement(el)) {
        collectBindingNames(el.name, out);
      }
    }
  }
}

function collectHoistedVarsInFunction(node, out) {
  function scan(cur) {
    if (cur !== node && (
      ts.isFunctionDeclaration(cur) ||
      ts.isFunctionExpression(cur) ||
      ts.isArrowFunction(cur) ||
      ts.isMethodDeclaration(cur) ||
      ts.isConstructorDeclaration(cur) ||
      ts.isGetAccessorDeclaration(cur) ||
      ts.isSetAccessorDeclaration(cur)
    )) {
      return;
    }
    if (ts.isVariableDeclarationList(cur) && !(cur.flags & (ts.NodeFlags.Let | ts.NodeFlags.Const))) {
      for (const decl of cur.declarations) {
        collectBindingNames(decl.name, out);
      }
    }
    ts.forEachChild(cur, scan);
  }
  scan(node);
}

function collectBlockDeclaredNames(statements, out) {
  for (const stmt of statements) {
    if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        collectBindingNames(decl.name, out);
      }
    } else if (ts.isFunctionDeclaration(stmt) && stmt.name) {
      out.add(stmt.name.text);
    } else if (ts.isClassDeclaration(stmt) && stmt.name) {
      out.add(stmt.name.text);
    } else if (ts.isEnumDeclaration(stmt)) {
      out.add(stmt.name.text);
    } else if (ts.isModuleDeclaration(stmt) && ts.isIdentifier(stmt.name)) {
      out.add(stmt.name.text);
    }
  }
}

/**
 * Walk every statement of a SourceFile while tracking lexically shadowed
 * value bindings (W0-14) so local parameters/declarations never get mistaken
 * for top-level imported layout primitives or tokens.
 */
export function visitWithLexicalScope(sf, callback) {
  function walk(node, shadowed) {
    let nextShadowed = shadowed;
    const ensureCopy = () => {
      if (nextShadowed === shadowed) { nextShadowed = new Set(shadowed); }
      return nextShadowed;
    };

    if (
      ts.isFunctionDeclaration(node) ||
      ts.isFunctionExpression(node) ||
      ts.isArrowFunction(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isConstructorDeclaration(node) ||
      ts.isGetAccessorDeclaration(node) ||
      ts.isSetAccessorDeclaration(node)
    ) {
      const s = ensureCopy();
      if ((ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node)) && node.name) {
        s.add(node.name.text);
      }
      for (const param of node.parameters) {
        collectBindingNames(param.name, s);
      }
      if (node.body) {
        collectHoistedVarsInFunction(node.body, s);
      }
    } else if (ts.isClassExpression(node) && node.name) {
      ensureCopy().add(node.name.text);
    } else if (ts.isBlock(node) || ts.isModuleBlock(node)) {
      const s = ensureCopy();
      collectBlockDeclaredNames(node.statements, s);
    } else if (ts.isCaseBlock(node)) {
      const s = ensureCopy();
      for (const clause of node.clauses) {
        collectBlockDeclaredNames(clause.statements, s);
      }
    } else if (ts.isForStatement(node) || ts.isForInStatement(node) || ts.isForOfStatement(node)) {
      if (node.initializer && ts.isVariableDeclarationList(node.initializer)) {
        const s = ensureCopy();
        for (const decl of node.initializer.declarations) {
          collectBindingNames(decl.name, s);
        }
      }
    } else if (ts.isCatchClause(node) && node.variableDeclaration) {
      const s = ensureCopy();
      collectBindingNames(node.variableDeclaration.name, s);
    }

    callback(node, nextShadowed);
    ts.forEachChild(node, (child) => walk(child, nextShadowed));
  }

  for (const stmt of sf.statements) {
    walk(stmt, new Set());
  }
}

function isTokenAccess(node, allowedRoots = TOKEN_ROOTS, shadowed = new Set()) {
  const expr = unwrapExpr(node);
  if (!expr || !ts.isPropertyAccessExpression(expr)) { return false; }
  let base = expr.expression;
  while (ts.isPropertyAccessExpression(base)) { base = base.expression; }
  return ts.isIdentifier(base) && allowedRoots.has(base.text) && !shadowed.has(base.text);
}

function isZeroOrSpacingToken(node, shadowed = new Set()) {
  const expr = unwrapExpr(node);
  if (!expr) { return false; }
  if (isTokenAccess(expr, TOKEN_ROOTS, shadowed)) { return true; }
  if (ts.isNumericLiteral(expr) && Number(expr.text) === 0) { return true; }
  return false;
}

function isDimensionLiteral(node, shadowed = new Set()) {
  const expr = unwrapExpr(node);
  if (!expr) { return false; }
  if (ts.isStringLiteralLike(expr)) {
    return /^(?:100%|auto|fit-content|max-content|min-content|0|\d+(?:\.\d+)?(?:px|%|rem|em|vh|vw))$/.test(expr.text);
  }
  if (ts.isNumericLiteral(expr)) { return true; }
  return isTokenAccess(expr, DIMENSION_TOKEN_ROOTS, shadowed);
}

function formatJsxProp(name, exprNode, sf) {
  const expr = unwrapExpr(exprNode);
  if (ts.isStringLiteralLike(expr)) {
    return `${name}="${expr.text}"`;
  }
  return `${name}={${expr.getText(sf)}}`;
}

function mapSingleSxProperty(primitiveKind, key, valueNode, sf, shadowed = new Set(), { extractCss = false } = {}) {
  const expr = unwrapExpr(valueNode);
  if (!expr) { return undefined; }

  if (primitiveKind === "FlexRow" || primitiveKind === "FlexColumn") {
    if (key === "gap" && isZeroOrSpacingToken(expr, shadowed)) {
      return { propName: "gap", attrText: formatJsxProp("gap", expr, sf) };
    }
    if ((key === "p" || key === "padding") && isZeroOrSpacingToken(expr, shadowed)) {
      return { propName: "padding", attrText: formatJsxProp("padding", expr, sf) };
    }
    if (key === "alignItems" && ts.isStringLiteralLike(expr) && ALIGN_VALUES.has(expr.text)) {
      return { propName: "align", attrText: `align="${expr.text}"` };
    }
    if (key === "justifyContent" && ts.isStringLiteralLike(expr) && JUSTIFY_VALUES.has(expr.text)) {
      return { propName: "justify", attrText: `justify="${expr.text}"` };
    }
    if (key === "flexWrap" && ts.isStringLiteralLike(expr)) {
      if (expr.text === "wrap") { return { propName: "wrap", attrText: "wrap" }; }
      if (expr.text === "nowrap") { return { propName: "wrap", attrText: "wrap={false}" }; }
    }
    if (key === "width" && isDimensionLiteral(expr, shadowed)) {
      if (ts.isStringLiteralLike(expr) && expr.text === "100%") {
        return { propName: "fullWidth", attrText: "fullWidth" };
      }
      if (!extractCss) {
        return { propName: "width", attrText: formatJsxProp("width", expr, sf) };
      }
    }
    if (key === "height" && isDimensionLiteral(expr, shadowed)) {
      if (ts.isStringLiteralLike(expr) && expr.text === "100%") {
        return { propName: "fullHeight", attrText: "fullHeight" };
      }
      if (!extractCss) {
        return { propName: "height", attrText: formatJsxProp("height", expr, sf) };
      }
    }
    if (!extractCss && SPACING_PROP_KEYS.has(key) && isZeroOrSpacingToken(expr, shadowed)) {
      return { propName: key, attrText: formatJsxProp(key, expr, sf) };
    }
    return undefined;
  }

  if (primitiveKind === "Stack") {
    if (key === "gap" && isZeroOrSpacingToken(expr, shadowed)) {
      return { propName: "spacing", attrText: formatJsxProp("spacing", expr, sf) };
    }
    if ((key === "p" || key === "padding") && isZeroOrSpacingToken(expr, shadowed)) {
      return { propName: "padding", attrText: formatJsxProp("padding", expr, sf) };
    }
    // W0-13: Stack's internal sx sets `width: fullWidth ? "100%" : undefined`,
    // which overwrites direct `width` props when fullWidth is false. Only
    // convert `width: "100%"` -> `fullWidth`; keep arbitrary width/height in sx.
    if (key === "width" && ts.isStringLiteralLike(expr) && expr.text === "100%") {
      return { propName: "fullWidth", attrText: "fullWidth" };
    }
    if (!extractCss && SPACING_PROP_KEYS.has(key) && isZeroOrSpacingToken(expr, shadowed)) {
      return { propName: key, attrText: formatJsxProp(key, expr, sf) };
    }
    return undefined;
  }

  if (primitiveKind === "Box" && !extractCss) {
    if (key === "gap" && isZeroOrSpacingToken(expr, shadowed)) {
      return { propName: "gap", attrText: formatJsxProp("gap", expr, sf) };
    }
    if (SPACING_PROP_KEYS.has(key) && isZeroOrSpacingToken(expr, shadowed)) {
      return { propName: key, attrText: formatJsxProp(key, expr, sf) };
    }
    if (key === "width" && isDimensionLiteral(expr, shadowed)) {
      return { propName: "width", attrText: formatJsxProp("width", expr, sf) };
    }
    if (key === "height" && isDimensionLiteral(expr, shadowed)) {
      return { propName: "height", attrText: formatJsxProp("height", expr, sf) };
    }
    if (key === "alignItems" && ts.isStringLiteralLike(expr) && ALIGN_VALUES.has(expr.text)) {
      return { propName: "alignItems", attrText: `alignItems="${expr.text}"` };
    }
    if (key === "justifyContent" && ts.isStringLiteralLike(expr) && JUSTIFY_VALUES.has(expr.text)) {
      return { propName: "justifyContent", attrText: `justifyContent="${expr.text}"` };
    }
    return undefined;
  }

  return undefined;
}

function findSemanticConflict(propName, existingAttrNames, seenNewProps, primitiveKind) {
  const conflicts = SEMANTIC_CONFLICTS.get(propName);
  if (conflicts) {
    for (const candidate of conflicts) {
      if (existingAttrNames.has(candidate)) {
        return `${propName} conflicts with existing ${candidate}`;
      }
    }
  } else if (existingAttrNames.has(propName)) {
    return `${propName} conflicts with existing ${propName}`;
  }

  if (seenNewProps.has(propName)) {
    return `duplicate target prop ${propName}`;
  }
  if ((propName === "width" && seenNewProps.has("fullWidth")) ||
      (propName === "fullWidth" && seenNewProps.has("width"))) {
    return `${propName} conflicts with sibling width/fullWidth`;
  }
  if ((propName === "height" && seenNewProps.has("fullHeight")) ||
      (propName === "fullHeight" && seenNewProps.has("height"))) {
    return `${propName} conflicts with sibling height/fullHeight`;
  }
  if (primitiveKind !== "Box") {
    if (propName === "padding") {
      for (const p of PRIMITIVE_SHORTHAND_PADDING_CONFLICTS) {
        if (seenNewProps.has(p)) {
          return `padding conflicts with sibling ${p} on ${primitiveKind}`;
        }
      }
    } else if (PRIMITIVE_SHORTHAND_PADDING_CONFLICTS.has(propName) && seenNewProps.has("padding")) {
      return `${propName} conflicts with sibling padding on ${primitiveKind}`;
    }
  }
  return undefined;
}

export function camelToKebab(name) {
  if (/^ms[A-Z]/.test(name)) {
    return `-${name.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`;
  }
  return name.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
}

export function extractNumericLiteral(expr) {
  const unwrapped = unwrapExpr(expr);
  if (!unwrapped) { return undefined; }
  if (ts.isNumericLiteral(unwrapped)) {
    return Number(unwrapped.text);
  }
  if (
    ts.isPrefixUnaryExpression(unwrapped) &&
    (unwrapped.operator === ts.SyntaxKind.MinusToken || unwrapped.operator === ts.SyntaxKind.PlusToken) &&
    ts.isNumericLiteral(unwrapped.operand)
  ) {
    const val = Number(unwrapped.operand.text);
    return unwrapped.operator === ts.SyntaxKind.MinusToken ? -val : val;
  }
  return undefined;
}

function evaluateStaticNumericExpr(node, sf, shadowed = new Set()) {
  const expr = unwrapExpr(node);
  if (!expr) { return undefined; }
  const direct = extractNumericLiteral(expr);
  if (direct !== undefined) { return direct; }
  if (ts.isIdentifier(expr) && !shadowed.has(expr.text) && NUMERIC_TOKEN_VALUES.has(expr.text)) {
    return NUMERIC_TOKEN_VALUES.get(expr.text);
  }
  if (ts.isPropertyAccessExpression(expr)) {
    const rootIdent = getPropertyChainRoot(expr);
    if (rootIdent && shadowed.has(rootIdent)) { return undefined; }
    const raw = expr.getText(sf);
    if (NUMERIC_TOKEN_VALUES.has(raw)) { return NUMERIC_TOKEN_VALUES.get(raw); }
  }
  if (ts.isBinaryExpression(expr)) {
    const left = evaluateStaticNumericExpr(expr.left, sf, shadowed);
    const right = evaluateStaticNumericExpr(expr.right, sf, shadowed);
    if (left === undefined || right === undefined) { return undefined; }
    if (expr.operatorToken.kind === ts.SyntaxKind.PlusToken) { return left + right; }
    if (expr.operatorToken.kind === ts.SyntaxKind.MinusToken) { return left - right; }
    if (expr.operatorToken.kind === ts.SyntaxKind.AsteriskToken) { return left * right; }
    if (expr.operatorToken.kind === ts.SyntaxKind.SlashToken && right !== 0) { return left / right; }
  }
  return undefined;
}

function getPropertyChainRoot(node) {
  let cur = node;
  while (ts.isPropertyAccessExpression(cur) || ts.isElementAccessExpression(cur)) {
    cur = cur.expression;
  }
  return ts.isIdentifier(cur) ? cur.text : undefined;
}

function formatSpacingUnits(num) {
  if (num === 0) { return "0"; }
  const abs = Math.abs(num);
  if (SPACING_UNITS_TO_VAR.has(abs)) {
    const token = SPACING_UNITS_TO_VAR.get(abs);
    return num < 0 ? `calc(${token} * -1)` : token;
  }
  return `calc(var(--nt-space-xs) * ${num})`;
}

function formatSpacingPx(px) {
  if (px === 0) { return "0"; }
  const abs = Math.abs(px);
  if (SPACING_PX_TO_VAR.has(abs)) {
    const token = SPACING_PX_TO_VAR.get(abs);
    return px < 0 ? `calc(${token} * -1)` : token;
  }
  return `${px}px`;
}

function normalizeCssStringValue(rawText, cssProp, validNtVars) {
  let value = rawText;

  // 1. Normalize legacy CSS custom properties (`--fontSizeSmall`, `--palette-divider`, `--rounded-md`, ...)
  value = value.replace(/\bvar\(\s*(--[A-Za-z0-9_-]+)\s*(?:,\s*([^)]+))?\)/g, (full, varName, fallback) => {
    if (LEGACY_CSS_VAR_TO_NT.has(varName)) {
      const target = LEGACY_CSS_VAR_TO_NT.get(varName);
      if (validNtVars.has(target)) {
        return `var(${target})`;
      }
    }
    if (varName.startsWith("--nt-") && !varName.startsWith("--nt-canvas-")) {
      if (validNtVars.has(varName)) {
        return fallback ? `var(${varName}, ${fallback.trim()})` : `var(${varName})`;
      }
    }
    return full;
  });

  // 2. Reject any remaining non-canonical CSS custom properties (fail closed for lint hygiene)
  for (const match of value.matchAll(/\bvar\(\s*(--[A-Za-z0-9_-]+)/g)) {
    const varName = match[1];
    if (!varName.startsWith("--nt-") || varName.startsWith("--nt-canvas-") || !validNtVars.has(varName)) {
      return { ok: false, reason: `unmapped-css-var:${varName}` };
    }
  }

  // 3. Replace exact raw hex / rgba matches from TOKEN_COLORS_DARK with `--nt-color-*`
  value = value.replace(/#[0-9a-f]{3,8}\b/gi, (hex) => {
    const lower = hex.toLowerCase();
    if (RAW_COLOR_TO_NT.has(lower)) { return RAW_COLOR_TO_NT.get(lower); }
    if (lower === "#fff" || lower === "#ffffff") { return "white"; }
    if (lower === "#000" || lower === "#000000") { return "black"; }
    return hex;
  });

  value = value.replace(/\brgba\(\s*([^)]+)\)/gi, (full, args) => {
    const compact = `rgba(${args.replace(/\s+/g, "")})`;
    if (RAW_COLOR_TO_NT.has(compact)) {
      return RAW_COLOR_TO_NT.get(compact);
    }
    return full;
  });

  // 4. Tokenize canonical px lengths on spacing / border-radius / font-size properties
  if (CSS_SPACING_PROPS.has(cssProp)) {
    value = value.replace(/(^|\s)(-?\d+(?:\.\d+)?)px(?=\s|$)/g, (full, lead, nStr) => {
      const n = Number(nStr);
      const abs = Math.abs(n);
      if (n === 0) { return `${lead}0`; }
      if (SPACING_PX_TO_VAR.has(abs)) {
        const tok = SPACING_PX_TO_VAR.get(abs);
        return `${lead}${n < 0 ? `calc(${tok} * -1)` : tok}`;
      }
      return full;
    });
  } else if (CSS_RADIUS_PROPS.has(cssProp)) {
    if (value.trim() === "50%") {
      value = "var(--nt-radius-circle)";
    } else {
      value = value.replace(/(^|\s)(\d+(?:\.\d+)?)px(?=\s|$)/g, (full, lead, nStr) => {
        const n = Number(nStr);
        if (RADIUS_PX_TO_VAR.has(n)) {
          return `${lead}${RADIUS_PX_TO_VAR.get(n)}`;
        }
        return full;
      });
    }
  } else if (cssProp === "font-size") {
    const pxMatch = /^(\d+(?:\.\d+)?)px$/.exec(value.trim());
    if (pxMatch) {
      const n = Number(pxMatch[1]);
      if (FONT_SIZE_PX_TO_VAR.has(n)) {
        value = FONT_SIZE_PX_TO_VAR.get(n);
      }
    }
  }

  return { ok: true, value };
}

function resolveThemeExpression(expr, sf, themeParamNames, validNtVars) {
  // Handle `theme.spacing(...)` and `theme.typography.pxToRem(...)`
  if (ts.isCallExpression(expr) && ts.isPropertyAccessExpression(expr.expression)) {
    const calleeText = expr.expression.getText(sf);
    const rootIdent = getPropertyChainRoot(expr.expression);
    if (!rootIdent || !themeParamNames.has(rootIdent)) {
      return undefined;
    }
    const suffix = calleeText.slice(rootIdent.length + 1);
    if (suffix === "spacing" && expr.arguments.length > 0 && expr.arguments.length <= 4) {
      const parts = [];
      for (const arg of expr.arguments) {
        const argUnwrapped = unwrapExpr(arg);
        const num = extractNumericLiteral(argUnwrapped);
        if (num !== undefined) {
          parts.push(formatSpacingUnits(num));
          continue;
        }
        if (argUnwrapped && ts.isPropertyAccessExpression(argUnwrapped)) {
          const raw = argUnwrapped.getText(sf);
          if (SPACING_TOKEN_TO_VAR.has(raw)) {
            parts.push(SPACING_TOKEN_TO_VAR.get(raw));
            continue;
          }
        }
        return { ok: false, reason: "dynamic-theme-spacing" };
      }
      return { ok: true, value: parts.join(" ") };
    }
    if (suffix === "typography.pxToRem" && expr.arguments.length === 1) {
      const num = extractNumericLiteral(expr.arguments[0]);
      if (num !== undefined) {
        return { ok: true, value: FONT_SIZE_PX_TO_VAR.get(num) ?? `${num}px` };
      }
      return { ok: false, reason: "dynamic-pxToRem" };
    }
    return { ok: false, reason: `unmapped-theme-call:${suffix}` };
  }

  // Handle `theme.palette.*`, `theme.vars.palette.*`, `theme.fontFamily1`, `theme.fontSizeSmall`, etc.
  if (ts.isPropertyAccessExpression(expr) || ts.isElementAccessExpression(expr)) {
    const rootIdent = getPropertyChainRoot(expr);
    if (!rootIdent || !themeParamNames.has(rootIdent)) {
      return undefined;
    }
    const full = expr.getText(sf).replace(/\?\./g, ".");
    const suffix = full.slice(rootIdent.length + 1);

    if (THEME_DIRECT_PROP_TO_VAR.has(suffix)) {
      const mapped = THEME_DIRECT_PROP_TO_VAR.get(suffix);
      return { ok: true, value: mapped };
    }

    let palettePath;
    if (suffix.startsWith("vars.palette.")) {
      palettePath = suffix.slice("vars.palette.".length);
    } else if (suffix.startsWith("palette.")) {
      palettePath = suffix.slice("palette.".length);
    }
    if (palettePath) {
      if (PALETTE_PATH_TO_VAR.has(palettePath)) {
        const mapped = PALETTE_PATH_TO_VAR.get(palettePath);
        const varMatch = /^var\((--nt-[A-Za-z0-9_-]+)\)$/.exec(mapped);
        if (varMatch && !validNtVars.has(varMatch[1])) {
          return { ok: false, reason: `nonexistent-nt-var:${varMatch[1]}` };
        }
        return { ok: true, value: mapped };
      }
      return { ok: false, reason: `unmapped-theme-palette:${palettePath}` };
    }
    return { ok: false, reason: `unmapped-theme-prop:${suffix}` };
  }

  return undefined;
}

function cssPropForKey(key) {
  switch (key) {
    case "px":
    case "paddingX":
      return "padding-inline";
    case "py":
    case "paddingY":
      return "padding-block";
    case "mx":
    case "marginX":
      return "margin-inline";
    case "my":
    case "marginY":
      return "margin-block";
    case "p":
      return "padding";
    case "pt":
      return "padding-top";
    case "pb":
      return "padding-bottom";
    case "pl":
      return "padding-left";
    case "pr":
      return "padding-right";
    case "m":
      return "margin";
    case "mt":
      return "margin-top";
    case "mb":
      return "margin-bottom";
    case "ml":
      return "margin-left";
    case "mr":
      return "margin-right";
    case "bgcolor":
    case "bgColor":
      return "background-color";
    default:
      return camelToKebab(key);
  }
}

/**
 * Resolve a single AST expression to a hygienic CSS value string.
 * Returns `{ ok: true, value, usedTokens?: string[] }` or `{ ok: false, reason }`.
 */
export function resolveCssValueNode(node, sf, propKey, ctx = {}) {
  const {
    isMuiSx = true,
    themeParamNames = new Set(),
    shadowed = new Set(),
    validNtVars = loadCanonicalNtVars(defaultRepoRoot)
  } = ctx;

  const expr = unwrapExpr(node);
  if (!expr) { return { ok: false, reason: "empty-expression" }; }
  const cssProp = cssPropForKey(propKey);

  // String literal or no-substitution template literal
  if (ts.isStringLiteralLike(expr)) {
    if (isMuiSx && PALETTE_PATH_TO_VAR.has(expr.text)) {
      const mapped = PALETTE_PATH_TO_VAR.get(expr.text);
      return { ok: true, value: mapped };
    }
    return normalizeCssStringValue(expr.text, cssProp, validNtVars);
  }

  // Template expression: e.g. `1px solid ${theme.vars.palette.divider}` or `${MOTION.background}, ${MOTION.border}`
  if (ts.isTemplateExpression(expr)) {
    let combined = expr.head.text;
    const usedTokens = [];
    for (const span of expr.templateSpans) {
      const sub = resolveCssValueNode(span.expression, sf, propKey, {
        ...ctx,
        // Inside template interpolations, numeric literals are raw numbers unless inside spacing calls
        isMuiSx: false
      });
      if (!sub.ok) { return sub; }
      combined += sub.value + span.literal.text;
      if (sub.usedTokens) { usedTokens.push(...sub.usedTokens); }
    }
    const normalized = normalizeCssStringValue(combined, cssProp, validNtVars);
    if (!normalized.ok) { return normalized; }
    return { ok: true, value: normalized.value, usedTokens };
  }

  // Numeric literal (including unary +/-)
  const num = extractNumericLiteral(expr);
  if (num !== undefined) {
    if (propKey === "boxShadow") {
      if (num === 0) { return { ok: true, value: "none" }; }
      if (num === 1) { return { ok: true, value: "var(--nt-shadow-sm)" }; }
      if (num === 2) { return { ok: true, value: "var(--nt-shadow-md)" }; }
      if (num === 3) { return { ok: true, value: "var(--nt-shadow-lg)" }; }
      return { ok: false, reason: "numeric-box-shadow" };
    }
    if (isMuiSx && BORDER_SHORTHAND_KEYS.has(propKey)) {
      if (num === 0) { return { ok: true, value: "0" }; }
      return { ok: true, value: `${num}px solid` };
    }
    if (num === 0) { return { ok: true, value: "0" }; }
    if (isMuiSx && THEME_SPACING_CSS_KEYS.has(propKey)) {
      return { ok: true, value: formatSpacingUnits(num) };
    }
    if (!isMuiSx && CSS_SPACING_PROPS.has(cssProp)) {
      return { ok: true, value: formatSpacingPx(num) };
    }
    if (CSS_RADIUS_PROPS.has(cssProp)) {
      const px = isMuiSx ? num * 4 : num;
      return { ok: true, value: RADIUS_PX_TO_VAR.get(px) ?? `${px}px` };
    }
    if (isMuiSx && SIZING_CSS_KEYS.has(propKey) && num > 0 && num <= 1) {
      return { ok: true, value: `${Number((num * 100).toPrecision(12))}%` };
    }
    if (UNITLESS_CSS_PROPERTIES.has(propKey)) {
      return { ok: true, value: String(num) };
    }
    if (cssProp === "font-size" && FONT_SIZE_PX_TO_VAR.has(num)) {
      return { ok: true, value: FONT_SIZE_PX_TO_VAR.get(num) };
    }
    return { ok: true, value: `${num}px` };
  }

  // Theme expressions (`theme.palette.*`, `theme.vars.palette.*`, `theme.spacing(...)`, `theme.fontFamily1`, ...)
  if (themeParamNames.size > 0) {
    const themeRes = resolveThemeExpression(expr, sf, themeParamNames, validNtVars);
    if (themeRes) {
      return themeRes;
    }
  }

  // Call expressions: `getSpacingPx(...)`
  if (ts.isCallExpression(expr) && ts.isIdentifier(expr.expression) && !shadowed.has(expr.expression.text)) {
    if (expr.expression.text === "getSpacingPx" && expr.arguments.length === 1) {
      const arg = unwrapExpr(expr.arguments[0]);
      const argNum = extractNumericLiteral(arg);
      if (argNum !== undefined) {
        return { ok: true, value: formatSpacingUnits(argNum), usedTokens: ["getSpacingPx"] };
      }
      if (arg && ts.isPropertyAccessExpression(arg)) {
        const root = getPropertyChainRoot(arg);
        if (root && !shadowed.has(root)) {
          const raw = arg.getText(sf);
          if (SPACING_TOKEN_TO_VAR.has(raw)) {
            return { ok: true, value: SPACING_TOKEN_TO_VAR.get(raw), usedTokens: ["getSpacingPx", root] };
          }
        }
      }
      return { ok: false, reason: "dynamic-getSpacingPx" };
    }
    return { ok: false, reason: `call-expression:${expr.expression.text}` };
  }

  // Known identifier constant (e.g. `STUDIO_ASSISTANT_WIDTH`)
  if (ts.isIdentifier(expr)) {
    if (!shadowed.has(expr.text) && NUMERIC_TOKEN_VALUES.has(expr.text)) {
      return { ok: true, value: `${NUMERIC_TOKEN_VALUES.get(expr.text)}px`, usedTokens: [expr.text] };
    }
    return { ok: false, reason: "dynamic-identifier" };
  }

  // Property access expressions (design tokens: SPACING, GAP, PADDING, MARGIN, BORDER_RADIUS, CONTROL, ICON_SIZE, MOTION, Z_INDEX, FONT_WEIGHT, FONT_SIZE_SANS, FONT_SIZE_MONO, SHADOW(theme).*)
  if (ts.isPropertyAccessExpression(expr)) {
    // Handle `SHADOW(theme).md` / `SHADOW().sm`
    const baseCall = unwrapExpr(expr.expression);
    if (baseCall && ts.isCallExpression(baseCall) && ts.isIdentifier(baseCall.expression) &&
        baseCall.expression.text === "SHADOW" && !shadowed.has("SHADOW") &&
        SHADOW_KEY_TO_VAR.has(expr.name.text)) {
      return { ok: true, value: SHADOW_KEY_TO_VAR.get(expr.name.text), usedTokens: ["SHADOW"] };
    }
    const rootIdent = getPropertyChainRoot(expr);
    if (rootIdent && shadowed.has(rootIdent)) {
      return { ok: false, reason: "shadowed-token" };
    }
    const raw = expr.getText(sf);
    if (SPACING_TOKEN_TO_VAR.has(raw)) {
      return { ok: true, value: SPACING_TOKEN_TO_VAR.get(raw), usedTokens: [rootIdent] };
    }
    if (BORDER_RADIUS_TO_VAR.has(raw)) {
      return { ok: true, value: BORDER_RADIUS_TO_VAR.get(raw), usedTokens: [rootIdent] };
    }
    if (CONTROL_TOKEN_TO_VAR.has(raw)) {
      return { ok: true, value: CONTROL_TOKEN_TO_VAR.get(raw), usedTokens: [rootIdent] };
    }
    if (ICON_SIZE_TOKEN_TO_VAR.has(raw)) {
      return { ok: true, value: ICON_SIZE_TOKEN_TO_VAR.get(raw), usedTokens: [rootIdent] };
    }
    if (MOTION_TOKEN_TO_CSS.has(raw)) {
      return { ok: true, value: MOTION_TOKEN_TO_CSS.get(raw), usedTokens: [rootIdent] };
    }
    if (Z_INDEX_TOKEN_TO_VAR.has(raw)) {
      return { ok: true, value: Z_INDEX_TOKEN_TO_VAR.get(raw), usedTokens: [rootIdent] };
    }
    if (FONT_WEIGHT_TOKEN_TO_VAR.has(raw)) {
      return { ok: true, value: FONT_WEIGHT_TOKEN_TO_VAR.get(raw), usedTokens: [rootIdent] };
    }
    if (FONT_SIZE_TOKEN_TO_VAR.has(raw)) {
      return { ok: true, value: FONT_SIZE_TOKEN_TO_VAR.get(raw), usedTokens: [rootIdent] };
    }
    return { ok: false, reason: `unmapped-token:${raw}` };
  }

  // Binary numeric token expressions like `CONTROL.height.lg - 4`
  if (ts.isBinaryExpression(expr)) {
    const val = evaluateStaticNumericExpr(expr, sf, shadowed);
    if (val !== undefined) {
      if (CSS_SPACING_PROPS.has(cssProp)) {
        return { ok: true, value: formatSpacingPx(val) };
      }
      if (UNITLESS_CSS_PROPERTIES.has(propKey)) {
        return { ok: true, value: String(val) };
      }
      return { ok: true, value: `${val}px` };
    }
    return { ok: false, reason: "binary-expression" };
  }

  if (ts.isConditionalExpression(expr)) {
    return { ok: false, reason: "conditional-expression" };
  }

  return { ok: false, reason: "dynamic-expression" };
}

function isResponsiveBreakpointObject(objExpr) {
  if (objExpr.properties.length === 0) { return false; }
  for (const prop of objExpr.properties) {
    if (!ts.isPropertyAssignment(prop)) { return false; }
    const k = propertyKey(prop.name);
    if (!k || !MUI_BREAKPOINT_KEYS.has(k)) { return false; }
  }
  return true;
}

function resolveComputedSelectorKey(nameNode, sf, themeParamNames) {
  if (!ts.isComputedPropertyName(nameNode)) { return undefined; }
  const expr = unwrapExpr(nameNode.expression);
  if (!expr) { return undefined; }
  if (ts.isStringLiteralLike(expr)) { return expr.text; }
  if (themeParamNames.size > 0 && ts.isCallExpression(expr) && ts.isPropertyAccessExpression(expr.expression)) {
    const rootIdent = getPropertyChainRoot(expr.expression);
    if (!rootIdent || !themeParamNames.has(rootIdent)) { return undefined; }
    const suffix = expr.expression.getText(sf).slice(rootIdent.length + 1);
    const arg0 = unwrapExpr(expr.arguments[0]);
    if (arg0 && ts.isStringLiteralLike(arg0) && Object.hasOwn(TOKEN_BREAKPOINTS, arg0.text)) {
      const bp = TOKEN_BREAKPOINTS[arg0.text];
      if (suffix === "breakpoints.down") {
        return `@media (max-width: ${bp - 0.05}px)`;
      }
      if (suffix === "breakpoints.up") {
        return `@media (min-width: ${bp}px)`;
      }
    }
  }
  return undefined;
}

function resolveFocusRingCall(expr, sf, shadowed) {
  if (!ts.isCallExpression(expr) || !ts.isIdentifier(expr.expression)) { return undefined; }
  if (expr.expression.text !== "focusRing" || shadowed.has("focusRing")) { return undefined; }
  if (expr.arguments.length > 2) { return undefined; }
  let offsetVal = "-2px";
  if (expr.arguments.length === 2) {
    const num = extractNumericLiteral(expr.arguments[1]);
    if (num === undefined) { return undefined; }
    offsetVal = num === 2 ? "var(--nt-focus-ring-offset)" : `${num}px`;
  }
  return {
    decls: [
      "outline: var(--nt-focus-ring);",
      `outline-offset: ${offsetVal};`
    ],
    usedTokens: ["focusRing"]
  };
}

function cssPropertyFamily(key) {
  if (/^(?:p|px|py|pt|pb|pl|pr|padding)/.test(key)) { return "padding"; }
  if (/^(?:m|mx|my|mt|mb|ml|mr|margin)/.test(key)) { return "margin"; }
  if (/^border(?:Top|Right|Bottom|Left)?(?:Width|Style|Color)?$/.test(key)) { return "border"; }
  if (/^border.*Radius$/.test(key)) { return "border-radius"; }
  if (/^background|^bgcolor|^bgColor/.test(key)) { return "background"; }
  if (/^flex/.test(key)) { return "flex"; }
  if (/^gap|^rowGap|^columnGap/.test(key)) { return "gap"; }
  if (/^overflow/.test(key)) { return "overflow"; }
  if (/^outline/.test(key)) { return "outline"; }
  if (/^font/.test(key)) { return "font"; }
  if (/^inset|^top$|^right$|^bottom$|^left$/.test(key)) { return "inset"; }
  return camelToKebab(key);
}

function declarationsForKeyValue(key, cssVal) {
  if (key === "size") {
    return [`width: ${cssVal};`, `height: ${cssVal};`];
  }
  return [`${cssPropForKey(key)}: ${cssVal};`];
}

/**
 * Convert an AST ObjectLiteralExpression into a CSS declaration tree, tracking
 * convertible properties vs dynamic/skipped properties for both full and
 * partial extraction.
 */
export function extractObjectToCssTree(objExpr, sf, ctx = {}) {
  const {
    allowPartial = false,
    shadowed = new Set(),
    themeParamNames = new Set()
  } = ctx;

  const baseDecls = [];
  const nestedBlocks = [];
  const dynamicProps = [];
  const skipReasons = new Set();
  const usedTokens = new Set();
  const seenDynamicFamilies = new Set();
  let hasUnexpandedSpread = false;

  for (const prop of objExpr.properties) {
    if (ts.isSpreadAssignment(prop)) {
      const spreadExpr = unwrapExpr(prop.expression);
      if (spreadExpr) {
        // `...EYEBROW`
        if (ts.isIdentifier(spreadExpr) && !shadowed.has(spreadExpr.text) && TYPOGRAPHY_SPECS.has(spreadExpr.text)) {
          if (!hasUnexpandedSpread && !seenDynamicFamilies.has("font")) {
            baseDecls.push(...TYPOGRAPHY_SPECS.get(spreadExpr.text));
            usedTokens.add(spreadExpr.text);
            continue;
          }
        }
        // `...TYPOGRAPHY.sans.label` / `...TYPOGRAPHY.mono.code`
        if (ts.isPropertyAccessExpression(spreadExpr)) {
          const rootIdent = getPropertyChainRoot(spreadExpr);
          const raw = spreadExpr.getText(sf);
          if (rootIdent && !shadowed.has(rootIdent) && TYPOGRAPHY_SPECS.has(raw)) {
            if (!hasUnexpandedSpread && !seenDynamicFamilies.has("font")) {
              baseDecls.push(...TYPOGRAPHY_SPECS.get(raw));
              usedTokens.add(rootIdent);
              continue;
            }
          }
        }
        // `...reducedMotion({ ... })`
        if (ts.isCallExpression(spreadExpr) && ts.isIdentifier(spreadExpr.expression) &&
            spreadExpr.expression.text === "reducedMotion" && !shadowed.has("reducedMotion") &&
            spreadExpr.arguments.length === 1) {
          const arg0 = unwrapExpr(spreadExpr.arguments[0]);
          if (arg0 && ts.isObjectLiteralExpression(arg0)) {
            const sub = extractObjectToCssTree(arg0, sf, { ...ctx, allowPartial: false });
            if (sub.dynamicProps.length === 0 && sub.skipReasons.size === 0) {
              nestedBlocks.push({
                selector: "@media (prefers-reduced-motion: reduce)",
                baseDecls: sub.baseDecls,
                nestedBlocks: sub.nestedBlocks
              });
              usedTokens.add("reducedMotion");
              for (const t of sub.usedTokens) { usedTokens.add(t); }
              continue;
            }
          }
        }
        // `...focusRing(theme, offset?)`
        const focusRes = resolveFocusRingCall(spreadExpr, sf, shadowed);
        if (focusRes && !hasUnexpandedSpread && !seenDynamicFamilies.has("outline")) {
          baseDecls.push(...focusRes.decls);
          for (const t of focusRes.usedTokens) { usedTokens.add(t); }
          continue;
        }
      }
      hasUnexpandedSpread = true;
      skipReasons.add("dynamic-spread");
      dynamicProps.push(prop);
      continue;
    }

    if (!ts.isPropertyAssignment(prop)) {
      skipReasons.add("non-property-assignment");
      dynamicProps.push(prop);
      continue;
    }

    let key = propertyKey(prop.name);
    if (!key && ts.isComputedPropertyName(prop.name)) {
      key = resolveComputedSelectorKey(prop.name, sf, themeParamNames);
      if (!key) {
        skipReasons.add("computed-property-name");
        dynamicProps.push(prop);
        continue;
      }
    }
    if (!key) {
      skipReasons.add("unknown-property-name");
      dynamicProps.push(prop);
      continue;
    }

    if (/\.Mui[A-Za-z0-9_-]*/.test(key)) {
      skipReasons.add("mui-selector");
      dynamicProps.push(prop);
      continue;
    }

    const val = unwrapExpr(prop.initializer);
    if (!val) {
      skipReasons.add("empty-value");
      dynamicProps.push(prop);
      continue;
    }

    // Nested selector / at-rule object OR `focusRing(...)` call value
    if (ts.isObjectLiteralExpression(val)) {
      if (isResponsiveBreakpointObject(val)) {
        skipReasons.add("responsive-breakpoint-object");
        seenDynamicFamilies.add(cssPropertyFamily(key));
        dynamicProps.push(prop);
        continue;
      }
      const sub = extractObjectToCssTree(val, sf, { ...ctx, allowPartial: false });
      if (sub.dynamicProps.length === 0 && sub.skipReasons.size === 0 &&
          (sub.baseDecls.length > 0 || sub.nestedBlocks.length > 0)) {
        if (!hasUnexpandedSpread) {
          nestedBlocks.push({
            selector: key,
            baseDecls: sub.baseDecls,
            nestedBlocks: sub.nestedBlocks
          });
          for (const t of sub.usedTokens) { usedTokens.add(t); }
          continue;
        }
      }
      for (const r of sub.skipReasons) { skipReasons.add(r); }
      if (sub.skipReasons.size === 0) { skipReasons.add("nested-dynamic-rule"); }
      dynamicProps.push(prop);
      continue;
    }

    const nestedFocus = resolveFocusRingCall(val, sf, shadowed);
    if (nestedFocus && (key.startsWith("&") || key.startsWith(":") || key.startsWith("."))) {
      if (!hasUnexpandedSpread) {
        nestedBlocks.push({
          selector: key,
          baseDecls: nestedFocus.decls,
          nestedBlocks: []
        });
        for (const t of nestedFocus.usedTokens) { usedTokens.add(t); }
        continue;
      }
    }

    // Simple CSS declaration
    const family = cssPropertyFamily(key);
    const resolved = resolveCssValueNode(val, sf, key, ctx);
    if (resolved.ok) {
      if (hasUnexpandedSpread || seenDynamicFamilies.has(family)) {
        // An earlier dynamic prop or spread targets the same CSS property family:
        // keep this prop in `sx` so override order is never inverted.
        skipReasons.add("cascade-order-conflict");
        seenDynamicFamilies.add(family);
        dynamicProps.push(prop);
      } else {
        baseDecls.push(...declarationsForKeyValue(key, resolved.value));
        if (resolved.usedTokens) {
          for (const t of resolved.usedTokens) { usedTokens.add(t); }
        }
      }
    } else {
      skipReasons.add(resolved.reason);
      seenDynamicFamilies.add(family);
      dynamicProps.push(prop);
    }
  }

  // If an unexpanded spread exists, bail out of partial extraction completely so
  // property order relative to the spread can never be altered.
  if (hasUnexpandedSpread && allowPartial) {
    return {
      baseDecls: [],
      nestedBlocks: [],
      dynamicProps: [...objExpr.properties],
      skipReasons,
      usedTokens: new Set()
    };
  }

  return { baseDecls, nestedBlocks, dynamicProps, skipReasons, usedTokens };
}

function isCssAtRule(selector) {
  return (
    selector.startsWith("@media") ||
    selector.startsWith("@supports") ||
    selector.startsWith("@container")
  );
}

function splitTopLevelCommas(selectorText) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < selectorText.length; i++) {
    const ch = selectorText[i];
    if (ch === "(" || ch === "[") { depth++; }
    else if (ch === ")" || ch === "]") { depth = Math.max(0, depth - 1); }
    else if (ch === "," && depth === 0) {
      const part = selectorText.slice(start, i).trim();
      if (part) { parts.push(part); }
      start = i + 1;
    }
  }
  const tail = selectorText.slice(start).trim();
  if (tail) { parts.push(tail); }
  return parts;
}

function resolveNestedSelector(parentSelector, childKey) {
  const parents = splitTopLevelCommas(parentSelector);
  const children = splitTopLevelCommas(childKey);
  const out = [];
  for (const p of parents) {
    for (const c of children) {
      if (c.includes("&")) {
        out.push(c.replaceAll("&", p).replace(/\s+/g, " ").trim());
      } else {
        out.push(`${p} ${c}`.replace(/\s+/g, " ").trim());
      }
    }
  }
  return out.join(", ");
}

function isUnconstrainedReducedMotionAtRule(prelude) {
  return /^@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)$/i.test(prelude.trim());
}

function classifyMotionDecl(decl) {
  const colonIdx = decl.indexOf(":");
  if (colonIdx === -1) { return null; }
  const prop = decl.slice(0, colonIdx).trim().toLowerCase();
  const val = decl.slice(colonIdx + 1).replace(/;\s*$/, "").replace(/\s*!important\s*$/i, "").trim().toLowerCase();
  if (!val || val === "none" || val === "initial" || val === "unset" || val === "inherit" || val === "revert") {
    return null;
  }
  if (prop === "transition" || prop === "transition-duration") {
    if (/^none(?:\s|$)/.test(val) || /^0+(?:\.0+)?(?:m?s)?$/.test(val)) { return null; }
    return "transition";
  }
  if (prop === "animation" || prop === "animation-duration" || prop === "animation-name") {
    if (/^none(?:\s|$)/.test(val)) { return null; }
    if (prop !== "animation-name" && /^0+(?:\.0+)?(?:m?s)?$/.test(val)) { return null; }
    return "animation";
  }
  return null;
}

function reducedMotionDisablesDecls(decls) {
  let transition = false;
  let animation = false;
  for (const decl of decls) {
    const colonIdx = decl.indexOf(":");
    if (colonIdx === -1) { continue; }
    const prop = decl.slice(0, colonIdx).trim().toLowerCase();
    const val = decl.slice(colonIdx + 1).replace(/;\s*$/, "").replace(/\s*!important\s*$/i, "").trim().toLowerCase();
    if ((prop === "transition" && (val === "none" || /^0+(?:\.0+)?m?s?$/.test(val))) ||
        (prop === "transition-duration" && /^0+(?:\.0+)?m?s?$/.test(val))) {
      transition = true;
    }
    if ((prop === "animation" && (val === "none" || /^0+(?:\.0+)?m?s?$/.test(val))) ||
        (prop === "animation-duration" && /^0+(?:\.0+)?m?s?$/.test(val)) ||
        (prop === "animation-name" && val === "none")) {
      animation = true;
    }
  }
  return { transition, animation };
}

function collectMotionRequirements(selector, node, inReducedMotion, outActive, outCovered) {
  if (node.baseDecls.length > 0) {
    const selectors = splitTopLevelCommas(selector);
    if (inReducedMotion) {
      const disabled = reducedMotionDisablesDecls(node.baseDecls);
      for (const s of selectors) {
        if (disabled.transition) { outCovered.transition.add(s); }
        if (disabled.animation) { outCovered.animation.add(s); }
      }
    } else {
      for (const d of node.baseDecls) {
        const kind = classifyMotionDecl(d);
        if (kind) {
          for (const s of selectors) {
            outActive[kind].add(s);
          }
        }
      }
    }
  }
  for (const child of node.nestedBlocks) {
    if (isCssAtRule(child.selector)) {
      const nextReduced = inReducedMotion || isUnconstrainedReducedMotionAtRule(child.selector);
      collectMotionRequirements(selector, child, nextReduced, outActive, outCovered);
    } else {
      const nextSelector = resolveNestedSelector(selector, child.selector);
      collectMotionRequirements(nextSelector, child, inReducedMotion, outActive, outCovered);
    }
  }
}

function emitCssBlockLines(selector, node, indent) {
  const lines = [];
  if (node.baseDecls.length > 0) {
    lines.push(`${indent}${selector} {`);
    for (const d of node.baseDecls) {
      lines.push(`${indent}  ${d}`);
    }
    lines.push(`${indent}}`);
  }
  for (const child of node.nestedBlocks) {
    if (isCssAtRule(child.selector)) {
      const inner = emitCssBlockLines(selector, child, `${indent}  `);
      if (inner.length > 0) {
        lines.push(`${indent}${child.selector} {`);
        lines.push(...inner);
        lines.push(`${indent}}`);
      }
    } else {
      const nextSelector = resolveNestedSelector(selector, child.selector);
      lines.push(...emitCssBlockLines(nextSelector, child, indent));
    }
  }
  return lines;
}

/**
 * Emit one or more `{ className, tree }` rules wrapped in `@layer nt.editors`
 * with automatic `@media (prefers-reduced-motion: reduce)` pairing for any
 * active `transition` or `animation` declarations.
 */
export function emitLayeredCssRules(rules, { layer = "nt.editors" } = {}) {
  const bodyLines = [];
  const activeMotion = { transition: new Set(), animation: new Set() };
  const coveredMotion = { transition: new Set(), animation: new Set() };

  for (let i = 0; i < rules.length; i++) {
    const { className, tree } = rules[i];
    const selector = className.startsWith(".") ? className : `.${className}`;
    const lines = emitCssBlockLines(selector, tree, "  ");
    if (lines.length === 0) { continue; }
    if (bodyLines.length > 0) { bodyLines.push(""); }
    bodyLines.push(...lines);
    collectMotionRequirements(selector, tree, false, activeMotion, coveredMotion);
  }

  if (bodyLines.length === 0) { return ""; }

  // Emit automatic reduced-motion overrides for any uncovered motion selectors
  const uncoveredBySelector = new Map();
  for (const sel of activeMotion.transition) {
    if (!coveredMotion.transition.has(sel)) {
      if (!uncoveredBySelector.has(sel)) { uncoveredBySelector.set(sel, new Set()); }
      uncoveredBySelector.get(sel).add("transition: none;");
    }
  }
  for (const sel of activeMotion.animation) {
    if (!coveredMotion.animation.has(sel)) {
      if (!uncoveredBySelector.has(sel)) { uncoveredBySelector.set(sel, new Set()); }
      uncoveredBySelector.get(sel).add("animation: none;");
    }
  }

  if (uncoveredBySelector.size > 0) {
    bodyLines.push("");
    bodyLines.push("  @media (prefers-reduced-motion: reduce) {");
    for (const [sel, decls] of uncoveredBySelector) {
      bodyLines.push(`    ${sel} {`);
      for (const d of decls) {
        bodyLines.push(`      ${d}`);
      }
      bodyLines.push("    }");
    }
    bodyLines.push("  }");
  }

  return [`@layer ${layer} {`, ...bodyLines, "}"].join("\n");
}

function buildCandidateCssRule(pkgSlug, classSuffix, objExpr, sf, validNtVars) {
  const className = `nt-${pkgSlug}-${classSuffix}`;
  const tree = extractObjectToCssTree(objExpr, sf, {
    isMuiSx: true,
    allowPartial: false,
    validNtVars
  });
  return emitLayeredCssRules([{ className, tree }]);
}

export function packageSlugForPath(relPath) {
  const normalized = slash(relPath);
  if (/^web\//.test(normalized)) { return "web"; }
  const match = /^packages\/([^/]+?)(?:-editor)?\//.exec(normalized);
  if (match) { return match[1].replace(/[^a-z0-9-]/gi, "-").toLowerCase(); }
  return "editor";
}

export function buildFileSlug(relPath) {
  const normalized = slash(relPath);
  const rawStem = basename(normalized).replace(/\.[^.]+$/, "");
  return rawStem
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/[^a-z0-9]+/gi, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase() || "file";
}

export function buildDeterministicClassName(relPath, ruleSlug) {
  const normalized = slash(relPath);
  const pkgSlug = packageSlugForPath(normalized);
  const fileSlug = buildFileSlug(normalized);
  const hash = createHash("sha256").update(normalized).digest("hex").slice(0, 6);
  const safeRule = String(ruleSlug)
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/[^a-z0-9]+/gi, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase() || "rule";
  return `nt-${pkgSlug}-${fileSlug}-${hash}-${safeRule}`;
}

function buildDeterministicClassSuffix(relPath, occurrenceIndex) {
  const normalized = slash(relPath);
  const fileSlug = buildFileSlug(normalized);
  const hash = createHash("sha256").update(normalized).digest("hex").slice(0, 6);
  return `${fileSlug}-${hash}-sx-${occurrenceIndex}`;
}

/**
 * Create a format-preserving edit that adds or merges one or more class name
 * expressions onto a JSX opening/self-closing element.
 *
 * `classParts` is an array of `{ kind: "static", value: string } | { kind: "expr", code: string }`.
 */
export function buildClassNameMergeEdit(node, classAttr, classParts, sf) {
  const allStatic = classParts.every((p) => p.kind === "static");
  const staticCombined = allStatic ? classParts.map((p) => p.value).join(" ") : "";

  if (!classAttr) {
    const attrText = allStatic
      ? `className="${staticCombined}"`
      : `className={[${classParts.map((p) => (p.kind === "static" ? JSON.stringify(p.value) : p.code)).join(", ")}].filter(Boolean).join(" ")}`;
    return { kind: "insert", attrText };
  }

  const init = classAttr.initializer;
  // `className="foo bar"`
  if (init && ts.isStringLiteral(init)) {
    const existing = init.text.trim();
    if (allStatic) {
      const merged = existing ? `${existing} ${staticCombined}` : staticCombined;
      return {
        kind: "replace",
        start: classAttr.getStart(sf),
        end: classAttr.getEnd(),
        replacement: `className="${merged}"`
      };
    }
    const items = [
      ...(existing ? [JSON.stringify(existing)] : []),
      ...classParts.map((p) => (p.kind === "static" ? JSON.stringify(p.value) : p.code))
    ];
    return {
      kind: "replace",
      start: classAttr.getStart(sf),
      end: classAttr.getEnd(),
      replacement: `className={[${items.join(", ")}].filter(Boolean).join(" ")}`
    };
  }

  // `className={...}`
  if (init && ts.isJsxExpression(init) && init.expression) {
    const expr = unwrapExpr(init.expression);
    if (expr && ts.isStringLiteralLike(expr) && allStatic) {
      const existing = expr.text.trim();
      const merged = existing ? `${existing} ${staticCombined}` : staticCombined;
      return {
        kind: "replace",
        start: classAttr.getStart(sf),
        end: classAttr.getEnd(),
        replacement: `className="${merged}"`
      };
    }
    // Template expression: ``className={`foo ${x}`}``
    if (expr && ts.isTemplateExpression(expr) && allStatic) {
      const raw = expr.getText(sf);
      if (raw.startsWith("`") && raw.endsWith("`")) {
        const inner = raw.slice(1, -1);
        const sep = inner.length > 0 && !/\s$/.test(inner) ? " " : "";
        return {
          kind: "replace",
          start: init.expression.getStart(sf),
          end: init.expression.getEnd(),
          replacement: `\`${inner}${sep}${staticCombined}\``
        };
      }
    }
    // `clsx(...)`, `cn(...)`, `classNames(...)`, `joinClassNames(...)`
    if (expr && ts.isCallExpression(expr) && ts.isIdentifier(expr.expression) &&
        /^(?:clsx|cn|classNames|classnames|joinClassNames)$/.test(expr.expression.text)) {
      const existingArgs = expr.arguments.map((a) => a.getText(sf));
      const newArgs = classParts.map((p) => (p.kind === "static" ? JSON.stringify(p.value) : p.code));
      return {
        kind: "replace",
        start: init.expression.getStart(sf),
        end: init.expression.getEnd(),
        replacement: `${expr.expression.text}(${[...existingArgs, ...newArgs].join(", ")})`
      };
    }
    // `[a, b].filter(Boolean).join(" ")`
    if (expr && ts.isCallExpression(expr) &&
        ts.isPropertyAccessExpression(expr.expression) &&
        expr.expression.name.text === "join" &&
        ts.isCallExpression(expr.expression.expression) &&
        ts.isPropertyAccessExpression(expr.expression.expression.expression) &&
        expr.expression.expression.expression.name.text === "filter" &&
        ts.isArrayLiteralExpression(expr.expression.expression.expression.expression)) {
      const arr = expr.expression.expression.expression.expression;
      const existingEls = arr.elements.map((e) => e.getText(sf));
      const newEls = classParts.map((p) => (p.kind === "static" ? JSON.stringify(p.value) : p.code));
      return {
        kind: "replace",
        start: arr.getStart(sf),
        end: arr.getEnd(),
        replacement: `[${[...existingEls, ...newEls].join(", ")}]`
      };
    }
    // Arbitrary expression: `className={props.className}` -> `className={[props.className, "nt-..."].filter(Boolean).join(" ")}`
    const exprText = init.expression.getText(sf);
    const items = [
      exprText,
      ...classParts.map((p) => (p.kind === "static" ? JSON.stringify(p.value) : p.code))
    ];
    return {
      kind: "replace",
      start: init.expression.getStart(sf),
      end: init.expression.getEnd(),
      replacement: `[${items.join(", ")}].filter(Boolean).join(" ")`
    };
  }

  return undefined;
}

/**
 * Compute an edit to insert `import "./<cssBasename>";` if not already present.
 */
export function buildCssImportEdit(sf, text, cssBasename) {
  const targetSpecifier = `./${cssBasename}`;
  let lastImportEnd = -1;
  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt)) {
      if (ts.isStringLiteralLike(stmt.moduleSpecifier) && stmt.moduleSpecifier.text === targetSpecifier) {
        return undefined;
      }
      lastImportEnd = stmt.getEnd();
    }
  }
  if (lastImportEnd !== -1) {
    return {
      start: lastImportEnd,
      end: lastImportEnd,
      replacement: `\nimport "${targetSpecifier}";`
    };
  }
  // No imports exist; insert before first statement (preserving leading file comments)
  const insertPos = sf.statements.length > 0 ? sf.statements[0].getStart(sf) : 0;
  return {
    start: insertPos,
    end: insertPos,
    replacement: `import "${targetSpecifier}";\n`
  };
}

/**
 * Merge newly emitted `@layer nt.editors` CSS rules with an existing co-located
 * `.css` file, skipping any rules whose primary class name already exists.
 */
export function mergeCssFileContent(existingCss, rules, { layer = "nt.editors" } = {}) {
  const existing = existingCss ?? "";
  const freshRules = rules.filter((r) => {
    const cls = r.className.startsWith(".") ? r.className : `.${r.className}`;
    const escaped = cls.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return !new RegExp(`${escaped}(?![A-Za-z0-9_-])`).test(existing);
  });
  if (freshRules.length === 0) {
    return { cssText: existing, addedRules: 0 };
  }
  const block = emitLayeredCssRules(freshRules, { layer });
  if (!block) {
    return { cssText: existing, addedRules: 0 };
  }
  const trimmed = existing.trimEnd();
  const next = trimmed ? `${trimmed}\n\n${block}\n` : `${block}\n`;
  return { cssText: next, addedRules: freshRules.length };
}

/**
 * Remove unused named imports (and whole import declarations when emptied) for
 * a specific candidate identifier set. Operates on a freshly parsed AST.
 */
export function removeUnusedImports(sf, text, candidateNames) {
  if (!candidateNames || candidateNames.size === 0) { return text; }

  // Collect all identifier occurrences outside import declarations
  const usedIdents = new Set();
  function visit(node) {
    if (ts.isImportDeclaration(node)) { return; }
    if (ts.isIdentifier(node)) {
      const p = node.parent;
      const isNonRefPropName =
        (ts.isPropertyAccessExpression(p) && p.name === node) ||
        (ts.isPropertyAssignment(p) && p.name === node) ||
        (ts.isMethodDeclaration(p) && p.name === node) ||
        (ts.isPropertySignature(p) && p.name === node) ||
        (ts.isJsxAttribute(p) && p.name === node);
      if (!isNonRefPropName) {
        usedIdents.add(node.text);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sf);

  const edits = [];
  for (const stmt of sf.statements) {
    if (!ts.isImportDeclaration(stmt) || !stmt.importClause) { continue; }
    const clause = stmt.importClause;
    const named = clause.namedBindings;

    let defaultRemoved = false;
    if (clause.name && candidateNames.has(clause.name.text) && !usedIdents.has(clause.name.text)) {
      defaultRemoved = true;
    }

    if (named && ts.isNamedImports(named)) {
      const kept = [];
      let removedAny = false;
      for (const el of named.elements) {
        const localName = el.name.text;
        if (candidateNames.has(localName) && !usedIdents.has(localName)) {
          removedAny = true;
        } else {
          kept.push(el);
        }
      }

      if (!removedAny && !defaultRemoved) { continue; }

      const keepDefault = clause.name && !defaultRemoved;
      if (!keepDefault && kept.length === 0) {
        // Delete entire import statement + trailing newline
        let start = stmt.getStart(sf);
        let end = stmt.getEnd();
        if (text[end] === "\r" && text[end + 1] === "\n") { end += 2; }
        else if (text[end] === "\n") { end += 1; }
        else if (start > 0 && text[start - 1] === "\n") { start -= 1; }
        edits.push({ start, end, replacement: "" });
      } else {
        const typePrefix = clause.isTypeOnly ? "type " : "";
        const specText = stmt.moduleSpecifier.getText(sf);
        const keptSpecifiers = kept.map((el) => el.getText(sf)).join(", ");
        let newClause;
        if (keepDefault && kept.length > 0) {
          newClause = `${typePrefix}${clause.name.text}, { ${keptSpecifiers} }`;
        } else if (keepDefault) {
          newClause = `${typePrefix}${clause.name.text}`;
        } else {
          newClause = `${typePrefix}{ ${keptSpecifiers} }`;
        }
        const semi = text[stmt.getEnd() - 1] === ";" ? ";" : "";
        edits.push({
          start: stmt.getStart(sf),
          end: stmt.getEnd(),
          replacement: `import ${newClause} from ${specText}${semi}`
        });
      }
    } else if (defaultRemoved && !named) {
      const start = stmt.getStart(sf);
      let end = stmt.getEnd();
      if (text[end] === "\r" && text[end + 1] === "\n") { end += 2; }
      else if (text[end] === "\n") { end += 1; }
      edits.push({ start, end, replacement: "" });
    }
  }

  return edits.length > 0 ? applyTextEdits(text, edits) : text;
}

function detectStaticSxReasons(objExpr) {
  const reasons = new Set();
  const scan = (obj) => {
    for (const prop of obj.properties) {
      if (!ts.isPropertyAssignment(prop)) { continue; }
      const key = propertyKey(prop.name);
      if (key && (key.startsWith("&") || key.startsWith("@media") || key.startsWith("@supports") || key.startsWith("@container") || key.includes(":"))) {
        reasons.add("pseudo-or-media-selector");
      }
      if (key && /\.Mui[A-Za-z0-9_-]*/.test(key)) {
        reasons.add("mui-selector");
      }
      const val = unwrapExpr(prop.initializer);
      if (val && ts.isStringLiteralLike(val) && PALETTE_PATH_TO_VAR.has(val.text)) {
        reasons.add("palette-path");
      } else if (val && ts.isObjectLiteralExpression(val)) {
        scan(val);
      }
    }
  };
  scan(objExpr);
  return [...reasons];
}

function isUiPrimitiveSpecifier(specifier) {
  return (
    UI_PRIMITIVE_MODULES.has(specifier) ||
    specifier.endsWith("/ui_primitives") ||
    specifier.endsWith("/ui_primitives/index") ||
    specifier.endsWith("/editor_ui") ||
    specifier.endsWith("/editor_ui/index")
  );
}

function collectImportedLayoutPrimitives(sf) {
  const map = new Map();
  const muiBoxStack = new Map();
  for (const dep of collectModuleDependencies(sf, { includeMocks: false })) {
    if (dep.kind !== "import") { continue; }
    if (isUiPrimitiveSpecifier(dep.specifier)) {
      for (const b of dep.bindings) {
        if (b.kind === "named" && !b.isTypeOnly && LAYOUT_PRIMITIVES.has(b.imported)) {
          map.set(b.local, b.imported);
        }
      }
    } else if (MUI_BOX_STACK_MODULES.has(dep.specifier)) {
      for (const b of dep.bindings) {
        if (b.isTypeOnly) { continue; }
        if (b.kind === "named" && BOX_STACK_PRIMITIVES.has(b.imported)) {
          muiBoxStack.set(b.local, b.imported);
        } else if (b.kind === "default") {
          if (dep.specifier === "@mui/material/Box") { muiBoxStack.set(b.local, "Box"); }
          if (dep.specifier === "@mui/material/Stack") { muiBoxStack.set(b.local, "Stack"); }
        }
      }
    }
  }
  return { layoutImports: map, muiBoxStackImports: muiBoxStack };
}

function fingerprintStaticObject(objExpr, sf) {
  const parts = [];
  for (const prop of objExpr.properties) {
    if (!ts.isPropertyAssignment(prop)) { return undefined; }
    const key = propertyKey(prop.name);
    if (!key) { return undefined; }
    parts.push(`${key}:${prop.initializer.getText(sf).replace(/\s+/g, " ")}`);
  }
  return parts.sort().join(";");
}

function cssTreeSignature(tree) {
  return JSON.stringify(tree);
}

function unwrapThemeCallbackObject(expr) {
  if (!expr) { return undefined; }
  if (ts.isArrowFunction(expr) && expr.parameters.length === 1) {
    const param = expr.parameters[0];
    if (!ts.isIdentifier(param.name)) { return undefined; }
    const themeParam = param.name.text;
    let body = expr.body;
    if (ts.isBlock(body)) {
      if (body.statements.length !== 1 || !ts.isReturnStatement(body.statements[0]) || !body.statements[0].expression) {
        return undefined;
      }
      body = body.statements[0].expression;
    }
    const obj = unwrapExpr(body);
    if (obj && ts.isObjectLiteralExpression(obj)) {
      return { objExpr: obj, themeParam };
    }
  }
  return undefined;
}

function isSafeGeometryPropForStyle(prop) {
  if (!ts.isPropertyAssignment(prop)) { return false; }
  const key = propertyKey(prop.name);
  if (!key || !RUNTIME_GEOMETRY_PROPS.has(key)) { return false; }
  const val = unwrapExpr(prop.initializer);
  if (!val) { return false; }
  // `left`/`top`/`right`/`bottom`/`transform` don't have MUI fractional-% ambiguity.
  if (key === "left" || key === "top" || key === "right" || key === "bottom" || key === "transform") {
    return true;
  }
  // For sizing keys (`width`, `height`, etc.), template literals (e.g. `${w}px`)
  // or string expressions are unambiguous CSS values; bare dynamic identifiers
  // might be MUI fractional numbers so only promote explicit strings/templates.
  return ts.isTemplateExpression(val) || ts.isStringLiteralLike(val);
}

function removeAttrSpan(attr, text, sf) {
  let start = attr.getStart(sf);
  const end = attr.getEnd();
  // Consume one leading space (or whitespace on the same line) so we don't leave double spaces
  if (start > 0 && text[start - 1] === " ") {
    start -= 1;
  }
  return { start, end };
}

/**
 * Transform `sx` attributes (and optionally extract CSS + MUI shorthand props
 * in `--extract-css` mode) in a single source string.
 */
export function transformSxSource(
  filePath,
  text,
  {
    relPath = filePath,
    extractCss = false,
    partial = true,
    promoteStyle = false,
    existingCss = "",
    root = defaultRepoRoot
  } = {}
) {
  const sf = parseSourceFile(filePath, text);
  const { layoutImports, muiBoxStackImports } = collectImportedLayoutPrimitives(sf);
  const pkgSlug = packageSlugForPath(relPath);
  const validNtVars = loadCanonicalNtVars(root);

  const edits = [];
  const converted = [];
  const extracted = [];
  const partiallyExtracted = [];
  const extractedShorthands = [];
  const reported = [];
  const extractedCssRules = [];
  const cssRulesBySignature = new Map();
  const touchedTokens = new Set();
  let candidateCounter = 0;
  let extractedRuleCounter = 0;

  visitWithLexicalScope(sf, (node, shadowed) => {
    if (!(ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node))) { return; }
    const isSimpleIdentTag = ts.isIdentifier(node.tagName);
    const tagName = isSimpleIdentTag ? node.tagName.text : node.tagName.getText(sf);
    const primitiveKind =
      isSimpleIdentTag && !shadowed.has(tagName) ? layoutImports.get(tagName) : undefined;
    const boxStackKind =
      isSimpleIdentTag && !shadowed.has(tagName)
        ? (BOX_STACK_PRIMITIVES.has(primitiveKind) ? primitiveKind : muiBoxStackImports.get(tagName))
        : undefined;

    const existingAttrNames = new Set();
    let hasJsxSpread = false;
    let sxAttr;
    let classAttr;
    let styleAttr;
    let componentPropText;
    const shorthandAttrs = [];

    for (const attr of node.attributes.properties) {
      if (ts.isJsxSpreadAttribute(attr)) {
        hasJsxSpread = true;
        continue;
      }
      if (!ts.isJsxAttribute(attr)) { continue; }
      const name = attr.name.getText(sf);
      existingAttrNames.add(name);
      if (name === "sx") { sxAttr = attr; }
      else if (name === "className") { classAttr = attr; }
      else if (name === "style") { styleAttr = attr; }
      else if (name === "component" && attr.initializer && ts.isStringLiteral(attr.initializer)) {
        componentPropText = attr.initializer.text;
      } else if (extractCss && boxStackKind && MUI_SHORTHAND_EXTRACT_PROPS.has(name)) {
        shorthandAttrs.push({ name, attr });
      }
    }

    if (!sxAttr && shorthandAttrs.length === 0) { return; }

    // --- Pass 1: Pure layout/spacing `sx` -> direct primitive props ---
    if (sxAttr && shorthandAttrs.length === 0) {
      const { line } = sf.getLineAndCharacterOfPosition(sxAttr.getStart(sf));
      const initExpr = sxAttr.initializer && ts.isJsxExpression(sxAttr.initializer)
        ? unwrapExpr(sxAttr.initializer.expression)
        : undefined;
      const classified = classifySxExpression(initExpr);

      if (classified.kind === "static" && initExpr && ts.isObjectLiteralExpression(initExpr)) {
        const staticReasons = detectStaticSxReasons(initExpr);
        let canConvertAll = Boolean(primitiveKind) && initExpr.properties.length > 0 && staticReasons.length === 0;
        const mappedProps = [];
        const conflictReasons = [];

        if (canConvertAll && hasJsxSpread) {
          conflictReasons.push("element has JSX spread attribute; manual review required");
          canConvertAll = false;
        }

        if (canConvertAll) {
          const seenNewProps = new Set();
          for (const prop of initExpr.properties) {
            if (!ts.isPropertyAssignment(prop)) {
              canConvertAll = false;
              break;
            }
            const key = propertyKey(prop.name);
            if (!key) {
              canConvertAll = false;
              break;
            }
            const mapped = mapSingleSxProperty(primitiveKind, key, prop.initializer, sf, shadowed, { extractCss });
            if (!mapped) {
              canConvertAll = false;
              break;
            }
            const conflict = findSemanticConflict(mapped.propName, existingAttrNames, seenNewProps, primitiveKind);
            if (conflict) {
              conflictReasons.push(conflict);
              canConvertAll = false;
              break;
            }
            seenNewProps.add(mapped.propName);
            mappedProps.push(mapped);
          }
        }

        if (canConvertAll && mappedProps.length > 0) {
          const replacement = mappedProps.map((m) => m.attrText).join(" ");
          edits.push({
            start: sxAttr.getStart(sf),
            end: sxAttr.getEnd(),
            replacement
          });
          converted.push({
            file: relPath,
            line: line + 1,
            component: tagName,
            primitive: primitiveKind,
            props: mappedProps.map((m) => m.propName)
          });
          return;
        }

        // If NOT in `--extract-css` mode, record candidate report and return
        if (!extractCss) {
          candidateCounter++;
          const category = conflictReasons.length > 0
            ? "prop-conflict"
            : staticReasons.includes("mui-selector")
              ? "mui-selector"
              : staticReasons.includes("pseudo-or-media-selector")
                ? "pseudo-or-media-selector"
                : staticReasons.includes("palette-path")
                  ? "palette-path"
                  : !primitiveKind
                    ? "non-layout-component"
                    : "css-extraction";
          const classSuffix = buildDeterministicClassSuffix(relPath, candidateCounter);
          reported.push({
            file: relPath,
            line: line + 1,
            component: tagName,
            category,
            reasons: conflictReasons.length > 0 ? conflictReasons : staticReasons,
            fingerprint: fingerprintStaticObject(initExpr, sf),
            candidateCss: buildCandidateCssRule(pkgSlug, classSuffix, initExpr, sf, validNtVars)
          });
          return;
        }
      } else if (!extractCss) {
        const category = classified.hasMuiSelector
          ? "mui-selector"
          : classified.hasCallback
            ? "dynamic-callback"
            : classified.hasSpread
              ? "dynamic-spread"
              : classified.hasArray
                ? "dynamic-array"
                : classified.isForwarded
                  ? "forwarded-sx"
                  : "dynamic-expression";
        reported.push({
          file: relPath,
          line: line + 1,
          component: tagName,
          category,
          reasons: Object.entries(classified)
            .filter(([k, v]) => k !== "kind" && v === true)
            .map(([k]) => k)
        });
        return;
      }
    }

    if (!extractCss) { return; }

    // --- Pass 2 + Pass 3 (`--extract-css`): Extract static `sx` + MUI shorthand props into CSS ---
    const anchorNode = sxAttr ?? shorthandAttrs[0].attr;
    const { line } = sf.getLineAndCharacterOfPosition(anchorNode.getStart(sf));

    // Avoid overwriting `props.className` when a JSX spread is present without an explicit `className`
    if (hasJsxSpread && !classAttr) {
      reported.push({
        file: relPath,
        line: line + 1,
        component: tagName,
        category: "jsx-spread-className",
        reasons: ["jsx-spread-className"]
      });
      return;
    }

    const combinedBaseDecls = [];
    const combinedNestedBlocks = [];
    const extractedShorthandEntries = [];

    // Pass 3: Convert statically-resolvable MUI shorthand props on Box / Stack
    for (const { name, attr } of shorthandAttrs) {
      if (componentPropText && HTML_INTRINSIC_SIZING_TAGS.has(componentPropText) &&
          (name === "width" || name === "height")) {
        continue;
      }
      let valueNode;
      if (attr.initializer && ts.isStringLiteral(attr.initializer)) {
        valueNode = attr.initializer;
      } else if (attr.initializer && ts.isJsxExpression(attr.initializer) && attr.initializer.expression) {
        valueNode = attr.initializer.expression;
      } else {
        continue;
      }
      const res = resolveCssValueNode(valueNode, sf, name, {
        isMuiSx: true,
        shadowed,
        validNtVars
      });
      if (res.ok) {
        combinedBaseDecls.push(...declarationsForKeyValue(name, res.value));
        extractedShorthandEntries.push({ name, attr });
        if (res.usedTokens) {
          for (const t of res.usedTokens) { touchedTokens.add(t); }
        }
      }
    }

    // Pass 2: Convert `sx` attribute (static object or simple `(theme) => ({ ... })`)
    let sxMode = "none"; // "none" | "full" | "partial-sx" | "partial-style" | "skipped"
    let sxSkipCategory;
    let sxSkipReasons = [];
    let sxRemainingProps = [];

    if (sxAttr) {
      const initExpr = sxAttr.initializer && ts.isJsxExpression(sxAttr.initializer)
        ? unwrapExpr(sxAttr.initializer.expression)
        : undefined;
      const classified = classifySxExpression(initExpr);

      let targetObj;
      const themeParamNames = new Set();

      if (initExpr && ts.isObjectLiteralExpression(initExpr)) {
        targetObj = initExpr;
      } else {
        const cb = unwrapThemeCallbackObject(initExpr);
        if (cb) {
          targetObj = cb.objExpr;
          themeParamNames.add(cb.themeParam);
        }
      }

      if (targetObj && targetObj.properties.length > 0) {
        const allowPartialHere = partial && themeParamNames.size === 0;
        const tree = extractObjectToCssTree(targetObj, sf, {
          isMuiSx: true,
          allowPartial: allowPartialHere,
          shadowed,
          themeParamNames,
          validNtVars
        });
        const hasExtractedDecls = tree.baseDecls.length > 0 || tree.nestedBlocks.length > 0;

        if (tree.dynamicProps.length === 0 && hasExtractedDecls) {
          combinedBaseDecls.push(...tree.baseDecls);
          combinedNestedBlocks.push(...tree.nestedBlocks);
          for (const t of tree.usedTokens) { touchedTokens.add(t); }
          sxMode = "full";
        } else if (allowPartialHere && hasExtractedDecls && tree.dynamicProps.length > 0) {
          combinedBaseDecls.push(...tree.baseDecls);
          combinedNestedBlocks.push(...tree.nestedBlocks);
          for (const t of tree.usedTokens) { touchedTokens.add(t); }
          sxRemainingProps = tree.dynamicProps;
          const canPromoteStyle =
            promoteStyle &&
            !styleAttr &&
            !hasJsxSpread &&
            sxRemainingProps.every((p) => isSafeGeometryPropForStyle(p));
          sxMode = canPromoteStyle ? "partial-style" : "partial-sx";
          sxSkipReasons = [...tree.skipReasons];
        } else {
          sxMode = "skipped";
          sxSkipReasons = [...tree.skipReasons];
          sxSkipCategory = tree.skipReasons.has("mui-selector")
            ? "mui-selector"
            : themeParamNames.size > 0
              ? "dynamic-callback"
              : tree.skipReasons.has("dynamic-spread")
                ? "dynamic-spread"
                : tree.skipReasons.size > 0
                  ? [...tree.skipReasons][0]
                  : "dynamic-expression";
        }
      } else {
        sxMode = "skipped";
        sxSkipCategory = classified.hasMuiSelector
          ? "mui-selector"
          : classified.hasCallback
            ? "dynamic-callback"
            : classified.hasSpread
              ? "dynamic-spread"
              : classified.hasArray
                ? "dynamic-array"
                : classified.isForwarded
                  ? "forwarded-sx"
                  : "dynamic-expression";
        sxSkipReasons = [sxSkipCategory];
      }
    }

    const hasAnythingToExtract = combinedBaseDecls.length > 0 || combinedNestedBlocks.length > 0;
    if (!hasAnythingToExtract) {
      if (sxAttr && sxMode === "skipped") {
        reported.push({
          file: relPath,
          line: line + 1,
          component: tagName,
          category: sxSkipCategory ?? "dynamic-expression",
          reasons: sxSkipReasons
        });
      }
      return;
    }

    // Build / deduplicate CSS rule for this element
    const tree = { baseDecls: combinedBaseDecls, nestedBlocks: combinedNestedBlocks };
    const sig = cssTreeSignature(tree);
    let className = cssRulesBySignature.get(sig);
    if (!className) {
      extractedRuleCounter++;
      className = buildDeterministicClassName(relPath, `sx-${extractedRuleCounter}`);
      cssRulesBySignature.set(sig, className);
      extractedCssRules.push({ className, tree });
    }

    // Build className edit
    const mergeEdit = buildClassNameMergeEdit(
      node,
      classAttr,
      [{ kind: "static", value: className }],
      sf
    );
    if (!mergeEdit) { return; }

    let insertedClassNameInline = false;

    // Apply `sx` attribute edit
    if (sxAttr) {
      if (sxMode === "full") {
        if (mergeEdit.kind === "insert") {
          edits.push({
            start: sxAttr.getStart(sf),
            end: sxAttr.getEnd(),
            replacement: mergeEdit.attrText
          });
          insertedClassNameInline = true;
        } else {
          const span = removeAttrSpan(sxAttr, text, sf);
          edits.push({ start: span.start, end: span.end, replacement: "" });
        }
      } else if (sxMode === "partial-sx") {
        const remainingText = sxRemainingProps.map((p) => p.getText(sf)).join(", ");
        const suffix = mergeEdit.kind === "insert" ? ` ${mergeEdit.attrText}` : "";
        edits.push({
          start: sxAttr.getStart(sf),
          end: sxAttr.getEnd(),
          replacement: `sx={{ ${remainingText} }}${suffix}`
        });
        if (mergeEdit.kind === "insert") { insertedClassNameInline = true; }
      } else if (sxMode === "partial-style") {
        const remainingText = sxRemainingProps.map((p) => p.getText(sf)).join(", ");
        const suffix = mergeEdit.kind === "insert" ? ` ${mergeEdit.attrText}` : "";
        edits.push({
          start: sxAttr.getStart(sf),
          end: sxAttr.getEnd(),
          replacement: `style={{ ${remainingText} }}${suffix}`
        });
        if (mergeEdit.kind === "insert") { insertedClassNameInline = true; }
      }
    }

    // Remove extracted MUI shorthand props
    for (let i = 0; i < extractedShorthandEntries.length; i++) {
      const { attr } = extractedShorthandEntries[i];
      if (!insertedClassNameInline && mergeEdit.kind === "insert" && i === 0) {
        edits.push({
          start: attr.getStart(sf),
          end: attr.getEnd(),
          replacement: mergeEdit.attrText
        });
        insertedClassNameInline = true;
      } else {
        const span = removeAttrSpan(attr, text, sf);
        edits.push({ start: span.start, end: span.end, replacement: "" });
      }
    }

    // Replace existing `className` if needed
    if (mergeEdit.kind === "replace") {
      edits.push({
        start: mergeEdit.start,
        end: mergeEdit.end,
        replacement: mergeEdit.replacement
      });
    } else if (!insertedClassNameInline) {
      // Fallback: insert className before `>` or `/>`
      const insertPos = node.attributes.getEnd();
      edits.push({
        start: insertPos,
        end: insertPos,
        replacement: ` ${mergeEdit.attrText}`
      });
    }

    // Record metrics
    if (sxMode === "full") {
      extracted.push({ file: relPath, line: line + 1, component: tagName, className });
    } else if (sxMode === "partial-sx" || sxMode === "partial-style") {
      partiallyExtracted.push({
        file: relPath,
        line: line + 1,
        component: tagName,
        className,
        promotedToStyle: sxMode === "partial-style",
        remainingKeys: sxRemainingProps.length,
        skipReasons: sxSkipReasons
      });
    } else if (sxMode === "skipped") {
      reported.push({
        file: relPath,
        line: line + 1,
        component: tagName,
        category: sxSkipCategory ?? "dynamic-expression",
        reasons: sxSkipReasons
      });
    }

    if (extractedShorthandEntries.length > 0) {
      extractedShorthands.push({
        file: relPath,
        line: line + 1,
        component: tagName,
        className,
        props: extractedShorthandEntries.map((e) => e.name)
      });
    }
  });

  // Insert co-located CSS import when rules were extracted
  const cssBasename = `${basename(filePath).replace(/\.[^.]+$/, "")}.css`;
  let cssFilePath;
  let nextCssText;
  let addedCssRules = 0;

  if (extractedCssRules.length > 0) {
    cssFilePath = join(dirname(filePath), cssBasename);
    const merged = mergeCssFileContent(existingCss, extractedCssRules, { layer: "nt.editors" });
    nextCssText = merged.cssText;
    addedCssRules = merged.addedRules;
    const importEdit = buildCssImportEdit(sf, text, cssBasename);
    if (importEdit) {
      edits.push(importEdit);
    }
  }

  let nextText = applyTextEdits(text, edits);

  // Clean up any now-unused design token imports we touched
  if (nextText !== text && touchedTokens.size > 0) {
    const cleanable = new Set([...touchedTokens].filter((t) => CLEANABLE_TOKEN_IMPORTS.has(t)));
    if (cleanable.size > 0) {
      const sf2 = parseSourceFile(filePath, nextText);
      nextText = removeUnusedImports(sf2, nextText, cleanable);
    }
  }

  const changed = nextText !== text;

  const syntaxErrors = [];
  if (changed) {
    const parsedNext = parseSourceFile(filePath, nextText);
    for (const diag of parsedNext.parseDiagnostics ?? []) {
      syntaxErrors.push(ts.flattenDiagnosticMessageText(diag.messageText, "\n"));
    }
  }

  return {
    filePath,
    cssFilePath,
    changed,
    originalText: text,
    nextText,
    nextCssText,
    addedCssRules,
    extractedCssRules,
    editsCount: edits.length,
    converted,
    extracted,
    partiallyExtracted,
    extractedShorthands,
    reported,
    syntaxErrors
  };
}

function resolveTargetFiles(root, { packageArg, dirs = [], files = [] }) {
  const out = new Set();
  if (files.length > 0) {
    for (const f of files) {
      out.add(isAbsolute(f) ? f : resolve(root, f));
    }
  }
  if (dirs.length > 0) {
    for (const d of dirs) {
      const absDir = isAbsolute(d) ? d : resolve(root, d);
      if (!existsSync(absDir)) {
        throw new Error(`Unknown directory: ${d}`);
      }
      const relDir = fromRoot(root, absDir);
      for (const f of listDirectorySourceFiles(root, relDir, { includeTests: false })) {
        out.add(f);
      }
    }
  }
  if (packageArg) {
    const pkgs = packagesByLayer(root, ["F1", "F2", "F3"]);
    const normalized = slash(packageArg).replace(/\/$/, "");
    const match = pkgs.find((p) =>
      p.dir === normalized ||
      p.name === normalized ||
      p.dir === `packages/${normalized}` ||
      p.name === `@nodetool-ai/${normalized}`
    );
    if (match) {
      for (const f of listPackageSourceFiles(root, match.dir, { includeTests: false })) {
        out.add(f);
      }
    } else {
      const absDir = isAbsolute(packageArg) ? packageArg : resolve(root, packageArg);
      if (!existsSync(absDir)) {
        throw new Error(`Unknown package or directory: ${packageArg}`);
      }
      const relDir = fromRoot(root, absDir);
      const srcFiles = existsSync(join(absDir, "src"))
        ? listPackageSourceFiles(root, relDir, { includeTests: false })
        : listDirectorySourceFiles(root, relDir, { includeTests: false });
      for (const f of srcFiles) { out.add(f); }
    }
  }
  if (files.length === 0 && dirs.length === 0 && !packageArg) {
    const f2f3 = packagesByLayer(root, ["F2", "F3"]);
    for (const pkg of f2f3) {
      for (const f of listPackageSourceFiles(root, pkg.dir, { includeTests: false })) {
        out.add(f);
      }
    }
  }
  return [...out].sort();
}

export function runMigrateSx({
  root = defaultRepoRoot,
  write = false,
  packageArg,
  dirs = [],
  files = [],
  extractCss = false,
  partial = true,
  promoteStyle = false
} = {}) {
  const targetFiles = resolveTargetFiles(root, { packageArg, dirs, files });
  const converted = [];
  const extracted = [];
  const partiallyExtracted = [];
  const extractedShorthands = [];
  const reported = [];
  const changedFiles = [];
  const syntaxErrors = [];
  const idempotencyErrors = [];
  const pendingWrites = [];

  for (const absFile of targetFiles) {
    const rel = fromRoot(root, absFile);
    const text = readFileSync(absFile, "utf8");
    const cssPath = join(dirname(absFile), `${basename(absFile).replace(/\.[^.]+$/, "")}.css`);
    const existingCss = extractCss && existsSync(cssPath) ? readFileSync(cssPath, "utf8") : "";

    const res = transformSxSource(absFile, text, {
      relPath: rel,
      extractCss,
      partial,
      promoteStyle,
      existingCss,
      root
    });

    converted.push(...res.converted);
    extracted.push(...res.extracted);
    partiallyExtracted.push(...res.partiallyExtracted);
    extractedShorthands.push(...res.extractedShorthands);
    reported.push(...res.reported);

    if (res.syntaxErrors.length > 0) {
      syntaxErrors.push({ file: rel, errors: res.syntaxErrors });
    }
    if (res.changed && res.syntaxErrors.length === 0) {
      const second = transformSxSource(absFile, res.nextText, {
        relPath: rel,
        extractCss,
        partial,
        promoteStyle,
        existingCss: res.nextCssText ?? existingCss,
        root
      });
      if (second.changed || second.editsCount > 0 || second.addedCssRules > 0) {
        idempotencyErrors.push({
          file: rel,
          secondEditsCount: second.editsCount,
          secondAddedCssRules: second.addedCssRules
        });
      }
      changedFiles.push({
        file: rel,
        convertedCount: res.converted.length,
        extractedCount: res.extracted.length,
        partialCount: res.partiallyExtracted.length,
        shorthandCount: res.extractedShorthands.length,
        cssFile: res.cssFilePath ? fromRoot(root, res.cssFilePath) : undefined,
        addedCssRules: res.addedCssRules
      });
      pendingWrites.push({
        absFile,
        nextText: res.nextText,
        cssFilePath: res.addedCssRules > 0 ? res.cssFilePath : undefined,
        nextCssText: res.nextCssText
      });
    }
  }

  const canWrite = syntaxErrors.length === 0 && idempotencyErrors.length === 0;
  let writtenFiles = 0;
  let writtenCssFiles = 0;
  if (write && canWrite) {
    for (const item of pendingWrites) {
      writeFileSync(item.absFile, item.nextText, "utf8");
      writtenFiles++;
      if (item.cssFilePath && item.nextCssText !== undefined) {
        writeFileSync(item.cssFilePath, item.nextCssText, "utf8");
        writtenCssFiles++;
      }
    }
  }

  const byCategory = {};
  const fingerprintCounts = new Map();
  for (const item of reported) {
    byCategory[item.category] = (byCategory[item.category] ?? 0) + 1;
    if (item.fingerprint) {
      if (!fingerprintCounts.has(item.fingerprint)) {
        fingerprintCounts.set(item.fingerprint, { count: 0, files: new Set() });
      }
      const entry = fingerprintCounts.get(item.fingerprint);
      entry.count++;
      entry.files.add(item.file);
    }
  }

  const repeatedPatterns = [...fingerprintCounts.entries()]
    .filter(([, entry]) => entry.count >= 2)
    .map(([fingerprint, entry]) => ({
      fingerprint,
      occurrences: entry.count,
      files: [...entry.files].sort()
    }))
    .sort((a, b) => b.occurrences - a.occurrences);

  return {
    summary: {
      mode: write ? "write" : "dry-run",
      extractCss,
      partial: extractCss ? partial : false,
      scannedFiles: targetFiles.length,
      changedFiles: changedFiles.length,
      writtenFiles,
      writtenCssFiles,
      convertedSx: converted.length,
      extractedSx: extracted.length,
      partiallyExtractedSx: partiallyExtracted.length,
      extractedShorthands: extractedShorthands.length,
      reportedSx: reported.length,
      byCategory,
      repeatedPatternGroups: repeatedPatterns.length,
      syntaxErrors: syntaxErrors.length,
      idempotencyErrors: idempotencyErrors.length
    },
    changedFiles,
    converted,
    extracted,
    partiallyExtracted,
    extractedShorthands,
    reported,
    repeatedPatterns,
    syntaxErrors,
    idempotencyErrors
  };
}

function formatReportTable(report) {
  const s = report.summary;
  const lines = [
    `migrate-sx (${s.mode}${s.extractCss ? `, extract-css, ${s.partial ? "partial" : "static-only"}` : ""})`,
    `  scanned files        : ${s.scannedFiles}`,
    `  changed files        : ${s.changedFiles}`,
    `  written files        : ${s.writtenFiles}`,
    `  written css files    : ${s.writtenCssFiles}`,
    `  converted sx->props  : ${s.convertedSx}`,
    `  extracted sx->css    : ${s.extractedSx}`,
    `  partial sx->css      : ${s.partiallyExtractedSx}`,
    `  shorthand props->css : ${s.extractedShorthands}`,
    `  skipped/reported sx  : ${s.reportedSx}`,
    `  repeated patterns    : ${s.repeatedPatternGroups}`,
    `  syntax errors        : ${s.syntaxErrors}`,
    `  idempotency errors   : ${s.idempotencyErrors}`
  ];

  const categories = Object.entries(s.byCategory).sort((a, b) => b[1] - a[1]);
  if (categories.length > 0) {
    lines.push("", "Skipped / reported sx by category:");
    for (const [cat, count] of categories.slice(0, 20)) {
      lines.push(`  ${String(count).padStart(4)}  ${cat}`);
    }
  }

  if (report.repeatedPatterns.length > 0) {
    lines.push("", "Repeated static sx patterns (F1 promotion candidates):");
    for (const p of report.repeatedPatterns.slice(0, 10)) {
      lines.push(`  ${String(p.occurrences).padStart(4)}x (${p.files.length} files)  ${p.fingerprint}`);
    }
  }
  return lines.join("\n");
}

function runCli() {
  const { values } = parseArgs({
    options: {
      "dry-run": { type: "boolean", default: false },
      write: { type: "boolean", default: false },
      "extract-css": { type: "boolean", default: false },
      "static-only": { type: "boolean", default: false },
      partial: { type: "boolean", default: false },
      "promote-style": { type: "boolean", default: false },
      package: { type: "string" },
      dir: { type: "string", multiple: true },
      file: { type: "string", multiple: true },
      report: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      root: { type: "string" }
    }
  });

  const write = Boolean(values.write) && !values["dry-run"];
  const extractCss = Boolean(values["extract-css"]);
  const partial = values["static-only"] ? false : true;
  const root = values.root ? resolve(values.root) : defaultRepoRoot;
  const report = runMigrateSx({
    root,
    write,
    extractCss,
    partial,
    promoteStyle: Boolean(values["promote-style"]),
    packageArg: values.package,
    dirs: values.dir ?? [],
    files: values.file ?? []
  });

  if (values.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatReportTable(report));
  }

  if (report.summary.syntaxErrors > 0 || report.summary.idempotencyErrors > 0) {
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  runCli();
}
