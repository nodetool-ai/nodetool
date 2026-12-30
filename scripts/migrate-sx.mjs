#!/usr/bin/env node
/**
 * AST helper for converting static token-only `sx={{ ... }}` attributes on
 * `@nodetool-ai/ui` layout primitives into direct primitive props, and
 * producing a structured CSS-extraction / refactor report for non-trivial `sx`
 * blocks (palette paths, pseudo-selectors, `.Mui*` selectors, dynamic callbacks).
 *
 * Usage:
 *   node scripts/migrate-sx.mjs --dry-run --report
 *   node scripts/migrate-sx.mjs --write --package packages/sketch-editor
 *   node scripts/migrate-sx.mjs --dry-run --file packages/model3d-editor/src/PropertiesPanel.tsx --json
 */

import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import ts from "typescript";
import {
  applyTextEdits,
  classifySxExpression,
  collectModuleDependencies,
  fromRoot,
  listPackageSourceFiles,
  packagesByLayer,
  parseSourceFile,
  slash
} from "./lib/editor-ast.mjs";

const defaultRepoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const UI_PRIMITIVE_MODULES = new Set([
  "@nodetool-ai/ui",
  "@nodetool-ai/ui/ui_primitives"
]);

const LAYOUT_PRIMITIVES = new Set(["FlexRow", "FlexColumn", "Stack", "Box"]);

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
const THEME_SPACING_CSS_KEYS = new Set([
  ...SPACING_PROP_KEYS,
  "gap", "rowGap", "columnGap",
  "padding", "paddingTop", "paddingBottom", "paddingLeft", "paddingRight", "paddingInline", "paddingBlock",
  "margin", "marginTop", "marginBottom", "marginLeft", "marginRight", "marginInline", "marginBlock"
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
  "zoom"
]);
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

const PALETTE_PATH_TO_VAR = new Map([
  ["divider", "var(--nt-color-divider)"],
  ["text.primary", "var(--nt-color-text-primary)"],
  ["text.secondary", "var(--nt-color-text-secondary)"],
  ["text.disabled", "var(--nt-color-text-disabled)"],
  ["background.default", "var(--nt-color-bg-default)"],
  ["background.paper", "var(--nt-color-bg-paper)"],
  ["primary.main", "var(--nt-color-primary)"],
  ["secondary.main", "var(--nt-color-secondary)"],
  ["error.main", "var(--nt-color-error)"],
  ["warning.main", "var(--nt-color-warning)"],
  ["info.main", "var(--nt-color-info)"],
  ["success.main", "var(--nt-color-success)"],
  ["action.hover", "var(--nt-color-action-hover)"],
  ["action.selected", "var(--nt-color-action-selected)"]
]);

