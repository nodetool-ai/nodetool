#!/usr/bin/env node
/**
 * AST codemod for migrating `@emotion/react` `css({ ... })`, `css\`...\``,
 * `keyframes(...)` / `keyframes\`...\``, `(theme) => css({ ... })`,
 * boolean multi-arg `(theme, flag) => css({ ... })`, inline `css={css({ ... })}` /
 * `css={{ ... }}` styles, and dead `@jsxImportSource @emotion/react` pragmas in
 * `web/src/**` (and editor packages) into co-located `@layer nt.editors` CSS
 * stylesheets using canonical `--nt-*` design tokens.
 *
 * Usage:
 *   node scripts/migrate-emotion-css.mjs --dry-run --report --dir web/src/editor_host
 *   node scripts/migrate-emotion-css.mjs --dry-run --report --dir web/src/components --json
 *   node scripts/migrate-emotion-css.mjs --write --file web/src/components/Foo.tsx
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import ts from "typescript";
import {
  applyTextEdits,
  collectModuleDependencies,
  detectEmotionPragmas,
  fromRoot,
  isEmotionModule,
  listDirectorySourceFiles,
  listPackageSourceFiles,
  packagesByLayer,
  parseSourceFile,
  slash
} from "./lib/editor-ast.mjs";
import {
  LEGACY_CSS_VAR_TO_NT,
  RAW_COLOR_TO_NT,
  TYPOGRAPHY_SPECS,
  buildClassNameMergeEdit,
  buildCssImportEdit,
  buildDeterministicClassName,
  camelToKebab,
  emitLayeredCssRules,
  extractNumericLiteral,
  loadCanonicalNtVars,
  propertyKey,
  removeUnusedImports,
  resolveCssValueNode,
  unwrapExpr
} from "./migrate-sx.mjs";

const defaultRepoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const CLEANABLE_TOKEN_IMPORTS = new Set([
  "SPACING", "SPACING_PX", "GAP", "PADDING", "MARGIN",
  "BORDER_RADIUS", "CONTROL", "ICON_SIZE", "MOTION", "Z_INDEX",
  "FONT_WEIGHT", "FONT_SIZE_SANS", "FONT_SIZE_MONO",
  "TYPOGRAPHY", "EYEBROW", "SHADOW", "getSpacingPx", "reducedMotion", "focusRing",
  "STUDIO_ASSISTANT_WIDTH"
]);

const THEME_IMPORT_MODULES = new Set([
  "@mui/material/styles",
  "@mui/material",
  "@nodetool-ai/ui",
  "@nodetool-ai/ui/legacy",
  "@nodetool-ai/ui-mui-compat"
]);

const BREAKPOINT_VALUES = {
  xs: 0,
  sm: 600,
  md: 900,
  lg: 1200,
  xl: 1536
};
const BREAKPOINT_ORDER = ["xs", "sm", "md", "lg", "xl"];

/**
 * Extended MUI / NodeTool palette paths mapped strictly to canonical `--nt-*`
 * variables defined in `packages/ui/src/tokens.css`. Every emitted `--nt-*`
 * variable is verified against `validNtVars` at resolution time.
 */
const EXTENDED_PALETTE_PATH_TO_VAR = new Map([
  ["grey[0]", "var(--nt-color-text)"],
  ["grey[50]", "var(--nt-color-text)"],
  ["grey[100]", "var(--nt-color-text)"],
  ["grey[200]", "var(--nt-color-text)"],
  ["grey[300]", "var(--nt-color-text-secondary)"],
  ["grey[400]", "var(--nt-color-text-secondary)"],
  ["grey[500]", "var(--nt-color-text-disabled)"],
  ["grey[600]", "var(--nt-color-scroll-hover)"],
  ["grey[700]", "var(--nt-color-scroll-thumb)"],
  ["grey[800]", "var(--nt-color-surface-overlay)"],
  ["grey[900]", "var(--nt-color-bg)"],
  ["grey[1000]", "var(--nt-color-bg)"],
  ["c_node_bg", "var(--nt-color-surface)"],
  ["c_node_header_bg", "var(--nt-color-surface)"],
  ["c_node_bg_group", "var(--nt-color-surface-overlay)"],
  ["c_node_header_bg_group", "var(--nt-color-surface-overlay)"],
  ["c_gray1", "var(--nt-color-surface-overlay)"],
  ["c_gray2", "var(--nt-color-scroll-thumb)"],
  ["c_gray3", "var(--nt-color-scroll-hover)"],
  ["c_gray4", "var(--nt-color-text-disabled)"],
  ["c_gray5", "var(--nt-color-text-secondary)"],
  ["c_gray6", "var(--nt-color-text-secondary)"],
  ["c_white", "var(--nt-color-text)"],
  ["c_brightest", "var(--nt-color-text)"],
  ["c_black", "var(--nt-color-bg)"],
  ["c_app_header", "var(--nt-color-bg)"],
  ["primary.light", "var(--nt-color-primary)"],
  ["primary.dark", "var(--nt-color-primary)"],
  ["c_hl2", "var(--nt-color-primary)"],
  ["secondary.light", "var(--nt-color-secondary)"],
  ["secondary.dark", "var(--nt-color-secondary)"],
  ["secondary.contrastText", "var(--nt-color-primary-contrast)"],
  ["error.light", "var(--nt-color-error)"],
  ["error.dark", "var(--nt-color-error)"],
  ["error.contrastText", "var(--nt-color-primary-contrast)"],
  ["warning.light", "var(--nt-color-warning)"],
  ["warning.dark", "var(--nt-color-warning)"],
  ["warning.contrastText", "var(--nt-color-primary-contrast)"],
  ["info.light", "var(--nt-color-info)"],
  ["info.dark", "var(--nt-color-info)"],
  ["info.contrastText", "var(--nt-color-primary-contrast)"],
  ["success.light", "var(--nt-color-success)"],
  ["success.dark", "var(--nt-color-success)"],
  ["success.contrastText", "var(--nt-color-primary-contrast)"]
]);

const EXTENDED_THEME_PROP_TO_VAR = new Map([
  ["vars.fontFamily1", "var(--nt-font-sans)"],
  ["vars.fontFamily2", "var(--nt-font-mono)"],
  ["zIndex.drawer", "var(--nt-z-overlay)"],
  ["zIndex.floatingPanel", "var(--nt-z-overlay)"],
  ["zIndex.modal", "var(--nt-z-modal)"],
  ["zIndex.tooltip", "var(--nt-z-tooltip)"],
  ["zIndex.snackbar", "var(--nt-z-toast)"],
  ["zIndex.appBar", "var(--nt-z-sticky)"],
  ["shadows[0]", "none"],
  ["shadows[1]", "var(--nt-shadow-sm)"],
  ["shadows[2]", "var(--nt-shadow-sm)"],
  ["shadows[3]", "var(--nt-shadow-md)"],
  ["shadows[4]", "var(--nt-shadow-md)"],
  ["shadows[5]", "var(--nt-shadow-md)"],
  ["shadows[6]", "var(--nt-shadow-md)"],
  ["shadows[7]", "var(--nt-shadow-lg)"],
  ["shadows[8]", "var(--nt-shadow-lg)"],
  ["shadows[9]", "var(--nt-shadow-lg)"],
  ["shadows[10]", "var(--nt-shadow-lg)"],
  ["shadows[11]", "var(--nt-shadow-lg)"],
  ["shadows[12]", "var(--nt-shadow-lg)"],
  ["shadows[13]", "var(--nt-shadow-xl)"],
  ["shadows[14]", "var(--nt-shadow-xl)"],
  ["shadows[15]", "var(--nt-shadow-xl)"],
  ["shadows[16]", "var(--nt-shadow-xl)"],
  ["shadows[17]", "var(--nt-shadow-xl)"],
  ["shadows[18]", "var(--nt-shadow-xl)"],
  ["shadows[19]", "var(--nt-shadow-xl)"],
  ["shadows[20]", "var(--nt-shadow-xl)"],
  ["shadows[21]", "var(--nt-shadow-xl)"],
  ["shadows[22]", "var(--nt-shadow-xl)"],
  ["shadows[23]", "var(--nt-shadow-xl)"],
  ["shadows[24]", "var(--nt-shadow-xl)"],
  ["breakpoints.values.xs", "0px"],
  ["breakpoints.values.sm", "600px"],
  ["breakpoints.values.md", "900px"],
  ["breakpoints.values.lg", "1200px"],
  ["breakpoints.values.xl", "1536px"]
]);

const EXTENDED_LEGACY_CSS_VAR_TO_NT = new Map([
  ["--palette-grey-0", "--nt-color-text"],
  ["--palette-grey-50", "--nt-color-text"],
  ["--palette-grey-100", "--nt-color-text"],
  ["--palette-grey-200", "--nt-color-text"],
  ["--palette-grey-300", "--nt-color-text-secondary"],
  ["--palette-grey-400", "--nt-color-text-secondary"],
  ["--palette-grey-500", "--nt-color-text-disabled"],
  ["--palette-grey-600", "--nt-color-scroll-hover"],
  ["--palette-grey-700", "--nt-color-scroll-thumb"],
  ["--palette-grey-800", "--nt-color-surface-overlay"],
  ["--palette-grey-900", "--nt-color-bg"],
  ["--zIndexFab", "--nt-z-overlay"]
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

const MUI_BREAKPOINT_KEYS = new Set(["xs", "sm", "md", "lg", "xl"]);

function hasExportModifier(node) {
  return Boolean(node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword));
}

function collectExportedNames(sf) {
  const names = new Set();
  for (const stmt of sf.statements) {
    if (ts.isExportDeclaration(stmt) && stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
      for (const el of stmt.exportClause.elements) {
        names.add((el.propertyName ?? el.name).text);
      }
    } else if (ts.isExportAssignment(stmt) && ts.isIdentifier(stmt.expression)) {
      names.add(stmt.expression.text);
    }
  }
  return names;
}

function collectEmotionImportInfo(sf) {
  let cssLocalName;
  let keyframesLocalName;
  const themeLocals = new Set();
  const useThemeLocals = new Set();
  const useMemoLocals = new Set();

  for (const dep of collectModuleDependencies(sf, { includeMocks: false })) {
    if (dep.kind !== "import") { continue; }
    if (dep.specifier === "@emotion/react") {
      for (const b of dep.bindings) {
        if (b.kind === "named" && !b.isTypeOnly) {
          if (b.imported === "css") { cssLocalName = b.local; }
          if (b.imported === "keyframes") { keyframesLocalName = b.local; }
        }
      }
    } else if (THEME_IMPORT_MODULES.has(dep.specifier)) {
      for (const b of dep.bindings) {
        if (b.kind === "named") {
          if (b.imported === "useTheme" && !b.isTypeOnly) { useThemeLocals.add(b.local); }
          if (b.imported === "Theme") { themeLocals.add(b.local); }
        }
      }
    } else if (dep.specifier === "react") {
      for (const b of dep.bindings) {
        if (b.kind === "named" && !b.isTypeOnly && b.imported === "useMemo") {
          useMemoLocals.add(b.local);
        }
      }
    }
  }
  return { cssLocalName, keyframesLocalName, themeLocals, useThemeLocals, useMemoLocals };
}

function getPropertyChainRoot(node) {
  let cur = node;
  while (ts.isPropertyAccessExpression(cur) || ts.isElementAccessExpression(cur)) {
    cur = cur.expression;
  }
  return ts.isIdentifier(cur) ? cur.text : undefined;
}

function validateNtVarsInValue(value, validNtVars) {
  for (const match of value.matchAll(/\bvar\(\s*(--[A-Za-z0-9_-]+)/g)) {
    const varName = match[1];
    if (!varName.startsWith("--nt-") || varName.startsWith("--nt-canvas-") || !validNtVars.has(varName)) {
      return { ok: false, reason: `unmapped-css-var:${varName}` };
    }
  }
  return { ok: true };
}

function normalizeEmotionCssStringValue(rawText, cssProp, validNtVars) {
  let value = rawText;

  value = value.replace(/\bvar\(\s*(--[A-Za-z0-9_-]+)\s*(?:,\s*([^)]+))?\)/g, (full, varName, fallback) => {
    const mapped = LEGACY_CSS_VAR_TO_NT.get(varName) ?? EXTENDED_LEGACY_CSS_VAR_TO_NT.get(varName);
    if (mapped && validNtVars.has(mapped)) {
      return `var(${mapped})`;
    }
    if (varName.startsWith("--nt-") && !varName.startsWith("--nt-canvas-") && validNtVars.has(varName)) {
      return fallback ? `var(${varName}, ${fallback.trim()})` : `var(${varName})`;
    }
    return full;
  });

  const valid = validateNtVarsInValue(value, validNtVars);
  if (!valid.ok) { return valid; }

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

function evaluateStaticBooleanCondition(expr, boolBindings) {
  const unwrapped = unwrapExpr(expr);
  if (!unwrapped || !boolBindings || boolBindings.size === 0) { return undefined; }
  if (unwrapped.kind === ts.SyntaxKind.TrueKeyword) { return true; }
  if (unwrapped.kind === ts.SyntaxKind.FalseKeyword) { return false; }
  if (ts.isIdentifier(unwrapped) && boolBindings.has(unwrapped.text)) {
    return boolBindings.get(unwrapped.text);
  }
  if (ts.isPrefixUnaryExpression(unwrapped) && unwrapped.operator === ts.SyntaxKind.ExclamationToken) {
    const inner = evaluateStaticBooleanCondition(unwrapped.operand, boolBindings);
    return inner === undefined ? undefined : !inner;
  }
  if (ts.isBinaryExpression(unwrapped)) {
    const left = evaluateStaticBooleanCondition(unwrapped.left, boolBindings);
    const right = evaluateStaticBooleanCondition(unwrapped.right, boolBindings);
    if (left !== undefined && right !== undefined) {
      if (unwrapped.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) { return left && right; }
      if (unwrapped.operatorToken.kind === ts.SyntaxKind.BarBarToken) { return left || right; }
      if (unwrapped.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken ||
          unwrapped.operatorToken.kind === ts.SyntaxKind.EqualsEqualsToken) { return left === right; }
      if (unwrapped.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken ||
          unwrapped.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsToken) { return left !== right; }
    }
  }
  return undefined;
}

function resolveBreakpointArg(argNode) {
  const arg = unwrapExpr(argNode);
  if (!arg) { return undefined; }
  if (ts.isStringLiteralLike(arg) && Object.hasOwn(BREAKPOINT_VALUES, arg.text)) {
    return BREAKPOINT_VALUES[arg.text];
  }
  return extractNumericLiteral(arg);
}

function resolveThemeBreakpointCall(expr, sf, themeParamNames) {
  if (!expr || themeParamNames.size === 0 || !ts.isCallExpression(expr) || !ts.isPropertyAccessExpression(expr.expression)) {
    return undefined;
  }
  const rootIdent = getPropertyChainRoot(expr.expression);
  if (!rootIdent || !themeParamNames.has(rootIdent)) { return undefined; }
  const suffix = expr.expression.getText(sf).replace(/\?\./g, ".").slice(rootIdent.length + 1);
  if (suffix === "breakpoints.down" && expr.arguments.length === 1) {
    const bp = resolveBreakpointArg(expr.arguments[0]);
    if (bp !== undefined) {
      return `@media (max-width: ${Math.max(0, bp - 0.05)}px)`;
    }
  }
  if (suffix === "breakpoints.up" && expr.arguments.length === 1) {
    const bp = resolveBreakpointArg(expr.arguments[0]);
    if (bp !== undefined) {
      return `@media (min-width: ${bp}px)`;
    }
  }
  if (suffix === "breakpoints.between" && expr.arguments.length === 2) {
    const start = resolveBreakpointArg(expr.arguments[0]);
    const end = resolveBreakpointArg(expr.arguments[1]);
    if (start !== undefined && end !== undefined) {
      return `@media (min-width: ${start}px) and (max-width: ${Math.max(0, end - 0.05)}px)`;
    }
  }
  if (suffix === "breakpoints.only" && expr.arguments.length === 1) {
    const arg0 = unwrapExpr(expr.arguments[0]);
    if (arg0 && ts.isStringLiteralLike(arg0)) {
      const idx = BREAKPOINT_ORDER.indexOf(arg0.text);
      if (idx !== -1) {
        if (idx === BREAKPOINT_ORDER.length - 1) {
          return `@media (min-width: ${BREAKPOINT_VALUES[arg0.text]}px)`;
        }
        const nextKey = BREAKPOINT_ORDER[idx + 1];
        return `@media (min-width: ${BREAKPOINT_VALUES[arg0.text]}px) and (max-width: ${BREAKPOINT_VALUES[nextKey] - 0.05}px)`;
      }
    }
  }
  return undefined;
}

function resolveComputedSelectorKey(nameNode, sf, themeParamNames) {
  if (!ts.isComputedPropertyName(nameNode)) { return undefined; }
  const expr = unwrapExpr(nameNode.expression);
  if (!expr) { return undefined; }
  if (ts.isStringLiteralLike(expr)) { return expr.text; }
  return resolveThemeBreakpointCall(expr, sf, themeParamNames);
}

function resolveExtendedThemeExpr(expr, sf, themeParamNames, validNtVars) {
  if (!expr || themeParamNames.size === 0) { return undefined; }
  if (!ts.isPropertyAccessExpression(expr) && !ts.isElementAccessExpression(expr)) {
    return undefined;
  }
  const rootIdent = getPropertyChainRoot(expr);
  if (!rootIdent || !themeParamNames.has(rootIdent)) {
    return undefined;
  }
  const full = expr.getText(sf).replace(/\?\./g, ".");
  const suffix = full.slice(rootIdent.length + 1);

  if (EXTENDED_THEME_PROP_TO_VAR.has(suffix)) {
    const mapped = EXTENDED_THEME_PROP_TO_VAR.get(suffix);
    const valid = validateNtVarsInValue(mapped, validNtVars);
    return valid.ok ? { ok: true, value: mapped } : valid;
  }

  let palettePath;
  if (suffix.startsWith("vars.palette.")) {
    palettePath = suffix.slice("vars.palette.".length);
  } else if (suffix.startsWith("palette.")) {
    palettePath = suffix.slice("palette.".length);
  }
  if (palettePath && EXTENDED_PALETTE_PATH_TO_VAR.has(palettePath)) {
    const mapped = EXTENDED_PALETTE_PATH_TO_VAR.get(palettePath);
    const valid = validateNtVarsInValue(mapped, validNtVars);
    return valid.ok ? { ok: true, value: mapped } : valid;
  }
  return undefined;
}

function resolveFocusRingCall(expr, shadowed) {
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

function resolveEmotionCssValueNode(node, sf, propKey, ctx = {}) {
  const {
    themeParamNames = new Set(),
    validNtVars = loadCanonicalNtVars(defaultRepoRoot),
    keyframesMap = new Map(),
    keyframesVars = new Set(),
    boolBindings = new Map()
  } = ctx;

  const expr = unwrapExpr(node);
  if (!expr) { return { ok: false, reason: "empty-expression" }; }
  const cssProp = cssPropForKey(propKey);

  // 1. Evaluate static boolean conditional expressions when `boolBindings` is active
  if (ts.isConditionalExpression(expr) && boolBindings.size > 0) {
    const condVal = evaluateStaticBooleanCondition(expr.condition, boolBindings);
    if (condVal !== undefined) {
      const branch = condVal ? expr.whenTrue : expr.whenFalse;
      const unwrappedBranch = unwrapExpr(branch);
      if (unwrappedBranch && (
        unwrappedBranch.kind === ts.SyntaxKind.UndefinedKeyword ||
        unwrappedBranch.kind === ts.SyntaxKind.NullKeyword ||
        unwrappedBranch.kind === ts.SyntaxKind.FalseKeyword
      )) {
        return { ok: true, omit: true, value: "" };
      }
      return resolveEmotionCssValueNode(branch, sf, propKey, ctx);
    }
  }

  // 2. Keyframe identifier reference (e.g. `animationName: pulse`)
  if (ts.isIdentifier(expr)) {
    if (keyframesMap.has(expr.text)) {
      const kf = keyframesMap.get(expr.text);
      return { ok: true, value: kf.cssName, usedKeyframes: [expr.text] };
    }
    if (keyframesVars.has(expr.text)) {
      return { ok: false, reason: "keyframes-reference" };
    }
  }

  // 3. String literal with extended legacy var normalization
  if (ts.isStringLiteralLike(expr)) {
    return normalizeEmotionCssStringValue(expr.text, cssProp, validNtVars);
  }

  // 4. Template expression (may contain keyframes, extended theme props, or boolean conditionals)
  if (ts.isTemplateExpression(expr)) {
    let combined = expr.head.text;
    const usedTokens = [];
    const usedKeyframes = [];
    for (const span of expr.templateSpans) {
      const sub = resolveEmotionCssValueNode(span.expression, sf, propKey, {
        ...ctx,
        isMuiSx: false
      });
      if (!sub.ok) { return sub; }
      combined += sub.value + span.literal.text;
      if (sub.usedTokens) { usedTokens.push(...sub.usedTokens); }
      if (sub.usedKeyframes) { usedKeyframes.push(...sub.usedKeyframes); }
    }
    const normalized = normalizeEmotionCssStringValue(combined, cssProp, validNtVars);
    if (!normalized.ok) { return normalized; }
    return { ok: true, value: normalized.value, usedTokens, usedKeyframes };
  }

  // 5. `getSpacingPx(cond ? SPACING.sm : SPACING.xl)` when `boolBindings` is active
  if (boolBindings.size > 0 && ts.isCallExpression(expr) && ts.isIdentifier(expr.expression) &&
      expr.expression.text === "getSpacingPx" && expr.arguments.length === 1) {
    const arg0 = unwrapExpr(expr.arguments[0]);
    if (arg0 && ts.isConditionalExpression(arg0)) {
      const condVal = evaluateStaticBooleanCondition(arg0.condition, boolBindings);
      if (condVal !== undefined) {
        const chosen = condVal ? arg0.whenTrue : arg0.whenFalse;
        const resolved = resolveEmotionCssValueNode(chosen, sf, "padding", { ...ctx, isMuiSx: false });
        if (resolved.ok) {
          return {
            ok: true,
            value: resolved.value,
            usedTokens: ["getSpacingPx", ...(resolved.usedTokens ?? [])],
            usedKeyframes: resolved.usedKeyframes
          };
        }
      }
    }
  }

  // 6. Extended theme palette / zIndex / shadows / breakpoints
  const extTheme = resolveExtendedThemeExpr(expr, sf, themeParamNames, validNtVars);
  if (extTheme) {
    return extTheme;
  }

  // 7. Delegate to canonical `migrate-sx.mjs` value resolver
  return resolveCssValueNode(expr, sf, propKey, {
    ...ctx,
    isMuiSx: false
  });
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

/**
 * Enhanced object-to-CSS-tree extractor for Emotion styles supporting:
 * - extended `theme.palette.*`, `theme.zIndex.*`, `theme.shadows[*]`, `theme.breakpoints.*`
 * - scoped `@emotion/react` `keyframes` references
 * - static boolean parameter evaluation (`boolBindings`) for `(theme, flag)` style functions
 */
function extractEmotionObjectToCssTree(objExpr, sf, ctx = {}) {
  const {
    shadowed = new Set(),
    themeParamNames = new Set(),
    boolBindings = new Map()
  } = ctx;

  const baseDecls = [];
  const nestedBlocks = [];
  const dynamicProps = [];
  const skipReasons = new Set();
  const usedTokens = new Set();
  const usedKeyframes = new Set();

  for (const prop of objExpr.properties) {
    if (ts.isSpreadAssignment(prop)) {
      const spreadExpr = unwrapExpr(prop.expression);
      if (spreadExpr) {
        // Conditional spread: `...(flag ? { ... } : { ... })` or `...(flag ? { ... } : {})`
        if (ts.isConditionalExpression(spreadExpr) && boolBindings.size > 0) {
          const condVal = evaluateStaticBooleanCondition(spreadExpr.condition, boolBindings);
          if (condVal !== undefined) {
            const branch = unwrapExpr(condVal ? spreadExpr.whenTrue : spreadExpr.whenFalse);
            if (branch && ts.isObjectLiteralExpression(branch)) {
              const sub = extractEmotionObjectToCssTree(branch, sf, ctx);
              if (sub.dynamicProps.length === 0 && sub.skipReasons.size === 0) {
                baseDecls.push(...sub.baseDecls);
                nestedBlocks.push(...sub.nestedBlocks);
                for (const t of sub.usedTokens) { usedTokens.add(t); }
                for (const k of sub.usedKeyframes) { usedKeyframes.add(k); }
                continue;
              }
              for (const r of sub.skipReasons) { skipReasons.add(r); }
              dynamicProps.push(prop);
              continue;
            }
          }
        }
        // Logical-AND spread: `...(flag && { ... })`
        if (ts.isBinaryExpression(spreadExpr) &&
            spreadExpr.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken &&
            boolBindings.size > 0) {
          const condVal = evaluateStaticBooleanCondition(spreadExpr.left, boolBindings);
          if (condVal === false) {
            continue;
          }
          if (condVal === true) {
            const right = unwrapExpr(spreadExpr.right);
            if (right && ts.isObjectLiteralExpression(right)) {
              const sub = extractEmotionObjectToCssTree(right, sf, ctx);
              if (sub.dynamicProps.length === 0 && sub.skipReasons.size === 0) {
                baseDecls.push(...sub.baseDecls);
                nestedBlocks.push(...sub.nestedBlocks);
                for (const t of sub.usedTokens) { usedTokens.add(t); }
                for (const k of sub.usedKeyframes) { usedKeyframes.add(k); }
                continue;
              }
              for (const r of sub.skipReasons) { skipReasons.add(r); }
              dynamicProps.push(prop);
              continue;
            }
          }
        }
        // `...EYEBROW`
        if (ts.isIdentifier(spreadExpr) && !shadowed.has(spreadExpr.text) && TYPOGRAPHY_SPECS.has(spreadExpr.text)) {
          baseDecls.push(...TYPOGRAPHY_SPECS.get(spreadExpr.text));
          usedTokens.add(spreadExpr.text);
          continue;
        }
        // `...TYPOGRAPHY.sans.label`
        if (ts.isPropertyAccessExpression(spreadExpr)) {
          const rootIdent = getPropertyChainRoot(spreadExpr);
          const raw = spreadExpr.getText(sf);
          if (rootIdent && !shadowed.has(rootIdent) && TYPOGRAPHY_SPECS.has(raw)) {
            baseDecls.push(...TYPOGRAPHY_SPECS.get(raw));
            usedTokens.add(rootIdent);
            continue;
          }
        }
        // `...reducedMotion({ ... })`
        if (ts.isCallExpression(spreadExpr) && ts.isIdentifier(spreadExpr.expression) &&
            spreadExpr.expression.text === "reducedMotion" && !shadowed.has("reducedMotion") &&
            spreadExpr.arguments.length === 1) {
          const arg0 = unwrapExpr(spreadExpr.arguments[0]);
          if (arg0 && ts.isObjectLiteralExpression(arg0)) {
            const sub = extractEmotionObjectToCssTree(arg0, sf, ctx);
            if (sub.dynamicProps.length === 0 && sub.skipReasons.size === 0) {
              nestedBlocks.push({
                selector: "@media (prefers-reduced-motion: reduce)",
                baseDecls: sub.baseDecls,
                nestedBlocks: sub.nestedBlocks
              });
              usedTokens.add("reducedMotion");
              for (const t of sub.usedTokens) { usedTokens.add(t); }
              for (const k of sub.usedKeyframes) { usedKeyframes.add(k); }
              continue;
            }
          }
        }
        // `...focusRing(theme, offset?)`
        const focusRes = resolveFocusRingCall(spreadExpr, shadowed);
        if (focusRes) {
          baseDecls.push(...focusRes.decls);
          for (const t of focusRes.usedTokens) { usedTokens.add(t); }
          continue;
        }
      }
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

    let val = unwrapExpr(prop.initializer);
    if (!val) {
      skipReasons.add("empty-value");
      dynamicProps.push(prop);
      continue;
    }

    // Resolve conditional nested object: `".sec-title h2": compact ? TYPOGRAPHY.sans.body : {}`
    if (ts.isConditionalExpression(val) && boolBindings.size > 0) {
      const condVal = evaluateStaticBooleanCondition(val.condition, boolBindings);
      if (condVal !== undefined) {
        val = unwrapExpr(condVal ? val.whenTrue : val.whenFalse);
        if (!val || val.kind === ts.SyntaxKind.UndefinedKeyword || val.kind === ts.SyntaxKind.NullKeyword) {
          continue;
        }
      }
    }

    // Nested selector / at-rule object OR `TYPOGRAPHY.*` token object on a selector key
    if (ts.isObjectLiteralExpression(val)) {
      if (isResponsiveBreakpointObject(val)) {
        skipReasons.add("responsive-breakpoint-object");
        dynamicProps.push(prop);
        continue;
      }
      const sub = extractEmotionObjectToCssTree(val, sf, ctx);
      if (sub.dynamicProps.length === 0 && sub.skipReasons.size === 0) {
        if (sub.baseDecls.length > 0 || sub.nestedBlocks.length > 0) {
          nestedBlocks.push({
            selector: key,
            baseDecls: sub.baseDecls,
            nestedBlocks: sub.nestedBlocks
          });
          for (const t of sub.usedTokens) { usedTokens.add(t); }
          for (const k of sub.usedKeyframes) { usedKeyframes.add(k); }
        }
        continue;
      }
      for (const r of sub.skipReasons) { skipReasons.add(r); }
      if (sub.skipReasons.size === 0) { skipReasons.add("nested-dynamic-rule"); }
      dynamicProps.push(prop);
      continue;
    }

    if (ts.isPropertyAccessExpression(val)) {
      const rootIdent = getPropertyChainRoot(val);
      const raw = val.getText(sf);
      if (rootIdent && !shadowed.has(rootIdent) && TYPOGRAPHY_SPECS.has(raw)) {
        nestedBlocks.push({
          selector: key,
          baseDecls: [...TYPOGRAPHY_SPECS.get(raw)],
          nestedBlocks: []
        });
        usedTokens.add(rootIdent);
        continue;
      }
    }

    const nestedFocus = resolveFocusRingCall(val, shadowed);
    if (nestedFocus && (key.startsWith("&") || key.startsWith(":") || key.startsWith("."))) {
      nestedBlocks.push({
        selector: key,
        baseDecls: nestedFocus.decls,
        nestedBlocks: []
      });
      for (const t of nestedFocus.usedTokens) { usedTokens.add(t); }
      continue;
    }

    const resolved = resolveEmotionCssValueNode(val, sf, key, ctx);
    if (resolved.ok) {
      if (!resolved.omit) {
        if (key === "size") {
          baseDecls.push(`width: ${resolved.value};`, `height: ${resolved.value};`);
        } else {
          baseDecls.push(`${cssPropForKey(key)}: ${resolved.value};`);
        }
      }
      if (resolved.usedTokens) {
        for (const t of resolved.usedTokens) { usedTokens.add(t); }
      }
      if (resolved.usedKeyframes) {
        for (const k of resolved.usedKeyframes) { usedKeyframes.add(k); }
      }
    } else {
      skipReasons.add(resolved.reason);
      dynamicProps.push(prop);
    }
  }

  return { baseDecls, nestedBlocks, dynamicProps, skipReasons, usedTokens, usedKeyframes };
}

/**
 * Parse a CSS block body string (from `css\`...\`` or `keyframes\`...\``) into
 * `{ declarations: Array<{ prop, value }>, blocks: Array<{ prelude, body }> }`.
 */
function parseRawCssBody(raw) {
  const stripped = raw.replace(/\/\*[\s\S]*?\*\//g, "");
  const declarations = [];
  const blocks = [];
  let i = 0;
  let start = 0;
  let parenDepth = 0;
  const len = stripped.length;

  const pushDecl = (chunk) => {
    const trimmed = chunk.trim();
    if (!trimmed) { return true; }
    let pDepth = 0;
    let colon = -1;
    for (let j = 0; j < trimmed.length; j++) {
      const c = trimmed[j];
      if (c === '"' || c === "'") {
        const q = c;
        j++;
        while (j < trimmed.length && trimmed[j] !== q) {
          if (trimmed[j] === "\\") { j++; }
          j++;
        }
        continue;
      }
      if (c === "(" || c === "[") { pDepth++; }
      else if (c === ")" || c === "]") { pDepth = Math.max(0, pDepth - 1); }
      else if (c === ":" && pDepth === 0) { colon = j; break; }
    }
    if (colon <= 0) { return false; }
    const prop = trimmed.slice(0, colon).trim().toLowerCase();
    const value = trimmed.slice(colon + 1).trim();
    if (!prop || !value) { return false; }
    declarations.push({ prop, value });
    return true;
  };

  while (i < len) {
    const ch = stripped[i];
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i++;
      while (i < len && stripped[i] !== quote) {
        if (stripped[i] === "\\") { i++; }
        i++;
      }
      if (i >= len) { return { ok: false, reason: "malformed-css-template" }; }
      i++;
      continue;
    }
    if (ch === "(" || ch === "[") { parenDepth++; i++; continue; }
    if (ch === ")" || ch === "]") { parenDepth = Math.max(0, parenDepth - 1); i++; continue; }
    if (ch === ";" && parenDepth === 0) {
      if (!pushDecl(stripped.slice(start, i))) {
        return { ok: false, reason: "malformed-css-template" };
      }
      i++;
      start = i;
      continue;
    }
    if (ch === "{" && parenDepth === 0) {
      const prelude = stripped.slice(start, i).trim();
      if (!prelude) { return { ok: false, reason: "malformed-css-template" }; }
      let depth = 1;
      const bodyStart = i + 1;
      i++;
      while (i < len && depth > 0) {
        const c = stripped[i];
        if (c === '"' || c === "'") {
          const q = c;
          i++;
          while (i < len && stripped[i] !== q) {
            if (stripped[i] === "\\") { i++; }
            i++;
          }
          i++;
          continue;
        }
        if (c === "{") { depth++; }
        else if (c === "}") { depth--; }
        i++;
      }
      if (depth !== 0) { return { ok: false, reason: "malformed-css-template" }; }
      blocks.push({ prelude, body: stripped.slice(bodyStart, i - 1) });
      start = i;
      continue;
    }
    if (ch === "}" && parenDepth === 0) {
      return { ok: false, reason: "malformed-css-template" };
    }
    i++;
  }

  if (parenDepth !== 0) { return { ok: false, reason: "malformed-css-template" }; }
  if (!pushDecl(stripped.slice(start))) {
    return { ok: false, reason: "malformed-css-template" };
  }
  return { ok: true, declarations, blocks };
}

function buildTreeFromRawCss(rawBody, validNtVars) {
  const parsed = parseRawCssBody(rawBody);
  if (!parsed.ok) { return parsed; }

  const baseDecls = [];
  const nestedBlocks = [];

  for (const { prop, value } of parsed.declarations) {
    const norm = normalizeEmotionCssStringValue(value, prop, validNtVars);
    if (!norm.ok) { return norm; }
    baseDecls.push(`${prop}: ${norm.value};`);
  }

  for (const blk of parsed.blocks) {
    if (/\.Mui[A-Za-z0-9_-]*/.test(blk.prelude)) {
      return { ok: false, reason: "mui-selector" };
    }
    const sub = buildTreeFromRawCss(blk.body, validNtVars);
    if (!sub.ok) { return sub; }
    if (sub.baseDecls.length > 0 || sub.nestedBlocks.length > 0) {
      nestedBlocks.push({
        selector: blk.prelude,
        baseDecls: sub.baseDecls,
        nestedBlocks: sub.nestedBlocks
      });
    }
  }

  return { ok: true, baseDecls, nestedBlocks };
}

function resolveTemplateLiteralToRawCss(tplNode, sf, ctx) {
  const usedTokens = new Set();
  const usedKeyframes = new Set();

  if (ts.isNoSubstitutionTemplateLiteral(tplNode)) {
    return { ok: true, rawCss: tplNode.text, usedTokens, usedKeyframes };
  }
  if (!ts.isTemplateExpression(tplNode)) {
    return { ok: false, reason: "tagged-template-css" };
  }

  let combined = tplNode.head.text;
  for (const span of tplNode.templateSpans) {
    const expr = unwrapExpr(span.expression);
    // Support `${theme.breakpoints.down("md")} { ... }` in template literals
    const bp = resolveThemeBreakpointCall(expr, sf, ctx.themeParamNames ?? new Set());
    if (bp) {
      combined += bp + span.literal.text;
      continue;
    }
    const sub = resolveEmotionCssValueNode(expr, sf, "color", ctx);
    if (!sub.ok) {
      return sub;
    }
    combined += sub.value + span.literal.text;
    if (sub.usedTokens) {
      for (const t of sub.usedTokens) { usedTokens.add(t); }
    }
    if (sub.usedKeyframes) {
      for (const k of sub.usedKeyframes) { usedKeyframes.add(k); }
    }
  }
  return { ok: true, rawCss: combined, usedTokens, usedKeyframes };
}

function extractCssTaggedTemplateToTree(tplExpr, sf, ctx) {
  const resolved = resolveTemplateLiteralToRawCss(tplExpr.template, sf, ctx);
  if (!resolved.ok) {
    return {
      baseDecls: [],
      nestedBlocks: [],
      dynamicProps: [tplExpr],
      skipReasons: new Set([resolved.reason]),
      usedTokens: new Set(),
      usedKeyframes: new Set()
    };
  }
  const tree = buildTreeFromRawCss(resolved.rawCss, ctx.validNtVars);
  if (!tree.ok) {
    return {
      baseDecls: [],
      nestedBlocks: [],
      dynamicProps: [tplExpr],
      skipReasons: new Set([tree.reason]),
      usedTokens: new Set(),
      usedKeyframes: new Set()
    };
  }
  return {
    baseDecls: tree.baseDecls,
    nestedBlocks: tree.nestedBlocks,
    dynamicProps: [],
    skipReasons: new Set(),
    usedTokens: resolved.usedTokens,
    usedKeyframes: resolved.usedKeyframes
  };
}

/**
 * Discover all `@emotion/react` `keyframes` declarations and parse convertible
 * ones into deterministic `@keyframes <cssName> { ... }` blocks.
 */
function collectKeyframesDefinitions(sf, keyframesLocalName, {
  relPath,
  validNtVars,
  exportedNames,
  useThemeLocals
}) {
  const allVars = new Set();
  const convertible = new Map(); // varName -> { name, cssName, stmt, scopeNode, stopLines, usedTokens }
  if (!keyframesLocalName) { return { allVars, convertible }; }

  function visit(node) {
    if (ts.isVariableStatement(node) && node.declarationList.declarations.length === 1) {
      const decl = node.declarationList.declarations[0];
      if (ts.isIdentifier(decl.name) && decl.initializer) {
        const init = unwrapExpr(decl.initializer);
        const isTagged = Boolean(
          init && ts.isTaggedTemplateExpression(init) &&
          ts.isIdentifier(init.tag) && init.tag.text === keyframesLocalName
        );
        const isCall = Boolean(
          init && ts.isCallExpression(init) &&
          ts.isIdentifier(init.expression) && init.expression.text === keyframesLocalName
        );
        if (isTagged || isCall) {
          const varName = decl.name.text;
          allVars.add(varName);
          const isExported = hasExportModifier(node) || exportedNames.has(varName);
          if (!isExported) {
            const cssName = buildDeterministicClassName(relPath, `kf-${varName}`);
            const scope = findEnclosingFunctionOrSource(node);
            const scopeTheme = collectScopeUseThemeVar(scope, useThemeLocals);
            const themeParamNames = new Set(scopeTheme ? [scopeTheme.name] : []);

            if (isCall && init.arguments.length === 1) {
              const arg0 = unwrapExpr(init.arguments[0]);
              if (arg0 && ts.isObjectLiteralExpression(arg0)) {
                const stopLines = [];
                const usedTokens = new Set();
                let ok = arg0.properties.length > 0;
                for (const prop of arg0.properties) {
                  if (!ts.isPropertyAssignment(prop)) { ok = false; break; }
                  const stopKey = propertyKey(prop.name);
                  const stopVal = unwrapExpr(prop.initializer);
                  if (!stopKey || !stopVal || !ts.isObjectLiteralExpression(stopVal)) {
                    ok = false;
                    break;
                  }
                  const sub = extractEmotionObjectToCssTree(stopVal, sf, {
                    themeParamNames,
                    validNtVars
                  });
                  if (sub.dynamicProps.length > 0 || sub.skipReasons.size > 0 ||
                      sub.nestedBlocks.length > 0 || sub.baseDecls.length === 0) {
                    ok = false;
                    break;
                  }
                  for (const t of sub.usedTokens) { usedTokens.add(t); }
                  stopLines.push(`    ${stopKey} {`);
                  for (const d of sub.baseDecls) {
                    stopLines.push(`      ${d}`);
                  }
                  stopLines.push("    }");
                }
                if (ok && stopLines.length > 0) {
                  convertible.set(varName, {
                    name: varName,
                    cssName,
                    stmt: node,
                    scopeNode: scope,
                    stopLines,
                    usedTokens
                  });
                }
              }
            } else if (isTagged) {
              const resolved = resolveTemplateLiteralToRawCss(init.template, sf, {
                themeParamNames,
                validNtVars
              });
              if (resolved.ok) {
                const parsed = parseRawCssBody(resolved.rawCss);
                if (parsed.ok && parsed.declarations.length === 0 && parsed.blocks.length > 0) {
                  const stopLines = [];
                  let ok = true;
                  for (const blk of parsed.blocks) {
                    const sub = buildTreeFromRawCss(blk.body, validNtVars);
                    if (!sub.ok || sub.nestedBlocks.length > 0 || sub.baseDecls.length === 0) {
                      ok = false;
                      break;
                    }
                    stopLines.push(`    ${blk.prelude} {`);
                    for (const d of sub.baseDecls) {
                      stopLines.push(`      ${d}`);
                    }
                    stopLines.push("    }");
                  }
                  if (ok && stopLines.length > 0) {
                    convertible.set(varName, {
                      name: varName,
                      cssName,
                      stmt: node,
                      scopeNode: scope,
                      stopLines,
                      usedTokens: resolved.usedTokens
                    });
                  }
                }
              }
            }
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sf);
  return { allVars, convertible };
}

function isCssCall(expr, cssLocalName) {
  if (!expr || !cssLocalName) { return false; }
  return ts.isCallExpression(expr) && ts.isIdentifier(expr.expression) && expr.expression.text === cssLocalName;
}

function isCssTaggedTemplate(expr, cssLocalName) {
  if (!expr || !cssLocalName) { return false; }
  return ts.isTaggedTemplateExpression(expr) && ts.isIdentifier(expr.tag) && expr.tag.text === cssLocalName;
}

function unwrapSingleReturnBlock(body) {
  if (!ts.isBlock(body)) { return unwrapExpr(body); }
  if (body.statements.length !== 1) { return undefined; }
  const stmt = body.statements[0];
  if (!ts.isReturnStatement(stmt) || !stmt.expression) { return undefined; }
  return unwrapExpr(stmt.expression);
}

function isUseThemeCall(expr, useThemeLocals) {
  const unwrapped = unwrapExpr(expr);
  return Boolean(
    unwrapped &&
    ts.isCallExpression(unwrapped) &&
    ts.isIdentifier(unwrapped.expression) &&
    useThemeLocals.has(unwrapped.expression.text) &&
    unwrapped.arguments.length === 0
  );
}

function findEnclosingFunctionOrSource(node) {
  let cur = node.parent;
  while (cur) {
    if (
      ts.isFunctionDeclaration(cur) ||
      ts.isFunctionExpression(cur) ||
      ts.isArrowFunction(cur) ||
      ts.isMethodDeclaration(cur) ||
      ts.isSourceFile(cur)
    ) {
      return cur;
    }
    cur = cur.parent;
  }
  return undefined;
}

function collectScopeUseThemeVar(scopeNode, useThemeLocals) {
  if (!scopeNode || ts.isSourceFile(scopeNode) || !scopeNode.body || !ts.isBlock(scopeNode.body)) {
    return undefined;
  }
  for (const stmt of scopeNode.body.statements) {
    if (ts.isVariableStatement(stmt) && stmt.declarationList.declarations.length === 1) {
      const decl = stmt.declarationList.declarations[0];
      if (ts.isIdentifier(decl.name) && decl.initializer && isUseThemeCall(decl.initializer, useThemeLocals)) {
        return { name: decl.name.text, stmt, decl };
      }
    }
  }
  return undefined;
}

function removeStatementSpan(stmt, text, sf) {
  let start = stmt.getStart(sf);
  let end = stmt.getEnd();
  let lineStart = start;
  while (lineStart > 0 && (text[lineStart - 1] === " " || text[lineStart - 1] === "\t")) {
    lineStart--;
  }
  if (lineStart === 0 || text[lineStart - 1] === "\n") {
    start = lineStart;
  }
  if (text[end] === "\r" && text[end + 1] === "\n") { end += 2; }
  else if (text[end] === "\n") { end += 1; }
  if (text[end] === "\r" && text[end + 1] === "\n") { end += 2; }
  else if (text[end] === "\n") { end += 1; }
  return { start, end };
}

function removeAttrSpan(attr, text, sf) {
  let start = attr.getStart(sf);
  const end = attr.getEnd();
  if (start > 0 && text[start - 1] === " ") {
    start -= 1;
  }
  return { start, end };
}

function collectIdentifierReferences(scopeNode, identName, excludeNode) {
  const refs = [];
  function visit(node) {
    if (node === excludeNode) { return; }
    if (ts.isImportDeclaration(node)) { return; }
    if (ts.isIdentifier(node) && node.text === identName) {
      const p = node.parent;
      const isNonRef =
        (ts.isPropertyAccessExpression(p) && p.name === node) ||
        (ts.isPropertyAssignment(p) && p.name === node) ||
        (ts.isMethodDeclaration(p) && p.name === node) ||
        (ts.isPropertySignature(p) && p.name === node) ||
        (ts.isJsxAttribute(p) && p.name === node) ||
        (ts.isParameter(p) && p.name === node) ||
        (ts.isVariableDeclaration(p) && p.name === node) ||
        (ts.isFunctionDeclaration(p) && p.name === node) ||
        (ts.isTypeReferenceNode(p) && p.typeName === node);
      if (!isNonRef) {
        refs.push(node);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(scopeNode);
  return refs;
}

function isBooleanParameter(param) {
  if (!ts.isIdentifier(param.name)) { return false; }
  if (param.type && param.type.kind === ts.SyntaxKind.BooleanKeyword) { return true; }
  if (param.initializer) {
    const init = unwrapExpr(param.initializer);
    if (init && (init.kind === ts.SyntaxKind.TrueKeyword || init.kind === ts.SyntaxKind.FalseKeyword)) {
      return true;
    }
  }
  return false;
}

function getParamDefaultBoolean(param) {
  if (!param.initializer) { return undefined; }
  const init = unwrapExpr(param.initializer);
  if (init?.kind === ts.SyntaxKind.TrueKeyword) { return true; }
  if (init?.kind === ts.SyntaxKind.FalseKeyword) { return false; }
  return undefined;
}

function parseDeclProp(decl) {
  const idx = decl.indexOf(":");
  if (idx === -1) { return undefined; }
  return decl.slice(0, idx).trim();
}

/**
 * Compute the CSS diff tree (`trueTree` minus identical entries in `falseTree`).
 * Returns `{ ok: true, tree, isEmpty }` if every property removed/changed in `trueTree`
 * can be safely represented as an override modifier class on top of `falseTree`.
 */
function diffCssTrees(falseTree, trueTree) {
  const falseDeclMap = new Map();
  for (const d of falseTree.baseDecls) {
    const p = parseDeclProp(d);
    if (p) { falseDeclMap.set(p, d); }
  }
  const trueDeclMap = new Map();
  for (const d of trueTree.baseDecls) {
    const p = parseDeclProp(d);
    if (p) { trueDeclMap.set(p, d); }
  }

  // If a declaration exists in falseTree but is completely absent in trueTree,
  // a single additive modifier class cannot unset it reliably.
  for (const prop of falseDeclMap.keys()) {
    if (!trueDeclMap.has(prop)) {
      return { ok: false };
    }
  }

  const diffDecls = [];
  for (const d of trueTree.baseDecls) {
    const p = parseDeclProp(d);
    if (!p || falseDeclMap.get(p) !== d) {
      diffDecls.push(d);
    }
  }

  const falseBlocksBySel = new Map();
  for (const b of falseTree.nestedBlocks) {
    falseBlocksBySel.set(b.selector, b);
  }
  const trueBlocksBySel = new Map();
  for (const b of trueTree.nestedBlocks) {
    trueBlocksBySel.set(b.selector, b);
  }

  for (const sel of falseBlocksBySel.keys()) {
    if (!trueBlocksBySel.has(sel)) {
      return { ok: false };
    }
  }

  const diffBlocks = [];
  for (const b of trueTree.nestedBlocks) {
    const fb = falseBlocksBySel.get(b.selector);
    if (!fb) {
      diffBlocks.push(b);
    } else {
      const sub = diffCssTrees(fb, b);
      if (!sub.ok) { return { ok: false }; }
      if (!sub.isEmpty) {
        diffBlocks.push({
          selector: b.selector,
          baseDecls: sub.tree.baseDecls,
          nestedBlocks: sub.tree.nestedBlocks
        });
      }
    }
  }

  const isEmpty = diffDecls.length === 0 && diffBlocks.length === 0;
  return {
    ok: true,
    isEmpty,
    tree: { baseDecls: diffDecls, nestedBlocks: diffBlocks }
  };
}

function analyzeMultiArgBooleanStyleFn(declName, fnNode, arg0, stmt, sf, baseInfo, {
  enclosingScope,
  scopeTheme,
  keyframesMap,
  keyframesVars,
  validNtVars
}) {
  if (fnNode.parameters.length !== 2) {
    return { ...baseInfo, status: "skipped", reason: "multi-arg-style-fn" };
  }
  const p0 = fnNode.parameters[0];
  const p1 = fnNode.parameters[1];
  if (!ts.isIdentifier(p0.name) || !ts.isIdentifier(p1.name)) {
    return { ...baseInfo, status: "skipped", reason: "multi-arg-style-fn" };
  }

  const flagName = p1.name.text;
  const flagRefs = collectIdentifierReferences(arg0, flagName, undefined);

  const themeParamNames = new Set(scopeTheme ? [scopeTheme.name] : []);
  themeParamNames.add(p0.name.text);

  // Case A: Second parameter is completely unused (e.g. `(theme: Theme, _isRunning: boolean)`)
  if (flagRefs.length === 0) {
    const tree = extractEmotionObjectToCssTree(arg0, sf, {
      themeParamNames,
      validNtVars,
      keyframesMap,
      keyframesVars
    });
    if (tree.dynamicProps.length > 0 || tree.skipReasons.size > 0 ||
        (tree.baseDecls.length === 0 && tree.nestedBlocks.length === 0)) {
      const reason = tree.skipReasons.has("mui-selector")
        ? "mui-selector"
        : [...tree.skipReasons][0] ?? "empty-or-dynamic-style";
      return { ...baseInfo, status: "skipped", reason, reasons: [...tree.skipReasons] };
    }
    return {
      ...baseInfo,
      status: "candidate",
      kind: "theme-fn-unused-extra",
      paramCount: 2,
      scopeNode: enclosingScope,
      usesScopeTheme: false,
      tree,
      usedTokens: tree.usedTokens,
      usedKeyframes: tree.usedKeyframes
    };
  }

  // Case B: Second parameter is a boolean flag -> evaluate false (base) & true (modifier)
  if (!isBooleanParameter(p1)) {
    return { ...baseInfo, status: "skipped", reason: "multi-arg-style-fn" };
  }

  const falseTree = extractEmotionObjectToCssTree(arg0, sf, {
    themeParamNames,
    validNtVars,
    keyframesMap,
    keyframesVars,
    boolBindings: new Map([[flagName, false]])
  });
  if (falseTree.dynamicProps.length > 0 || falseTree.skipReasons.size > 0 ||
      (falseTree.baseDecls.length === 0 && falseTree.nestedBlocks.length === 0)) {
    const reason = falseTree.skipReasons.has("mui-selector")
      ? "mui-selector"
      : [...falseTree.skipReasons][0] ?? "multi-arg-style-fn";
    return { ...baseInfo, status: "skipped", reason, reasons: [...falseTree.skipReasons] };
  }

  const trueTree = extractEmotionObjectToCssTree(arg0, sf, {
    themeParamNames,
    validNtVars,
    keyframesMap,
    keyframesVars,
    boolBindings: new Map([[flagName, true]])
  });
  if (trueTree.dynamicProps.length > 0 || trueTree.skipReasons.size > 0 ||
      (trueTree.baseDecls.length === 0 && trueTree.nestedBlocks.length === 0)) {
    const reason = trueTree.skipReasons.has("mui-selector")
      ? "mui-selector"
      : [...trueTree.skipReasons][0] ?? "multi-arg-style-fn";
    return { ...baseInfo, status: "skipped", reason, reasons: [...trueTree.skipReasons] };
  }

  const diff = diffCssTrees(falseTree, trueTree);
  if (!diff.ok) {
    return { ...baseInfo, status: "skipped", reason: "multi-arg-style-fn" };
  }

  const usedTokens = new Set([...falseTree.usedTokens, ...trueTree.usedTokens]);
  const usedKeyframes = new Set([...falseTree.usedKeyframes, ...trueTree.usedKeyframes]);

  if (diff.isEmpty) {
    return {
      ...baseInfo,
      status: "candidate",
      kind: "theme-fn-unused-extra",
      paramCount: 2,
      scopeNode: enclosingScope,
      usesScopeTheme: false,
      tree: falseTree,
      usedTokens,
      usedKeyframes
    };
  }

  return {
    ...baseInfo,
    status: "candidate",
    kind: "theme-bool-fn",
    paramCount: 2,
    boolParamName: flagName,
    boolDefault: getParamDefaultBoolean(p1),
    scopeNode: enclosingScope,
    usesScopeTheme: false,
    tree: falseTree,
    modTree: diff.tree,
    usedTokens,
    usedKeyframes
  };
}

function analyzeCssDefinition(declName, initExpr, stmt, sf, {
  cssLocalName,
  keyframesMap,
  keyframesVars,
  useThemeLocals,
  validNtVars,
  exportedNames,
  isExported,
  jsxReferencedStyleNames
}) {
  const { line } = sf.getLineAndCharacterOfPosition(stmt.getStart(sf));
  const baseInfo = { name: declName, line: line + 1, stmt };

  const expr = unwrapExpr(initExpr);
  if (!expr) { return undefined; }

  const enclosingScope = findEnclosingFunctionOrSource(stmt);
  const scopeTheme = collectScopeUseThemeVar(enclosingScope, useThemeLocals);

  // Case 1: Static `const foo = css({ ... })` (may use enclosing component `theme`)
  if (isCssCall(expr, cssLocalName)) {
    if (isExported || exportedNames.has(declName)) {
      return { ...baseInfo, status: "skipped", reason: "exported-style" };
    }
    if (expr.arguments.length !== 1) {
      return { ...baseInfo, status: "skipped", reason: "multi-arg-css-call" };
    }
    const arg0 = unwrapExpr(expr.arguments[0]);
    if (!arg0 || !ts.isObjectLiteralExpression(arg0)) {
      return { ...baseInfo, status: "skipped", reason: "non-object-css-arg" };
    }
    const themeParamNames = new Set(scopeTheme ? [scopeTheme.name] : []);
    const tree = extractEmotionObjectToCssTree(arg0, sf, {
      themeParamNames,
      validNtVars,
      keyframesMap,
      keyframesVars
    });
    if (tree.dynamicProps.length > 0 || tree.skipReasons.size > 0 ||
        (tree.baseDecls.length === 0 && tree.nestedBlocks.length === 0)) {
      const reason = tree.skipReasons.has("mui-selector")
        ? "mui-selector"
        : [...tree.skipReasons][0] ?? "empty-or-dynamic-style";
      return { ...baseInfo, status: "skipped", reason, reasons: [...tree.skipReasons] };
    }
    return {
      ...baseInfo,
      status: "candidate",
      kind: "static",
      scopeNode: enclosingScope,
      usesScopeTheme: Boolean(scopeTheme),
      tree,
      usedTokens: tree.usedTokens,
      usedKeyframes: tree.usedKeyframes
    };
  }

  // Case 1b: Tagged template `const foo = css\`...\``
  if (isCssTaggedTemplate(expr, cssLocalName)) {
    if (isExported || exportedNames.has(declName)) {
      return { ...baseInfo, status: "skipped", reason: "exported-style" };
    }
    const themeParamNames = new Set(scopeTheme ? [scopeTheme.name] : []);
    const tree = extractCssTaggedTemplateToTree(expr, sf, {
      themeParamNames,
      validNtVars,
      keyframesMap,
      keyframesVars
    });
    if (tree.dynamicProps.length > 0 || tree.skipReasons.size > 0 ||
        (tree.baseDecls.length === 0 && tree.nestedBlocks.length === 0)) {
      const reason = tree.skipReasons.has("mui-selector")
        ? "mui-selector"
        : [...tree.skipReasons][0] ?? "tagged-template-css";
      return { ...baseInfo, status: "skipped", reason };
    }
    return {
      ...baseInfo,
      status: "candidate",
      kind: "static",
      scopeNode: enclosingScope,
      usesScopeTheme: Boolean(scopeTheme),
      tree,
      usedTokens: tree.usedTokens,
      usedKeyframes: tree.usedKeyframes
    };
  }

  // Case 2: Theme arrow function `const foo = (theme: Theme) => css({ ... })`
  // or plain object style function `const foo = (theme: Theme) => ({ ... })` when referenced by JSX `css={...}`
  if (ts.isArrowFunction(expr) || ts.isFunctionExpression(expr)) {
    const bodyExpr = unwrapSingleReturnBlock(expr.body);
    const bodyIsCss = bodyExpr && (isCssCall(bodyExpr, cssLocalName) || isCssTaggedTemplate(bodyExpr, cssLocalName));
    const bodyIsPlainStyleObj = Boolean(
      !bodyIsCss &&
      bodyExpr &&
      ts.isObjectLiteralExpression(bodyExpr) &&
      jsxReferencedStyleNames.has(declName)
    );

    if (!bodyIsCss && !bodyIsPlainStyleObj) {
      let returnsCss = false;
      if (ts.isBlock(expr.body)) {
        const scanReturns = (n) => {
          if (returnsCss) { return; }
          if (n !== expr.body && (ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isFunctionDeclaration(n))) {
            return;
          }
          if (ts.isReturnStatement(n) && n.expression) {
            const ret = unwrapExpr(n.expression);
            if (isCssCall(ret, cssLocalName) || isCssTaggedTemplate(ret, cssLocalName)) {
              returnsCss = true;
              return;
            }
          }
          ts.forEachChild(n, scanReturns);
        };
        scanReturns(expr.body);
      }
      if (!returnsCss) { return undefined; }
      if (isExported || exportedNames.has(declName)) {
        return { ...baseInfo, status: "skipped", reason: "exported-style" };
      }
      return {
        ...baseInfo,
        status: "skipped",
        reason: expr.parameters.length > 1 ? "multi-arg-style-fn" : "complex-function-body"
      };
    }

    if (isExported || exportedNames.has(declName)) {
      return { ...baseInfo, status: "skipped", reason: "exported-style" };
    }

    if (isCssTaggedTemplate(bodyExpr, cssLocalName)) {
      if (expr.parameters.length > 1) {
        return { ...baseInfo, status: "skipped", reason: "multi-arg-style-fn" };
      }
      const themeParamNames = new Set(scopeTheme ? [scopeTheme.name] : []);
      if (expr.parameters.length === 1) {
        if (!ts.isIdentifier(expr.parameters[0].name)) {
          return { ...baseInfo, status: "skipped", reason: "destructured-param-style-fn" };
        }
        themeParamNames.add(expr.parameters[0].name.text);
      }
      const tree = extractCssTaggedTemplateToTree(bodyExpr, sf, {
        themeParamNames,
        validNtVars,
        keyframesMap,
        keyframesVars
      });
      if (tree.dynamicProps.length > 0 || tree.skipReasons.size > 0 ||
          (tree.baseDecls.length === 0 && tree.nestedBlocks.length === 0)) {
        const reason = tree.skipReasons.has("mui-selector")
          ? "mui-selector"
          : [...tree.skipReasons][0] ?? "tagged-template-css";
        return { ...baseInfo, status: "skipped", reason };
      }
      return {
        ...baseInfo,
        status: "candidate",
        kind: expr.parameters.length === 1 ? "theme-fn" : "zero-arg-fn",
        scopeNode: enclosingScope,
        usesScopeTheme: false,
        tree,
        usedTokens: tree.usedTokens,
        usedKeyframes: tree.usedKeyframes
      };
    }

    const arg0 = bodyIsPlainStyleObj
      ? bodyExpr
      : (bodyExpr.arguments.length === 1 ? unwrapExpr(bodyExpr.arguments[0]) : undefined);
    if (!bodyIsPlainStyleObj && bodyExpr.arguments.length !== 1) {
      return { ...baseInfo, status: "skipped", reason: "multi-arg-css-call" };
    }
    if (!arg0 || !ts.isObjectLiteralExpression(arg0)) {
      return { ...baseInfo, status: "skipped", reason: "non-object-css-arg" };
    }

    if (expr.parameters.length > 1) {
      return analyzeMultiArgBooleanStyleFn(declName, expr, arg0, stmt, sf, baseInfo, {
        enclosingScope,
        scopeTheme,
        keyframesMap,
        keyframesVars,
        validNtVars
      });
    }

    const themeParamNames = new Set(scopeTheme ? [scopeTheme.name] : []);
    if (expr.parameters.length === 1) {
      const param = expr.parameters[0];
      if (!ts.isIdentifier(param.name)) {
        return { ...baseInfo, status: "skipped", reason: "destructured-param-style-fn" };
      }
      themeParamNames.add(param.name.text);
    }

    const tree = extractEmotionObjectToCssTree(arg0, sf, {
      themeParamNames,
      validNtVars,
      keyframesMap,
      keyframesVars
    });
    if (tree.dynamicProps.length > 0 || tree.skipReasons.size > 0 ||
        (tree.baseDecls.length === 0 && tree.nestedBlocks.length === 0)) {
      const reason = tree.skipReasons.has("mui-selector")
        ? "mui-selector"
        : [...tree.skipReasons][0] ?? "empty-or-dynamic-style";
      return { ...baseInfo, status: "skipped", reason, reasons: [...tree.skipReasons] };
    }

    return {
      ...baseInfo,
      status: "candidate",
      kind: expr.parameters.length === 1 ? "theme-fn" : "zero-arg-fn",
      scopeNode: enclosingScope,
      usesScopeTheme: false,
      tree,
      usedTokens: tree.usedTokens,
      usedKeyframes: tree.usedKeyframes
    };
  }

  // Case 3: Plain object `const foo = { ... }` ONLY when referenced by JSX `css={foo}`
  if (ts.isObjectLiteralExpression(expr) && jsxReferencedStyleNames.has(declName)) {
    if (isExported || exportedNames.has(declName)) {
      return { ...baseInfo, status: "skipped", reason: "exported-style" };
    }
    const themeParamNames = new Set(scopeTheme ? [scopeTheme.name] : []);
    const tree = extractEmotionObjectToCssTree(expr, sf, {
      themeParamNames,
      validNtVars,
      keyframesMap,
      keyframesVars
    });
    if (tree.dynamicProps.length > 0 || tree.skipReasons.size > 0 ||
        (tree.baseDecls.length === 0 && tree.nestedBlocks.length === 0)) {
      return undefined;
    }
    return {
      ...baseInfo,
      status: "candidate",
      kind: "static",
      scopeNode: enclosingScope,
      usesScopeTheme: Boolean(scopeTheme),
      tree,
      usedTokens: tree.usedTokens,
      usedKeyframes: tree.usedKeyframes
    };
  }

  return undefined;
}

/**
 * Analyze a local alias wrapping a style function call:
 * - `const buttonCss = useMemo(() => fooStyles(theme), [theme])`
 * - `const buttonCss = useMemo(() => fooStyles(theme, isActive), [theme, isActive])`
 * - `const viewerStyles = fooStyles(theme)`
 * - `const viewerStyles = fooStyles(theme, isActive)`
 * - `const localCss = useMemo(() => css({ ... }), [theme])`
 */
function analyzeStyleCallAlias(declName, initExpr, stmt, sf, {
  cssLocalName,
  keyframesMap,
  keyframesVars,
  useMemoLocals,
  useThemeLocals,
  validNtVars,
  exportedNames,
  isExported,
  definitionsByName,
  jsxReferencedStyleNames
}) {
  const expr = unwrapExpr(initExpr);
  if (!expr || !ts.isCallExpression(expr)) { return undefined; }

  const matchTargetCall = (callExpr, isUseMemo) => {
    if (!ts.isCallExpression(callExpr) || !ts.isIdentifier(callExpr.expression)) { return undefined; }
    const targetDef = definitionsByName.get(callExpr.expression.text);
    if (!targetDef || targetDef.status !== "candidate") { return undefined; }

    if ((targetDef.kind === "theme-fn" || targetDef.kind === "zero-arg-fn") && callExpr.arguments.length <= 1) {
      return {
        name: declName,
        stmt,
        scopeNode: findEnclosingFunctionOrSource(stmt),
        wrapsDefName: targetDef.name,
        callIdentNode: callExpr.expression,
        isMemoWrapper: true,
        isUseMemo
      };
    }
    if ((targetDef.kind === "theme-bool-fn" || targetDef.kind === "theme-fn-unused-extra") &&
        (callExpr.arguments.length === 1 || callExpr.arguments.length === 2)) {
      const boolArgText = callExpr.arguments.length === 2 ? callExpr.arguments[1].getText(sf) : undefined;
      return {
        name: declName,
        stmt,
        scopeNode: findEnclosingFunctionOrSource(stmt),
        wrapsDefName: targetDef.name,
        callIdentNode: callExpr.expression,
        boolArgText,
        isMemoWrapper: true,
        isUseMemo
      };
    }
    return undefined;
  };

  // Pattern 0: Direct call alias `const viewerStyles = fooStyles(theme, ...)`
  const direct = matchTargetCall(expr, false);
  if (direct) { return direct; }

  const isUseMemo =
    (ts.isIdentifier(expr.expression) && useMemoLocals.has(expr.expression.text)) ||
    (ts.isPropertyAccessExpression(expr.expression) && expr.expression.name.text === "useMemo");
  if (!isUseMemo || expr.arguments.length < 1) { return undefined; }

  const factory = unwrapExpr(expr.arguments[0]);
  if (!factory || !(ts.isArrowFunction(factory) || ts.isFunctionExpression(factory)) || factory.parameters.length !== 0) {
    return undefined;
  }
  const returned = unwrapSingleReturnBlock(factory.body);
  if (!returned) { return undefined; }

  // Pattern A: `useMemo(() => fooStyles(theme, ...), [theme, ...])`
  const memoWrap = matchTargetCall(returned, true);
  if (memoWrap) { return memoWrap; }

  // Pattern B: `useMemo(() => css({ ... }), [theme])`
  if (isCssCall(returned, cssLocalName) || isCssTaggedTemplate(returned, cssLocalName)) {
    const res = analyzeCssDefinition(declName, returned, stmt, sf, {
      cssLocalName,
      keyframesMap,
      keyframesVars,
      useThemeLocals,
      validNtVars,
      exportedNames,
      isExported,
      jsxReferencedStyleNames
    });
    if (res && res.status === "candidate") {
      return { ...res, isUseMemoDirect: true };
    }
    return res;
  }

  return undefined;
}

function getJsxElementOfAttribute(attr) {
  let cur = attr.parent;
  while (cur) {
    if (ts.isJsxOpeningElement(cur) || ts.isJsxSelfClosingElement(cur)) {
      return cur;
    }
    cur = cur.parent;
  }
  return undefined;
}

function buildBoolFnClassParts(def, boolArgText) {
  const parts = [{ kind: "static", value: def.className }];
  if (def.kind !== "theme-bool-fn" || !def.modClassName) {
    return parts;
  }
  const trimmed = boolArgText?.trim();
  if (!trimmed) {
    if (def.boolDefault === true) {
      parts.push({ kind: "static", value: def.modClassName });
    }
    return parts;
  }
  if (trimmed === "false") {
    return parts;
  }
  if (trimmed === "true") {
    parts.push({ kind: "static", value: def.modClassName });
    return parts;
  }
  parts.push({ kind: "expr", code: `(${trimmed} && ${JSON.stringify(def.modClassName)})` });
  return parts;
}

/**
 * Evaluate a JSX `css={expr}` expression into className parts when EVERY
 * referenced style is in `convertibleMap` (or is an inline `css({...})` / `{...}` we can convert).
 */
function resolveJsxCssAttributeExpr(expr, sf, {
  convertibleMap,
  memoAliasMap,
  memoInfoMap,
  cssLocalName,
  keyframesMap,
  keyframesVars,
  validNtVars,
  scopeThemeName,
  inlineCounterRef,
  relPath
}) {
  const unwrapped = unwrapExpr(expr);
  if (!unwrapped) { return { ok: false, reason: "empty-css-expr" }; }

  // 1. Direct identifier: `css={panelStyles}` or `css={buttonCss}`
  if (ts.isIdentifier(unwrapped)) {
    const name = unwrapped.text;
    const targetName = memoAliasMap.get(name) ?? name;
    const def = convertibleMap.get(targetName);
    if (def && (def.kind === "static" || memoAliasMap.has(name))) {
      const memoInfo = memoInfoMap?.get(name);
      const parts = def.kind === "theme-bool-fn"
        ? buildBoolFnClassParts(def, memoInfo?.boolArgText)
        : [{ kind: "static", value: def.className }];
      return {
        ok: true,
        parts,
        usedDefs: [targetName],
        usedMemos: memoAliasMap.has(name) ? [name] : [],
        inlineRules: []
      };
    }
    return { ok: false, reason: "unconvertible-style-ref" };
  }

  // 1b. Inline plain object literal: `css={{ display: "flex", ... }}`
  if (ts.isObjectLiteralExpression(unwrapped)) {
    const themeParamNames = new Set(scopeThemeName ? [scopeThemeName] : []);
    const tree = extractEmotionObjectToCssTree(unwrapped, sf, {
      themeParamNames,
      validNtVars,
      keyframesMap,
      keyframesVars
    });
    if (tree.dynamicProps.length > 0 || tree.skipReasons.size > 0 ||
        (tree.baseDecls.length === 0 && tree.nestedBlocks.length === 0)) {
      const reason = tree.skipReasons.has("mui-selector")
        ? "mui-selector"
        : [...tree.skipReasons][0] ?? "dynamic-inline-css";
      return { ok: false, reason };
    }
    inlineCounterRef.count++;
    const className = buildDeterministicClassName(relPath, `inline-${inlineCounterRef.count}`);
    return {
      ok: true,
      parts: [{ kind: "static", value: className }],
      usedDefs: [],
      usedMemos: [],
      inlineRules: [{ className, tree, usedTokens: tree.usedTokens, usedKeyframes: tree.usedKeyframes }]
    };
  }

  // 1c. Inline tagged template: `css={css\`...\`}`
  if (isCssTaggedTemplate(unwrapped, cssLocalName)) {
    const themeParamNames = new Set(scopeThemeName ? [scopeThemeName] : []);
    const tree = extractCssTaggedTemplateToTree(unwrapped, sf, {
      themeParamNames,
      validNtVars,
      keyframesMap,
      keyframesVars
    });
    if (tree.dynamicProps.length > 0 || tree.skipReasons.size > 0 ||
        (tree.baseDecls.length === 0 && tree.nestedBlocks.length === 0)) {
      const reason = tree.skipReasons.has("mui-selector")
        ? "mui-selector"
        : [...tree.skipReasons][0] ?? "tagged-template-css";
      return { ok: false, reason };
    }
    inlineCounterRef.count++;
    const className = buildDeterministicClassName(relPath, `inline-${inlineCounterRef.count}`);
    return {
      ok: true,
      parts: [{ kind: "static", value: className }],
      usedDefs: [],
      usedMemos: [],
      inlineRules: [{ className, tree, usedTokens: tree.usedTokens, usedKeyframes: tree.usedKeyframes }]
    };
  }

  // 2. Call expression: `css={panelStyles(theme)}` OR `css={panelStyles(theme, flag)}` OR inline `css={css({ ... })}`
  if (ts.isCallExpression(unwrapped)) {
    if (ts.isIdentifier(unwrapped.expression)) {
      const callee = unwrapped.expression.text;
      // Inline `css={css({ ... })}`
      if (callee === cssLocalName && unwrapped.arguments.length === 1) {
        const arg0 = unwrapExpr(unwrapped.arguments[0]);
        if (!arg0 || !ts.isObjectLiteralExpression(arg0)) {
          return { ok: false, reason: "non-object-inline-css" };
        }
        const themeParamNames = new Set(scopeThemeName ? [scopeThemeName] : []);
        const tree = extractEmotionObjectToCssTree(arg0, sf, {
          themeParamNames,
          validNtVars,
          keyframesMap,
          keyframesVars
        });
        if (tree.dynamicProps.length > 0 || tree.skipReasons.size > 0 ||
            (tree.baseDecls.length === 0 && tree.nestedBlocks.length === 0)) {
          const reason = tree.skipReasons.has("mui-selector")
            ? "mui-selector"
            : [...tree.skipReasons][0] ?? "dynamic-inline-css";
          return { ok: false, reason };
        }
        inlineCounterRef.count++;
        const className = buildDeterministicClassName(relPath, `inline-${inlineCounterRef.count}`);
        return {
          ok: true,
          parts: [{ kind: "static", value: className }],
          usedDefs: [],
          usedMemos: [],
          inlineRules: [{ className, tree, usedTokens: tree.usedTokens, usedKeyframes: tree.usedKeyframes }]
        };
      }

      // Style function call `css={fooStyles(theme)}` or `css={fooStyles(theme, isActive)}`
      const def = convertibleMap.get(callee);
      if (def) {
        if ((def.kind === "theme-fn" && unwrapped.arguments.length === 1) ||
            (def.kind === "zero-arg-fn" && unwrapped.arguments.length === 0)) {
          return {
            ok: true,
            parts: [{ kind: "static", value: def.className }],
            usedDefs: [callee],
            usedMemos: [],
            inlineRules: []
          };
        }
        if ((def.kind === "theme-bool-fn" || def.kind === "theme-fn-unused-extra") &&
            (unwrapped.arguments.length === 1 || unwrapped.arguments.length === 2)) {
          const boolArgText = unwrapped.arguments.length === 2 ? unwrapped.arguments[1].getText(sf) : undefined;
          return {
            ok: true,
            parts: buildBoolFnClassParts(def, boolArgText),
            usedDefs: [callee],
            usedMemos: [],
            inlineRules: []
          };
        }
      }
    }
    return { ok: false, reason: "unconvertible-css-call" };
  }

  // 3. Inline theme callback: `css={(theme) => css({ ... })}` OR `css={(theme) => ({ ... })}`
  if (ts.isArrowFunction(unwrapped) && unwrapped.parameters.length === 1 && ts.isIdentifier(unwrapped.parameters[0].name)) {
    const ret = unwrapSingleReturnBlock(unwrapped.body);
    let arg0;
    if (ret && isCssCall(ret, cssLocalName) && ret.arguments.length === 1) {
      arg0 = unwrapExpr(ret.arguments[0]);
    } else if (ret && ts.isObjectLiteralExpression(ret)) {
      arg0 = ret;
    }
    if (arg0 && ts.isObjectLiteralExpression(arg0)) {
      const tree = extractEmotionObjectToCssTree(arg0, sf, {
        themeParamNames: new Set([unwrapped.parameters[0].name.text]),
        validNtVars,
        keyframesMap,
        keyframesVars
      });
      if (tree.dynamicProps.length === 0 && tree.skipReasons.size === 0 &&
          (tree.baseDecls.length > 0 || tree.nestedBlocks.length > 0)) {
        inlineCounterRef.count++;
        const className = buildDeterministicClassName(relPath, `inline-${inlineCounterRef.count}`);
        return {
          ok: true,
          parts: [{ kind: "static", value: className }],
          usedDefs: [],
          usedMemos: [],
          inlineRules: [{ className, tree, usedTokens: tree.usedTokens, usedKeyframes: tree.usedKeyframes }]
        };
      }
      return {
        ok: false,
        reason: tree.skipReasons.has("mui-selector")
          ? "mui-selector"
          : [...tree.skipReasons][0] ?? "dynamic-inline-css"
      };
    }
    return { ok: false, reason: "dynamic-inline-css-callback" };
  }

  // 4. Conditional `css={cond ? styleA : styleB}`
  if (ts.isConditionalExpression(unwrapped)) {
    const left = resolveJsxCssAttributeExpr(unwrapped.whenTrue, sf, {
      convertibleMap, memoAliasMap, memoInfoMap, cssLocalName, keyframesMap, keyframesVars, validNtVars, scopeThemeName, inlineCounterRef, relPath
    });
    const right = resolveJsxCssAttributeExpr(unwrapped.whenFalse, sf, {
      convertibleMap, memoAliasMap, memoInfoMap, cssLocalName, keyframesMap, keyframesVars, validNtVars, scopeThemeName, inlineCounterRef, relPath
    });
    const leftExpr = left.ok && left.parts.length === 1 && left.parts[0].kind === "static"
      ? JSON.stringify(left.parts[0].value)
      : (unwrapExpr(unwrapped.whenTrue)?.kind === ts.SyntaxKind.UndefinedKeyword ||
         unwrapExpr(unwrapped.whenTrue)?.kind === ts.SyntaxKind.NullKeyword ||
         unwrapExpr(unwrapped.whenTrue)?.kind === ts.SyntaxKind.FalseKeyword
        ? "undefined"
        : undefined);
    const rightExpr = right.ok && right.parts.length === 1 && right.parts[0].kind === "static"
      ? JSON.stringify(right.parts[0].value)
      : (unwrapExpr(unwrapped.whenFalse)?.kind === ts.SyntaxKind.UndefinedKeyword ||
         unwrapExpr(unwrapped.whenFalse)?.kind === ts.SyntaxKind.NullKeyword ||
         unwrapExpr(unwrapped.whenFalse)?.kind === ts.SyntaxKind.FalseKeyword
        ? "undefined"
        : undefined);
    if (leftExpr && rightExpr && (left.ok || right.ok)) {
      const condText = unwrapped.condition.getText(sf);
      return {
        ok: true,
        parts: [{ kind: "expr", code: `(${condText} ? ${leftExpr} : ${rightExpr})` }],
        usedDefs: [...(left.usedDefs ?? []), ...(right.usedDefs ?? [])],
        usedMemos: [...(left.usedMemos ?? []), ...(right.usedMemos ?? [])],
        inlineRules: [...(left.inlineRules ?? []), ...(right.inlineRules ?? [])]
      };
    }
    return { ok: false, reason: "conditional-unconvertible-css" };
  }

  // 5. Binary `cond && styleA`
  if (ts.isBinaryExpression(unwrapped) && unwrapped.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
    const right = resolveJsxCssAttributeExpr(unwrapped.right, sf, {
      convertibleMap, memoAliasMap, memoInfoMap, cssLocalName, keyframesMap, keyframesVars, validNtVars, scopeThemeName, inlineCounterRef, relPath
    });
    if (right.ok && right.parts.length === 1 && right.parts[0].kind === "static") {
      return {
        ok: true,
        parts: [{ kind: "expr", code: `(${unwrapped.left.getText(sf)} && ${JSON.stringify(right.parts[0].value)})` }],
        usedDefs: right.usedDefs,
        usedMemos: right.usedMemos,
        inlineRules: right.inlineRules
      };
    }
    return { ok: false, reason: "conditional-unconvertible-css" };
  }

  // 6. Array literal: `css={[panelStyles, embedded && embeddedStyles]}`
  if (ts.isArrayLiteralExpression(unwrapped) && unwrapped.elements.length > 0) {
    const allParts = [];
    const allDefs = [];
    const allMemos = [];
    const allInline = [];
    for (const el of unwrapped.elements) {
      const sub = resolveJsxCssAttributeExpr(el, sf, {
        convertibleMap, memoAliasMap, memoInfoMap, cssLocalName, keyframesMap, keyframesVars, validNtVars, scopeThemeName, inlineCounterRef, relPath
      });
      if (!sub.ok) {
        return { ok: false, reason: "partial-array-css" };
      }
      allParts.push(...sub.parts);
      allDefs.push(...sub.usedDefs);
      allMemos.push(...sub.usedMemos);
      allInline.push(...sub.inlineRules);
    }
    return { ok: true, parts: allParts, usedDefs: allDefs, usedMemos: allMemos, inlineRules: allInline };
  }

  return { ok: false, reason: "dynamic-css-expr" };
}

function removeDeadUseThemeDeclarations(sf, text, useThemeLocals) {
  if (useThemeLocals.size === 0) { return text; }
  const edits = [];
  function visit(node) {
    if (ts.isVariableStatement(node) && node.declarationList.declarations.length === 1) {
      const decl = node.declarationList.declarations[0];
      if (ts.isIdentifier(decl.name) && decl.initializer && isUseThemeCall(decl.initializer, useThemeLocals)) {
        const scope = findEnclosingFunctionOrSource(node);
        if (scope) {
          const refs = collectIdentifierReferences(scope, decl.name.text, decl);
          if (refs.length === 0) {
            const span = removeStatementSpan(node, text, sf);
            edits.push({ start: span.start, end: span.end, replacement: "" });
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sf);
  return edits.length > 0 ? applyTextEdits(text, edits) : text;
}

function stripEmotionPragmaIfUnused(sf, text) {
  for (const dep of collectModuleDependencies(sf, { includeMocks: false })) {
    if (isEmotionModule(dep.specifier)) {
      return { text, stripped: false };
    }
  }
  let hasJsxCssAttr = false;
  function scan(node) {
    if (hasJsxCssAttr) { return; }
    if (ts.isJsxAttribute(node) && node.name.getText(sf) === "css") {
      hasJsxCssAttr = true;
      return;
    }
    ts.forEachChild(node, scan);
  }
  scan(sf);
  if (hasJsxCssAttr) { return { text, stripped: false }; }

  const pragmas = detectEmotionPragmas(sf, text);
  if (pragmas.length === 0) { return { text, stripped: false }; }

  const edits = pragmas.map((p) => {
    let end = p.end;
    if (text[end] === "\r" && text[end + 1] === "\n") { end += 2; }
    else if (text[end] === "\n") { end += 1; }
    return { start: p.start, end, replacement: "" };
  });
  return { text: applyTextEdits(text, edits), stripped: true };
}

function mergeEmotionCssFileContent(existingCss, rules, keyframesDefs, { layer = "nt.editors" } = {}) {
  const existing = existingCss ?? "";
  const freshRules = rules.filter((r) => {
    const cls = r.className.startsWith(".") ? r.className : `.${r.className}`;
    const escaped = cls.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return !new RegExp(`${escaped}(?![A-Za-z0-9_-])`).test(existing);
  });
  const freshKeyframes = (keyframesDefs ?? []).filter((kf) => {
    const escaped = kf.cssName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return !new RegExp(`@keyframes\\s+${escaped}(?![A-Za-z0-9_-])`).test(existing);
  });

  if (freshRules.length === 0 && freshKeyframes.length === 0) {
    return { cssText: existing, addedRules: 0 };
  }

  const kfLines = [];
  for (const kf of freshKeyframes) {
    if (kfLines.length > 0) { kfLines.push(""); }
    kfLines.push(`  @keyframes ${kf.cssName} {`);
    kfLines.push(...kf.stopLines);
    kfLines.push("  }");
  }

  const rulesBlock = freshRules.length > 0 ? emitLayeredCssRules(freshRules, { layer }) : "";
  let block = "";
  if (rulesBlock && kfLines.length > 0) {
    // Inject `@keyframes` blocks at the top of `@layer nt.editors { ... }`
    const header = `@layer ${layer} {\n`;
    if (rulesBlock.startsWith(header)) {
      block = `${header}${kfLines.join("\n")}\n\n${rulesBlock.slice(header.length)}`;
    } else {
      block = `@layer ${layer} {\n${kfLines.join("\n")}\n}\n\n${rulesBlock}`;
    }
  } else if (rulesBlock) {
    block = rulesBlock;
  } else if (kfLines.length > 0) {
    block = `@layer ${layer} {\n${kfLines.join("\n")}\n}`;
  }

  if (!block) {
    return { cssText: existing, addedRules: 0 };
  }
  const trimmed = existing.trimEnd();
  const next = trimmed ? `${trimmed}\n\n${block}\n` : `${block}\n`;
  return { cssText: next, addedRules: freshRules.length + freshKeyframes.length };
}

function collectJsxCssReferencedStyleNames(jsxCssAttrs) {
  const names = new Set();
  function collect(node) {
    const expr = unwrapExpr(node);
    if (!expr) { return; }
    if (ts.isIdentifier(expr)) {
      names.add(expr.text);
      return;
    }
    if (ts.isCallExpression(expr) && ts.isIdentifier(expr.expression)) {
      names.add(expr.expression.text);
      return;
    }
    if (ts.isConditionalExpression(expr)) {
      collect(expr.whenTrue);
      collect(expr.whenFalse);
      return;
    }
    if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
      collect(expr.right);
      return;
    }
    if (ts.isArrayLiteralExpression(expr)) {
      for (const el of expr.elements) { collect(el); }
    }
  }
  for (const attr of jsxCssAttrs) {
    if (attr.initializer && ts.isJsxExpression(attr.initializer) && attr.initializer.expression) {
      collect(attr.initializer.expression);
    }
  }
  return names;
}

/**
 * Transform `@emotion/react` `css({ ... })`, `css\`...\``, `keyframes`, inline
 * `css={{ ... }}`, and dead `@jsxImportSource @emotion/react` pragmas in a
 * single source string into co-located `@layer nt.editors` CSS.
 */
export function transformEmotionCssSource(
  filePath,
  text,
  {
    relPath = filePath,
    existingCss = "",
    root = defaultRepoRoot
  } = {}
) {
  const sf = parseSourceFile(filePath, text);
  const { cssLocalName, keyframesLocalName, themeLocals, useThemeLocals, useMemoLocals } =
    collectEmotionImportInfo(sf);
  const pragmas = detectEmotionPragmas(sf, text);

  const jsxCssAttrs = [];
  function scanJsxCss(node) {
    if (ts.isJsxAttribute(node) && node.name.getText(sf) === "css") {
      jsxCssAttrs.push(node);
    }
    ts.forEachChild(node, scanJsxCss);
  }
  scanJsxCss(sf);

  if (!cssLocalName && !keyframesLocalName && pragmas.length === 0 && jsxCssAttrs.length === 0) {
    return {
      filePath,
      changed: false,
      originalText: text,
      nextText: text,
      addedCssRules: 0,
      editsCount: 0,
      convertedDefinitions: [],
      convertedInline: [],
      rewrittenCssAttrs: 0,
      strippedPragma: false,
      skipped: [],
      syntaxErrors: []
    };
  }

  const validNtVars = loadCanonicalNtVars(root);
  const exportedNames = collectExportedNames(sf);
  const { allVars: keyframesVars, convertible: keyframesMap } = collectKeyframesDefinitions(
    sf,
    keyframesLocalName,
    { relPath, validNtVars, exportedNames, useThemeLocals }
  );
  const jsxReferencedStyleNames = collectJsxCssReferencedStyleNames(jsxCssAttrs);

  // Step 1: Discover all `const foo = css(...)` / `css\`...\`` / `(theme) => css(...)` / `(theme, flag) => css(...)`
  const definitions = [];
  const definitionsByName = new Map();
  const skipped = [];

  function scanDefinitions(node) {
    if (ts.isVariableStatement(node)) {
      const isExported = hasExportModifier(node);
      if (node.declarationList.declarations.length === 1) {
        const decl = node.declarationList.declarations[0];
        if (ts.isIdentifier(decl.name) && decl.initializer) {
          const res = analyzeCssDefinition(decl.name.text, decl.initializer, node, sf, {
            cssLocalName,
            keyframesMap,
            keyframesVars,
            useThemeLocals,
            validNtVars,
            exportedNames,
            isExported,
            jsxReferencedStyleNames
          });
          if (res) {
            definitions.push(res);
            if (!definitionsByName.has(res.name)) {
              definitionsByName.set(res.name, res);
            }
          }
        }
      }
    } else if (ts.isFunctionDeclaration(node) && node.name && node.body) {
      const bodyExpr = unwrapSingleReturnBlock(node.body);
      if (bodyExpr && (isCssCall(bodyExpr, cssLocalName) || isCssTaggedTemplate(bodyExpr, cssLocalName))) {
        const isExported = hasExportModifier(node);
        const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
        const baseInfo = { name: node.name.text, line: line + 1, stmt: node };
        const enclosingScope = findEnclosingFunctionOrSource(node);
        const scopeTheme = collectScopeUseThemeVar(enclosingScope, useThemeLocals);

        if (isExported || exportedNames.has(node.name.text)) {
          definitions.push({ ...baseInfo, status: "skipped", reason: "exported-style" });
        } else if (isCssTaggedTemplate(bodyExpr, cssLocalName)) {
          if (node.parameters.length > 1) {
            definitions.push({ ...baseInfo, status: "skipped", reason: "multi-arg-style-fn" });
          } else {
            const themeParamNames = new Set();
            if (node.parameters.length === 1 && ts.isIdentifier(node.parameters[0].name)) {
              themeParamNames.add(node.parameters[0].name.text);
            }
            const tree = extractCssTaggedTemplateToTree(bodyExpr, sf, {
              themeParamNames,
              validNtVars,
              keyframesMap,
              keyframesVars
            });
            if (tree.dynamicProps.length === 0 && tree.skipReasons.size === 0 &&
                (tree.baseDecls.length > 0 || tree.nestedBlocks.length > 0)) {
              const def = {
                ...baseInfo,
                status: "candidate",
                kind: node.parameters.length === 1 ? "theme-fn" : "zero-arg-fn",
                scopeNode: enclosingScope,
                usesScopeTheme: false,
                tree,
                usedTokens: tree.usedTokens,
                usedKeyframes: tree.usedKeyframes
              };
              definitions.push(def);
              definitionsByName.set(def.name, def);
            } else {
              const reason = tree.skipReasons.has("mui-selector")
                ? "mui-selector"
                : [...tree.skipReasons][0] ?? "tagged-template-css";
              definitions.push({ ...baseInfo, status: "skipped", reason });
            }
          }
        } else if (bodyExpr.arguments.length === 1 && ts.isObjectLiteralExpression(unwrapExpr(bodyExpr.arguments[0]))) {
          const arg0 = unwrapExpr(bodyExpr.arguments[0]);
          if (node.parameters.length > 1) {
            const res = analyzeMultiArgBooleanStyleFn(node.name.text, node, arg0, node, sf, baseInfo, {
              enclosingScope,
              scopeTheme,
              keyframesMap,
              keyframesVars,
              validNtVars
            });
            definitions.push(res);
            if (res.status === "candidate") {
              definitionsByName.set(res.name, res);
            }
          } else {
            const themeParamNames = new Set();
            if (node.parameters.length === 1 && ts.isIdentifier(node.parameters[0].name)) {
              themeParamNames.add(node.parameters[0].name.text);
            }
            const tree = extractEmotionObjectToCssTree(arg0, sf, {
              themeParamNames,
              validNtVars,
              keyframesMap,
              keyframesVars
            });
            if (tree.dynamicProps.length === 0 && tree.skipReasons.size === 0 &&
                (tree.baseDecls.length > 0 || tree.nestedBlocks.length > 0)) {
              const def = {
                ...baseInfo,
                status: "candidate",
                kind: node.parameters.length === 1 ? "theme-fn" : "zero-arg-fn",
                scopeNode: enclosingScope,
                usesScopeTheme: false,
                tree,
                usedTokens: tree.usedTokens,
                usedKeyframes: tree.usedKeyframes
              };
              definitions.push(def);
              definitionsByName.set(def.name, def);
            } else {
              const reason = tree.skipReasons.has("mui-selector")
                ? "mui-selector"
                : [...tree.skipReasons][0] ?? "empty-or-dynamic-style";
              definitions.push({ ...baseInfo, status: "skipped", reason });
            }
          }
        }
      }
    }
    ts.forEachChild(node, scanDefinitions);
  }
  scanDefinitions(sf);

  // Step 1b: Discover `useMemo` / direct call wrappers around candidate style functions or `css({...})`
  const memoWrappers = new Map();
  function scanMemos(node) {
    if (ts.isVariableStatement(node) && node.declarationList.declarations.length === 1) {
      const decl = node.declarationList.declarations[0];
      if (ts.isIdentifier(decl.name) && decl.initializer && !definitionsByName.has(decl.name.text)) {
        const res = analyzeStyleCallAlias(decl.name.text, decl.initializer, node, sf, {
          cssLocalName,
          keyframesMap,
          keyframesVars,
          useMemoLocals,
          useThemeLocals,
          validNtVars,
          exportedNames,
          isExported: hasExportModifier(node),
          definitionsByName,
          jsxReferencedStyleNames
        });
        if (res) {
          if (res.isMemoWrapper) {
            memoWrappers.set(res.name, res);
          } else {
            definitions.push(res);
            definitionsByName.set(res.name, res);
          }
        }
      }
    }
    ts.forEachChild(node, scanMemos);
  }
  scanMemos(sf);

  // Assign deterministic class names to candidate definitions
  const candidateDefs = new Map();
  for (const def of definitions) {
    if (def.status === "candidate") {
      def.className = buildDeterministicClassName(relPath, def.name);
      if (def.kind === "theme-bool-fn" && def.boolParamName) {
        const flagSlug = camelToKebab(def.boolParamName).replace(/[^a-z0-9-]+/gi, "-").replace(/^-+|-+$/g, "").toLowerCase() || "active";
        def.modClassName = `${def.className}--${flagSlug}`;
      }
      candidateDefs.set(def.name, def);
    } else if (def.status === "skipped") {
      skipped.push({ file: relPath, line: def.line, name: def.name, reason: def.reason });
    }
  }

  // Step 2: Fixed-point pruning of candidate definitions and memo wrappers
  const activeDefs = new Map(candidateDefs);
  const activeMemos = new Map(memoWrappers);

  let changedPrune = true;
  while (changedPrune) {
    changedPrune = false;
    const memoAliasMap = new Map([...activeMemos.values()].map((m) => [m.name, m.wrapsDefName]));

    const coveredNodes = new Set();
    const usedDefsInJsx = new Set();
    const usedMemosInJsx = new Set();
    const dummyCounter = { count: 0 };

    for (const attr of jsxCssAttrs) {
      if (!attr.initializer || !ts.isJsxExpression(attr.initializer) || !attr.initializer.expression) {
        continue;
      }
      const el = getJsxElementOfAttribute(attr);
      if (!el) { continue; }
      const hasSpread = el.attributes.properties.some((p) => ts.isJsxSpreadAttribute(p));
      const hasClassAttr = el.attributes.properties.some((p) => ts.isJsxAttribute(p) && p.name.getText(sf) === "className");
      if (hasSpread && !hasClassAttr) { continue; }

      const scope = findEnclosingFunctionOrSource(attr);
      const scopeTheme = collectScopeUseThemeVar(scope, useThemeLocals);
      const res = resolveJsxCssAttributeExpr(attr.initializer.expression, sf, {
        convertibleMap: activeDefs,
        memoAliasMap,
        memoInfoMap: activeMemos,
        cssLocalName,
        keyframesMap,
        keyframesVars,
        validNtVars,
        scopeThemeName: scopeTheme?.name,
        inlineCounterRef: dummyCounter,
        relPath
      });
      if (res.ok) {
        const markAll = (n) => {
          coveredNodes.add(n);
          ts.forEachChild(n, markAll);
        };
        markAll(attr.initializer.expression);
        for (const d of res.usedDefs) { usedDefsInJsx.add(d); }
        for (const m of res.usedMemos) { usedMemosInJsx.add(m); }
      }
    }

    for (const [memoName, memo] of [...activeMemos]) {
      if (!activeDefs.has(memo.wrapsDefName) || !usedMemosInJsx.has(memoName)) {
        activeMemos.delete(memoName);
        changedPrune = true;
        continue;
      }
      const refs = collectIdentifierReferences(memo.scopeNode ?? sf, memoName, memo.stmt);
      if (refs.length === 0 || refs.some((r) => !coveredNodes.has(r))) {
        activeMemos.delete(memoName);
        changedPrune = true;
      }
    }

    for (const memo of activeMemos.values()) {
      coveredNodes.add(memo.callIdentNode);
    }

    for (const [defName, def] of [...activeDefs]) {
      const refs = collectIdentifierReferences(def.scopeNode ?? sf, defName, def.stmt);
      if (refs.length === 0) {
        activeDefs.delete(defName);
        skipped.push({ file: relPath, line: def.line, name: defName, reason: "unused-style-definition" });
        changedPrune = true;
        continue;
      }
      const uncovered = refs.filter((r) => !coveredNodes.has(r));
      if (uncovered.length > 0) {
        activeDefs.delete(defName);
        skipped.push({ file: relPath, line: def.line, name: defName, reason: "non-jsx-css-reference" });
        changedPrune = true;
        continue;
      }
      if (!usedDefsInJsx.has(defName)) {
        activeDefs.delete(defName);
        skipped.push({ file: relPath, line: def.line, name: defName, reason: "unused-in-convertible-jsx" });
        changedPrune = true;
      }
    }
  }

  // Step 3: Build edits for surviving JSX `css={...}` attributes, deleted definitions, keyframes, and CSS rules
  const edits = [];
  const emittedRules = [];
  const convertedDefinitions = [];
  const convertedInline = [];
  const touchedTokens = new Set();
  const emittedKeyframeNames = new Set();
  const coveredKeyframeNodes = new Set();
  const memoAliasMap = new Map([...activeMemos.values()].map((m) => [m.name, m.wrapsDefName]));
  const inlineCounterRef = { count: 0 };
  let rewrittenCssAttrs = 0;
  let removedAnyUseMemo = false;

  const markNodeSubtree = (node, set) => {
    set.add(node);
    ts.forEachChild(node, (child) => markNodeSubtree(child, set));
  };

  for (const def of activeDefs.values()) {
    emittedRules.push({ className: def.className, tree: def.tree });
    if (def.kind === "theme-bool-fn" && def.modClassName && def.modTree) {
      emittedRules.push({
        className: `.${def.className}.${def.modClassName}`,
        tree: def.modTree
      });
    }
    convertedDefinitions.push({
      file: relPath,
      line: def.line,
      name: def.name,
      kind: def.kind,
      className: def.className
    });
    for (const t of def.usedTokens) { touchedTokens.add(t); }
    if (def.usedKeyframes) {
      for (const k of def.usedKeyframes) { emittedKeyframeNames.add(k); }
    }
    if (def.isUseMemoDirect) { removedAnyUseMemo = true; }
    markNodeSubtree(def.stmt, coveredKeyframeNodes);
    const span = removeStatementSpan(def.stmt, text, sf);
    edits.push({ start: span.start, end: span.end, replacement: "" });
  }

  for (const memo of activeMemos.values()) {
    if (memo.isUseMemo) { removedAnyUseMemo = true; }
    const span = removeStatementSpan(memo.stmt, text, sf);
    edits.push({ start: span.start, end: span.end, replacement: "" });
  }

  for (const attr of jsxCssAttrs) {
    const { line } = sf.getLineAndCharacterOfPosition(attr.getStart(sf));
    if (!attr.initializer || !ts.isJsxExpression(attr.initializer) || !attr.initializer.expression) {
      skipped.push({ file: relPath, line: line + 1, name: "css-attr", reason: "empty-css-expr" });
      continue;
    }
    const el = getJsxElementOfAttribute(attr);
    if (!el) { continue; }
    const hasSpread = el.attributes.properties.some((p) => ts.isJsxSpreadAttribute(p));
    const classAttr = el.attributes.properties.find((p) => ts.isJsxAttribute(p) && p.name.getText(sf) === "className");
    if (hasSpread && !classAttr) {
      skipped.push({ file: relPath, line: line + 1, name: "css-attr", reason: "jsx-spread-className" });
      continue;
    }

    const scope = findEnclosingFunctionOrSource(attr);
    const scopeTheme = collectScopeUseThemeVar(scope, useThemeLocals);
    const res = resolveJsxCssAttributeExpr(attr.initializer.expression, sf, {
      convertibleMap: activeDefs,
      memoAliasMap,
      memoInfoMap: activeMemos,
      cssLocalName,
      keyframesMap,
      keyframesVars,
      validNtVars,
      scopeThemeName: scopeTheme?.name,
      inlineCounterRef,
      relPath
    });

    if (!res.ok) {
      const exprUnwrapped = unwrapExpr(attr.initializer.expression);
      if (exprUnwrapped && (
        isCssCall(exprUnwrapped, cssLocalName) ||
        isCssTaggedTemplate(exprUnwrapped, cssLocalName) ||
        ts.isObjectLiteralExpression(exprUnwrapped) ||
        ts.isArrowFunction(exprUnwrapped)
      )) {
        skipped.push({ file: relPath, line: line + 1, name: "inline-css", reason: res.reason });
      }
      continue;
    }

    const mergeEdit = buildClassNameMergeEdit(el, classAttr, res.parts, sf);
    if (!mergeEdit) { continue; }

    markNodeSubtree(attr.initializer.expression, coveredKeyframeNodes);
    for (const inlineRule of res.inlineRules) {
      emittedRules.push({ className: inlineRule.className, tree: inlineRule.tree });
      convertedInline.push({ file: relPath, line: line + 1, className: inlineRule.className });
      for (const t of inlineRule.usedTokens) { touchedTokens.add(t); }
      if (inlineRule.usedKeyframes) {
        for (const k of inlineRule.usedKeyframes) { emittedKeyframeNames.add(k); }
      }
    }

    if (mergeEdit.kind === "insert") {
      edits.push({
        start: attr.getStart(sf),
        end: attr.getEnd(),
        replacement: mergeEdit.attrText
      });
    } else {
      const span = removeAttrSpan(attr, text, sf);
      edits.push({ start: span.start, end: span.end, replacement: "" });
      edits.push({
        start: mergeEdit.start,
        end: mergeEdit.end,
        replacement: mergeEdit.replacement
      });
    }
    rewrittenCssAttrs++;
  }

  // Delete convertible `keyframes` declarations whose every reference was converted
  const emittedKeyframes = [];
  for (const kfName of emittedKeyframeNames) {
    const kf = keyframesMap.get(kfName);
    if (!kf) { continue; }
    emittedKeyframes.push(kf);
    for (const t of kf.usedTokens) { touchedTokens.add(t); }
    const refs = collectIdentifierReferences(kf.scopeNode ?? sf, kfName, kf.stmt);
    if (refs.every((r) => coveredKeyframeNodes.has(r))) {
      const span = removeStatementSpan(kf.stmt, text, sf);
      edits.push({ start: span.start, end: span.end, replacement: "" });
    }
  }

  // If no rules were emitted, still strip dead `@jsxImportSource @emotion/react` pragmas
  if (emittedRules.length === 0 || edits.length === 0) {
    const pragmaRes = stripEmotionPragmaIfUnused(sf, text);
    if (!pragmaRes.stripped) {
      return {
        filePath,
        changed: false,
        originalText: text,
        nextText: text,
        addedCssRules: 0,
        editsCount: 0,
        convertedDefinitions: [],
        convertedInline: [],
        rewrittenCssAttrs: 0,
        strippedPragma: false,
        skipped,
        syntaxErrors: []
      };
    }
    const syntaxErrors = [];
    const parsedNext = parseSourceFile(filePath, pragmaRes.text);
    for (const diag of parsedNext.parseDiagnostics ?? []) {
      syntaxErrors.push(ts.flattenDiagnosticMessageText(diag.messageText, "\n"));
    }
    return {
      filePath,
      changed: true,
      originalText: text,
      nextText: pragmaRes.text,
      addedCssRules: 0,
      editsCount: 1,
      convertedDefinitions: [],
      convertedInline: [],
      rewrittenCssAttrs: 0,
      strippedPragma: true,
      skipped,
      syntaxErrors
    };
  }

  const cssBasename = `${basename(filePath).replace(/\.[^.]+$/, "")}.css`;
  const cssFilePath = join(dirname(filePath), cssBasename);
  const merged = mergeEmotionCssFileContent(existingCss, emittedRules, emittedKeyframes, { layer: "nt.editors" });
  const importEdit = buildCssImportEdit(sf, text, cssBasename);
  if (importEdit) {
    edits.push(importEdit);
  }

  // Phase A: Apply main conversion edits
  let nextText = applyTextEdits(text, edits);

  // Phase B: Post-conversion cleanup on freshly parsed AST
  // 1. Remove dead `const theme = useTheme();` declarations
  {
    const sfA = parseSourceFile(filePath, nextText);
    nextText = removeDeadUseThemeDeclarations(sfA, nextText, useThemeLocals);
  }

  // 2. Remove unused `css`, `keyframes`, `useTheme`, `Theme`, `useMemo` (if removed), and touched design tokens
  {
    const sfB = parseSourceFile(filePath, nextText);
    const candidates = new Set([...useThemeLocals, ...themeLocals]);
    if (cssLocalName) { candidates.add(cssLocalName); }
    if (keyframesLocalName) { candidates.add(keyframesLocalName); }
    if (removedAnyUseMemo) {
      for (const m of useMemoLocals) { candidates.add(m); }
    }
    for (const t of touchedTokens) {
      if (CLEANABLE_TOKEN_IMPORTS.has(t)) { candidates.add(t); }
    }
    nextText = removeUnusedImports(sfB, nextText, candidates);
  }

  // 3. Strip `/** @jsxImportSource @emotion/react */` if zero `css=` / `@emotion/*` usages remain
  const sfC = parseSourceFile(filePath, nextText);
  const pragmaRes = stripEmotionPragmaIfUnused(sfC, nextText);
  nextText = pragmaRes.text;
  const strippedPragma = pragmaRes.stripped;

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
    nextCssText: merged.cssText,
    addedCssRules: merged.addedRules,
    emittedRules,
    editsCount: edits.length,
    convertedDefinitions,
    convertedInline,
    rewrittenCssAttrs,
    strippedPragma,
    skipped,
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
    for (const f of listDirectorySourceFiles(root, "web/src", { includeTests: false })) {
      out.add(f);
    }
  }
  return [...out].sort();
}

export function runMigrateEmotionCss({
  root = defaultRepoRoot,
  write = false,
  packageArg,
  dirs = [],
  files = []
} = {}) {
  const targetFiles = resolveTargetFiles(root, { packageArg, dirs, files });
  const convertedDefinitions = [];
  const convertedInline = [];
  const skipped = [];
  const changedFiles = [];
  const syntaxErrors = [];
  const idempotencyErrors = [];
  const pendingWrites = [];
  let emotionFiles = 0;
  let fullyConvertedFiles = 0;
  let partiallyConvertedFiles = 0;
  let rewrittenCssAttrs = 0;
  let strippedPragmas = 0;

  for (const absFile of targetFiles) {
    const rel = fromRoot(root, absFile);
    const text = readFileSync(absFile, "utf8");
    if (!text.includes("@emotion/react")) { continue; }
    emotionFiles++;

    const cssPath = join(dirname(absFile), `${basename(absFile).replace(/\.[^.]+$/, "")}.css`);
    const existingCss = existsSync(cssPath) ? readFileSync(cssPath, "utf8") : "";

    const res = transformEmotionCssSource(absFile, text, {
      relPath: rel,
      existingCss,
      root
    });

    convertedDefinitions.push(...res.convertedDefinitions);
    convertedInline.push(...res.convertedInline);
    skipped.push(...res.skipped);
    rewrittenCssAttrs += res.rewrittenCssAttrs;
    if (res.strippedPragma) { strippedPragmas++; }

    if (res.syntaxErrors.length > 0) {
      syntaxErrors.push({ file: rel, errors: res.syntaxErrors });
    }

    if (res.changed && res.syntaxErrors.length === 0) {
      if (res.skipped.length === 0 && res.strippedPragma) {
        fullyConvertedFiles++;
      } else {
        partiallyConvertedFiles++;
      }
      const second = transformEmotionCssSource(absFile, res.nextText, {
        relPath: rel,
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
        convertedDefinitions: res.convertedDefinitions.length,
        convertedInline: res.convertedInline.length,
        rewrittenCssAttrs: res.rewrittenCssAttrs,
        strippedPragma: res.strippedPragma,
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

  const skipReasons = {};
  for (const item of skipped) {
    skipReasons[item.reason] = (skipReasons[item.reason] ?? 0) + 1;
  }

  return {
    summary: {
      mode: write ? "write" : "dry-run",
      scannedFiles: targetFiles.length,
      emotionFiles,
      changedFiles: changedFiles.length,
      fullyConvertedFiles,
      partiallyConvertedFiles,
      writtenFiles,
      writtenCssFiles,
      convertedDefinitions: convertedDefinitions.length,
      convertedInline: convertedInline.length,
      rewrittenCssAttrs,
      strippedPragmas,
      skippedStyles: skipped.length,
      skipReasons,
      syntaxErrors: syntaxErrors.length,
      idempotencyErrors: idempotencyErrors.length
    },
    changedFiles,
    convertedDefinitions,
    convertedInline,
    skipped,
    syntaxErrors,
    idempotencyErrors
  };
}

function formatReportTable(report) {
  const s = report.summary;
  const lines = [
    `migrate-emotion-css (${s.mode})`,
    `  scanned files             : ${s.scannedFiles}`,
    `  emotion files             : ${s.emotionFiles}`,
    `  changed files             : ${s.changedFiles} (full: ${s.fullyConvertedFiles}, partial: ${s.partiallyConvertedFiles})`,
    `  written files             : ${s.writtenFiles}`,
    `  written css files         : ${s.writtenCssFiles}`,
    `  converted style defs      : ${s.convertedDefinitions}`,
    `  converted inline css      : ${s.convertedInline}`,
    `  rewritten css={} attrs    : ${s.rewrittenCssAttrs}`,
    `  stripped emotion pragmas  : ${s.strippedPragmas}`,
    `  skipped styles/attrs      : ${s.skippedStyles}`,
    `  syntax errors             : ${s.syntaxErrors}`,
    `  idempotency errors        : ${s.idempotencyErrors}`
  ];

  const reasons = Object.entries(s.skipReasons).sort((a, b) => b[1] - a[1]);
  if (reasons.length > 0) {
    lines.push("", "Top skip reasons:");
    for (const [reason, count] of reasons.slice(0, 20)) {
      lines.push(`  ${String(count).padStart(4)}  ${reason}`);
    }
  }
  return lines.join("\n");
}

function runCli() {
  const { values } = parseArgs({
    options: {
      "dry-run": { type: "boolean", default: false },
      write: { type: "boolean", default: false },
      package: { type: "string" },
      dir: { type: "string", multiple: true },
      file: { type: "string", multiple: true },
      report: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      root: { type: "string" }
    }
  });

  const write = Boolean(values.write) && !values["dry-run"];
  const root = values.root ? resolve(values.root) : defaultRepoRoot;
  const report = runMigrateEmotionCss({
    root,
    write,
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