const SPACING_TOKEN_TO_VAR = new Map([
  ["SPACING.none", "0"],
  ["SPACING.micro", "var(--nt-space-micro)"],
  ["SPACING.xs", "var(--nt-space-xs)"],
  ["SPACING.sm", "var(--nt-space-sm)"],
  ["SPACING.md", "var(--nt-space-md)"],
  ["SPACING.lg", "var(--nt-space-lg)"],
  ["SPACING.xl", "var(--nt-space-xl)"],
  ["SPACING.xxl", "var(--nt-space-xxl)"],
  ["SPACING.xxxl", "var(--nt-space-xxxl)"],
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

function unwrapExpr(node) {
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

function propertyKey(name) {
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
function visitWithLexicalScope(sf, callback) {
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

function mapSingleSxProperty(primitiveKind, key, valueNode, sf, shadowed = new Set()) {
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
      return { propName: "width", attrText: formatJsxProp("width", expr, sf) };
    }
    if (key === "height" && isDimensionLiteral(expr, shadowed)) {
      if (ts.isStringLiteralLike(expr) && expr.text === "100%") {
        return { propName: "fullHeight", attrText: "fullHeight" };
      }
      return { propName: "height", attrText: formatJsxProp("height", expr, sf) };
    }
    if (SPACING_PROP_KEYS.has(key) && isZeroOrSpacingToken(expr, shadowed)) {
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
    if (SPACING_PROP_KEYS.has(key) && isZeroOrSpacingToken(expr, shadowed)) {
      return { propName: key, attrText: formatJsxProp(key, expr, sf) };
    }
    return undefined;
  }

  if (primitiveKind === "Box") {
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
  // On FlexRow/FlexColumn/Stack, `padding` is baked into `sx[0]` while `px`/`py`/etc.
  // go to `...props`, so combining them in one conversion changes cascade precedence.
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

function camelToKebab(name) {
  return name.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
}

function extractNumericLiteral(expr) {
  if (ts.isNumericLiteral(expr)) {
    return Number(expr.text);
  }
  if (
    ts.isPrefixUnaryExpression(expr) &&
    (expr.operator === ts.SyntaxKind.MinusToken || expr.operator === ts.SyntaxKind.PlusToken) &&
    ts.isNumericLiteral(expr.operand)
  ) {
    const val = Number(expr.operand.text);
    return expr.operator === ts.SyntaxKind.MinusToken ? -val : val;
  }
  return undefined;
}

function cssValueForStaticNode(node, sf, propKey) {
  const expr = unwrapExpr(node);
  if (!expr) { return "/* dynamic */"; }
  if (ts.isStringLiteralLike(expr)) {
    if (PALETTE_PATH_TO_VAR.has(expr.text)) {
      return PALETTE_PATH_TO_VAR.get(expr.text);
    }
    return expr.text;
  }
  const num = extractNumericLiteral(expr);
  if (num !== undefined) {
    if (num === 0) { return "0"; }
    if (THEME_SPACING_CSS_KEYS.has(propKey)) {
      return `${num * 4}px`;
    }
    // W0-17: MUI System sizing treats fractional numbers in (0, 1] as percentages
    // (0.5 -> 50%, 1 -> 100%) rather than px.
    if (SIZING_CSS_KEYS.has(propKey) && num > 0 && num <= 1) {
      return `${Number((num * 100).toPrecision(12))}%`;
    }
    if (UNITLESS_CSS_PROPERTIES.has(propKey)) {
      return String(num);
    }
    // W0-17: Property-aware units — length properties like width/height/top/fontSize get `px`
    return `${num}px`;
  }
  if (ts.isPropertyAccessExpression(expr)) {
    const raw = expr.getText(sf);
    if (SPACING_TOKEN_TO_VAR.has(raw)) { return SPACING_TOKEN_TO_VAR.get(raw); }
    if (raw.startsWith("BORDER_RADIUS.")) {
      return `var(--nt-radius-${raw.slice("BORDER_RADIUS.".length)})`;
    }
    return `/* ${raw} */`;
  }
  return `/* ${expr.getText(sf)} */`;
}

function emitCssDeclarations(objExpr, sf) {
  const baseDecls = [];
  const nestedBlocks = [];
  for (const prop of objExpr.properties) {
    if (!ts.isPropertyAssignment(prop)) { continue; }
    const key = propertyKey(prop.name);
    if (!key) { continue; }
    const val = unwrapExpr(prop.initializer);
    if (val && ts.isObjectLiteralExpression(val)) {
      const sub = emitCssDeclarations(val, sf);
      // W0-17: Preserve nested blocks recursively (e.g. &:focus-visible inside @media)
      nestedBlocks.push({
        selector: key,
        baseDecls: sub.baseDecls,
        nestedBlocks: sub.nestedBlocks
      });
      continue;
    }
    const cssVal = cssValueForStaticNode(val, sf, key);
    if (key === "px") {
      baseDecls.push(`padding-inline: ${cssVal};`);
    } else if (key === "py") {
      baseDecls.push(`padding-block: ${cssVal};`);
    } else if (key === "mx") {
      baseDecls.push(`margin-inline: ${cssVal};`);
    } else if (key === "my") {
      baseDecls.push(`margin-block: ${cssVal};`);
    } else if (key === "p") {
      baseDecls.push(`padding: ${cssVal};`);
    } else if (key === "pt") {
      baseDecls.push(`padding-top: ${cssVal};`);
    } else if (key === "pb") {
      baseDecls.push(`padding-bottom: ${cssVal};`);
    } else if (key === "pl") {
      baseDecls.push(`padding-left: ${cssVal};`);
    } else if (key === "pr") {
      baseDecls.push(`padding-right: ${cssVal};`);
    } else if (key === "m") {
      baseDecls.push(`margin: ${cssVal};`);
    } else if (key === "mt") {
      baseDecls.push(`margin-top: ${cssVal};`);
    } else if (key === "mb") {
      baseDecls.push(`margin-bottom: ${cssVal};`);
    } else if (key === "ml") {
      baseDecls.push(`margin-left: ${cssVal};`);
    } else if (key === "mr") {
      baseDecls.push(`margin-right: ${cssVal};`);
    } else if (key === "bgcolor") {
      baseDecls.push(`background-color: ${cssVal};`);
    } else {
      baseDecls.push(`${camelToKebab(key)}: ${cssVal};`);
    }
  }
  return { baseDecls, nestedBlocks };
}

function isCssAtRule(selector) {
  return (
    selector.startsWith("@media") ||
    selector.startsWith("@supports") ||
    selector.startsWith("@container")
  );
}

function resolveNestedSelector(parentSelector, childKey) {
  if (childKey.includes("&")) {
    return childKey.replaceAll("&", parentSelector);
  }
  return `${parentSelector} ${childKey}`;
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

function buildCandidateCssRule(pkgSlug, classSuffix, objExpr, sf) {
  const className = `.nt-${pkgSlug}-${classSuffix}`;
  const tree = emitCssDeclarations(objExpr, sf);
  const bodyLines = emitCssBlockLines(className, tree, "  ");
  return ["@layer nt.editors {", ...bodyLines, "}"].join("\n");
}

function buildDeterministicClassSuffix(relPath, occurrenceIndex) {
  const normalized = slash(relPath);
  const rawStem = basename(normalized).replace(/\.[^.]+$/, "");
  const fileSlug = rawStem
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/[^a-z0-9]+/gi, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase() || "file";
  const hash = createHash("sha256").update(normalized).digest("hex").slice(0, 6);
  return `${fileSlug}-${hash}-sx-${occurrenceIndex}`;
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

function collectImportedLayoutPrimitives(sf) {
  const map = new Map();
  for (const dep of collectModuleDependencies(sf, { includeMocks: false })) {
    if (dep.kind !== "import") { continue; }
    const isUiSource =
      UI_PRIMITIVE_MODULES.has(dep.specifier) ||
      dep.specifier.endsWith("/ui_primitives") ||
      dep.specifier.endsWith("/ui_primitives/index");
    if (!isUiSource) { continue; }
    for (const b of dep.bindings) {
      if (b.kind === "named" && !b.isTypeOnly && LAYOUT_PRIMITIVES.has(b.imported)) {
        map.set(b.local, b.imported);
      }
    }
  }
  return map;
}

function packageSlugForPath(relPath) {
  const match = /^packages\/([^/]+?)(?:-editor)?\//.exec(relPath);
  if (match) { return match[1].replace(/[^a-z0-9-]/gi, "-").toLowerCase(); }
  return "editor";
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

/**
 * Transform static token-only `sx` props on `@nodetool-ai/ui` layout primitives
 * and classify all remaining `sx` attributes in a single source string.
 */
export function transformSxSource(filePath, text, { relPath = filePath } = {}) {
  const sf = parseSourceFile(filePath, text);
  const layoutImports = collectImportedLayoutPrimitives(sf);
  const pkgSlug = packageSlugForPath(relPath);

  const edits = [];
  const converted = [];
  const reported = [];
  let candidateCounter = 0;

  visitWithLexicalScope(sf, (node, shadowed) => {
    if (!(ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node))) { return; }
    const isSimpleIdentTag = ts.isIdentifier(node.tagName);
    const tagName = isSimpleIdentTag ? node.tagName.text : node.tagName.getText(sf);
    // W0-14: Never treat a lexically shadowed identifier as an imported layout primitive
    const primitiveKind =
      isSimpleIdentTag && !shadowed.has(tagName) ? layoutImports.get(tagName) : undefined;

    const existingAttrNames = new Set();
    let hasJsxSpread = false;
    let sxAttr;

    for (const attr of node.attributes.properties) {
      if (ts.isJsxSpreadAttribute(attr)) {
        hasJsxSpread = true;
        continue;
      }
      if (!ts.isJsxAttribute(attr)) { continue; }
      const name = attr.name.getText(sf);
      existingAttrNames.add(name);
      if (name === "sx") { sxAttr = attr; }
    }

    if (!sxAttr) { return; }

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

      // W0-13: JSX spread attributes can supply conflicting props or override precedence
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
          const mapped = mapSingleSxProperty(primitiveKind, key, prop.initializer, sf, shadowed);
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
      } else {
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
          candidateCss: buildCandidateCssRule(pkgSlug, classSuffix, initExpr, sf)
        });
      }
    } else {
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
    }
  });

  const nextText = applyTextEdits(text, edits);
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
    changed,
    originalText: text,
    nextText,
    editsCount: edits.length,
    converted,
    reported,
    syntaxErrors
  };
}

function resolveTargetFiles(root, { packageArg, files }) {
  if (files.length > 0) {
    return files.map((f) => (isAbsolute(f) ? f : resolve(root, f))).sort();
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
      return listPackageSourceFiles(root, match.dir, { includeTests: false });
    }
    const absDir = isAbsolute(packageArg) ? packageArg : resolve(root, packageArg);
    if (existsSync(absDir)) {
      return listPackageSourceFiles(root, fromRoot(root, absDir), { includeTests: false });
    }
    throw new Error(`Unknown package or directory: ${packageArg}`);
  }
  const f2f3 = packagesByLayer(root, ["F2", "F3"]);
  return f2f3.flatMap((pkg) => listPackageSourceFiles(root, pkg.dir, { includeTests: false })).sort();
}

export function runMigrateSx({
  root = defaultRepoRoot,
  write = false,
  packageArg,
  files = []
} = {}) {
  const targetFiles = resolveTargetFiles(root, { packageArg, files });
  const converted = [];
  const reported = [];
  const changedFiles = [];
  const syntaxErrors = [];
  const idempotencyErrors = [];
  const pendingWrites = [];

  for (const absFile of targetFiles) {
    const rel = fromRoot(root, absFile);
    const text = readFileSync(absFile, "utf8");
    const res = transformSxSource(absFile, text, { relPath: rel });
    converted.push(...res.converted);
    reported.push(...res.reported);
    if (res.syntaxErrors.length > 0) {
      syntaxErrors.push({ file: rel, errors: res.syntaxErrors });
    }
    if (res.changed && res.syntaxErrors.length === 0) {
      const second = transformSxSource(absFile, res.nextText, { relPath: rel });
      if (second.changed || second.editsCount > 0) {
        idempotencyErrors.push({ file: rel, secondEditsCount: second.editsCount });
      }
      changedFiles.push({ file: rel, convertedCount: res.converted.length });
      pendingWrites.push({ absFile, nextText: res.nextText });
    }
  }

  const canWrite = syntaxErrors.length === 0 && idempotencyErrors.length === 0;
  let writtenFiles = 0;
  if (write && canWrite) {
    for (const item of pendingWrites) {
      writeFileSync(item.absFile, item.nextText, "utf8");
      writtenFiles++;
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
      scannedFiles: targetFiles.length,
      changedFiles: changedFiles.length,
      writtenFiles,
      convertedSx: converted.length,
      reportedSx: reported.length,
      byCategory,
      repeatedPatternGroups: repeatedPatterns.length,
      syntaxErrors: syntaxErrors.length,
      idempotencyErrors: idempotencyErrors.length
    },
    changedFiles,
    converted,
    reported,
    repeatedPatterns,
    syntaxErrors,
    idempotencyErrors
  };
}

function formatReportTable(report) {
  const s = report.summary;
  const lines = [
    `migrate-sx (${s.mode})`,
    `  scanned files       : ${s.scannedFiles}`,
    `  changed files       : ${s.changedFiles}`,
    `  written files       : ${s.writtenFiles}`,
    `  converted sx->props : ${s.convertedSx}`,
    `  reported sx blocks  : ${s.reportedSx}`,
    `  repeated patterns   : ${s.repeatedPatternGroups}`,
    `  syntax errors       : ${s.syntaxErrors}`,
    `  idempotency errors  : ${s.idempotencyErrors}`
  ];

  const categories = Object.entries(s.byCategory).sort((a, b) => b[1] - a[1]);
  if (categories.length > 0) {
    lines.push("", "Reported sx by category:");
    for (const [cat, count] of categories) {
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
      package: { type: "string" },
      file: { type: "string", multiple: true },
      report: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      root: { type: "string" }
    }
  });

  const write = Boolean(values.write) && !values["dry-run"];
  const root = values.root ? resolve(values.root) : defaultRepoRoot;
  const report = runMigrateSx({
    root,
    write,
    packageArg: values.package,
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
